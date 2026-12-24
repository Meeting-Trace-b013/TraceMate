import type {
  ProcessingRerunMode,
  ProcessingStage,
} from '@tracemate/contracts';

/**
 * The processing job state machine (Task 3.2, ADR 030). Everything here is a
 * pure function of its arguments: no clock, no database, no I/O. The store
 * reads a locked row, calls `transition` and writes the result, so every
 * rule below is tested without PostgreSQL.
 */

/** The fixed stage order. A job never runs a stage before the one above it. */
export const processingStages = [
  'preparing',
  'transcribing',
  'synchronizing',
  'extracting',
  'summarizing',
  'validating',
] as const satisfies readonly ProcessingStage[];

export type JobStatus =
  'queued' | ProcessingStage | 'succeeded' | 'failed' | 'cancelled';

/** Proposed in ADR 030. The weights add up to 100. */
export const stageWeights = {
  preparing: 5,
  transcribing: 45,
  synchronizing: 10,
  extracting: 25,
  summarizing: 10,
  validating: 5,
} as const satisfies Record<ProcessingStage, number>;

/** Stages that must be complete before an analysis-only run can start. */
export const transcriptStages = [
  'preparing',
  'transcribing',
  'synchronizing',
] as const satisfies readonly ProcessingStage[];

export const analysisStages = [
  'extracting',
  'summarizing',
  'validating',
] as const satisfies readonly ProcessingStage[];

/** Lease numbers. All Proposed in ADR 030 and all settings or named constants. */
export const leaseDefaults = {
  leaseSeconds: 60,
  maxAttempts: 3,
  sweepIntervalMs: 15_000,
} as const;

/** The code a job fails with when its lease expires on the last attempt. */
export const maxAttemptsCode = 'max_attempts_exceeded';

export const terminalStatuses = [
  'succeeded',
  'failed',
  'cancelled',
] as const satisfies readonly JobStatus[];

export function isTerminal(status: JobStatus): boolean {
  return (terminalStatuses as readonly string[]).includes(status);
}

export function isProcessingStage(value: unknown): value is ProcessingStage {
  return (
    typeof value === 'string' &&
    (processingStages as readonly string[]).includes(value)
  );
}

/** What the worker needs to know about the job to decide its next step. */
export interface JobState {
  status: JobStatus;
  currentStage: ProcessingStage | null;
  completedStages: readonly ProcessingStage[];
  progressPercent: number;
  attemptCount: number;
}

export interface JobFailure {
  stage: ProcessingStage;
  code: string;
  message: string;
}

export type JobEvent =
  | { type: 'claim' }
  | { type: 'start_stage'; stage: ProcessingStage }
  | { type: 'report_progress'; stage: ProcessingStage; fraction: number }
  | { type: 'complete_stage'; stage: ProcessingStage }
  | { type: 'complete_job' }
  | { type: 'fail'; failure: JobFailure }
  | { type: 'lease_expired'; maxAttempts: number };

export type RejectCode =
  | 'job_finished'
  | 'stage_out_of_order'
  | 'stage_already_completed'
  | 'stage_not_running'
  | 'stages_incomplete';

export type Transition =
  | { kind: 'changed'; state: JobState; failure?: JobFailure }
  | { kind: 'unchanged'; state: JobState }
  | { kind: 'rejected'; code: RejectCode; message: string };

function weightBefore(stage: ProcessingStage): number {
  let total = 0;
  for (const earlier of processingStages) {
    if (earlier === stage) return total;
    total += stageWeights[earlier];
  }
  return total;
}

/** The stage a worker runs next: the first one that is not complete. */
export function nextStage(
  completed: readonly ProcessingStage[],
): ProcessingStage | undefined {
  return processingStages.find((stage) => !completed.includes(stage));
}

/**
 * Progress while the job runs, as a whole percentage that never reaches 100
 * (only a succeeded job shows 100). `fraction` is the measured part of the
 * running stage, from 0 to 1; a stage with no measure passes 0.
 */
export function progressFor(stage: ProcessingStage, fraction: number): number {
  const measured = Number.isFinite(fraction)
    ? Math.min(1, Math.max(0, fraction))
    : 0;
  const value = weightBefore(stage) + stageWeights[stage] * measured;
  return Math.min(99, Math.floor(value));
}

/** The progress of a set of finished stages, without a running one. */
export function progressOfCompleted(
  completed: readonly ProcessingStage[],
): number {
  let total = 0;
  for (const stage of completed) total += stageWeights[stage];
  return Math.min(99, total);
}

function withProgress(state: JobState, progress: number): JobState {
  return {
    ...state,
    // Progress never goes backwards, whatever order calls arrive in.
    progressPercent: Math.max(state.progressPercent, progress),
  };
}

function finished(): Transition {
  return {
    kind: 'rejected',
    code: 'job_finished',
    message: 'The processing job has already finished.',
  };
}

/**
 * Applies one event. A call that repeats work that is already recorded is
 * `unchanged`, never an error, so a worker can retry any write (NFR-005).
 */
