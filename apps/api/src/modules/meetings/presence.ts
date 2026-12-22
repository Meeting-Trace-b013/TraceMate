import { readActiveMember } from './authorization.js';
import {
  recorderNoSignalAfterMs,
  type RecorderPresence,
  type RecordingHeartbeat,
} from '@tracemate/contracts';
import { and, eq, lte } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import { meetings, participants, recorderPresence } from '../../db/schema.js';
import { failure, type Outcome } from '../idempotency.js';

/** Milliseconds since the epoch. Tests replace it to move time. */
export type Clock = () => number;

export const systemClock: Clock = () => Date.now();

type PresenceRow = typeof recorderPresence.$inferSelect;

/**
 * The stored report as the API exposes it (FR-019, ADR 028). A report more
 * than `recorderNoSignalAfterMs` old reads as `no_signal`, with the last known
 * counts and mute mode and no pause reason. Exactly the timeout is still live.
 * Nothing is written when time passes, so a late report recovers at once.
 */
export function derivePresence(
  row: PresenceRow | null | undefined,
  nowMs: number,
): RecorderPresence | null {
  if (!row) return null;
  const counts = {
    chunksSaved: row.chunksSaved,
    chunksUploaded: row.chunksUploaded,
    chunksWaiting: row.chunksWaiting,
    muteMode: row.muteMode,
    lastHeartbeatAt: row.lastHeartbeatAt.toISOString(),
  };
  if (nowMs - row.lastHeartbeatAt.getTime() > recorderNoSignalAfterMs)
    return { status: 'no_signal', pauseReason: null, ...counts };
  if (row.status === 'paused' && row.pauseReason)
    return { status: 'paused', pauseReason: row.pauseReason, ...counts };
  if (row.status === 'idle' || row.status === 'recording')
    return { status: row.status, pauseReason: null, ...counts };
  // The table check makes a paused row without a reason impossible.
  throw new Error('Stored recorder presence is inconsistent.');
}

export async function readPresence(
  database: Pick<ApiDatabase, 'select'>,
  participantId: string,
  nowMs: number,
): Promise<RecorderPresence | null> {
  const [row] = await database
    .select()
    .from(recorderPresence)
    .where(eq(recorderPresence.participantId, participantId));
  return derivePresence(row, nowMs);
}

/**
 * Stores the caller's latest report. Only the caller's own attendance, only
 * with current granted consent and only while the meeting is live. The write
 * is an upsert stamped with the server's receive time, so a replay is
 * harmless and a report that was received earlier than the stored one never
 * replaces it. The meeting is locked before the attendance, as in consent
 * recording, so a withdrawal and a report cannot cross.
 */
export function reportPresence(
  database: ApiDatabase,
  meetingId: string,
  projectId: string,
  userId: string,
  report: RecordingHeartbeat,
  receivedAtMs: number,
  nowMs: number,
): Promise<Outcome<RecorderPresence>> {
  return database.transaction(async (tx) => {
    const [meeting] = await tx
      .select({ status: meetings.status })
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.projectId, projectId)))
      .for('share');
    if (!meeting || !(await readActiveMember(tx, projectId, userId)))
      return failure(404, 'meeting_not_found', 'Meeting not found.');
    const [participant] = await tx
      .select({ id: participants.id, consentState: participants.consentState })
      .from(participants)
      .where(
        and(
          eq(participants.meetingId, meetingId),
          eq(participants.projectId, projectId),
          eq(participants.userId, userId),
        ),
      )
      .for('share');
    if (!participant)
      return failure(404, 'participant_not_found', 'Participant not found.');
    if (participant.consentState !== 'granted')
      return failure(
        403,
        'recording_consent_required',
        'Current matching recording consent is required.',
      );
    if (meeting.status !== 'in_progress')
      return failure(
        409,
        'meeting_not_live',
        'The meeting must be live for this action.',
      );

    const values = {
      status: report.status,
      pauseReason: report.pauseReason,
      muteMode: report.muteMode,
      chunksSaved: report.chunksSaved,
      chunksUploaded: report.chunksUploaded,
      chunksWaiting: report.chunksWaiting,
      lastHeartbeatAt: new Date(receivedAtMs),
    };
    const [stored] = await tx
      .insert(recorderPresence)
      .values({ participantId: participant.id, ...values })
      .onConflictDoUpdate({
        target: recorderPresence.participantId,
        set: values,
        // An older report that arrives late changes nothing.
        setWhere: lte(recorderPresence.lastHeartbeatAt, values.lastHeartbeatAt),
      })
      .returning();
    const current =
      stored ??
      (
        await tx
          .select()
          .from(recorderPresence)
          .where(eq(recorderPresence.participantId, participant.id))
      )[0];
    const body = derivePresence(current, nowMs);
    if (!body) throw new Error('Recorder presence was not stored.');
    return { kind: 'success', status: 200, body };
  });
}
