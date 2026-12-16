import { and, eq, inArray } from 'drizzle-orm';
import type { ApiDatabase } from '../src/db/connection.js';
import {
  consentRecords,
  meetings,
  participants,
  recordingSessions,
} from '../src/db/schema.js';

/** The meeting consent notice of the retired per-meeting route. */
export const legacyNoticeVersion = 'recording-v1';

/**
 * A decision made in the meeting before FEAT-03 retired that route, written
 * the way the route wrote it: under the meeting lock, then the participant
 * lock. A withdrawal quarantined every session of the attendance (Task 3.2,
 * ADR 030). Data from before FEAT-03 still holds such decisions and
 * quarantines, and processing still honours them. A withdrawal in Settings
 * quarantines nothing (ADR 037).
 */
export async function legacyDecision(
  database: ApiDatabase,
  participantId: string,
  decision: 'declined' | 'withdrawn',
) {
  await database.transaction(async (tx) => {
    const [attendance] = await tx
      .select({ meetingId: participants.meetingId })
      .from(participants)
      .where(eq(participants.id, participantId));
    if (!attendance) throw new Error('Unknown attendance.');
    await tx
      .select({ id: meetings.id })
      .from(meetings)
      .where(eq(meetings.id, attendance.meetingId))
      .for('share');
    const [row] = await tx
      .select()
      .from(participants)
      .where(eq(participants.id, participantId))
      .for('update');
    const eventNumber = row!.consentEventNumber + 1;
    await tx.insert(consentRecords).values({
      participantId,
      eventNumber,
      decision,
      noticeVersion: legacyNoticeVersion,
      source: 'participant',
    });
    await tx
      .update(participants)
      .set({ consentState: decision, consentEventNumber: eventNumber })
      .where(eq(participants.id, participantId));
    if (decision === 'withdrawn')
      await tx
        .update(recordingSessions)
        .set({ status: 'quarantined' })
        .where(
          and(
            eq(recordingSessions.participantId, participantId),
            inArray(recordingSessions.status, ['open', 'finalized']),
          ),
        );
  });
}

/** Attendance written directly, as a join made before the account answered. */
export async function pendingAttendance(
  database: ApiDatabase,
  meetingId: string,
  userId: string,
) {
  const [meeting] = await database
    .select({ projectId: meetings.projectId })
    .from(meetings)
    .where(eq(meetings.id, meetingId));
  if (!meeting) throw new Error('Unknown meeting.');
  const [row] = await database
    .insert(participants)
    .values({
      meetingId,
      projectId: meeting.projectId,
      userId,
      conferenceApp: 'teams',
    })
    .returning();
  return row!.id;
}
