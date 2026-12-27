import type {
  ApprovedItem,
  ApprovedProjectItemPage,
  ExtractedItem,
  ExtractionTypeKey,
  ItemTitles,
  JsonValue,
  RejectedProjectItem,
  RejectedProjectItemPage,
  ReviewEvidenceLine,
  ReviewQueuePage,
  ReviewStatus,
  Task,
  TaskChange,
  TaskChangePage,
  TaskChangeSet,
  TaskCreate,
  TaskPage,
  TaskUpdate,
} from '@tracemate/contracts';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  extractedItems,
  itemEvidence,
  jobInputSessions,
  meetings,
  processingJobs,
  projectMembers,
  recordingSessions,
  reviews,
  taskAssignmentNotifications,
  taskChanges,
  tasks,
  taskSourceItems,
  transcriptSegments,
  users,
} from '../../db/schema.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Transaction,
} from '../idempotency.js';
import { hasCapability, isProjectRole } from '../projects/capabilities.js';
import { encodeCursor, pageSize } from '../projects/inputs.js';
import { lockProjectForCapability } from '../projects/store.js';

type Reader = Pick<ApiDatabase, 'select'>;
type TaskRow = typeof tasks.$inferSelect;

export const taskMissing = {
  code: 'task_not_found',
  message: 'Task not found.',
};

const forbidden = (message = 'Your project role does not allow this action.') =>
  failure(403, 'forbidden', message);

/** Past its deadline on the database clock, and still open (FR-030). */
const overdue = sql<boolean>`(${tasks.dueAt} IS NOT NULL AND ${tasks.dueAt} < clock_timestamp() AND ${tasks.status} NOT IN ('done', 'cancelled'))`;

/** Reads tasks with their evidence and the server's overdue flag. */
async function readTasks(
  db: Reader,
  where: SQL | undefined,
  order: SQL[] = [asc(tasks.createdAt), asc(tasks.id)],
  limit?: number,
): Promise<Task[]> {
  const query = db
    .select({ task: tasks, overdue })
    .from(tasks)
    .where(where)
    .orderBy(...order);
  const rows = limit === undefined ? await query : await query.limit(limit);
  if (!rows.length) return [];
  const ids = rows.map((row) => row.task.id);
  const evidence = await db
    .select({
      taskId: taskSourceItems.taskId,
      segmentId: itemEvidence.segmentId,
    })
    .from(taskSourceItems)
    .innerJoin(itemEvidence, eq(itemEvidence.itemId, taskSourceItems.itemId))
    .where(inArray(taskSourceItems.taskId, ids))
    .orderBy(itemEvidence.segmentId);
  const byTask = new Map<string, Set<string>>();
  for (const row of evidence) {
    const set = byTask.get(row.taskId) ?? new Set<string>();
    set.add(row.segmentId);
    byTask.set(row.taskId, set);
  }
  return rows.map(({ task, overdue: late }) => ({
    ...toTask(task, [...(byTask.get(task.id) ?? [])]),
    overdue: late,
  }));
}

/**
 * What a saved title leaves of the two languages (ADR 041). A person who saves
 * either title as it is changed nothing. New words replace both, because
 * nothing here can translate them, so every reader sees what was written.
 */
export function titlesAfter(
  current: { title: string; titles: ItemTitles | null },
  title: string,
): { title: string; titles: ItemTitles | null } {
  const { titles } = current;
  return title === current.title || title === titles?.ar || title === titles?.en
    ? { title: current.title, titles }
    : { title, titles: null };
}

export function toTask(row: TaskRow, evidenceSegmentIds: string[]): Task {
  return {
    id: row.id,
    projectId: row.projectId,
    sourceItemId: row.sourceItemId,
    sourceMeetingId: row.sourceMeetingId,
    sourceMeetingDeletedAt: row.sourceMeetingDeletedAt?.toISOString() ?? null,
    evidenceSegmentIds,
    title: row.title,
    titles: row.titles,
    description: row.description,
    assigneeId: row.assigneeId,
    dueAt: row.dueAt?.toISOString() ?? null,
    status: row.status,
    priority: row.priority,
    overdue: false,
    revision: row.revision,
  };
}

