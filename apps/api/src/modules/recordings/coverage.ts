import type {
  ExpectedRecordingParticipant,
  MeetingRecordingCoverage,
  RecordingSessionCoverage,
  SequenceRange,
} from '@tracemate/contracts';
import { and, asc, eq, exists, or } from 'drizzle-orm';
import {
  audioChunks,
  consentRecords,
  participants,
  recordingSessions,
  type meetings,
} from '../../db/schema.js';
import type { Transaction } from '../idempotency.js';

interface ChunkSequence {
  sequence: number;
}

export function missingSequenceRanges(
  count: number | null,
  ordered: readonly ChunkSequence[],
): SequenceRange[] {
  if (count === null) return [];
  const ranges: SequenceRange[] = [];
  let next = 0;
  for (const { sequence } of ordered) {
    if (sequence >= count) break;
    if (sequence > next) ranges.push({ first: next, last: sequence - 1 });
    next = sequence + 1;
  }
  if (next < count) ranges.push({ first: next, last: count - 1 });
  return ranges;
}

export async function readMeetingCoverage(
  tx: Transaction,
  meeting: typeof meetings.$inferSelect,
  alreadyFinalized: boolean,
) {
  // Writers hold the meeting lock. The coverage route uses a repeatable-read
  // snapshot so its meeting, receipts and job lookup describe the same instant.
  const currentGrant = and(
    eq(participants.consentState, 'granted'),
    eq(consentRecords.participantId, participants.id),
    eq(consentRecords.eventNumber, participants.consentEventNumber),
    eq(consentRecords.decision, 'granted'),
  );
  const expected = await tx
    .select({
      participantId: participants.id,
      grantId: consentRecords.id,
      session: recordingSessions,
      sequence: audioChunks.sequence,
    })
    .from(participants)
    .leftJoin(consentRecords, currentGrant)
    .leftJoin(
      recordingSessions,
      eq(recordingSessions.participantId, participants.id),
    )
    .leftJoin(audioChunks, eq(audioChunks.sessionId, recordingSessions.id))
    .where(
      and(
        eq(participants.meetingId, meeting.id),
        or(
          eq(participants.consentState, 'granted'),
          exists(
            tx
              .select({ id: consentRecords.id })
              .from(consentRecords)
              .where(
                and(
                  eq(consentRecords.participantId, participants.id),
                  eq(consentRecords.decision, 'granted'),
                ),
              ),
          ),
        ),
      ),
    )
    .orderBy(
      asc(participants.id),
      asc(recordingSessions.id),
      asc(audioChunks.sequence),
    );

  const tracks = new Map<
    string,
    {
      grantId: string | null;
      sessions: Map<
        string,
        {
          session: typeof recordingSessions.$inferSelect;
          chunks: ChunkSequence[];
        }
      >;
    }
  >();
  for (const row of expected) {
    let track = tracks.get(row.participantId);
    if (!track) {
      track = { grantId: row.grantId, sessions: new Map() };
      tracks.set(row.participantId, track);
    }
    if (!row.session) continue;
    let input = track.sessions.get(row.session.id);
    if (!input) {
      input = { session: row.session, chunks: [] };
      track.sessions.set(row.session.id, input);
    }
    if (row.sequence !== null) input.chunks.push({ sequence: row.sequence });
  }

  const expectedParticipants: ExpectedRecordingParticipant[] = [];
  const complete: Extract<
    ExpectedRecordingParticipant,
    { uploadStatus: 'complete' }
  >[] = [];
  for (const [participantId, track] of tracks) {
    const sessions: RecordingSessionCoverage[] = [];
    const completeSessions: Extract<
      RecordingSessionCoverage,
      { uploadStatus: 'complete' }
    >[] = [];
    for (const { session, chunks } of track.sessions.values()) {
      const expectedChunkCount = session.expectedChunkCount;
      const missing = missingSequenceRanges(expectedChunkCount, chunks);
      const counts = {
        sessionId: session.id,
        receivedChunkCount: chunks.length,
      };
      if (
        session.status === 'finalized' &&
        session.consentId === track.grantId &&
        expectedChunkCount !== null &&
        missing.length === 0 &&
        chunks.length === expectedChunkCount &&
        session.captureGaps.every((gap) => gap.kind === 'paused')
      ) {
        const entry = {
          ...counts,
          uploadStatus: 'complete',
          expectedChunkCount,
          missingSequenceRanges: [],
        } satisfies Extract<
          RecordingSessionCoverage,
          { uploadStatus: 'complete' }
        >;
        completeSessions.push(entry);
        sessions.push(entry);
      } else {
        sessions.push({
          ...counts,
          uploadStatus: 'incomplete',
          expectedChunkCount,
          missingSequenceRanges: missing,
        });
      }
    }

    if (sessions.length === 0) {
      expectedParticipants.push({
        participantId,
        uploadStatus: 'missing',
        sessions: [],
      });
    } else if (
      completeSessions.length === sessions.length &&
      completeSessions.some((session) => session.receivedChunkCount > 0)
    ) {
      const entry = {
        participantId,
        uploadStatus: 'complete',
        sessions: [completeSessions[0]!, ...completeSessions.slice(1)],
      } satisfies Extract<
        ExpectedRecordingParticipant,
        { uploadStatus: 'complete' }
      >;
      complete.push(entry);
      expectedParticipants.push(entry);
    } else {
      expectedParticipants.push({
        participantId,
        uploadStatus: 'incomplete',
        sessions: [sessions[0]!, ...sessions.slice(1)],
      });
    }
  }

  const base = { meetingId: meeting.id, meetingStatus: meeting.status };
  const coverage: MeetingRecordingCoverage =
    complete.length === 0 || complete.length !== expectedParticipants.length
      ? {
          ...base,
          expectedParticipants,
          uploadReady: false,
          eligibleForFinalization: false,
        }
      : {
          meetingId: meeting.id,
          expectedParticipants: [complete[0]!, ...complete.slice(1)],
          uploadReady: true,
          ...(meeting.status === 'ended' && !alreadyFinalized
            ? { meetingStatus: 'ended', eligibleForFinalization: true }
            : {
                meetingStatus: meeting.status,
                eligibleForFinalization: false,
              }),
        };
  return coverage;
}
