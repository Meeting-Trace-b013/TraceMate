import type { ProcessingStage } from '@tracemate/contracts';
import {
  and,
  asc,
  eq,
  isNotNull,
  isNull,
  lte,
  notInArray,
  sql,
} from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  jobInputs,
  jobInputSessions,
  meetings,
  meetingSummaries,
  participants,
  processingJobs,
  projects,
  recordingSessions,
  transcriptSegments,
} from '../../db/schema.js';
import type { Transaction } from '../idempotency.js';
import {
  heartbeatAdviceSeconds,
  isLeaseLive,
  isTerminal,
  leaseExpiry,
  nextStage,
  processingStages,
  terminalStatuses,
  transition,
  type JobEvent,
  type JobState,
} from './state.js';
import { transcriptSealCount } from './transcript-publish.js';
import { recordJobWithdrawals } from './withdrawals.js';

type JobRow = typeof processingJobs.$inferSelect;

export interface WorkerSettings {
  leaseSeconds: number;
  maxAttempts: number;
}

/** What a worker proves on every call after the claim. */
export interface Lease {
  workerId: string;
  fencingToken: number;
}

export type Clock = () => Date;

export type WorkerResult<T> =
  | { ok: true; status: 200; body: T }
  | { ok: false; status: 404 | 409 | 413; code: string; message: string };

/** The largest checkpoint a worker may save for one stage, as JSON text. */
export const maxCheckpointBytes = 128 * 1024;

/** The stored record of one stage inside `stage_checkpoints`. */
interface StageRecord {
  completed: boolean;
  data: unknown;
}
type StageRecords = Partial<Record<ProcessingStage, StageRecord>>;

function records(row: JobRow): StageRecords {
  return (row.stageCheckpoints ?? {}) as StageRecords;
}

export function completedOf(row: Pick<JobRow, 'stageCheckpoints'>) {
  const stored = (row.stageCheckpoints ?? {}) as StageRecords;
  return processingStages.filter((stage) => stored[stage]?.completed === true);
}

function stateOf(row: JobRow): JobState {
  return {
    status: row.status,
    currentStage: row.currentStage,
    completedStages: completedOf(row),
    progressPercent: row.progressPercent ?? 0,
    attemptCount: row.attemptCount,
  };
}

export function reject(
  status: 404 | 409 | 413,
  code: string,
  message: string,
): WorkerResult<never> {
  return { ok: false, status, code, message };
}

const lost = () =>
  reject(
    409,
    'lease_lost',
    'This worker no longer holds the job. Stop work on it and claim again.',
  );
const missing = () =>
  reject(404, 'processing_job_not_found', 'Processing job not found.');

/** The worker-facing view of a job after a call. It carries no internal field. */
function workerView(row: JobRow, settings: WorkerSettings) {
  return {
    jobId: row.id,
    status: row.status,
    currentStage: row.currentStage,
    completedStages: completedOf(row),
    nextStage: nextStage(completedOf(row)) ?? null,
    progressPercent: row.progressPercent ?? 0,
    attempt: row.attemptCount,
    fencingToken: row.leaseEpoch,
    leaseExpiresAt: row.leaseUntil?.toISOString() ?? null,
    leaseSeconds: settings.leaseSeconds,
    heartbeatSeconds: heartbeatAdviceSeconds(settings.leaseSeconds),
  };
}
export type WorkerJobView = ReturnType<typeof workerView>;

