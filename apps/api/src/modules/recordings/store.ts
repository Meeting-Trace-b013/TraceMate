import { isDeepStrictEqual } from 'node:util';
import type {
  AudioChunkMetadata,
  NoAudioConfirmation,
  RecordingEvidence,
  RecordingFinalize,
  RecordingSession,
  RecordingSessionCreate,
  RecordingStatus,
} from '@tracemate/contracts';
import { and, asc, desc, eq, gte, isNull, lte, or, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  audioChunks,
  consentRecords,
  meetings,
  meetingRecordingWindows,
  participants,
  projectMembers,
  recorderPresence,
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
import { meetingScope } from '../meetings/authorization.js';
import { latestStay } from '../meetings/attendance.js';
import { participantMissing } from '../meetings/store.js';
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
  // The membership row, active or removed: a member the Leader removed still
  // finishes the recordings of their own attendance (FIX-10), and the route
  // decided who may write. Locking it serializes the write with a removal or a
  // reinvitation.
  const [member] = await tx
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, scope.projectId),
        eq(projectMembers.userId, scope.userId),
      ),
    )
    .for('share');
  if (!member) return;
  const [participant] = await tx
    .select()
    .from(participants)
    .where(owner)
    .for('update');
  if (!participant) return;
  return { meeting };
}

const groupRecordingRequired = () =>
  failure(
    403,
    'group_recording_inactive',
    'Capture must fall inside a Host-started recording window.',
  );

