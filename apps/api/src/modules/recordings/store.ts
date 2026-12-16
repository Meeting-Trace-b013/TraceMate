import { isDeepStrictEqual } from 'node:util';
import type {
  AudioChunkMetadata,
  RecordingFinalize,
  RecordingSession,
  RecordingSessionCreate,
  RecordingStatus,
} from '@tracemate/contracts';
import { and, asc, desc, eq, gt, gte, ne, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  audioChunks,
  consentRecords,
  meetings,
  participants,
  recordingSessions,
} from '../../db/schema.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Failure,
  type Outcome,
  type Transaction,
} from '../idempotency.js';
import { meetingScope } from '../meetings/store.js';
import { missingSequenceRanges } from './coverage.js';
import { lateUploadWindowMs, type ChunkInput } from './inputs.js';
import { lockAudioWrite, type AudioStorage } from './storage.js';

interface OwnerScope {
  participantId: string;
  projectId: string;
  userId: string;
}

export const recordingMissing = {
  code: 'recording_not_found',
  message: 'Recording session not found.',
};
const noConsent = () =>
  failure(
    403,
    'recording_consent_required',
    'Current matching recording consent is required.',
  );
const unavailable = () =>
  failure(503, 'audio_storage_unavailable', 'Audio storage is unavailable.');

async function lockOwner(tx: Transaction, scope: OwnerScope) {
  const owner = and(
    eq(participants.id, scope.participantId),
    eq(participants.projectId, scope.projectId),
    eq(participants.userId, scope.userId),
  );
  const [attendance] = await tx
    .select({ meetingId: participants.meetingId })
    .from(participants)
    .where(owner);
  if (!attendance) return;
  // Match meeting consent writes: take the meeting lock before the participant lock.
  const [meeting] = await tx
    .select()
    .from(meetings)
    .where(meetingScope(attendance.meetingId, scope.projectId))
    .for('share');
  if (!meeting) return;
  const [participant] = await tx
    .select()
    .from(participants)
    .where(owner)
    .for('update');
  if (!participant) return;
  const [grant] = await tx
    .select()
    .from(consentRecords)
    .where(
      and(
        eq(consentRecords.participantId, scope.participantId),
        eq(consentRecords.eventNumber, participant.consentEventNumber),
        eq(consentRecords.decision, 'granted'),
      ),
    );
  return {
    meeting,
    grant: participant.consentState === 'granted' ? grant : undefined,
  };
}

async function serverTime(tx: Transaction) {
  const result = await tx.execute<{ now: number }>(
    sql`SELECT extract(epoch FROM clock_timestamp())::double precision * 1000 AS now`,
  );
  return result.rows[0]!.now;
}

export function sessionResponse(
  session: typeof recordingSessions.$inferSelect,
): RecordingSession {
  return {
    id: session.id,
    participantId: session.participantId,
    consentId: session.consentId,
    clockUncertaintyMs: session.clockUncertaintyMs,
    muteMode: session.muteMode,
    status: session.status,
    startedAt: session.startedAt.toISOString(),
    mediaType: 'audio/flac',
    sampleRateHz: 16_000,
    channelCount: 1,
    expectedChunkCount: session.expectedChunkCount,
    captureGaps: session.captureGaps,
    continuesSessionId: session.continuesSessionId,
  };
}

function receipt(row: typeof audioChunks.$inferSelect): AudioChunkMetadata {
  const {
    sessionId,
    sequence,
    startOffsetMs,
    durationMs,
    byteLength,
    sha256,
    receivedAt,
  } = row;
  return {
    sessionId,
    sequence,
    startOffsetMs,
    durationMs,
    byteLength,
    sha256,
    receivedAt: receivedAt.toISOString(),
  };
}

function invalidTiming() {
  return failure(
    422,
    'invalid_recording_timing',
    'Recording timestamps fall outside the allowed capture interval.',
  );
}

/**
 * How far a chunk's estimated capture end may pass the end of its consent
 * window, on top of the session's clock uncertainty (ADR 037).
 */
export const consentWindowToleranceMs = 2_000;

/**
 * The consent window a session belongs to (ADR 037): from the grant it was
 * opened under to the first later record of the attendance that is not a
 * grant, or open when there is none. A later grant does not close it, as
 * consent never lapsed. Undefined when the grant cannot be found.
 */
async function consentWindow(
  tx: Transaction,
  session: typeof recordingSessions.$inferSelect,
) {
  const [grant] = await tx
    .select()
    .from(consentRecords)
    .where(
      and(
        eq(consentRecords.id, session.consentId),
        eq(consentRecords.participantId, session.participantId),
        eq(consentRecords.decision, 'granted'),
      ),
    );
  if (!grant) return;
  const [closing] = await tx
    .select({ recordedAt: consentRecords.recordedAt })
    .from(consentRecords)
    .where(
      and(
        eq(consentRecords.participantId, session.participantId),
        gt(consentRecords.eventNumber, grant.eventNumber),
        // A withdrawal, or a "no" sent through the meeting route after a grant.
        ne(consentRecords.decision, 'granted'),
      ),
    )
    .orderBy(asc(consentRecords.eventNumber))
    .limit(1);
  return { grant, closesAt: closing?.recordedAt.getTime() };
}