/** The first matching error code (23514 and so on), looking through wrapped errors. */
export function databaseErrorOf(error: unknown) {
  for (let cause = error, depth = 0; cause && depth < 5; depth++) {
    const { code, constraint } = cause as {
      code?: unknown;
      constraint?: unknown;
    };
    if (typeof code === 'string')
      return {
        code,
        constraint: typeof constraint === 'string' ? constraint : undefined,
      };
    cause = (cause as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Moves expired leases on. A job whose lease ended goes back to the queue, or
 * fails with `max_attempts_exceeded` when it used its last attempt. The rows
 * are locked with SKIP LOCKED, so several API instances can run this at once
 * and each expired job is handled by exactly one of them.
 */
async function expireInside(
  tx: Transaction,
  settings: WorkerSettings,
  now: Date,
  limit = 50,
): Promise<string[]> {
  const expired = await tx
    .select()
    .from(processingJobs)
    .where(
      and(
        notInArray(processingJobs.status, [...terminalStatuses]),
        isNotNull(processingJobs.leaseUntil),
        lte(processingJobs.leaseUntil, now),
      ),
    )
    .orderBy(asc(processingJobs.leaseUntil))
    .limit(limit)
    .for('update', { skipLocked: true });
  const moved: string[] = [];
  for (const row of expired) {
    const next = transition(stateOf(row), {
      type: 'lease_expired',
      maxAttempts: settings.maxAttempts,
    });
    if (next.kind !== 'changed') continue;
    moved.push(row.id);
    await persist(tx, row, next.state, now, {
      lease: 'clear',
      failure: next.failure,
    });
    if (next.failure) await recordJobWithdrawals(tx, row.id);
  }
  return moved;
}

/** Expires leases and returns the IDs of the jobs that moved on. */
export function sweepExpiredLeaseJobs(
  database: ApiDatabase,
  settings: WorkerSettings,
  now: Date,
): Promise<string[]> {
  return database.transaction((tx) => expireInside(tx, settings, now));
}

export async function sweepExpiredLeases(
  database: ApiDatabase,
  settings: WorkerSettings,
  now: Date,
): Promise<number> {
  return (await sweepExpiredLeaseJobs(database, settings, now)).length;
}

interface PersistOptions {
  /** `extend` renews the lease, `clear` releases it, `keep` leaves it. */
  lease: 'extend' | 'clear' | 'keep';
  leaseSeconds?: number;
  failure?: { stage: ProcessingStage; code: string; message: string };
  checkpoints?: StageRecords;
  /** Seals the job's published items (ADR 035, E3). */
  sealItems?: boolean;
  /** Seals the job's transcript with this many stored lines (ADR 033, Task 3.11). */
  sealTranscript?: number;
}

/**
 * Writes a new state if the row still has the epoch that was read. The row is
 * locked, so the epoch is a second guard against any path that forgot the lock.
 */
async function persist(
  tx: Transaction,
  row: JobRow,
  state: JobState,
  now: Date,
  options: PersistOptions,
): Promise<JobRow> {
  const [updated] = await tx
    .update(processingJobs)
    .set({
      status: state.status,
      currentStage: state.currentStage,
      progressPercent: state.progressPercent,
      attemptCount: state.attemptCount,
      updatedAt: now,
      ...(options.checkpoints ? { stageCheckpoints: options.checkpoints } : {}),
      ...(options.sealItems ? { itemsSealedAt: now } : {}),
      ...(options.sealTranscript !== undefined
        ? {
            transcriptSealedAt: now,
            transcriptLineCount: options.sealTranscript,
          }
        : {}),
      ...(options.lease === 'clear'
        ? { leaseOwner: null, leaseUntil: null }
        : options.lease === 'extend'
          ? { leaseUntil: leaseExpiry(now, options.leaseSeconds ?? 0) }
          : {}),
      ...(options.failure
        ? {
            errorStage: options.failure.stage,
            errorCode: options.failure.code,
            errorMessage: options.failure.message,
          }
        : {}),
    })
    .where(
      and(
        eq(processingJobs.id, row.id),
        eq(processingJobs.leaseEpoch, row.leaseEpoch),
      ),
    )
    .returning();
  if (!updated) throw new Error('The job changed while it was locked.');
  return updated;
}

/**
 * Takes the job row lock, then checks the caller's lease: the worker name, the
 * fencing token and a lease that has not ended. Anything else is `lease_lost`.
 * A finished job answers only the repeat of its own final call.
 */
export async function withLease<T>(
  database: ApiDatabase,
  jobId: string,
  lease: Lease,
  now: Date,
  work: (tx: Transaction, row: JobRow) => Promise<WorkerResult<T>>,
  replayWhenFinished?: (row: JobRow) => WorkerResult<T> | undefined,
): Promise<WorkerResult<T>> {
  try {
    return await database.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
      const [row] = await tx
        .select()
        .from(processingJobs)
        .where(eq(processingJobs.id, jobId))
        .for('update');
      if (!row) return missing();
      if (isTerminal(row.status)) {
        const replay =
          row.leaseEpoch === lease.fencingToken
            ? replayWhenFinished?.(row)
            : undefined;
        return (
          replay ??
          reject(
            409,
            'job_finished',
            'The processing job has already finished.',
          )
        );
      }
      if (
        row.leaseOwner !== lease.workerId ||
        row.leaseEpoch !== lease.fencingToken ||
        !isLeaseLive(row.leaseUntil, now)
      )
        return lost();
      return work(tx, row);
    });
  } catch (error) {
    const found = databaseErrorOf(error);
    if (found?.constraint === 'processing_jobs_checkpoints_size')
      return reject(
        413,
        'checkpoint_too_large',
        'The job already holds as many checkpoints as it can store.',
      );
    throw error;
  }
}

/** Applies an event under the lease and answers with the new worker view. */
function apply(
  database: ApiDatabase,
  settings: WorkerSettings,
  jobId: string,
  lease: Lease,
  now: Date,
  event: JobEvent,
  update?: (records: StageRecords, state: JobState) => StageRecords | undefined,
) {
  return withLease<WorkerJobView>(
    database,
    jobId,
    lease,
    now,
    async (tx, row) => {
      const result = transition(stateOf(row), event);
      if (result.kind === 'rejected')
        return reject(409, result.code, result.message);
      const next = result.state;
      const checkpoints = update?.(records(row), next);
      // The first completion of the extracting stage seals the items written
      // over a sealed transcript (ADR 035, E3). A job whose transcript was
      // never sealed has no published items to seal.
      const sealItems =
        event.type === 'complete_stage' &&
        event.stage === 'extracting' &&
        checkpoints !== undefined &&
        row.transcriptSealedAt !== null &&
        row.itemsSealedAt === null;
      // The first completion of the synchronizing stage seals the transcript
      // lines this claim published, or an explicit empty transcript (ADR 033
      // R3, Task 3.11). Lines of an earlier claim must be published again.
      let sealTranscript: number | undefined;
      if (
        event.type === 'complete_stage' &&
        event.stage === 'synchronizing' &&
        checkpoints !== undefined &&
        row.transcriptSealedAt === null
      ) {
        const seal = await transcriptSealCount(tx, row.id, row.leaseEpoch);
        if (!seal.ok)
          return reject(
            409,
            'transcript_stale',
            'Publish the transcript lines again with this claim before completing the stage.',
          );
        sealTranscript = seal.count;
      }
      // The first completion of the summarizing stage seals the summary this
      // claim published (ADR 033). A job with no published summary, such as
      // one withheld after a withdrawal (R13), has nothing to seal.
      if (
        event.type === 'complete_stage' &&
        event.stage === 'summarizing' &&
        checkpoints !== undefined
      )
        await tx
          .update(meetingSummaries)
          .set({ sealedAt: now })
          .where(
            and(
              eq(meetingSummaries.jobId, row.id),
              isNull(meetingSummaries.sealedAt),
            ),
          );
      const saved = await persist(tx, row, next, now, {
        lease: 'extend',
        leaseSeconds: settings.leaseSeconds,
        ...(checkpoints ? { checkpoints } : {}),
        sealItems,
        ...(sealTranscript !== undefined ? { sealTranscript } : {}),
      });
      return { ok: true, status: 200, body: workerView(saved, settings) };
    },
  );
}

/**
 * Claims the oldest queued job. A worker that already holds a live lease gets
 * that job again, so a lost response cannot orphan a claim (NFR-005). One
 * worker name holds one job at a time.
 */
export async function claimJob(
  database: ApiDatabase,
  settings: WorkerSettings,
  now: Date,
  workerId: string,
) {
  return database.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
    const [held] = await tx
      .select()
      .from(processingJobs)
      .where(
        and(
          eq(processingJobs.leaseOwner, workerId),
          notInArray(processingJobs.status, [...terminalStatuses]),
        ),
      )
      .for('update');
    if (held && isLeaseLive(held.leaseUntil, now))
      return { claimed: workerView(held, settings), rerunMode: held.rerunMode };
    await expireInside(tx, settings, now);
    const [candidate] = await tx
      .select()
      .from(processingJobs)
      .where(
        and(
          eq(processingJobs.status, 'queued'),
          sql`${processingJobs.leaseUntil} IS NULL`,
        ),
      )
      .orderBy(asc(processingJobs.createdAt), asc(processingJobs.id))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!candidate) return undefined;
    const claimed = transition(stateOf(candidate), { type: 'claim' });
    if (claimed.kind !== 'changed') return undefined;
    const [row] = await tx
      .update(processingJobs)
      .set({
        attemptCount: claimed.state.attemptCount,
        leaseOwner: workerId,
        leaseUntil: leaseExpiry(now, settings.leaseSeconds),
        leaseEpoch: candidate.leaseEpoch + 1,
        updatedAt: now,
      })
      .where(eq(processingJobs.id, candidate.id))
      .returning();
    if (!row) throw new Error('The claimed job disappeared.');
    return { claimed: workerView(row, settings), rerunMode: row.rerunMode };
  });
}