async function readTask(db: Reader, taskId: string): Promise<Task> {
  const [task] = await readTasks(db, eq(tasks.id, taskId));
  if (!task) throw new Error('Saved task was not found.');
  return task;
}

export async function findTaskScope(db: Reader, taskId: string) {
  const [scope] = await db
    .select({ projectId: tasks.projectId })
    .from(tasks)
    .where(eq(tasks.id, taskId));
  return scope;
}

/**
 * The project's tasks, oldest first (FR-016, FR-030). Cancelled tasks only on
 * request, and `mine` keeps the caller's own. The cursor is the last task ID.
 */
export async function listTasks(
  db: ApiDatabase,
  projectId: string,
  userId: string,
  filter: { mine: boolean; includeCancelled: boolean },
  after: string | null,
): Promise<TaskPage | undefined> {
  let position: SQL | undefined;
  if (after) {
    const [anchor] = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, after), eq(tasks.projectId, projectId)));
    if (!anchor) return;
    // Compared in PostgreSQL: a JavaScript Date drops the microseconds.
    position = sql`(${tasks.createdAt}, ${tasks.id}) > (SELECT anchor.created_at, anchor.id FROM tasks anchor WHERE anchor.id = ${anchor.id})`;
  }
  const rows = await readTasks(
    db,
    and(
      eq(tasks.projectId, projectId),
      filter.mine ? eq(tasks.assigneeId, userId) : undefined,
      filter.includeCancelled ? undefined : ne(tasks.status, 'cancelled'),
      position,
    ),
    undefined,
    pageSize + 1,
  );
  const items = rows.slice(0, pageSize);
  return {
    items,
    nextCursor:
      rows.length > pageSize ? encodeCursor(items[pageSize - 1]!.id) : null,
  };
}

/** An assignee must be an active member of the task's project. */
async function activeMember(
  tx: Transaction,
  projectId: string,
  userId: string,
) {
  const [member] = await tx
    .select({ id: projectMembers.userId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
        isNull(projectMembers.removedAt),
      ),
    )
    .for('key share');
  return !!member;
}

const invalidAssignee = () =>
  failure(
    422,
    'invalid_task_assignee',
    'The task owner must be a member of this project.',
  );

/** Appends one history entry in the caller's transaction (FR-030). */
export async function recordTaskChange(
  tx: Transaction,
  entry: {
    taskId: string;
    actorId: string;
    changes: TaskChangeSet;
    note?: string | null;
  },
) {
  await tx.insert(taskChanges).values({
    taskId: entry.taskId,
    actorId: entry.actorId,
    changes: entry.changes,
    note: entry.note ?? null,
  });
}

/** What a new task starts with, as its first history entry records it. */
export function creationRecord(row: TaskRow): TaskChangeSet {
  return {
    created: {
      from: null,
      to: {
        title: row.title,
        description: row.description,
        assigneeId: row.assigneeId,
        dueAt: row.dueAt?.toISOString() ?? null,
        priority: row.priority,
        status: row.status,
        sourceItemId: row.sourceItemId,
      },
    },
  };
}

