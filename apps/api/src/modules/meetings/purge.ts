import type { FastifyReply } from 'fastify';
import { and, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  deletedProjectMembers,
  deletedResources,
  deletionLog,
  extractedItems,
  meetings,
  participants,
  processingJobs,
  projectMembers,
  recordingSessions,
  tasks,
} from '../../db/schema.js';
import { failure, type Outcome, type Transaction } from '../idempotency.js';
import { sendError } from '../projects/authorization.js';
import { lockProjectForCapability } from '../projects/store.js';
import { meetingScope } from './authorization.js';

type Kind = (typeof deletedResources.$inferInsert)['kind'];

export const meetingDeleted = {
  code: 'meeting_deleted',
  message: 'The project Leader deleted this meeting.',
};

export interface MeetingPurge {
  /** Tasks whose source meeting this deletion removed. They stay. */
  tasksChanged: boolean;
  rowCounts: Record<string, number>;
}

/**
 * Removes one meeting and everything recorded or derived from it (FR-048, ADR
 * 043), in foreign-key order, inside the caller's transaction. Approved tasks
 * stay: their source links are cleared and `source_meeting_deleted_at` set.
 * Audio files are queued for the API's purge loop, which owns the volume. The
 * caller holds the project lock and has checked that the meeting is not live.
 */
export async function purgeMeeting(
  tx: Transaction,
  meetingId: string,
  projectId: string,
  actorId: string,
): Promise<MeetingPurge> {
  // The append-only guards allow DELETE only while this is set, and SET LOCAL
  // ends with the transaction (migration 0029).
  await tx.execute(sql`SELECT set_config('tracemate.purge', 'on', true)`);

  // Hold every row a chunk upload or a worker write would reference, so a
  // write in flight waits for the purge and then fails on its foreign key.
  const people = await tx
    .select({ id: participants.id, userId: participants.userId })
    .from(participants)
    .where(eq(participants.meetingId, meetingId))
    .for('update');
  const peopleIds = people.map((row) => row.id);
  const sessions = peopleIds.length
    ? await tx
        .select({
          id: recordingSessions.id,
          participantId: recordingSessions.participantId,
        })
        .from(recordingSessions)
        .where(inArray(recordingSessions.participantId, peopleIds))
        .for('update')
    : [];
  const jobs = await tx
    .select({ id: processingJobs.id })
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, meetingId))
    .for('update');
  const jobIds = jobs.map((row) => row.id);
  const items = jobIds.length
    ? await tx
        .select({ id: extractedItems.id })
        .from(extractedItems)
        .where(inArray(extractedItems.jobId, jobIds))
    : [];
  const itemIds = items.map((row) => row.id);

  const jobsOf = sql`(SELECT id FROM processing_jobs WHERE meeting_id = ${meetingId})`;
  const peopleOf = sql`(SELECT id FROM participants WHERE meeting_id = ${meetingId})`;
  const sessionsOf = sql`(SELECT id FROM recording_sessions WHERE participant_id IN ${peopleOf})`;
  const itemsOf = sql`(SELECT id FROM extracted_items WHERE job_id IN ${jobsOf})`;

  const rowCounts: Record<string, number> = {};
  const run = async (name: string, statement: SQL) => {
    const result = await tx.execute(statement);
    rowCounts[name] = (rowCounts[name] ?? 0) + (result.rowCount ?? 0);
  };

  // Approved tasks keep their title, assignee, status and history.
  const tasksDetached = await tx
    .update(tasks)
    .set({
      sourceItemId: null,
      sourceMeetingId: null,
      sourceMeetingDeletedAt: sql`clock_timestamp()`,
    })
    .where(
      itemIds.length
        ? or(
            eq(tasks.sourceMeetingId, meetingId),
            inArray(tasks.sourceItemId, itemIds),
          )
        : eq(tasks.sourceMeetingId, meetingId),
    )
    .returning({ id: tasks.id });
  rowCounts.tasks_detached = tasksDetached.length;

  await run(
    'audio_purge_queue',
    sql`INSERT INTO audio_purge_queue (storage_key)
      SELECT storage_key FROM audio_chunks WHERE session_id IN ${sessionsOf}
      ON CONFLICT (storage_key) DO NOTHING`,
  );
  await run(
    'task_source_items',
    sql`DELETE FROM task_source_items WHERE item_id IN ${itemsOf}`,
  );
  await run(
    'item_evidence',
    sql`DELETE FROM item_evidence WHERE job_id IN ${jobsOf}`,
  );
  await run(
    'summary_evidence',
    sql`DELETE FROM summary_evidence WHERE job_id IN ${jobsOf}`,
  );
  await run(
    'summary_entries',
    sql`DELETE FROM summary_entries WHERE job_id IN ${jobsOf}`,
  );
  await run(
    'meeting_summaries',
    sql`DELETE FROM meeting_summaries WHERE job_id IN ${jobsOf}`,
  );
  await run('reviews', sql`DELETE FROM reviews WHERE item_id IN ${itemsOf}`);
  await run(
    'extracted_items',
    sql`DELETE FROM extracted_items WHERE job_id IN ${jobsOf}`,
  );
  await run(
    'transcript_segments',
    sql`DELETE FROM transcript_segments WHERE job_id IN ${jobsOf}`,
  );
  await run(
    'job_inputs',
    sql`DELETE FROM job_inputs WHERE job_id IN ${jobsOf}`,
  );
  await run(
    'job_input_sessions',
    sql`DELETE FROM job_input_sessions WHERE job_id IN ${jobsOf}`,
  );
  await run(
    'processing_jobs',
    sql`DELETE FROM processing_jobs WHERE meeting_id = ${meetingId}`,
  );
  await run(
    'audio_chunks',
    sql`DELETE FROM audio_chunks WHERE session_id IN ${sessionsOf}`,
  );
  await run(
    'recording_sessions',
    sql`DELETE FROM recording_sessions WHERE participant_id IN ${peopleOf}`,
  );
  await run(
    'recorder_presence',
    sql`DELETE FROM recorder_presence WHERE participant_id IN ${peopleOf}`,
  );
  await run(
    'consent_records',
    sql`DELETE FROM consent_records WHERE participant_id IN ${peopleOf}`,
  );
  await run(
    'attendance_intervals',
    sql`DELETE FROM attendance_intervals WHERE participant_id IN ${peopleOf}`,
  );
  await run(
    'participants',
    sql`DELETE FROM participants WHERE meeting_id = ${meetingId}`,
  );
  await run(
    'meeting_recording_windows',
    sql`DELETE FROM meeting_recording_windows WHERE meeting_id = ${meetingId}`,
  );
  await run('meetings', sql`DELETE FROM meetings WHERE id = ${meetingId}`);

  const [log] = await tx
    .insert(deletionLog)
    .values({
      kind: 'meeting',
      targetId: meetingId,
      projectId,
      actorId,
      rowCounts,
    })
    .returning({ id: deletionLog.id });
  if (!log) throw new Error('Deletion log insert returned no row.');

  const owners = new Map(people.map((row) => [row.id, row.userId]));
  const gone = (id: string, kind: Kind, ownerUserId: string | null = null) => ({
    id,
    kind,
    deletionId: log.id,
    meetingId,
    projectId,
    ownerUserId,
  });
  const tombstones = [
    gone(meetingId, 'meeting'),
    ...people.map((row) => gone(row.id, 'participant', row.userId)),
    ...sessions.map((row) =>
      gone(row.id, 'recording_session', owners.get(row.participantId) ?? null),
    ),
    ...jobIds.map((id) => gone(id, 'processing_job')),
    ...itemIds.map((id) => gone(id, 'extracted_item')),
  ];
  // Inserted in slices so a long meeting stays well under the bind limit.
  for (let start = 0; start < tombstones.length; start += 500)
    await tx
      .insert(deletedResources)
      .values(tombstones.slice(start, start + 500));

  return { tasksChanged: tasksDetached.length > 0, rowCounts };
}