async function inGroupWindow(
  tx: Transaction,
  meetingId: string,
  start: number,
  end: number,
) {
  const [window] = await tx
    .select({ startedAt: meetingRecordingWindows.startedAt })
    .from(meetingRecordingWindows)
    .where(
      and(
        eq(meetingRecordingWindows.meetingId, meetingId),
        lte(meetingRecordingWindows.startedAt, new Date(start)),
        or(
          isNull(meetingRecordingWindows.stoppedAt),
          gte(meetingRecordingWindows.stoppedAt, new Date(Math.ceil(end))),
        ),
      ),
    )
    .limit(1);
  return Boolean(window);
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
 * Whether a session's consent reference is a grant of its own attendance. A
 * session keeps it after that grant's window closes: its earlier audio is
 * kept (ADR 037), and each chunk is judged by the window it was captured in.
 */
async function hasOwnGrant(
  tx: Transaction,
  session: typeof recordingSessions.$inferSelect,
): Promise<boolean> {
  const [grant] = await tx
    .select({ id: consentRecords.id })
    .from(consentRecords)
    .where(
      and(
        eq(consentRecords.id, session.consentId),
        eq(consentRecords.participantId, session.participantId),
        eq(consentRecords.decision, 'granted'),
      ),
    );
  return grant !== undefined;
}

/** One stretch of consent: a grant and, once closed, when it closed. */
interface ConsentSpan {
  grant: typeof consentRecords.$inferSelect;
  closesAt: number | undefined;
}

/**
 * Every consent window of an attendance row, in order (ADR 037). A window
 * opens at a grant and closes at the first later record that is not a grant;
 * a grant inside an open window does not start another. A person who
 * withdraws and grants again in one meeting has several windows, and the
 * desktop keeps recording into the same session across them, with the time
 * between as a break in capture.
 */
async function consentSpans(
  tx: Transaction,
  participantId: string,
): Promise<ConsentSpan[]> {
  const records = await tx
    .select()
    .from(consentRecords)
    .where(eq(consentRecords.participantId, participantId))
    .orderBy(asc(consentRecords.eventNumber));
  const spans: ConsentSpan[] = [];
  let open: typeof consentRecords.$inferSelect | undefined;
  for (const record of records) {
    if (record.decision === 'granted') {
      open ??= record;
    } else if (open) {
      spans.push({ grant: open, closesAt: record.recordedAt.getTime() });
      open = undefined;
    }
  }
  if (open) spans.push({ grant: open, closesAt: undefined });
  return spans;
}

/**
 * The window a capture that began at `earliestStart` (its start less the
 * clock uncertainty) belongs to: the latest one opened by then. Undefined
 * before the first grant.
 */
function spanAt(spans: ConsentSpan[], earliestStart: number) {
  return spans.findLast(
    ({ grant }) => grant.recordedAt.getTime() <= earliestStart,
  );
}

/** Whether a capture ending at `end` closed inside its window. */
function insideSpan(
  span: ConsentSpan,
  end: number,
  clockUncertaintyMs: number,
): boolean {
  return (
    span.closesAt === undefined ||
    end <= span.closesAt + clockUncertaintyMs + consentWindowToleranceMs
  );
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

const uploadWindowClosed = () =>
  failure(
    409,
    'upload_window_closed',
    'The recording upload window is closed.',
  );

/**
 * Opens a track while the meeting is live, or in the 24 hours after it ended
 * for audio captured before the end: a desktop whose connection was lost
 * before its first upload registers its recording when it is back. The
 * consent and group recording windows are checked the same way in both cases.
 */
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
      if (!locked) return noConsent();
      const endedAt = locked.meeting.endedAt?.getTime();
      if (locked.meeting.status !== 'in_progress' && endedAt === undefined)
        return failure(
          409,
          'meeting_not_live',
          'The meeting must have started to open a recording session.',
        );
      const now = await serverTime(tx);
      if (endedAt !== undefined && now > endedAt + lateUploadWindowMs)
        return uploadWindowClosed();
      // Someone who chose Leave records again only after joining again
      // (FEAT-09). A desktop that was only disconnected is back, since it
      // sends this, so its recording goes on.
      if ((await latestStay(tx, scope.participantId))?.leaveReason === 'left')
        return failure(
          409,
          'participant_left',
          'You left this meeting. Join it again to record.',
        );
      // The session names the grant that opened one of this attendance's
      // consent windows, and starts inside that window. Not necessarily the
      // window that stands now: audio captured offline before a withdrawal
      // still reaches the server after it (ADR 037).
      const span = (await consentSpans(tx, scope.participantId)).find(
        ({ grant }) => grant.id === input.consentId,
      );
      if (!span) return noConsent();
      const start = Date.parse(input.startedAt);
      // Chunk-tail tolerance does not authorize opening a new session after consent closed.
      if (
        span.closesAt !== undefined &&
        start - input.clockUncertaintyMs >= span.closesAt
      )
        return noConsent();
      if (
        start - input.clockUncertaintyMs <
          captureLowerBound(locked.meeting, span.grant) ||
        start > now ||
        (endedAt !== undefined && start >= endedAt)
      )
        return invalidTiming();
      if (!(await inGroupWindow(tx, locked.meeting.id, start, start)))
        return groupRecordingRequired();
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
      if (!locked) return noConsent();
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
    if (!(await hasOwnGrant(tx, session))) return noConsent();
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
      return uploadWindowClosed();
    const start = session.startedAt.getTime() + input.startOffsetMs;
    // A chunk belongs to the consent window it began in, which may be a later
    // one than the session's own after a withdrawal and a new grant. Audio
    // captured outside every window, after one closed and before the next
    // opened, is never stored (ADR 037).
    const span = spanAt(
      await consentSpans(tx, session.participantId),
      start - session.clockUncertaintyMs,
    );
    if (!span) return invalidTiming();
    if (!insideSpan(span, start + exactDurationMs, session.clockUncertaintyMs))
      return noConsent();
    if (
      start - session.clockUncertaintyMs <
        captureLowerBound(meeting, span.grant) ||
      start + exactDurationMs > Math.min(now, end ?? Infinity)
    )
      return invalidTiming();

    if (!(await inGroupWindow(tx, meeting.id, start, start + exactDurationMs)))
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
        return uploadWindowClosed();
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
    if (session.status === 'quarantined' || !(await hasOwnGrant(tx, session)))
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

/**
 * Records that the participant's own desktop captured nothing in this meeting,
 * for example because its microphone stayed muted. Only that desktop can know:
 * without this the participant stays missing, like after a failed upload.
 * Anything that says audio exists refuses it, so a failure is never hidden. A
 * repeated confirmation answers with the first one.
 */
export function confirmNoAudio(
  database: ApiDatabase,
  scope: OwnerScope,
): Promise<Outcome<NoAudioConfirmation>> {
  return database.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
    // The same locks as opening a session and Finalize, so none overlaps.
    const locked = await lockOwner(tx, scope);
    if (!locked)
      return failure(404, participantMissing.code, participantMissing.message);
    if (locked.meeting.status !== 'ended')
      return failure(
        409,
        'meeting_not_ended',
        'The meeting must have ended to confirm that nothing was recorded.',
      );
    const [session] = await tx
      .select({ id: recordingSessions.id })
      .from(recordingSessions)
      .where(eq(recordingSessions.participantId, scope.participantId))
      .limit(1);
    // A heartbeat never proves that a recording is complete, but one that
    // counted saved chunks is enough to doubt that there was none.
    const [reported] = await tx
      .select({ chunksSaved: recorderPresence.chunksSaved })
      .from(recorderPresence)
      .where(eq(recorderPresence.participantId, scope.participantId));
    if (session || (reported && reported.chunksSaved > 0))
      return failure(
        409,
        'recording_exists',
        'A recording was registered or reported for this participant.',
      );
    const [row] = await tx
      .update(participants)
      .set({
        noAudioConfirmedAt: sql`coalesce(${participants.noAudioConfirmedAt}, clock_timestamp())`,
      })
      .where(eq(participants.id, scope.participantId))
      .returning({ confirmedAt: participants.noAudioConfirmedAt });
    if (!row?.confirmedAt)
      throw new Error('The no-audio confirmation was not saved.');
    return {
      kind: 'success',
      status: 200,
      body: {
        participantId: scope.participantId,
        confirmedAt: row.confirmedAt.toISOString(),
      },
    };
  });
}

