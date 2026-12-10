import { randomUUID } from 'node:crypto';
import type {
  JsonValue,
  ProcessingJob,
  ProcessingStage,
  ProjectAiSettings,
} from '@tracemate/contracts';
import { and, asc, eq, gt, inArray, lte, or, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  audioChunks,
  jobInputs,
  meetings,
  processingCheckpoints,
  processingJobs,
  projectMembers,
  projects,
  recordingSessions,
} from '../../db/schema.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Transaction,
} from '../idempotency.js';
import { hasCapability, isProjectRole } from '../projects/capabilities.js';
import type { ProjectAccess } from '../projects/authorization.js';
import { readMeetingCoverage } from '../recordings/coverage.js';

type JobRow = typeof processingJobs.$inferSelect;
export type CheckpointPayload = NonNullable<JsonValue>;

export const stages = [
  'preparing',
  'transcribing',
  'synchronizing',
  'extracting',
  'summarizing',
  'validating',
] as const satisfies readonly ProcessingStage[];

const stageProgress = [0, 10, 50, 60, 80, 90, 100];
export const maxAttempts = 3;
export const jobMissing = {
  code: 'processing_job_not_found',
  message: 'Processing job not found.',
};

const workerFailures = {
  worker_failed: 'The processing worker could not finish this stage.',
  attempts_exhausted: 'The processing stage exceeded its retry limit.',
  audio_unavailable: 'A recording input could not be verified.',
} as const;

export type WorkerFailureCode = keyof typeof workerFailures;

export function toJob(row: JobRow): ProcessingJob {
  return {
    id: row.id,
    meetingId: row.meetingId,
    status: row.status,
    inputCoverage: 'complete',
    omissions: [],
    createdAt: row.createdAt.toISOString(),
    progressPercent: row.progressPercent,
    failure: row.failure,
  };
}

async function existingJob(tx: Transaction, meetingId: string) {
  const [job] = await tx
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, meetingId));
  return job;
}

