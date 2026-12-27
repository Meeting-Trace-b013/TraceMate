import type {
  ExtractedItem,
  Review,
  ReviewPage,
  ReviewResult,
  ReviewWrite,
  Task,
  TaskPriority,
} from '@tracemate/contracts';
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  extractedItems,
  itemEvidence,
  jobInputSessions,
  meetings,
  participants,
  processingJobs,
  projectMembers,
  recordingSessions,
  reviews,
  taskAssignmentNotifications,
  tasks,
  taskSourceItems,
  transcriptSegments,
} from '../../db/schema.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Transaction,
} from '../idempotency.js';
import { utcTimestamp } from '../meetings/inputs.js';
import { isUuid, type ProjectAccess } from '../projects/authorization.js';
import { hasCapability, isProjectRole } from '../projects/capabilities.js';
import { encodeCursor, pageSize } from '../projects/inputs.js';
import { taskPriorities } from '../tasks/inputs.js';
import {
  creationRecord,
  recordTaskChange,
  titlesAfter,
  toTask,
} from '../tasks/store.js';
import { nonemptyText } from './inputs.js';

export const itemMissing = {
  code: 'extracted_item_not_found',
  message: 'Extracted item not found.',
};

export async function findItemScope(
  db: Pick<ApiDatabase, 'select'>,
  itemId: string,
) {
  const [scope] = await db
    .select({
      projectId: meetings.projectId,
      meetingId: meetings.id,
      rerunMode: processingJobs.rerunMode,
    })
    .from(extractedItems)
    .innerJoin(processingJobs, eq(processingJobs.id, extractedItems.jobId))
    .innerJoin(meetings, eq(meetings.id, processingJobs.meetingId))
    .where(
      and(
        eq(extractedItems.id, itemId),
        // A worker's items stay hidden until the extracting stage seals them
        // (ADR 035, E3). Rows with no token are fixtures and stay visible.
        or(
          isNull(extractedItems.publishedEpoch),
          isNotNull(processingJobs.itemsSealedAt),
        ),
      ),
    );
  return scope;
}

/**
 * Whether an earlier, separate extraction of the meeting already had an item
 * approved, so this item may repeat it (ADR 006). Items a rerun carried count
 * as part of the extraction that first wrote them: one worker listed them
 * together, so they do not repeat each other.
 */
async function repeatsApprovedWork(
  tx: Transaction,
  meetingId: string,
  itemId: string,
): Promise<boolean> {
  const result = await tx.execute<{ repeats: boolean }>(sql`
    WITH RECURSIVE lineage (item_id, job_id, source_item_id) AS (
      SELECT i.id, i.job_id, i.source_item_id
      FROM extracted_items i JOIN processing_jobs p ON p.id = i.job_id
      WHERE p.meeting_id = ${meetingId}
        AND (i.id = ${itemId} OR i.review_status = 'approved')
      UNION ALL
      SELECT l.item_id, s.job_id, s.source_item_id
      FROM lineage l JOIN extracted_items s ON s.id = l.source_item_id
    )
    SELECT EXISTS (
      SELECT 1 FROM lineage mine JOIN lineage other
        ON other.item_id <> mine.item_id AND other.job_id <> mine.job_id
      WHERE mine.item_id = ${itemId}
        AND mine.source_item_id IS NULL AND other.source_item_id IS NULL
    ) AS repeats
  `);
  return result.rows[0]?.repeats ?? true;
}

function reviewView(
  row: Omit<typeof reviews.$inferSelect, 'snapshot'>,
): Review {
  return {
    id: row.id,
    extractedItemId: row.itemId,
    reviewerId: row.reviewerId,
    action: row.action,
    resultingRevision: row.resultingRevision,
    recordedAt: row.recordedAt.toISOString(),
    reason: row.reason,
  };
}

