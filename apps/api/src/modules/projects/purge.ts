import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  deletedProjectMembers,
  deletionLog,
  meetings,
  projectMembers,
} from '../../db/schema.js';
import { failure, type Outcome } from '../idempotency.js';
import { purgeMeeting } from '../meetings/purge.js';
import { lockProjectForCapability } from './store.js';

export interface ProjectPurge {
  /** The active members when it was deleted. They hear the change. */
  memberIds: string[];
  rowCounts: Record<string, number>;
}

/**
 * Deletes a project and everything in it (FEAT-11, ADR 043): each meeting
 * through the meeting purge of FR-048, then every task with its history, the
 * memberships and the project. Only the Leader, never while a meeting is
 * live. Its active members keep a record that they belonged, so they are told
 * it was deleted instead of not found.
 */
export function deleteProject(
  database: ApiDatabase,
  projectId: string,
  actorId: string,
): Promise<Outcome<ProjectPurge>> {
  return database.transaction(async (tx) => {
    const denied = await lockProjectForCapability(
      tx,
      projectId,
      actorId,
      'project.delete',
    );
    if (denied) return denied;
    // Every meeting, in a stable order. A start waits on the project lock.
    const held = await tx
      .select({ id: meetings.id, status: meetings.status })
      .from(meetings)
      .where(eq(meetings.projectId, projectId))
      .orderBy(asc(meetings.id))
      .for('update');
    if (held.some((meeting) => meeting.status === 'in_progress'))
      return failure(
        409,
        'project_has_live_meeting',
        'End the live meeting before you delete the project.',
      );
    const members = await tx
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          isNull(projectMembers.removedAt),
        ),
      );

    const rowCounts: Record<string, number> = { meetings: 0 };
    for (const meeting of held) {
      const purge = await purgeMeeting(tx, meeting.id, projectId, actorId);
      rowCounts.meetings = (rowCounts.meetings ?? 0) + 1;
      for (const [table, count] of Object.entries(purge.rowCounts))
        if (table !== 'meetings')
          rowCounts[table] = (rowCounts[table] ?? 0) + count;
    }

    // The task source links are guarded like the evidence (migration 0029).
    await tx.execute(sql`SELECT set_config('tracemate.purge', 'on', true)`);
    const run = async (name: string, statement: SQL) => {
      const result = await tx.execute(statement);
      rowCounts[name] = (rowCounts[name] ?? 0) + (result.rowCount ?? 0);
    };
    const tasksOf = sql`(SELECT id FROM tasks WHERE project_id = ${projectId})`;
    await run(
      'task_assignment_notifications',
      sql`DELETE FROM task_assignment_notifications WHERE task_id IN ${tasksOf}`,
    );
    await run(
      'task_changes',
      sql`DELETE FROM task_changes WHERE task_id IN ${tasksOf}`,
    );
    await run(
      'task_source_items',
      sql`DELETE FROM task_source_items WHERE task_id IN ${tasksOf}`,
    );
    await run('tasks', sql`DELETE FROM tasks WHERE project_id = ${projectId}`);
    await run(
      'project_members',
      sql`DELETE FROM project_members WHERE project_id = ${projectId}`,
    );
    await run('projects', sql`DELETE FROM projects WHERE id = ${projectId}`);

    const [log] = await tx
      .insert(deletionLog)
      .values({
        kind: 'project',
        targetId: projectId,
        projectId,
        actorId,
        rowCounts,
      })
      .returning({ id: deletionLog.id });
    if (!log) throw new Error('Deletion log insert returned no row.');
    const memberIds = members.map(({ userId }) => userId);
    if (memberIds.length > 0)
      await tx
        .insert(deletedProjectMembers)
        .values(
          memberIds.map((userId) => ({
            projectId,
            userId,
            deletionId: log.id,
          })),
        )
        .onConflictDoNothing();
    return { kind: 'success', status: 200, body: { memberIds, rowCounts } };
  });
}