export function heartbeat(
  database: ApiDatabase,
  settings: WorkerSettings,
  jobId: string,
  lease: Lease,
  now: Date,
) {
  return withLease<WorkerJobView>(
    database,
    jobId,
    lease,
    now,
    async (tx, row) => {
      const saved = await persist(tx, row, stateOf(row), now, {
        lease: 'extend',
        leaseSeconds: settings.leaseSeconds,
      });
      return { ok: true, status: 200, body: workerView(saved, settings) };
    },
  );
}

export function startStage(
  database: ApiDatabase,
  settings: WorkerSettings,
  jobId: string,
  lease: Lease,
  now: Date,
  stage: ProcessingStage,
) {
  return apply(database, settings, jobId, lease, now, {
    type: 'start_stage',
    stage,
  });
}

export function reportProgress(
  database: ApiDatabase,
  settings: WorkerSettings,
  jobId: string,
  lease: Lease,
  now: Date,
  stage: ProcessingStage,
  fraction: number,
) {
  return apply(database, settings, jobId, lease, now, {
    type: 'report_progress',
    stage,
    fraction,
  });
}

/** Saves a stage's opaque checkpoint. Overwriting it with the same data is harmless. */
export function saveCheckpoint(
  database: ApiDatabase,
  settings: WorkerSettings,
  jobId: string,
  lease: Lease,
  now: Date,
  stage: ProcessingStage,
  data: unknown,
) {
  return withLease<WorkerJobView>(
    database,
    jobId,
    lease,
    now,
    async (tx, row) => {
      const stored = records(row);
      if (stored[stage]?.completed)
        return reject(
          409,
          'stage_already_completed',
          'That stage is already complete.',
        );
      if (row.status !== stage)
        return reject(409, 'stage_not_running', 'That stage is not running.');
      const saved = await persist(tx, row, stateOf(row), now, {
        lease: 'extend',
        leaseSeconds: settings.leaseSeconds,
        checkpoints: { ...stored, [stage]: { completed: false, data } },
      });
      return { ok: true, status: 200, body: workerView(saved, settings) };
    },
  );
}

