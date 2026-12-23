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

/** The project roles that see the panel and may take over hosting (FEAT-08). */
export function isProjectManager(roleKey: string): boolean {
  return roleKey === 'leader' || roleKey === 'co_leader';
}

export const panelRequired = () =>
  failure(
    403,
    'meeting_panel_forbidden',
    'Only the current Meeting Host, the project Leader and its Co-Leaders can see this.',
  );

/**
 * The meeting panel's gate (FR-039, ADR 040 maintainer review, FEAT-08): the
 * current Meeting Host, the project's Leader or any of its Co-Leaders, all active
 * members. Takes the meeting and the caller's membership FOR SHARE, so a
 * Host transfer, a leadership transfer or a removal waits for the read or is
 * seen by it.
 */
export async function lockMeetingPanel(
  tx: Transaction,
  id: string,
  projectId: string,
  userId: string,
) {
  const [meeting] = await tx
    .select()
    .from(meetings)
    .where(meetingScope(id, projectId))
    .for('share');
  const [member] = await tx
    .select({ roleKey: projectMembers.roleKey })
    .from(projectMembers)
    .where(activeMemberScope(projectId, userId))
    .for('share');
  if (!meeting || !member)
    return failure(404, 'meeting_not_found', 'Meeting not found.');
  if (meeting.hostUserId !== userId && !isProjectManager(member.roleKey))
    return panelRequired();
  return meeting;
}