/** A manual task, with no AI source (FR-016). Leader and Co-Leaders only. */
export function createTask(
  db: ApiDatabase,
  projectId: string,
  actorId: string,
  key: string,
  input: TaskCreate,
) {
  return runIdempotent<Task>(
    db,
    {
      actorId,
      operation: 'createTask',
      resource: projectId,
      key,
      digest: digestRequest(input),
    },
    async (tx) => {
      const assigneeId = input.assigneeId ?? null;
      if (assigneeId && !(await activeMember(tx, projectId, assigneeId)))
        return invalidAssignee();
      const [row] = await tx
        .insert(tasks)
        .values({
          projectId,
          title: input.title,
          description: input.description ?? null,
          assigneeId,
          dueAt: input.dueAt ? new Date(input.dueAt) : null,
          priority: input.priority ?? null,
          createdBy: actorId,
        })
        .returning();
      if (!row) throw new Error('Task insert returned no row.');
      await recordTaskChange(tx, {
        taskId: row.id,
        actorId,
        changes: creationRecord(row),
      });
      if (row.assigneeId)
        await tx
          .insert(taskAssignmentNotifications)
          .values({ taskId: row.id, recipientId: row.assigneeId });
      return { kind: 'success', status: 201, body: await readTask(tx, row.id) };
    },
    (tx) => lockProjectForCapability(tx, projectId, actorId, 'tasks.manage'),
  );
}

const editable = [
  'status',
  'title',
  'description',
  'assigneeId',
  'dueAt',
  'priority',
] as const;

function stored(row: TaskRow, field: (typeof editable)[number]): JsonValue {
  if (field === 'dueAt') return row.dueAt?.toISOString() ?? null;
  return row[field];
}

/**
 * Changes a task against its revision (FR-016, FR-030). The Leader and
 * Co-Leaders change anything. A Member changes only the status of a task
 * assigned to them, never to or from Cancelled. Every real change bumps the
 * revision and appends one history entry; an update that changes nothing
 * returns the task as it is.
 */
export function updateTask(
  db: ApiDatabase,
  projectId: string,
  actorId: string,
  taskId: string,
  key: string,
  input: TaskUpdate,
) {
  let manager = false;
  return runIdempotent<Task>(
    db,
    {
      actorId,
      operation: 'updateTask',
      resource: taskId,
      key,
      digest: digestRequest(input),
    },
    async (tx) => {
      const [current] = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.projectId, projectId)))
        .for('update');
      if (!current) return failure(404, taskMissing.code, taskMissing.message);

      if (!manager) {
        const fields = editable.filter((field) => field in input);
        if (fields.some((field) => field !== 'status'))
          return forbidden(
            'Only the Leader and Co-Leaders change a task’s details. You can change the status of your own task.',
          );
        if (current.assigneeId !== actorId)
          return forbidden('You can change the status of your own tasks only.');
        if (input.status === 'cancelled' || current.status === 'cancelled')
          return forbidden(
            'Only the Leader and Co-Leaders cancel a task or reopen a cancelled one.',
          );
      }
      if (current.revision !== input.expectedRevision)
        return failure(
          409,
          'revision_conflict',
          'The task changed. Read it again.',
        );

      const changes: TaskChangeSet = {};
      for (const field of editable) {
        if (!(field in input)) continue;
        const from = stored(current, field);
        const to =
          field === 'title' && input.title !== undefined
            ? titlesAfter(current, input.title).title
            : ((input[field] ?? null) as JsonValue);
        if (from !== to) changes[field] = { from, to };
      }
      if (!Object.keys(changes).length)
        return {
          kind: 'success',
          status: 200,
          body: await readTask(tx, taskId),
        };
      if (current.revision === Number.MAX_SAFE_INTEGER)
        return failure(
          409,
          'revision_limit',
          'The task cannot take another revision.',
        );
      if (
        changes.assigneeId &&
        input.assigneeId &&
        !(await activeMember(tx, projectId, input.assigneeId))
      )
        return invalidAssignee();

      await tx
        .update(tasks)
        .set({
          ...(changes.status && { status: input.status }),
          ...(changes.title && { title: input.title, titles: null }),
          ...(changes.description && {
            description: input.description ?? null,
          }),
          ...(changes.assigneeId && { assigneeId: input.assigneeId ?? null }),
          ...(changes.dueAt && {
            dueAt: input.dueAt ? new Date(input.dueAt) : null,
          }),
          ...(changes.priority && { priority: input.priority ?? null }),
          revision: current.revision + 1,
        })
        .where(eq(tasks.id, taskId));
      await recordTaskChange(tx, {
        taskId,
        actorId,
        changes,
        note: input.note ?? null,
      });
      return { kind: 'success', status: 200, body: await readTask(tx, taskId) };
    },
    async (tx) => {
      // Hold the caller's membership through commit, so a role change or a
      // removal is ordered before or after this write, never during it.
      const [member] = await tx
        .select({ role: projectMembers.roleKey })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, actorId),
            isNull(projectMembers.removedAt),
          ),
        )
        .for('share');
      if (!isProjectRole(member?.role))
        return failure(404, taskMissing.code, taskMissing.message);
      manager = hasCapability(member.role, 'tasks.manage');
    },
  );
}