/** Completes a stage, optionally saving its final checkpoint in the same write. */
export function completeStage(
  database: ApiDatabase,
  settings: WorkerSettings,
  jobId: string,
  lease: Lease,
  now: Date,
  stage: ProcessingStage,
  checkpoint: { data: unknown } | undefined,
) {
  return apply(
    database,
    settings,
    jobId,
    lease,
    now,
    { type: 'complete_stage', stage },
    (stored, next) => {
      // A repeat of a finished stage changes nothing, including the data.
      if (stored[stage]?.completed || !next.completedStages.includes(stage))
        return undefined;
      return {
        ...stored,
        [stage]: {
          completed: true,
          data: checkpoint ? checkpoint.data : (stored[stage]?.data ?? null),
        },
      };
    },
  );
}

export function failJob(
  database: ApiDatabase,
  settings: WorkerSettings,
  jobId: string,
  lease: Lease,
  now: Date,
  failure: { stage: ProcessingStage; code: string; message: string },
) {
  return withLease<WorkerJobView>(
    database,
    jobId,
    lease,
    now,
    async (tx, row) => {
      const result = transition(stateOf(row), { type: 'fail', failure });
      if (result.kind !== 'changed' || !result.failure)
        return reject(409, 'job_finished', 'The job has already finished.');
      const saved = await persist(tx, row, result.state, now, {
        lease: 'clear',
        failure: result.failure,
      });
      await recordJobWithdrawals(tx, saved.id);
      return { ok: true, status: 200, body: workerView(saved, settings) };
    },
    // The same failure again, from the worker that reported it, is a repeat.
    (row) =>
      row.status === 'failed' &&
      row.errorCode === failure.code &&
      row.errorStage === failure.stage
        ? { ok: true, status: 200, body: workerView(row, settings) }
        : undefined,
  );
}