export async function listReviews(
  db: ApiDatabase,
  itemId: string,
  after: string | null,
): Promise<ReviewPage | undefined> {
  let position = 0;
  if (after) {
    const [anchor] = await db
      .select({ revision: reviews.resultingRevision })
      .from(reviews)
      .where(and(eq(reviews.itemId, itemId), eq(reviews.id, after)));
    if (!anchor) return;
    position = anchor.revision;
  }
  const rows = await db
    .select({
      id: reviews.id,
      itemId: reviews.itemId,
      reviewerId: reviews.reviewerId,
      action: reviews.action,
      resultingRevision: reviews.resultingRevision,
      recordedAt: reviews.recordedAt,
      reason: reviews.reason,
    })
    .from(reviews)
    .where(
      and(eq(reviews.itemId, itemId), gt(reviews.resultingRevision, position)),
    )
    .orderBy(asc(reviews.resultingRevision))
    .limit(pageSize + 1);
  const items = rows.slice(0, pageSize).map(reviewView);
  return {
    items,
    nextCursor:
      rows.length > pageSize ? encodeCursor(items[pageSize - 1]!.id) : null,
  };
}

async function checkTaskDetails(
  tx: Transaction,
  projectId: string,
  details: ExtractedItem['details'],
) {
  const { description, assigneeId, dueAt, priority } = details;
  if (
    (description != null && !nonemptyText(description)) ||
    (priority != null && !taskPriorities.includes(priority as TaskPriority))
  )
    return failure(
      422,
      'invalid_task_details',
      'Task description or priority is invalid. Priority is low, medium or high.',
    );

  const due = dueAt == null ? null : utcTimestamp(dueAt);
  if (due === undefined)
    return failure(
      422,
      'invalid_task_deadline',
      'The task deadline must be a UTC timestamp.',
    );

  let owner: string | null = null;
  if (assigneeId != null) {
    if (!isUuid(assigneeId))
      return failure(
        422,
        'invalid_task_assignee',
        'The task assignee must be a project member.',
      );
    owner = assigneeId.toLowerCase();
    const [member] = await tx
      .select({ id: projectMembers.userId })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, owner),
          isNull(projectMembers.removedAt),
        ),
      )
      .for('key share');
    if (!member)
      return failure(
        422,
        'invalid_task_assignee',
        'The task assignee must be a project member.',
      );
  }

  return {
    description: description ?? null,
    priority: (priority as TaskPriority | null | undefined) ?? null,
    assigneeId: owner,
    dueAt: due === null ? null : new Date(due),
  };
}

async function checkEvidence(tx: Transaction, jobId: string, ids: string[]) {
  if (!ids.length) return false;

  const sources = await tx
    .select({
      id: transcriptSegments.id,
      participantId: jobInputSessions.participantId,
      sessionId: transcriptSegments.sessionId,
    })
    .from(transcriptSegments)
    .innerJoin(
      jobInputSessions,
      and(
        eq(jobInputSessions.jobId, transcriptSegments.jobId),
        eq(jobInputSessions.sessionId, transcriptSegments.sessionId),
      ),
    )
    .where(
      and(
        eq(transcriptSegments.jobId, jobId),
        inArray(transcriptSegments.id, ids),
        // A suppressed duplicate is never evidence (ADR 033 R11). Its canonical
        // line is the one to cite.
        isNull(transcriptSegments.duplicateOfLine),
      ),
    );
  if (sources.length !== ids.length) return false;

  // A withdrawal made in the meeting locks the participant before it
  // quarantines sessions. Hold the participant lock through commit, then read
  // the session state. A withdrawal made in Settings quarantines nothing, and
  // evidence from audio recorded before it stays citable (ADR 037, C4).
  const participantIds = [
    ...new Set(sources.map((source) => source.participantId)),
  ];
  const people = await tx
    .select({ id: participants.id })
    .from(participants)
    .where(inArray(participants.id, participantIds))
    .orderBy(participants.id)
    .for('share');
  if (people.length !== participantIds.length) return false;
  const sessions = await tx
    .select({ status: recordingSessions.status })
    .from(recordingSessions)
    .where(
      inArray(
        recordingSessions.id,
        sources.map((source) => source.sessionId),
      ),
    );
  return sessions.every((session) => session.status !== 'quarantined');
}