/** A task's history, oldest first (FR-030). The cursor is the last entry ID. */
export async function listTaskHistory(
  db: ApiDatabase,
  taskId: string,
  after: string | null,
): Promise<TaskChangePage | undefined> {
  let position: SQL | undefined;
  if (after) {
    const [anchor] = await db
      .select({ id: taskChanges.id })
      .from(taskChanges)
      .where(and(eq(taskChanges.id, after), eq(taskChanges.taskId, taskId)));
    if (!anchor) return;
    // Compared in PostgreSQL: a JavaScript Date drops the microseconds.
    position = sql`(${taskChanges.recordedAt}, ${taskChanges.id}) > (SELECT anchor.recorded_at, anchor.id FROM task_changes anchor WHERE anchor.id = ${anchor.id})`;
  }
  const rows = await db
    .select({ change: taskChanges, actorName: users.displayName })
    .from(taskChanges)
    .innerJoin(users, eq(users.id, taskChanges.actorId))
    .where(and(eq(taskChanges.taskId, taskId), position))
    .orderBy(asc(taskChanges.recordedAt), asc(taskChanges.id))
    .limit(pageSize + 1);
  const items: TaskChange[] = rows.slice(0, pageSize).map((row) => ({
    id: row.change.id,
    taskId: row.change.taskId,
    actorId: row.change.actorId,
    actorName: row.actorName,
    recordedAt: row.change.recordedAt.toISOString(),
    note: row.change.note,
    changes: row.change.changes,
  }));
  return {
    items,
    nextCursor:
      rows.length > pageSize ? encodeCursor(items[pageSize - 1]!.id) : null,
  };
}

/** Where an item sits in the queue: newest job first, then the worker's order. */
const queuePlace = sql<number>`coalesce(${extractedItems.position}, 2147483647)`;

interface ItemFilter {
  status: ReviewStatus;
  /** Every type when absent. */
  types?: readonly ExtractionTypeKey[] | undefined;
}

interface ItemRow {
  item: typeof extractedItems.$inferSelect;
  meetingId: string;
  meetingTitle: string;
  evidenceSegmentIds: string[];
  evidence: ReviewEvidenceLine[];
  decision: RejectedProjectItem['decision'];
}

/**
 * One page of the project's items in one review state, newest processing job
 * first. Only items sealed by their job (ADR 035, E3). A pending item counts
 * only in a job no rerun replaced, because the rerun carried it over; a
 * decided one stays in its job (ADR 033). Evidence lines leave out suppressed
 * duplicates and quarantined recordings. The cursor is the last item ID.
 */
