import type {
  CaptureGap,
  ExpectedRecordingParticipant,
  MissingAudioInterval,
  ProcessingOmission,
  ProcessingPartialInput,
  RecordingClockSample,
  SequenceRange,
} from '@tracemate/contracts';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import {
  audioChunks,
  consentRecords,
  participants,
  recordingSessions,
} from '../../db/schema.js';
import type { Transaction } from '../idempotency.js';
import { missingSequenceRanges } from '../recordings/coverage.js';
import { omissionReason, omissionsFor } from './omissions.js';

/**
 * Partial audio finalization (FIX-04). For a participant the leader names, the
 * job takes the verified chunks of each session that was opened under the
 * participant's current consent grant and is not quarantined, keeps their
 * own sequence numbers and offsets, and records what is missing. Nothing is
 * ever joined across a missing stretch: the manifest names it, and the
 * transcript route refuses a line that crosses it.
 */

export interface ReceivedChunk {
  sequence: number;
  startOffsetMs: number;
  durationMs: number;
}

/** One session of a named participant, read under the meeting lock. */
export interface UsableSession {
  sessionId: string;
  participantId: string;
  /** Opened under the participant's current grant (ADR 030, Task 3.22). */
  currentGrant: boolean;
  expectedChunkCount: number | null;
  startedAt: Date;
  clockUncertaintyMs: number;
  captureGaps: CaptureGap[];
  clockSamples: RecordingClockSample[];
  /** Every receipt of the session, in sequence order. */
  chunks: ReceivedChunk[];
}

/**
 * The sequence ranges a job does not have. A sealed session counts against its
 * manifest. An unsealed one can only show the holes before and between the
 * chunks it has: what came after its last chunk is unknown.
 */
export function knownMissingRanges(
  expectedChunkCount: number | null,
  chunks: readonly ReceivedChunk[],
): SequenceRange[] {
  if (expectedChunkCount !== null)
    return missingSequenceRanges(expectedChunkCount, chunks);
  const ranges: SequenceRange[] = [];
  let next = 0;
  for (const { sequence } of chunks) {
    if (sequence > next) ranges.push({ first: next, last: sequence - 1 });
    next = sequence + 1;
  }
  return ranges;
}

/**
 * The stretches of the session's own timeline that the missing ranges cover:
 * from the end of the chunk before each range to the start of the chunk after
 * it. A range before the first chunk starts at the session start (0). A range
 * after the last chunk has no known end.
 */
export function missingIntervals(
  ranges: readonly SequenceRange[],
  chunks: readonly ReceivedChunk[],
): MissingAudioInterval[] {
  const bySequence = new Map(chunks.map((chunk) => [chunk.sequence, chunk]));
  return ranges.map(({ first, last }) => {
    const before = bySequence.get(first - 1);
    const after = bySequence.get(last + 1);
    const startOffsetMs = before ? before.startOffsetMs + before.durationMs : 0;
    const endOffsetMs = after
      ? Math.max(after.startOffsetMs, startOffsetMs)
      : null;
    return { startOffsetMs, endOffsetMs };
  });
}

/**
 * What a job records for a session it takes with the chunks it has. Undefined
 * when the session is sealed and every chunk is there, so it is not partial.
 */
export function partialInputOf(
  session: UsableSession,
): ProcessingPartialInput | undefined {
  const ranges = knownMissingRanges(session.expectedChunkCount, session.chunks);
  if (session.expectedChunkCount !== null && ranges.length === 0)
    return undefined;
  return {
    participantId: session.participantId,
    sessionId: session.sessionId,
    includedChunkCount: session.chunks.length,
    expectedChunkCount: session.expectedChunkCount,
    missingSequenceRanges: ranges,
    missingIntervals: missingIntervals(ranges, session.chunks),
  };
}

/** A session the job may take as it is: current grant and at least one chunk. */
export function isUsable(session: UsableSession): boolean {
  return session.currentGrant && session.chunks.length > 0;
}

export interface FinalizeChoice {
  /** Left out of processing (Task 3.4). */
  omit: string[];
  /** Processed with the audio they have (FIX-04). */
  available: string[];
}

export type FinalizePlan =
  | { kind: 'invalid_omission' }
  | { kind: 'recordings_incomplete' }
  | { kind: 'no_recordings_to_process' }
  | {
      kind: 'freeze';
      /** Sessions frozen whole, with every chunk their manifest names. */
      sessionIds: string[];
      /** Sessions frozen with the chunks they have. */
      partial: { session: UsableSession; input: ProcessingPartialInput }[];
      omissions: ProcessingOmission[];
    };

/**
 * Decides what Finalize does with the expected set it read under the meeting
 * lock. The lists come from `readFinalizeRequest`, so they hold no duplicates
 * and do not overlap. `usable` holds the sessions of the `available` list.
 *
 * In order: every named participant must be expected and not complete, and a
 * participant processed with available audio must have a usable session
 * (else `invalid_omission`, one answer that says nothing about consent); every
 * participant who is not complete must be named (`recordings_incomplete`); and
 * at least one participant must be processed (`no_recordings_to_process`).
 */