function captureLowerBound(
  meeting: typeof meetings.$inferSelect,
  grant: typeof consentRecords.$inferSelect,
) {
  return Math.max(
    meeting.startedAt?.getTime() ?? Infinity,
    grant.recordedAt.getTime(),
  );
}

export function openRecordingSession(
  database: ApiDatabase,
  storage: AudioStorage,
  scope: OwnerScope,
  input: RecordingSessionCreate,
  key: string,
) {
  let locked: Awaited<ReturnType<typeof lockOwner>>;
  return runIdempotent<RecordingSession>(
    database,
    {
      actorId: scope.userId,
      operation: 'openRecordingSession',
      resource: scope.participantId,
      key,
      digest: digestRequest(input),
    },
    async (tx) => {
      if (!locked?.grant) return noConsent();
      if (locked.meeting.status !== 'in_progress')
        return failure(
          409,
          'meeting_not_live',
          'The meeting must be live to open a recording session.',
        );
      const start = Date.parse(input.startedAt);
      if (
        start - input.clockUncertaintyMs <
          captureLowerBound(locked.meeting, locked.grant) ||
        start > (await serverTime(tx))
      )
        return invalidTiming();
      // The first session of a new consent window continues the participant's
      // earlier one, so both are one track with a consent gap between (ADR 037).
      const [previous] = await tx
        .select({
          id: recordingSessions.id,
          consentId: recordingSessions.consentId,
        })
        .from(recordingSessions)
        .where(eq(recordingSessions.participantId, scope.participantId))
        .orderBy(desc(recordingSessions.startedAt), desc(recordingSessions.id))
        .limit(1);
      const [row] = await tx
        .insert(recordingSessions)
        .values({
          participantId: scope.participantId,
          consentId: input.consentId,
          continuesSessionId:
            previous && previous.consentId !== input.consentId
              ? previous.id
              : null,
          startedAt: new Date(input.startedAt),
          clockUncertaintyMs: input.clockUncertaintyMs,
          muteMode: input.muteMode,
        })
        .onConflictDoNothing()
        .returning();
      if (!row)
        return failure(
          409,
          'recording_already_open',
          'This participant already has an open recording session.',
        );
      return { kind: 'success', status: 201, body: sessionResponse(row) };
    },
    async (tx): Promise<Failure | undefined> => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      await tx.execute(lockAudioWrite);
      await storage.assertOwned(tx);
      locked = await lockOwner(tx, scope);
      if (locked?.grant?.id !== input.consentId) return noConsent();
    },
  );
}

export async function storeChunk(
  database: ApiDatabase,
  storage: AudioStorage,
  scope: OwnerScope,
  sessionId: string,
  input: ChunkInput,
  bytes: Buffer,
  exactDurationMs: number,
): Promise<Outcome<AudioChunkMetadata>> {
  return database.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
    await tx.execute(lockAudioWrite);
    await storage.assertOwned(tx);
    await tx.execute(sql`SET LOCAL synchronous_commit = on`);
    const locked = await lockOwner(tx, scope);
    if (!locked)
      return failure(404, recordingMissing.code, recordingMissing.message);
    const [session] = await tx
      .select()
      .from(recordingSessions)
      .where(
        and(
          eq(recordingSessions.id, sessionId),
          eq(recordingSessions.participantId, scope.participantId),
        ),
      );
    if (!session)
      return failure(404, recordingMissing.code, recordingMissing.message);
    // A sealed session still accepts its missing sequences (ADR 005). A chunk
    // is judged by the consent window of its session, not by the consent that
    // stands now, so audio captured before a withdrawal still arrives after it
    // (ADR 037, C4).
    if (session.status === 'quarantined') return noConsent();
    const window = await consentWindow(tx, session);
    if (!window) return noConsent();
    if (
      session.expectedChunkCount !== null &&
      input.sequence >= session.expectedChunkCount
    )
      return failure(
        409,
        'outside_recording_manifest',
        'This sequence is outside the sealed manifest.',
      );

    const { meeting } = locked;
    const now = await serverTime(tx);
    const end = meeting.endedAt?.getTime();
    if (
      meeting.status === 'scheduled' ||
      (end !== undefined && now > end + lateUploadWindowMs)
    )
      return failure(
        409,
        'upload_window_closed',
        'The recording upload window is closed.',
      );
    const start = session.startedAt.getTime() + input.startOffsetMs;
    // Audio captured after the window closed is never stored (ADR 037).
    if (
      window.closesAt !== undefined &&
      start + exactDurationMs >
        window.closesAt + session.clockUncertaintyMs + consentWindowToleranceMs
    )
      return noConsent();
    if (
      start - session.clockUncertaintyMs <
        captureLowerBound(meeting, window.grant) ||
      start + exactDurationMs > Math.min(now, end ?? Infinity)
    )
      return invalidTiming();

    const [existing] = await tx
      .select()
      .from(audioChunks)
      .where(
        and(
          eq(audioChunks.sessionId, sessionId),
          eq(audioChunks.sequence, input.sequence),
        ),
      );
    if (existing) {
      if (
        existing.sha256 !== input.sha256 ||
        existing.byteLength !== bytes.length ||
        existing.startOffsetMs !== input.startOffsetMs ||
        existing.durationMs !== input.durationMs
      )
        return failure(
          409,
          'chunk_conflict',
          'This sequence already has a different upload receipt.',
        );
      try {
        await storage.verify(existing.storageKey, bytes.length, input.sha256);
        await storage.assertOwned(tx);
      } catch {
        return unavailable();
      }
      return { kind: 'success', status: 200, body: receipt(existing) };
    }

    let storageKey: string;
    try {
      storageKey = await storage.save(bytes);
    } catch {
      return unavailable();
    }
    try {
      await storage.assertOwned(tx);
      if (
        end !== undefined &&
        (await serverTime(tx)) > end + lateUploadWindowMs
      ) {
        await storage.discard(storageKey);
        return failure(
          409,
          'upload_window_closed',
          'The recording upload window is closed.',
        );
      }
      const [row] = await tx
        .insert(audioChunks)
        .values({
          ...input,
          sessionId,
          storageKey,
          byteLength: bytes.length,
        })
        .returning();
      if (!row) throw new Error('Audio receipt insert returned no row.');
      await storage.assertOwned(tx);
      return { kind: 'success', status: 201, body: receipt(row) };
    } catch (error) {
      // COMMIT has not been sent, so this transaction cannot publish a receipt.
      await storage.discard(storageKey).catch(() => {});
      throw error;
    }
  });
}