/** Finishes the job. Records who withdrew since the freeze (D5) in the same write. */
export function completeJob(
  database: ApiDatabase,
  settings: WorkerSettings,
  jobId: string,
  lease: Lease,
  now: Date,
) {
  return withLease<WorkerJobView>(
    database,
    jobId,
    lease,
    now,
    async (tx, row) => {
      const result = transition(stateOf(row), { type: 'complete_job' });
      if (result.kind === 'rejected')
        return reject(409, result.code, result.message);
      const saved = await persist(tx, row, result.state, now, {
        lease: 'clear',
      });
      await recordJobWithdrawals(tx, saved.id);
      return { ok: true, status: 200, body: workerView(saved, settings) };
    },
    (row) =>
      row.status === 'succeeded'
        ? { ok: true, status: 200, body: workerView(row, settings) }
        : undefined,
  );
}

/**
 * The frozen inputs, with timing. No audio bytes and no file path. The project's
 * speech settings (FR-018) are not frozen: they are read now, so a rerun after
 * a settings change uses the new ones.
 */
export function readManifest(
  database: ApiDatabase,
  jobId: string,
  lease: Lease,
  now: Date,
) {
  return withLease(database, jobId, lease, now, async (tx, row) => {
    const sessions = await tx
      .select()
      .from(jobInputSessions)
      .where(eq(jobInputSessions.jobId, row.id))
      .orderBy(
        asc(jobInputSessions.participantId),
        asc(jobInputSessions.sessionId),
      );
    const chunks = await tx
      .select()
      .from(jobInputs)
      .where(eq(jobInputs.jobId, row.id))
      .orderBy(asc(jobInputs.sessionId), asc(jobInputs.sequence));
    const [speech] = await tx
      .select({
        language: projects.speechLanguage,
        vocabulary: projects.vocabulary,
      })
      .from(meetings)
      .innerJoin(projects, eq(projects.id, meetings.projectId))
      .where(eq(meetings.id, row.meetingId));
    return {
      ok: true as const,
      status: 200 as const,
      body: {
        jobId: row.id,
        meetingId: row.meetingId,
        inputCoverage: row.inputCoverage,
        speech: speech!,
        sessions: sessions.map((session) => ({
          sessionId: session.sessionId,
          participantId: session.participantId,
          startedAt: session.startedAt.toISOString(),
          clockUncertaintyMs: session.clockUncertaintyMs,
          expectedChunkCount: session.expectedChunkCount,
          captureGaps: session.captureGaps,
          clockSamples: session.clockSamples,
          // FIX-04: what the job lacks of this session. Audio is never joined
          // across a missing interval; a line that crosses one is refused.
          missingSequenceRanges: session.missingSequenceRanges,
          missingIntervals: session.missingIntervals,
        })),
        chunks: chunks.map((chunk) => ({
          sessionId: chunk.sessionId,
          sequence: chunk.sequence,
          startOffsetMs: chunk.startOffsetMs,
          durationMs: chunk.durationMs,
          byteLength: chunk.byteLength,
          sha256: chunk.sha256,
        })),
      },
    };
  });
}