async function listItems(
  db: ApiDatabase,
  projectId: string,
  { status, types }: ItemFilter,
  after: string | null,
): Promise<{ items: ItemRow[]; nextCursor: string | null } | undefined> {
  const scope = and(
    eq(meetings.projectId, projectId),
    eq(extractedItems.reviewStatus, status),
    types ? inArray(extractedItems.typeKey, [...types]) : undefined,
    status === 'pending' ? isNull(processingJobs.supersededAt) : undefined,
    or(
      isNull(extractedItems.publishedEpoch),
      isNotNull(processingJobs.itemsSealedAt),
    ),
  );
  let position: SQL | undefined;
  if (after) {
    const [anchor] = await db
      .select({ jobId: processingJobs.id, place: queuePlace })
      .from(extractedItems)
      .innerJoin(processingJobs, eq(processingJobs.id, extractedItems.jobId))
      .innerJoin(meetings, eq(meetings.id, processingJobs.meetingId))
      .where(
        and(eq(extractedItems.id, after), eq(meetings.projectId, projectId)),
      );
    if (!anchor) return;
    // Compared in PostgreSQL: a JavaScript Date drops the microseconds.
    const createdAt = sql`(SELECT anchor.created_at FROM processing_jobs anchor WHERE anchor.id = ${anchor.jobId})`;
    position = or(
      sql`${processingJobs.createdAt} < ${createdAt}`,
      and(
        sql`${processingJobs.createdAt} = ${createdAt}`,
        sql`(${processingJobs.id}, ${queuePlace}, ${extractedItems.id}) > (${anchor.jobId}, ${anchor.place}, ${after})`,
      ),
    );
  }
  const rows = await db
    .select({
      item: extractedItems,
      meetingId: meetings.id,
      meetingTitle: meetings.title,
      reviewerName: users.displayName,
      decidedAt: reviews.recordedAt,
      reason: reviews.reason,
    })
    .from(extractedItems)
    .innerJoin(processingJobs, eq(processingJobs.id, extractedItems.jobId))
    .innerJoin(meetings, eq(meetings.id, processingJobs.meetingId))
    // A decision is the item's last revision, so at most one row matches.
    .leftJoin(
      reviews,
      and(
        eq(reviews.itemId, extractedItems.id),
        eq(reviews.resultingRevision, extractedItems.revision),
        ne(reviews.action, 'edit'),
      ),
    )
    .leftJoin(users, eq(users.id, reviews.reviewerId))
    .where(and(scope, position))
    .orderBy(
      desc(processingJobs.createdAt),
      asc(processingJobs.id),
      asc(queuePlace),
      asc(extractedItems.id),
    )
    .limit(pageSize + 1);
  const page = rows.slice(0, pageSize);
  const ids = page.map((row) => row.item.id);

  const cited = ids.length
    ? await db
        .select({
          itemId: itemEvidence.itemId,
          segmentId: itemEvidence.segmentId,
        })
        .from(itemEvidence)
        .where(inArray(itemEvidence.itemId, ids))
        .orderBy(itemEvidence.segmentId)
    : [];
  const lines = ids.length
    ? await db
        .select({
          itemId: itemEvidence.itemId,
          segmentId: transcriptSegments.id,
          speakerName: transcriptSegments.speakerName,
          startMs: transcriptSegments.startMs,
          text: transcriptSegments.text,
        })
        .from(itemEvidence)
        .innerJoin(
          transcriptSegments,
          and(
            eq(transcriptSegments.jobId, itemEvidence.jobId),
            eq(transcriptSegments.id, itemEvidence.segmentId),
          ),
        )
        .innerJoin(
          jobInputSessions,
          and(
            eq(jobInputSessions.jobId, transcriptSegments.jobId),
            eq(jobInputSessions.sessionId, transcriptSegments.sessionId),
          ),
        )
        .innerJoin(
          recordingSessions,
          eq(recordingSessions.id, transcriptSegments.sessionId),
        )
        .where(
          and(
            inArray(itemEvidence.itemId, ids),
            isNull(transcriptSegments.duplicateOfLine),
            ne(recordingSessions.status, 'quarantined'),
          ),
        )
        .orderBy(asc(transcriptSegments.lineNumber))
    : [];

  const citedBy = group(cited, (row) => row.segmentId);
  const linesBy = group(
    lines,
    ({ segmentId, speakerName, startMs, text }): ReviewEvidenceLine => ({
      segmentId,
      speakerName,
      startMs,
      text,
    }),
  );
  const items = page.map(
    ({ item, meetingId, meetingTitle, reviewerName, decidedAt, reason }) => ({
      item,
      meetingId,
      meetingTitle,
      evidenceSegmentIds: citedBy.get(item.id) ?? [],
      evidence: linesBy.get(item.id) ?? [],
      decision:
        decidedAt && reviewerName !== null
          ? { reviewerName, recordedAt: decidedAt.toISOString(), reason }
          : null,
    }),
  );
  return {
    items,
    nextCursor:
      rows.length > pageSize
        ? encodeCursor(items[pageSize - 1]!.item.id)
        : null,
  };
}