export function planFinalize(
  expected: readonly ExpectedRecordingParticipant[],
  choice: FinalizeChoice,
  usable: ReadonlyMap<string, readonly UsableSession[]>,
): FinalizePlan {
  const incomplete = new Set(
    expected
      .filter(({ uploadStatus }) => uploadStatus !== 'complete')
      .map(({ participantId }) => participantId),
  );
  const named = [...choice.omit, ...choice.available];
  if (!named.every((id) => incomplete.has(id)))
    return { kind: 'invalid_omission' };
  if (!choice.available.every((id) => (usable.get(id) ?? []).some(isUsable)))
    return { kind: 'invalid_omission' };
  if (incomplete.size > named.length) return { kind: 'recordings_incomplete' };
  const included = expected.length - choice.omit.length;
  if (included === 0)
    // With nobody named this is the empty expected set, answered as before.
    return named.length
      ? { kind: 'no_recordings_to_process' }
      : { kind: 'recordings_incomplete' };

  const omitted = new Set(choice.omit);
  const available = new Set(choice.available);
  const sessionIds: string[] = [];
  const partial: { session: UsableSession; input: ProcessingPartialInput }[] =
    [];
  const omissions: ProcessingOmission[] = [];
  for (const participant of expected) {
    const { participantId } = participant;
    if (omitted.has(participantId)) {
      omissions.push(...omissionsFor(participant));
    } else if (available.has(participantId)) {
      const byId = new Map(
        (usable.get(participantId) ?? []).map((session) => [
          session.sessionId,
          session,
        ]),
      );
      for (const coverage of participant.sessions) {
        const session = byId.get(coverage.sessionId);
        if (!session || !isUsable(session)) {
          omissions.push({
            participantId,
            sessionId: coverage.sessionId,
            reason: omissionReason(coverage),
          });
          continue;
        }
        const input = partialInputOf(session);
        if (input) partial.push({ session, input });
        else sessionIds.push(session.sessionId);
      }
    } else {
      sessionIds.push(
        ...participant.sessions.map(({ sessionId }) => sessionId),
      );
    }
  }
  // The coverage is ordered by participant and session ID, and so are these.
  return { kind: 'freeze', sessionIds, partial, omissions };
}

/**
 * The non-quarantined sessions and receipts of these participants, with
 * whether each session was opened under the participant's current grant. The
 * caller holds the meeting lock, as for the coverage it was read beside.
 */
export async function readUsableSessions(
  tx: Transaction,
  meetingId: string,
  participantIds: readonly string[],
): Promise<Map<string, UsableSession[]>> {
  const result = new Map<string, UsableSession[]>();
  if (participantIds.length === 0) return result;
  const rows = await tx
    .select({
      participantId: participants.id,
      grantId: consentRecords.id,
      session: recordingSessions,
      chunk: {
        sequence: audioChunks.sequence,
        startOffsetMs: audioChunks.startOffsetMs,
        durationMs: audioChunks.durationMs,
      },
    })
    .from(participants)
    .innerJoin(
      consentRecords,
      and(
        eq(consentRecords.participantId, participants.id),
        eq(consentRecords.eventNumber, participants.consentEventNumber),
        eq(consentRecords.decision, 'granted'),
      ),
    )
    .innerJoin(
      recordingSessions,
      and(
        eq(recordingSessions.participantId, participants.id),
        ne(recordingSessions.status, 'quarantined'),
      ),
    )
    .leftJoin(audioChunks, eq(audioChunks.sessionId, recordingSessions.id))
    .where(
      and(
        eq(participants.meetingId, meetingId),
        eq(participants.consentState, 'granted'),
        inArray(participants.id, [...participantIds]),
      ),
    )
    .orderBy(
      asc(participants.id),
      asc(recordingSessions.id),
      asc(audioChunks.sequence),
    );
  const sessions = new Map<string, UsableSession>();
  for (const row of rows) {
    let session = sessions.get(row.session.id);
    if (!session) {
      session = {
        sessionId: row.session.id,
        participantId: row.participantId,
        currentGrant: row.session.consentId === row.grantId,
        expectedChunkCount: row.session.expectedChunkCount,
        startedAt: row.session.startedAt,
        clockUncertaintyMs: row.session.clockUncertaintyMs,
        captureGaps: row.session.captureGaps,
        clockSamples: row.session.clockSamples,
        chunks: [],
      };
      sessions.set(row.session.id, session);
      const list = result.get(row.participantId) ?? [];
      list.push(session);
      result.set(row.participantId, list);
    }
    if (row.chunk?.sequence !== undefined && row.chunk.sequence !== null)
      session.chunks.push(row.chunk as ReceivedChunk);
  }
  return result;
}
