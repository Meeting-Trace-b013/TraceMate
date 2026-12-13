import type { ProcessingJob, ProcessingRerunMode } from '@tracemate/contracts';
import { and, eq, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  jobInputs,
  jobInputSessions,
  meetings,
  processingJobs,
  projectMembers,
} from '../../db/schema.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Failure,
} from '../idempotency.js';
import type { ProjectAccess } from '../projects/authorization.js';
import { hasCapability, isProjectRole } from '../projects/capabilities.js';
import { carriedStages, progressOfCompleted, type JobStatus } from './state.js';
import { toJob } from './store.js';
import { completedOf } from './worker-store.js';
import { findWithdrawalsSinceFreeze } from './withdrawals.js';

export const rerunModes = [
  'resume_from_checkpoint',
  'from_start',
  'analysis_only',
] as const satisfies readonly ProcessingRerunMode[];

export function isRerunMode(value: unknown): value is ProcessingRerunMode {
  return (
    typeof value === 'string' &&
    (rerunModes as readonly string[]).includes(value)
  );
}

const jobMissing = failure(
  404,
  'processing_job_not_found',
  'Processing job not found.',
);

/**
 * Starts a rerun as a NEW job over the same frozen inputs (ADR 030). The old
 * job keeps its outcome and gets `superseded_at`. The meeting row is locked
 * first, the order Finalize uses, so a withdrawal cannot slip between the
 * withdrawal check below and the new job's creation.
 */
export function requestRerun(
  database: ApiDatabase,
  jobId: string,
  access: ProjectAccess,
  mode: ProcessingRerunMode,
  key: string,
  now: Date,
) {
  return runIdempotent<ProcessingJob>(
    database,
    {
      actorId: access.userId,
      operation: 'rerunProcessing',
      resource: jobId,
      key,
      digest: digestRequest({ mode }),
    },
    async (tx) => {
      const [previous] = await tx
        .select()
        .from(processingJobs)
        .where(eq(processingJobs.id, jobId))
        .for('update');
      if (!previous) return jobMissing;
      // Only the newest job of a meeting can be rerun.
      if (previous.supersededAt)
        return failure(
          409,
          'job_superseded',
          'A later job already replaced this one. Rerun the latest job.',
        );
      const status: JobStatus = previous.status;
      if (status !== 'succeeded' && status !== 'failed')
        return failure(
          409,
          status === 'cancelled' ? 'rerun_not_available' : 'processing_active',
          status === 'cancelled'
            ? 'A cancelled job cannot be rerun.'
            : 'The job is still running. Wait for it to finish.',
        );
      if (mode === 'resume_from_checkpoint' && status !== 'failed')
        return failure(
          409,
          'rerun_requires_failed_job',
          'Only a failed job can resume from a checkpoint.',
        );

      const completed = completedOf(previous);
      const carried = carriedStages(mode, previous.errorStage, completed);
      if (!carried)
        return failure(
          409,
          'rerun_requires_transcript',
          'Analysis only needs a job whose transcript is complete.',
        );
      if (
        mode === 'from_start' &&
        (await findWithdrawalsSinceFreeze(tx, previous.id)).length > 0
      )
        // Starting over would drop text that was derived before the withdrawal,
        // and the withdrawn audio can never be read again. The response does not
        // say who withdrew.
        return failure(
          409,
          'rerun_blocked_by_withdrawal',
          'A participant withdrew consent after the recordings were frozen. Resume from a checkpoint or rerun the analysis instead.',
        );

      const checkpoints = Object.fromEntries(
        Object.entries(previous.stageCheckpoints ?? {}).filter(
          ([stage, record]) =>
            (carried as string[]).includes(stage) &&
            (record as { completed?: boolean }).completed === true,
        ),
      );
      const [job] = await tx
        .insert(processingJobs)
        .values({
          meetingId: previous.meetingId,
          requestedBy: access.userId,
          inputCoverage: previous.inputCoverage,
          omissions: previous.omissions,
          stageCheckpoints: checkpoints,
          progressPercent: progressOfCompleted(carried),
          previousJobId: previous.id,
          rerunMode: mode,
        })
        .returning();
      if (!job) throw new Error('Job insert returned no row.');
      // The inputs are copied, not shared: a job's frozen snapshot is its own.
      await tx.insert(jobInputSessions).select(
        tx
          .select({
            jobId: sql<string>`${job.id}::uuid`.as('job_id'),
            sessionId: jobInputSessions.sessionId,
            participantId: jobInputSessions.participantId,
            startedAt: jobInputSessions.startedAt,
            clockUncertaintyMs: jobInputSessions.clockUncertaintyMs,
            expectedChunkCount: jobInputSessions.expectedChunkCount,
            captureGaps: jobInputSessions.captureGaps,
            clockSamples: jobInputSessions.clockSamples,
          })
          .from(jobInputSessions)
          .where(eq(jobInputSessions.jobId, previous.id)),
      );
      await tx.insert(jobInputs).select(
        tx
          .select({
            jobId: sql<string>`${job.id}::uuid`.as('job_id'),
            sessionId: jobInputs.sessionId,
            sequence: jobInputs.sequence,
            startOffsetMs: jobInputs.startOffsetMs,
            durationMs: jobInputs.durationMs,
            byteLength: jobInputs.byteLength,
            sha256: jobInputs.sha256,
          })
          .from(jobInputs)
          .where(eq(jobInputs.jobId, previous.id)),
      );
      await tx
        .update(processingJobs)
        .set({ supersededAt: now, updatedAt: now })
        .where(eq(processingJobs.id, previous.id));
      return { kind: 'success', status: 202, body: toJob(job) };
    },
    async (tx): Promise<Failure | undefined> => {
      await tx.execute(sql`SET LOCAL lock_timeout = '3s'`);
      await tx.execute(sql`SET LOCAL synchronous_commit = on`);
      const [owner] = await tx
        .select({ meetingId: processingJobs.meetingId })
        .from(processingJobs)
        .where(eq(processingJobs.id, jobId));
      if (!owner) return jobMissing;
      const [meeting] = await tx
        .select({ id: meetings.id })
        .from(meetings)
        .where(
          and(
            eq(meetings.id, owner.meetingId),
            eq(meetings.projectId, access.projectId),
          ),
        )
        .for('update');
      const [member] = await tx
        .select({ role: projectMembers.roleKey })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, access.projectId),
            eq(projectMembers.userId, access.userId),
          ),
        )
        .for('share');
      if (!meeting || !member) return jobMissing;
      if (
        !isProjectRole(member.role) ||
        !hasCapability(member.role, 'processing.rerun')
      )
        return failure(
          403,
          'forbidden',
          'Your project role does not allow this action.',
        );
    },
  );
}