/** The item as a reviewer reads it, with its warnings and AI original. */
function reviewerItem({
  item,
  meetingId,
  evidenceSegmentIds,
}: ItemRow): ExtractedItem {
  // The database keeps warnings and evidence consistent (ADR 035).
  return {
    id: item.id,
    meetingId,
    processingJobId: item.jobId,
    typeKey: item.typeKey,
    title: item.title,
    titles: item.titles,
    details: item.details,
    revision: item.revision,
    duplicateOfTaskId: item.duplicateOfTaskId,
    progressOfTaskId: item.progressOfTaskId,
    suggestedTaskStatus: item.suggestedTaskStatus,
    original: item.original,
    reviewStatus: item.reviewStatus,
    evidenceSegmentIds,
    warnings: item.warnings,
  } as ExtractedItem;
}

/** The project's pending AI suggestions, for reviewers (FR-015). */
export async function listReviewQueue(
  db: ApiDatabase,
  projectId: string,
  after: string | null,
): Promise<ReviewQueuePage | undefined> {
  const page = await listItems(db, projectId, { status: 'pending' }, after);
  return (
    page && {
      items: page.items.map((row) => ({
        item: reviewerItem(row),
        meetingTitle: row.meetingTitle,
        evidence: row.evidence,
      })),
      nextCursor: page.nextCursor,
    }
  );
}

/** The project's rejected suggestions and why, for reviewers (FR-015). */
export async function listRejectedItems(
  db: ApiDatabase,
  projectId: string,
  after: string | null,
): Promise<RejectedProjectItemPage | undefined> {
  const page = await listItems(db, projectId, { status: 'rejected' }, after);
  return (
    page && {
      items: page.items.map((row) => ({
        item: reviewerItem(row),
        meetingTitle: row.meetingTitle,
        evidence: row.evidence,
        decision: row.decision,
      })),
      nextCursor: page.nextCursor,
    }
  );
}

/**
 * The project's approved items, for every member (FR-017). Warnings, the AI
 * original, task suggestions and review notes stay with the reviewers.
 */
export async function listApprovedItems(
  db: ApiDatabase,
  projectId: string,
  types: readonly ExtractionTypeKey[] | undefined,
  after: string | null,
): Promise<ApprovedProjectItemPage | undefined> {
  const page = await listItems(
    db,
    projectId,
    { status: 'approved', types },
    after,
  );
  return (
    page && {
      items: page.items.map(
        ({ item, meetingId, meetingTitle, decision, ...row }) => ({
          item: {
            id: item.id,
            meetingId,
            processingJobId: item.jobId,
            typeKey: item.typeKey,
            title: item.title,
            titles: item.titles,
            details: item.details,
            revision: item.revision,
            reviewStatus: 'approved',
            // Approval requires evidence (FR-014).
            evidenceSegmentIds:
              row.evidenceSegmentIds as ApprovedItem['evidenceSegmentIds'],
          },
          meetingTitle,
          evidence: row.evidence,
          decision: decision && {
            reviewerName: decision.reviewerName,
            recordedAt: decision.recordedAt,
          },
        }),
      ),
      nextCursor: page.nextCursor,
    }
  );
}

function group<T extends { itemId: string }, V>(
  rows: readonly T[],
  map: (row: T) => V,
): Map<string, V[]> {
  const grouped = new Map<string, V[]>();
  for (const row of rows) {
    const list = grouped.get(row.itemId) ?? [];
    list.push(map(row));
    grouped.set(row.itemId, list);
  }
  return grouped;
}