/**
 * Deletes a scheduled or ended meeting (FR-048). Only the project Leader may,
 * and never while the meeting is live: a live meeting has open recordings.
 */
export function deleteMeeting(
  database: ApiDatabase,
  meetingId: string,
  projectId: string,
  actorId: string,
): Promise<Outcome<MeetingPurge>> {
  return database.transaction(async (tx) => {
    // The project lock first, as creation and transfer take it, then the
    // meeting row: a start racing the delete is ordered before or after it.
    const denied = await lockProjectForCapability(
      tx,
      projectId,
      actorId,
      'meetings.delete',
    );
    if (denied) return denied;
    const [meeting] = await tx
      .select({ status: meetings.status })
      .from(meetings)
      .where(meetingScope(meetingId, projectId))
      .for('update');
    if (!meeting)
      return failure(404, 'meeting_not_found', 'Meeting not found.');
    if (meeting.status === 'in_progress')
      return failure(
        409,
        'meeting_live',
        'End the meeting before you delete it.',
      );
    const purge = await purgeMeeting(tx, meetingId, projectId, actorId);
    return { kind: 'success', status: 200, body: purge };
  });
}

/**
 * Whether the caller may learn that a resource was deleted: a current member
 * of its project, a member of it when the Leader deleted the whole project
 * (FEAT-11), or the account a participant or recording belonged to. Anyone
 * else gets the same 404 as for an ID that never existed.
 */
export async function findDeletedFor(
  database: ApiDatabase,
  id: string,
  userId: string,
): Promise<{ meetingId: string } | undefined> {
  const [row] = await database
    .select({
      meetingId: deletedResources.meetingId,
      ownerUserId: deletedResources.ownerUserId,
      member: projectMembers.userId,
      formerMember: deletedProjectMembers.userId,
    })
    .from(deletedResources)
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, deletedResources.projectId),
        eq(projectMembers.userId, userId),
        isNull(projectMembers.removedAt),
      ),
    )
    .leftJoin(
      deletedProjectMembers,
      and(
        eq(deletedProjectMembers.projectId, deletedResources.projectId),
        eq(deletedProjectMembers.userId, userId),
      ),
    )
    .where(eq(deletedResources.id, id.toLowerCase()));
  if (
    !row ||
    (row.member === null &&
      row.formerMember === null &&
      row.ownerUserId !== userId)
  )
    return undefined;
  return { meetingId: row.meetingId };
}

/**
 * Answers a resource that was not found: 410 `meeting_deleted` when a Leader
 * deleted its meeting and the caller may know it, otherwise the usual 404.
 */
export async function sendMissing(
  database: ApiDatabase,
  reply: FastifyReply,
  id: string,
  userId: string | undefined,
  missing: { code: string; message: string },
) {
  if (userId) {
    const deleted = await findDeletedFor(database, id, userId).catch(
      () => undefined,
    );
    if (deleted) {
      return reply.code(410).send({
        error: 'Gone',
        message: meetingDeleted.message,
        code: meetingDeleted.code,
        meetingId: deleted.meetingId,
      });
    }
  }
  return sendError(reply, 404, missing.code, missing.message);
}