export function getCoverage(
  database: ApiDatabase,
  meetingId: string,
  projectId: string,
) {
  return database.transaction(
    async (tx) => {
      const [meeting] = await tx
        .select()
        .from(meetings)
        .where(
          and(eq(meetings.id, meetingId), eq(meetings.projectId, projectId)),
        );
      if (meeting)
        return readMeetingCoverage(
          tx,
          meeting,
          Boolean(await existingJob(tx, meetingId)),
        );
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export function requestProcessing(
  database: ApiDatabase,
  meetingId: string,
  access: ProjectAccess,
  key: string,
  enabled: boolean,
) {
  let meeting: typeof meetings.$inferSelect;
  return runIdempotent<ProcessingJob>(
    database,
    {
      actorId: access.userId,
      operation: 'requestProcessing',
      resource: meetingId,
      key,
      digest: digestRequest(null),
    },
    async (tx) => {
      const job = await existingJob(tx, meetingId);
      if (job) return { kind: 'success', status: 202, body: toJob(job) };
      if (meeting.status !== 'ended')
        return failure(
          409,
          'meeting_not_ended',
          'End the meeting before finalizing.',
        );
      const coverage = await readMeetingCoverage(tx, meeting, false);
      if (!coverage.eligibleForFinalization) {
        return failure(
          409,
          'recordings_incomplete',
          'Complete eligible recordings are required before finalizing.',
        );
      }
      if (!enabled)
        return failure(
          503,
          'processing_unavailable',
          'Processing is unavailable.',
        );
      const [project] = await tx
        .select({
          language: projects.speechLanguage,
          vocabulary: projects.vocabulary,
        })
        .from(projects)
        .where(eq(projects.id, access.projectId));
      if (!project) throw new Error('Processing project is unavailable.');
      const [created] = await tx
        .insert(processingJobs)
        .values({
          meetingId,
          requestedBy: access.userId,
          speechSettings: {
            speechLanguage:
              project.language as ProjectAiSettings['speechLanguage'],
            vocabulary: project.vocabulary,
          },
        })
        .returning();
      if (!created) throw new Error('Job insert returned no row.');
      const sessionIds = coverage.expectedParticipants.flatMap(({ sessions }) =>
        sessions.map(({ sessionId }) => sessionId),
      );
      await tx.insert(jobInputs).select(
        tx
          .select({
            jobId: sql<string>`${created.id}::uuid`.as('job_id'),
            sessionId: audioChunks.sessionId,
            sequence: audioChunks.sequence,
          })
          .from(audioChunks)
          .where(inArray(audioChunks.sessionId, sessionIds)),
      );
      return { kind: 'success', status: 202, body: toJob(created) };
    },
    async (tx) => {
      await tx.execute(sql`SET LOCAL synchronous_commit = on`);
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      const [row] = await tx
        .select()
        .from(meetings)
        .where(
          and(
            eq(meetings.id, meetingId),
            eq(meetings.projectId, access.projectId),
          ),
        )
        .for('no key update');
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
      if (!row || !member)
        return failure(404, 'meeting_not_found', 'Meeting not found.');
      if (
        !isProjectRole(member.role) ||
        !hasCapability(member.role, 'processing.request')
      )
        return failure(
          403,
          'forbidden',
          'Your project role does not allow this action.',
        );
      meeting = row;
    },
  );
}

export async function revokeProcessingInputs(
  tx: Transaction,
  participantId: string,
) {
  const affected = tx
    .select({ id: jobInputs.jobId })
    .from(jobInputs)
    .innerJoin(recordingSessions, eq(recordingSessions.id, jobInputs.sessionId))
    .where(eq(recordingSessions.participantId, participantId));
  // A worker write first locks the job row. Acquiring it here before removing
  // checkpoints makes revocation and worker commits mutually exclusive.
  await tx
    .update(processingJobs)
    .set({
      status: 'cancelled',
      leaseToken: null,
      leaseUntil: null,
      progressPercent: 0,
      failure: null,
    })
    .where(inArray(processingJobs.id, affected));
  await tx
    .delete(processingCheckpoints)
    .where(inArray(processingCheckpoints.jobId, affected));
}

function runnable() {
  return or(
    and(
      eq(processingJobs.status, 'queued'),
      lte(processingJobs.availableAt, sql`clock_timestamp()`),
    ),
    lte(processingJobs.leaseUntil, sql`clock_timestamp()`),
  );
}

export function dueJobs(database: ApiDatabase, supported: ProcessingStage[]) {
  return database
    .select({
      id: processingJobs.id,
      stage: processingJobs.stage,
      queuedAt: processingJobs.availableAt,
    })
    .from(processingJobs)
    .where(and(inArray(processingJobs.stage, supported), runnable()))
    .orderBy(asc(processingJobs.availableAt), asc(processingJobs.id))
    .limit(64);
}

interface Lease {
  jobId: string;
  stage: ProcessingStage;
  token: string;
  attempt: number;
  speechSettings: JobRow['speechSettings'];
}

export function claimJob(
  database: ApiDatabase,
  jobId: string,
  supported: ProcessingStage[],
  leaseMs: number,
) {
  return database.transaction(async (tx): Promise<Lease | undefined> => {
    const [job] = await tx
      .select()
      .from(processingJobs)
      .where(
        and(
          eq(processingJobs.id, jobId),
          inArray(processingJobs.stage, supported),
          runnable(),
        ),
      )
      .for('update', { skipLocked: true });
    if (!job) return;
    if (job.attempt >= maxAttempts) {
      await tx
        .update(processingJobs)
        .set(failed(job.stage, 'attempts_exhausted'))
        .where(eq(processingJobs.id, job.id));
      return;
    }
    const token = randomUUID();
    const attempt = job.attempt + 1;
    await tx
      .update(processingJobs)
      .set({
        leaseToken: token,
        leaseUntil: leaseExpiry(leaseMs),
        status: job.stage,
        attempt,
      })
      .where(eq(processingJobs.id, job.id));
    return {
      jobId,
      stage: job.stage,
      token,
      attempt,
      speechSettings: job.speechSettings,
    };
  });
}

function leaseExpiry(ms: number) {
  return sql`clock_timestamp() + ${ms} * interval '1 millisecond'`;
}

function activeLease(lease: Lease) {
  return and(
    eq(processingJobs.id, lease.jobId),
    eq(processingJobs.leaseToken, lease.token),
    gt(processingJobs.leaseUntil, sql`clock_timestamp()`),
  );
}

export async function renewLease(
  database: ApiDatabase,
  lease: Lease,
  leaseMs: number,
) {
  const [job] = await database
    .update(processingJobs)
    .set({ leaseUntil: leaseExpiry(leaseMs) })
    .where(activeLease(lease))
    .returning({ id: processingJobs.id });
  return Boolean(job);
}

export async function assertLease(
  database: ApiDatabase | Transaction,
  lease: Lease,
) {
  const [row] = await database
    .select({ id: processingJobs.id })
    .from(processingJobs)
    .where(activeLease(lease));
  if (!row) throw new Error('Processing lease is no longer active.');
}

export function loadInputs(database: ApiDatabase, lease: Lease) {
  return database
    .select({ chunk: audioChunks, session: recordingSessions })
    .from(jobInputs)
    .innerJoin(processingJobs, eq(processingJobs.id, jobInputs.jobId))
    .innerJoin(recordingSessions, eq(recordingSessions.id, jobInputs.sessionId))
    .innerJoin(
      audioChunks,
      and(
        eq(audioChunks.sessionId, jobInputs.sessionId),
        eq(audioChunks.sequence, jobInputs.sequence),
      ),
    )
    .where(activeLease(lease))
    .orderBy(asc(jobInputs.sessionId), asc(jobInputs.sequence));
}

export function loadCheckpoints(database: ApiDatabase, lease: Lease) {
  return database
    .select({
      stage: processingCheckpoints.stage,
      key: processingCheckpoints.key,
      payload: processingCheckpoints.payload,
    })
    .from(processingCheckpoints)
    .innerJoin(
      processingJobs,
      eq(processingJobs.id, processingCheckpoints.jobId),
    )
    .where(activeLease(lease))
    .orderBy(asc(processingCheckpoints.stage), asc(processingCheckpoints.key));
}

export function stagePercent(stage: ProcessingStage, fraction: number) {
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1)
    throw new RangeError('Stage progress must be a fraction from 0 to 1.');
  const index = stages.indexOf(stage);
  const start = stageProgress[index]!;
  const next = stageProgress[index + 1]!;
  // Reaching the next boundary requires a committed stage transition.
  return Math.min(next - 1, start + Math.floor((next - start) * fraction));
}

export function reportCheckpoint(
  database: ApiDatabase,
  lease: Lease,
  progress: number,
  checkpoint?: { key: string; payload: CheckpointPayload },
) {
  return database.transaction(async (tx) => {
    const [job] = await tx
      .update(processingJobs)
      .set({
        progressPercent: sql`greatest(${processingJobs.progressPercent}, ${stagePercent(lease.stage, progress)})`,
      })
      .where(activeLease(lease))
      .returning({ id: processingJobs.id });
    if (!job) return false;
    if (checkpoint) {
      await tx
        .insert(processingCheckpoints)
        .values({ jobId: job.id, stage: lease.stage, ...checkpoint })
        .onConflictDoNothing();
    }
    return true;
  });
}

const releaseLease = { leaseToken: null, leaseUntil: null };

export async function finishStage(database: ApiDatabase, lease: Lease) {
  const index = stages.indexOf(lease.stage) + 1;
  const next = stages[index];
  await database
    .update(processingJobs)
    .set({
      ...releaseLease,
      status: next ? 'queued' : 'succeeded',
      stage: next ?? lease.stage,
      progressPercent: stageProgress[index]!,
      attempt: 0,
      availableAt: sql`clock_timestamp()`,
    })
    .where(activeLease(lease));
}

function failed(stage: ProcessingStage, code: WorkerFailureCode) {
  return {
    ...releaseLease,
    status: 'failed' as const,
    failure: { stage, code, message: workerFailures[code] },
  };
}

export async function failAttempt(
  database: ApiDatabase,
  lease: Lease,
  code: WorkerFailureCode,
  retry: boolean,
  retryBaseMs: number,
) {
  const next =
    retry && lease.attempt < maxAttempts
      ? {
          ...releaseLease,
          status: 'queued' as const,
          availableAt: leaseExpiry(retryBaseMs * 2 ** (lease.attempt - 1)),
        }
      : failed(lease.stage, code);
  await database.update(processingJobs).set(next).where(activeLease(lease));
}