/**
 * Seals the expected chunk count and capture gaps (ADR 005). Capture ends but
 * uploads of the missing sequences continue. An identical manifest replays and
 * a different one conflicts. Locks in the upload order: meeting, participant.
 */
export function sealRecordingSession(
  database: ApiDatabase,
  scope: OwnerScope,
  sessionId: string,
  input: RecordingFinalize,
): Promise<Outcome<RecordingStatus>> {
  return database.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
    await tx.execute(sql`SET LOCAL synchronous_commit = on`);
    // The owner's locks order the seal against a consent change.
    if (!(await lockOwner(tx, scope))) return noConsent();
    const [session] = await tx
      .select()
      .from(recordingSessions)
      .where(
        and(
          eq(recordingSessions.id, sessionId),
          eq(recordingSessions.participantId, scope.participantId),
        ),
      );
    if (!session)
      return failure(404, recordingMissing.code, recordingMissing.message);
    // A session closed by a withdrawal is sealed after it, like any other, so
    // the part recorded before the withdrawal is never counted as missing
    // (ADR 037). Each chunk was checked against the window when it arrived.
    if (session.status === 'quarantined' || !(await consentWindow(tx, session)))
      return noConsent();

    const conflict = () =>
      failure(
        409,
        'recording_manifest_conflict',
        'The manifest conflicts with the sealed manifest or existing receipts.',
      );
    if (session.status === 'finalized') {
      if (
        session.expectedChunkCount !== input.expectedChunkCount ||
        !isDeepStrictEqual(session.captureGaps, input.captureGaps) ||
        !isDeepStrictEqual(session.clockSamples, input.clockSamples)
      )
        return conflict();
      return {
        kind: 'success',
        status: 200,
        body: await recordingStatus(tx, session),
      };
    }

    const [outside] = await tx
      .select({ sequence: audioChunks.sequence })
      .from(audioChunks)
      .where(
        and(
          eq(audioChunks.sessionId, sessionId),
          gte(audioChunks.sequence, input.expectedChunkCount),
        ),
      )
      .limit(1);
    if (outside) return conflict();
    const [sealed] = await tx
      .update(recordingSessions)
      .set({ ...input, status: 'finalized' })
      .where(eq(recordingSessions.id, sessionId))
      .returning();
    if (!sealed) throw new Error('Sealed session was not updated.');
    return {
      kind: 'success',
      status: 200,
      body: await recordingStatus(tx, sealed),
    };
  });
}

export async function recordingStatus(
  database: ApiDatabase | Transaction,
  session: typeof recordingSessions.$inferSelect,
): Promise<RecordingStatus> {
  const chunks =
    session.expectedChunkCount === null
      ? []
      : await database
          .select({ sequence: audioChunks.sequence })
          .from(audioChunks)
          .where(eq(audioChunks.sessionId, session.id))
          .orderBy(asc(audioChunks.sequence));
  return {
    session: sessionResponse(session),
    missingSequenceRanges: missingSequenceRanges(
      session.expectedChunkCount,
      chunks,
    ),
  };
}
