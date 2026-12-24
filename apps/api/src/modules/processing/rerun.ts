import type { ProcessingJob, ProcessingRerunMode } from '@tracemate/contracts';
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  audioChunks,
  extractedItems,
  jobInputs,
  jobInputSessions,
  processingJobs,
} from '../../db/schema.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Failure,
} from '../idempotency.js';
import type { ProjectAccess } from '../projects/authorization.js';
import { lockMeetingHost } from '../meetings/authorization.js';
import {
  carriedStages,
  progressOfCompleted,
  storedStages,
  type JobStatus,
} from './state.js';
import { carryResults } from './rerun-carry.js';
import {
  isUsable,
  partialInputOf,
  readUsableSessions,
  type UsableSession,
} from './partial-inputs.js';
import { freezePartialSessions, toJob } from './store.js';
import { completedOf } from './worker-store.js';
import { findWithdrawalsSinceFreeze } from './withdrawals.js';

export const rerunModes = [
  'resume_from_checkpoint',
  'from_start',
  'analysis_only',
  'include_late_audio',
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
      const finishedStages = carriedStages(
        mode,
        previous.errorStage,
        completed,
      );
      const carried =
        finishedStages &&
        storedStages(finishedStages, {
          transcript: previous.transcriptSealedAt !== null,
          items: previous.itemsSealedAt !== null,
        });
      if (
        !carried ||
        (mode === 'analysis_only' && !carried.includes('synchronizing'))
      )
        return failure(
          409,
          'rerun_requires_transcript',
          'Analysis only needs a job whose transcript is complete.',
        );
      if (mode === 'include_late_audio' && previous.partialInputs.length === 0)
        return failure(
          409,
          'rerun_requires_partial_inputs',
          'Only a job that processed recordings with missing audio can take audio that arrived later.',
        );
      if (
        (mode === 'from_start' || mode === 'include_late_audio') &&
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

      // No suggestion is being decided while its job is replaced. A review
      // holds its item and may then wait for the meeting row held here, so this
      // never waits: a busy item answers 503 and the client tries again.
      await tx
        .select({ id: extractedItems.id })
        .from(extractedItems)
        .where(
          and(
            eq(extractedItems.jobId, previous.id),
            eq(extractedItems.reviewStatus, 'pending'),
          ),
        )
        .for('update', { noWait: true });

      // FIX-04: the partial sessions are frozen again from the receipts they
      // have now. Everything else is copied. The meeting row lock excludes
      // uploads, so the chunks read here are the chunks frozen below.
      let refrozen: { session: UsableSession; complete: boolean }[] = [];
      if (mode === 'include_late_audio') {
        const frozen = new Map(
          previous.partialInputs.map((input) => [input.sessionId, input]),
        );
        const usable = await readUsableSessions(tx, previous.meetingId, [
          ...new Set(previous.partialInputs.map((p) => p.participantId)),
        ]);
        refrozen = [...usable.values()]
          .flat()
          .filter((session) => frozen.has(session.sessionId))
          .map((session) => ({
            session,
            complete: partialInputOf(session) === undefined,
          }));
        // A session that is gone or quarantined has a withdrawal made in the
        // meeting behind it, which the check above already refused.
        if (
          refrozen.length !== frozen.size ||
          !refrozen.every(({ session }) => isUsable(session))
        )
          return failure(
            409,
            'rerun_blocked_by_withdrawal',
            'A participant withdrew consent after the recordings were frozen. Resume from a checkpoint or rerun the analysis instead.',
          );
        if (
          refrozen.every(
            ({ session }) =>
              session.chunks.length ===
              frozen.get(session.sessionId)!.includedChunkCount,
          )
        )
          return failure(
            409,
            'no_late_audio',
            'No recording arrived after this job was frozen. There is nothing new to process.',
          );
      }
      const stillPartial = refrozen.flatMap(({ session }) => {
        const input = partialInputOf(session);
        return input ? [{ session, input }] : [];
      });
      const partialInputs =
        mode === 'include_late_audio'
          ? stillPartial.map(({ input }) => input)
          : previous.partialInputs;
      const replaced = refrozen.map(({ session }) => session.sessionId);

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
          inputCoverage:
            previous.omissions.length || partialInputs.length
              ? 'partial'
              : 'complete',
          omissions: previous.omissions,
          partialInputs,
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
            missingSequenceRanges: jobInputSessions.missingSequenceRanges,
            missingIntervals: jobInputSessions.missingIntervals,
          })
          .from(jobInputSessions)
          .where(
            and(
              eq(jobInputSessions.jobId, previous.id),
              replaced.length
                ? notInArray(jobInputSessions.sessionId, replaced)
                : undefined,
            ),
          ),
      );
      // A session that is complete now is frozen whole, without ranges.
      const nowComplete = refrozen.filter(({ complete }) => complete);
      if (nowComplete.length)
        await tx.insert(jobInputSessions).values(
          nowComplete.map(({ session }) => ({
            jobId: job.id,
            sessionId: session.sessionId,
            participantId: session.participantId,
            startedAt: session.startedAt,
            clockUncertaintyMs: session.clockUncertaintyMs,
            expectedChunkCount: session.expectedChunkCount,
            captureGaps: session.captureGaps,
            clockSamples: session.clockSamples,
          })),
        );
      await freezePartialSessions(tx, job.id, stillPartial);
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
          .where(
            and(
              eq(jobInputs.jobId, previous.id),
              replaced.length
                ? notInArray(jobInputs.sessionId, replaced)
                : undefined,
            ),
          ),
      );
      if (replaced.length)
        await tx.insert(jobInputs).select(
          tx
            .select({
              jobId: sql<string>`${job.id}::uuid`.as('job_id'),
              sessionId: audioChunks.sessionId,
              sequence: audioChunks.sequence,
              startOffsetMs: audioChunks.startOffsetMs,
              durationMs: audioChunks.durationMs,
              byteLength: audioChunks.byteLength,
              sha256: audioChunks.sha256,
            })
            .from(audioChunks)
            .where(inArray(audioChunks.sessionId, replaced)),
        );
      await carryResults(tx, previous, job.id, carried, now);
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
      const meeting = await lockMeetingHost(
        tx,
        owner.meetingId,
        access.projectId,
        access.userId,
      );
      if ('kind' in meeting)
        return meeting.status === 404 ? jobMissing : meeting;
    },
  );
}
