import type {
  ExpectedRecordingParticipant,
  MeetingRecordingCoverage,
  RecordingSessionCoverage,
  SequenceRange,
} from '@tracemate/contracts';
import { and, asc, eq, exists, ne } from 'drizzle-orm';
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

/**
 * The inclusive ranges of a sealed manifest that have no receipt. A manifest
 * that is not sealed (a null count) reports none.
 */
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

/**
 * Derives meeting coverage from rows (ADR 005, ADR 030).
 *
 * A participant who had consent at some time in this meeting is expected
 * (ADR 037): someone who withdrew after twenty minutes is in it with their
 * twenty minutes, under every grant they gave, and a session opened under an
 * earlier grant still counts. Someone who never had consent here is outside
 * it. So is someone who withdrew with nothing left to process: nothing
 * recorded, or everything quarantined by a withdrawal made in the meeting
 * before ADR 037. The result says nothing about who withdrew. A quarantined
 * session is never an input. A deliberate pause, an interrupted capture and the
 * gap between two consent windows are timeline gaps, so none keeps a sealed
 * session from being complete (a crashed laptop can finalize).
 *
 * A participant with no session is missing, because the server cannot tell a
 * silent microphone from a failed upload. Only their own desktop can: once it
 * confirms that it captured nothing, they are listed apart and not expected.
 * A session, whenever it arrives, overrides that confirmation.
 *
 * The caller holds the meeting lock when it must freeze the result. The
 * coverage route holds a shared meeting lock while reading.
 */
export async function readMeetingCoverage(
  tx: Transaction,
  meeting: typeof meetings.$inferSelect,
  alreadyAccepted: boolean,
): Promise<MeetingRecordingCoverage> {
  const rows = await tx
    .select({
      participantId: participants.id,
      consentState: participants.consentState,
      noAudioConfirmedAt: participants.noAudioConfirmedAt,
      session: recordingSessions,
      sequence: audioChunks.sequence,
    })
    .from(participants)
    .leftJoin(
      recordingSessions,
      and(
        eq(recordingSessions.participantId, participants.id),
        ne(recordingSessions.status, 'quarantined'),
      ),
    )
    .leftJoin(audioChunks, eq(audioChunks.sessionId, recordingSessions.id))
    .where(
      and(
        eq(participants.meetingId, meeting.id),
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
    )
    .orderBy(
      asc(participants.id),
      asc(recordingSessions.id),
      asc(audioChunks.sequence),
    );

  const tracks = new Map<
    string,
    {
      withdrawn: boolean;
      noAudioConfirmed: boolean;
      sessions: Map<
        string,
        {
          session: typeof recordingSessions.$inferSelect;
          chunks: ChunkSequence[];
        }
      >;
    }
  >();
  for (const row of rows) {
    let track = tracks.get(row.participantId);
    if (!track) {
      track = {
        withdrawn: row.consentState !== 'granted',
        noAudioConfirmed: row.noAudioConfirmedAt !== null,
        sessions: new Map(),
      };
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
  const noAudioParticipantIds: string[] = [];
  const complete: Extract<
    ExpectedRecordingParticipant,
    { uploadStatus: 'complete' }
  >[] = [];
  for (const [participantId, track] of tracks) {
    // Withdrawn with nothing left to process: not expected, not missing.
    if (track.withdrawn && track.sessions.size === 0) continue;
    if (track.noAudioConfirmed && track.sessions.size === 0) {
      noAudioParticipantIds.push(participantId);
      continue;
    }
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
        expectedChunkCount !== null &&
        missing.length === 0 &&
        chunks.length === expectedChunkCount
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

  if (complete.length === 0 || complete.length !== expectedParticipants.length)
    return {
      meetingId: meeting.id,
      meetingStatus: meeting.status,
      expectedParticipants,
      noAudioParticipantIds,
      uploadReady: false,
      eligibleForFinalization: false,
    };
  return {
    meetingId: meeting.id,
    expectedParticipants: [complete[0]!, ...complete.slice(1)],
    noAudioParticipantIds,
    uploadReady: true,
    ...(meeting.status === 'ended' && !alreadyAccepted
      ? { meetingStatus: 'ended', eligibleForFinalization: true }
      : { meetingStatus: meeting.status, eligibleForFinalization: false }),
  };
}