export function transition(state: JobState, event: JobEvent): Transition {
  if (isTerminal(state.status)) {
    // A repeated final call is the one terminal event a worker may send twice.
    // The store decides that from the stored outcome, not from this function.
    return finished();
  }
  switch (event.type) {
    case 'claim':
      return state.status === 'queued'
        ? {
            kind: 'changed',
            state: { ...state, attemptCount: state.attemptCount + 1 },
          }
        : {
            kind: 'rejected',
            code: 'stage_not_running',
            message: 'The job is already running.',
          };
    case 'start_stage': {
      if (state.completedStages.includes(event.stage))
        return {
          kind: 'rejected',
          code: 'stage_already_completed',
          message: 'That stage is already complete.',
        };
      if (nextStage(state.completedStages) !== event.stage)
        return {
          kind: 'rejected',
          code: 'stage_out_of_order',
          message: 'Finish the earlier stages first.',
        };
      if (state.status === event.stage) return { kind: 'unchanged', state };
      return {
        kind: 'changed',
        state: withProgress(
          {
            ...state,
            status: event.stage,
            currentStage: event.stage,
          },
          progressOfCompleted(state.completedStages),
        ),
      };
    }
    case 'report_progress': {
      if (state.status !== event.stage)
        return {
          kind: 'rejected',
          code: 'stage_not_running',
          message: 'That stage is not running.',
        };
      const next = withProgress(
        state,
        progressFor(event.stage, event.fraction),
      );
      return next.progressPercent === state.progressPercent
        ? { kind: 'unchanged', state }
        : { kind: 'changed', state: next };
    }
    case 'complete_stage': {
      if (state.completedStages.includes(event.stage))
        return { kind: 'unchanged', state };
      if (state.status !== event.stage)
        return {
          kind: 'rejected',
          code: 'stage_not_running',
          message: 'That stage is not running.',
        };
      const completedStages = [...state.completedStages, event.stage];
      return {
        kind: 'changed',
        state: withProgress(
          { ...state, completedStages },
          progressOfCompleted(completedStages),
        ),
      };
    }
    case 'complete_job':
      if (nextStage(state.completedStages) !== undefined)
        return {
          kind: 'rejected',
          code: 'stages_incomplete',
          message: 'Complete every stage before completing the job.',
        };
      return {
        kind: 'changed',
        state: {
          ...state,
          status: 'succeeded',
          currentStage: null,
          progressPercent: 100,
        },
      };
    case 'fail':
      return {
        kind: 'changed',
        state: { ...state, status: 'failed', currentStage: null },
        failure: event.failure,
      };
    case 'lease_expired': {
      if (state.attemptCount >= event.maxAttempts) {
        const stage =
          state.currentStage ??
          nextStage(state.completedStages) ??
          processingStages[0];
        return {
          kind: 'changed',
          state: { ...state, status: 'failed', currentStage: null },
          failure: {
            stage,
            code: maxAttemptsCode,
            message:
              'The worker stopped responding and the job ran out of attempts.',
          },
        };
      }
      // The job goes back to the queue. It keeps its progress and its finished
      // stages, so the next worker resumes instead of starting over.
      return {
        kind: 'changed',
        state: {
          ...state,
          status: 'queued',
          currentStage: nextStage(state.completedStages) ?? null,
        },
      };
    }
  }
}

/** The stages an analysis-only run copies from the earlier job. */
export function carriedStages(
  mode: ProcessingRerunMode,
  failedStage: ProcessingStage | null,
  completed: readonly ProcessingStage[],
): ProcessingStage[] | undefined {
  switch (mode) {
    case 'from_start':
    case 'include_late_audio':
      return [];
    case 'resume_from_checkpoint': {
      // Stages before the failed one are reused. The failed stage restarts.
      const before = processingStages.filter(
        (stage) =>
          completed.includes(stage) &&
          (failedStage === null ||
            processingStages.indexOf(stage) <
              processingStages.indexOf(failedStage)),
      );
      return before;
    }
    case 'analysis_only':
      return transcriptStages.every((stage) => completed.includes(stage))
        ? [...transcriptStages]
        : undefined;
  }
}

/** Lease arithmetic. The caller passes the time, so tests use a fake clock. */
export function leaseExpiry(now: Date, leaseSeconds: number): Date {
  return new Date(now.getTime() + leaseSeconds * 1000);
}

export function isLeaseLive(leaseUntil: Date | null, now: Date): boolean {
  return leaseUntil !== null && leaseUntil.getTime() > now.getTime();
}

/** How often a worker should extend its lease: a third of it, at least 1 s. */
export function heartbeatAdviceSeconds(leaseSeconds: number): number {
  return Math.max(1, Math.floor(leaseSeconds / 3));
}

/**
 * The carried stages whose results the replaced job really stored. A stage
 * with no sealed result runs again, with every stage after it: a job that
 * failed before its transcript was sealed has no lines to copy.
 */
export function storedStages(
  carried: readonly ProcessingStage[],
  sealed: { transcript: boolean; items: boolean },
): ProcessingStage[] {
  const missing: ProcessingStage | undefined = !sealed.transcript
    ? 'synchronizing'
    : !sealed.items
      ? 'extracting'
      : undefined;
  return missing
    ? carried.filter(
        (stage) =>
          processingStages.indexOf(stage) < processingStages.indexOf(missing),
      )
    : [...carried];
}