export function writeReview(
  db: ApiDatabase,
  access: ProjectAccess,
  itemId: string,
  key: string,
  input: ReviewWrite,
) {
  return runIdempotent<ReviewResult>(
    db,
    {
      actorId: access.userId,
      operation: 'reviewExtractedItem',
      resource: itemId,
      key,
      digest: digestRequest(input),
    },
    async (tx) => {
      const scope = await findItemScope(tx, itemId);
      if (!scope || scope.projectId !== access.projectId)
        return failure(404, itemMissing.code, itemMissing.message);
      const [current] = await tx
        .select()
        .from(extractedItems)
        .where(eq(extractedItems.id, itemId))
        .for('update');
      if (!current) return failure(404, itemMissing.code, itemMissing.message);
      if (current.revision !== input.expectedRevision)
        return failure(
          409,
          'revision_conflict',
          'The extracted item revision changed.',
        );
      if (current.reviewStatus !== 'pending')
        return failure(
          409,
          'review_already_decided',
          'The extracted item has already been decided.',
        );
      if (current.revision === Number.MAX_SAFE_INTEGER)
        return failure(
          409,
          'revision_limit',
          'The extracted item cannot take another revision.',
        );
      // Read after the item lock, which a rerun also takes, so a suggestion
      // cannot be decided here and in the job that replaced this one.
      const [owner] = await tx
        .select({ supersededAt: processingJobs.supersededAt })
        .from(processingJobs)
        .where(eq(processingJobs.id, current.jobId));
      if (owner?.supersededAt)
        return failure(
          409,
          'job_superseded',
          'The meeting was processed again. Review the suggestions of the latest job.',
        );
      if (
        input.action === 'approve' &&
        scope.rerunMode !== null &&
        (scope.rerunMode !== 'resume_from_checkpoint' ||
          (await repeatsApprovedWork(tx, scope.meetingId, itemId)))
      )
        return failure(
          409,
          'rerun_publication_pending',
          'Rerun items require publication reconciliation.',
        );

      const existing = await tx
        .select({ id: itemEvidence.segmentId })
        .from(itemEvidence)
        .where(eq(itemEvidence.itemId, itemId))
        .orderBy(itemEvidence.segmentId);
      const replacement =
        input.action === 'edit' ? input.evidenceSegmentIds : undefined;
      const evidenceSegmentIds =
        replacement?.slice().sort() ?? existing.map((entry) => entry.id);
      const approves = input.action === 'approve';
      if (approves && !evidenceSegmentIds.length)
        return failure(
          422,
          'missing_evidence',
          'Approval requires at least one evidence segment.',
        );
      if (
        input.action !== 'reject' &&
        evidenceSegmentIds.length > 0 &&
        !(await checkEvidence(tx, current.jobId, evidenceSegmentIds))
      )
        return failure(
          422,
          'invalid_evidence',
          'Evidence must be authorized transcript segments from this job.',
        );

      const title = input.action === 'edit' ? input.title : current.title;
      const titles = titlesAfter(current, title);
      const approvedDueAt =
        input.action === 'approve' ? input.dueAt : undefined;
      if (approvedDueAt !== undefined && current.typeKey !== 'task')
        return failure(
          422,
          'invalid_task_deadline',
          'Only a task can be approved with a deadline.',
        );
      const details =
        input.action === 'edit'
          ? input.details
          : approvedDueAt === undefined
            ? current.details
            : { ...current.details, dueAt: approvedDueAt };
      const taskDetails =
        input.action !== 'reject' && current.typeKey === 'task'
          ? await checkTaskDetails(tx, access.projectId, details)
          : null;
      if (taskDetails && 'kind' in taskDetails) return taskDetails;

      // A suggested duplicate is the reviewer's choice (ADR 035, E6).
      const choice = input.action === 'approve' ? input.duplicate : undefined;
      if (approves && current.duplicateOfTaskId && !choice)
        return failure(
          422,
          'duplicate_choice_required',
          'This item may repeat an existing task. Approve it with duplicate "link" or "separate".',
        );
      if (choice === 'link' && !current.duplicateOfTaskId)
        return failure(
          422,
          'no_duplicate_suggestion',
          'This item has no suggested duplicate to link.',
        );
      let linkedTask: typeof tasks.$inferSelect | undefined;
      if (approves && choice === 'link' && current.duplicateOfTaskId) {
        [linkedTask] = await tx
          .select()
          .from(tasks)
          .where(
            and(
              eq(tasks.id, current.duplicateOfTaskId),
              eq(tasks.projectId, access.projectId),
            ),
          )
          .for('update');
        if (
          !linkedTask ||
          linkedTask.status === 'done' ||
          linkedTask.status === 'cancelled'
        )
          return failure(
            409,
            'duplicate_task_closed',
            'The suggested task is closed. Approve the item as a separate task.',
          );
      }
      // A suggested status change is the reviewer's choice too (FR-029).
      const statusChoice =
        input.action === 'approve' ? input.taskStatus : undefined;
      if (approves && current.progressOfTaskId && !statusChoice)
        return failure(
          422,
          'task_status_choice_required',
          'This progress item suggests a task status. Approve it with taskStatus "apply" or "keep".',
        );
      if (statusChoice && !current.progressOfTaskId)
        return failure(
          422,
          'no_task_status_suggestion',
          'This item suggests no task status.',
        );
      let progressTask: typeof tasks.$inferSelect | undefined;
      if (
        approves &&
        statusChoice === 'apply' &&
        current.progressOfTaskId &&
        current.suggestedTaskStatus
      ) {
        [progressTask] = await tx
          .select()
          .from(tasks)
          .where(
            and(
              eq(tasks.id, current.progressOfTaskId),
              eq(tasks.projectId, access.projectId),
            ),
          )
          .for('update');
        if (
          !progressTask ||
          progressTask.status === 'done' ||
          progressTask.status === 'cancelled'
        )
          return failure(
            409,
            'progress_task_closed',
            'The suggested task is closed. Approve the item with taskStatus "keep".',
          );
      }
      const warnings: ExtractedItem['warnings'] =
        input.action === 'reject' ? current.warnings : [];
      if (input.action !== 'reject') {
        if (!evidenceSegmentIds.length) warnings.push('missing_evidence');
        if (taskDetails && !taskDetails.assigneeId)
          warnings.push('unclear_owner');
      }

      if (replacement) {
        await tx.delete(itemEvidence).where(eq(itemEvidence.itemId, itemId));
        if (evidenceSegmentIds.length) {
          await tx.insert(itemEvidence).values(
            evidenceSegmentIds.map((segmentId) => ({
              itemId,
              segmentId,
              jobId: current.jobId,
            })),
          );
        }
      }
      const reviewStatus =
        input.action === 'edit'
          ? 'pending'
          : approves
            ? 'approved'
            : 'rejected';
      const revision = current.revision + 1;
      await tx
        .update(extractedItems)
        .set({ ...titles, details, warnings, reviewStatus, revision })
        .where(eq(extractedItems.id, itemId));
      // Approval and the warning computation above enforce the evidence variants.
      const item = {
        id: itemId,
        meetingId: scope.meetingId,
        processingJobId: current.jobId,
        typeKey: current.typeKey,
        ...titles,
        details,
        evidenceSegmentIds,
        reviewStatus,
        revision,
        original: current.original,
        warnings,
        duplicateOfTaskId: current.duplicateOfTaskId,
        progressOfTaskId: current.progressOfTaskId,
        suggestedTaskStatus: current.suggestedTaskStatus,
      } as ExtractedItem;

      const [review] = await tx
        .insert(reviews)
        .values({
          itemId,
          reviewerId: access.userId,
          action: input.action,
          resultingRevision: revision,
          reason: input.reason ?? null,
          snapshot: item,
        })
        .returning();
      if (!review) throw new Error('Review insert returned no row.');

      let task: Task | null = null;
      if (approves && progressTask && current.suggestedTaskStatus) {
        // FR-029: the reviewer applied the reported status. A task that
        // already has it stays as it is.
        const from = progressTask.status;
        const to = current.suggestedTaskStatus;
        let moved = progressTask;
        if (from !== to) {
          const [updated] = await tx
            .update(tasks)
            .set({ status: to, revision: progressTask.revision + 1 })
            .where(eq(tasks.id, progressTask.id))
            .returning();
          if (!updated) throw new Error('Task update returned no row.');
          moved = updated;
          await recordTaskChange(tx, {
            taskId: moved.id,
            actorId: access.userId,
            changes: { status: { from, to } },
            note: input.reason ?? null,
          });
        }
        const sources = await tx
          .select({ id: itemEvidence.segmentId })
          .from(taskSourceItems)
          .innerJoin(
            itemEvidence,
            eq(itemEvidence.itemId, taskSourceItems.itemId),
          )
          .where(eq(taskSourceItems.taskId, moved.id))
          .orderBy(itemEvidence.segmentId);
        task = {
          ...toTask(moved, [...new Set(sources.map((row) => row.id))]),
          overdue:
            moved.status !== 'done' &&
            moved.dueAt !== null &&
            moved.dueAt < review.recordedAt,
        };
      } else if (approves && linkedTask) {
        // E7: the item joins the existing task. No new task and no second
        // assignment notice; each item keeps its own same-job evidence.
        await tx
          .insert(taskSourceItems)
          .values({ taskId: linkedTask.id, itemId });
        const sources = await tx
          .select({ id: itemEvidence.segmentId })
          .from(taskSourceItems)
          .innerJoin(
            itemEvidence,
            eq(itemEvidence.itemId, taskSourceItems.itemId),
          )
          .where(eq(taskSourceItems.taskId, linkedTask.id))
          .orderBy(itemEvidence.segmentId);
        task = {
          ...toTask(linkedTask, [...new Set(sources.map((row) => row.id))]),
          overdue:
            linkedTask.dueAt !== null && linkedTask.dueAt < review.recordedAt,
        };
      } else if (approves && taskDetails) {
        const [published] = await tx
          .insert(tasks)
          .values({
            ...taskDetails,
            ...titles,
            projectId: access.projectId,
            sourceItemId: itemId,
            sourceMeetingId: scope.meetingId,
            createdBy: access.userId,
          })
          .returning();
        if (!published) throw new Error('Task insert returned no row.');
        // The approval is the task's first history entry (FR-030).
        await recordTaskChange(tx, {
          taskId: published.id,
          actorId: access.userId,
          changes: creationRecord(published),
          note: input.reason ?? null,
        });
        await tx
          .insert(taskSourceItems)
          .values({ taskId: published.id, itemId });
        if (published.assigneeId) {
          await tx.insert(taskAssignmentNotifications).values({
            taskId: published.id,
            recipientId: published.assigneeId,
          });
        }
        task = {
          ...toTask(published, evidenceSegmentIds),
          overdue:
            published.dueAt !== null && published.dueAt < review.recordedAt,
        };
      }
      return {
        kind: 'success',
        status: 201,
        body: { item, review: reviewView(review), task },
      };
    },
    async (tx) => {
      const [member] = await tx
        .select({
          role: projectMembers.roleKey,
          canReview: projectMembers.canReview,
        })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, access.projectId),
            eq(projectMembers.userId, access.userId),
            isNull(projectMembers.removedAt),
          ),
        )
        .for('share');
      if (!isProjectRole(member?.role))
        return failure(404, itemMissing.code, itemMissing.message);
      if (!hasCapability(member.role, 'reviews.write', member.canReview))
        return failure(
          403,
          'forbidden',
          'Your project role does not allow this action.',
        );
    },
  );
}