/**
 * When the attendance could be recorded, by the rules above (REC-06): its
 * consent windows and the Host's recording windows. It decides nothing. A
 * desktop reads it to check a refused recording before it asks again.
 */
export function readRecordingEvidence(
  database: ApiDatabase,
  scope: OwnerScope,
): Promise<RecordingEvidence | undefined> {
  return database.transaction(
    async (tx) => {
      const [row] = await tx
        .select({
          meetingId: meetings.id,
          status: meetings.status,
          startedAt: meetings.startedAt,
          endedAt: meetings.endedAt,
        })
        .from(participants)
        .innerJoin(meetings, eq(meetings.id, participants.meetingId))
        .where(
          and(
            eq(participants.id, scope.participantId),
            eq(participants.userId, scope.userId),
          ),
        );
      if (!row) return undefined;
      const windows = await tx
        .select({
          startedAt: meetingRecordingWindows.startedAt,
          stoppedAt: meetingRecordingWindows.stoppedAt,
        })
        .from(meetingRecordingWindows)
        .where(eq(meetingRecordingWindows.meetingId, row.meetingId))
        .orderBy(asc(meetingRecordingWindows.startedAt));
      const spans = await consentSpans(tx, scope.participantId);
      const takenUntil = row.endedAt
        ? row.endedAt.getTime() + lateUploadWindowMs
        : Infinity;
      return {
        participantId: scope.participantId,
        meetingId: row.meetingId,
        meetingStartedAt: row.startedAt?.toISOString() ?? null,
        meetingEndedAt: row.endedAt?.toISOString() ?? null,
        uploadsOpen:
          row.status !== 'scheduled' && (await serverTime(tx)) <= takenUntil,
        consentWindows: spans.map(({ grant, closesAt }) => ({
          consentId: grant.id,
          grantedAt: grant.recordedAt.toISOString(),
          closedAt:
            closesAt === undefined ? null : new Date(closesAt).toISOString(),
        })),
        recordingWindows: windows.map((window) => ({
          startedAt: window.startedAt.toISOString(),
          stoppedAt: window.stoppedAt?.toISOString() ?? null,
        })),
      };
    },
    // One snapshot, so both lists describe the same moment.
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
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
