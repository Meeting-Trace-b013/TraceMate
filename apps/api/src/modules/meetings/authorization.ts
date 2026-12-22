import { and, eq, isNull } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import { meetings, projectMembers } from '../../db/schema.js';
import { failure, type Transaction } from '../idempotency.js';

export const hostRequired = () =>
  failure(
    403,
    'meeting_host_required',
    'Only the current Meeting Host can do this.',
  );

export function meetingScope(id: string, projectId: string) {
  return and(eq(meetings.id, id), eq(meetings.projectId, projectId));
}

export function activeMemberScope(projectId: string, userId: string) {
  return and(
    eq(projectMembers.projectId, projectId),
    eq(projectMembers.userId, userId),
    isNull(projectMembers.removedAt),
  );
}

export async function readActiveMember(
  tx: Pick<ApiDatabase, 'select'>,
  projectId: string,
  userId: string,
) {
  const [member] = await tx
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(activeMemberScope(projectId, userId))
    .for('share');
  return member;
}

/** Call under a transaction. Meeting mutations and sensitive reads share this lock. */
export async function lockMeetingHost(
  tx: Transaction,
  id: string,
  projectId: string,
  userId: string,
  mode: 'update' | 'share' = 'update',
) {
  const [meeting] = await tx
    .select()
    .from(meetings)
    .where(meetingScope(id, projectId))
    .for(mode);
  if (!meeting || !(await readActiveMember(tx, projectId, userId)))
    return failure(404, 'meeting_not_found', 'Meeting not found.');
  if (meeting.hostUserId !== userId) return hostRequired();
  return meeting;
}