/** The checkpoints of the finished and the running stages. */
export function readCheckpoints(
  database: ApiDatabase,
  jobId: string,
  lease: Lease,
  now: Date,
) {
  return withLease(database, jobId, lease, now, (_tx, row) =>
    Promise.resolve({
      ok: true as const,
      status: 200 as const,
      body: {
        jobId: row.id,
        stages: Object.fromEntries(
          processingStages.flatMap((stage) => {
            const stored = records(row)[stage];
            return stored
              ? [[stage, { completed: stored.completed, data: stored.data }]]
              : [];
          }),
        ),
      },
    }),
  );
}

/** One line of a sealed transcript, in the shape `tm-extract` reads. */
export interface WorkerTranscriptLine {
  line: number;
  speaker: string;
  text: string;
}

/**
 * The job's sealed lines that analysis may use: not suppressed (ADR 033 R4),
 * and, failing closed, from a participant that exists and a session that is
 * not quarantined (R2, R12 as amended by ADR 037).
 */
export async function eligibleLines(tx: Transaction, jobId: string) {
  const rows = await tx
    .select({
      segmentId: transcriptSegments.id,
      line: transcriptSegments.lineNumber,
      speaker: transcriptSegments.speakerName,
      text: transcriptSegments.text,
      userId: participants.userId,
      session: recordingSessions.status,
    })
    .from(transcriptSegments)
    .innerJoin(
      jobInputSessions,
      and(
        eq(jobInputSessions.jobId, transcriptSegments.jobId),
        eq(jobInputSessions.sessionId, transcriptSegments.sessionId),
      ),
    )
    .leftJoin(participants, eq(participants.id, jobInputSessions.participantId))
    .leftJoin(
      recordingSessions,
      eq(recordingSessions.id, transcriptSegments.sessionId),
    )
    .where(
      and(
        eq(transcriptSegments.jobId, jobId),
        isNull(transcriptSegments.duplicateOfLine),
      ),
    )
    .orderBy(asc(transcriptSegments.lineNumber));
  const eligible = rows.filter(
    (line) =>
      line.userId !== null &&
      line.session !== null &&
      line.session !== 'quarantined',
  );
  return { eligible, withheldLineCount: rows.length - eligible.length };
}

/**
 * The job's sealed transcript for the analysis stages (ADR 035, E1). It leaves
 * out suppressed duplicates (ADR 033 R4) and, failing closed, every line whose
 * session is quarantined (R2, R12). Text from audio recorded before a
 * withdrawal is kept and analysed (ADR 037, C4).
 * It answers only how many lines were withheld, never which.
 */
export function readTranscript(
  database: ApiDatabase,
  jobId: string,
  lease: Lease,
  now: Date,
) {
  return withLease<{
    jobId: string;
    lines: WorkerTranscriptLine[];
    withheldLineCount: number;
  }>(database, jobId, lease, now, async (tx, row) => {
    if (row.transcriptSealedAt === null)
      return reject(
        409,
        'transcript_not_sealed',
        'The transcript of this job is not sealed yet.',
      );
    const { eligible, withheldLineCount } = await eligibleLines(tx, row.id);
    return {
      ok: true,
      status: 200,
      body: {
        jobId: row.id,
        lines: eligible.map(({ line, speaker, text }) => ({
          line,
          speaker,
          text,
        })),
        withheldLineCount,
      },
    };
  });
}
