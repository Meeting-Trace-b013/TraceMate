import type { ProcessingJob } from '@tracemate/contracts';
import { useEffect, useRef, useState } from 'react';
import type { DesktopError } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { useCompanionChange, useCompanionCondition } from '../companion';
import { isFinished } from '../meetings/finalize-model';
import { runProjectRequest } from '../projects/project-requests';
import { useRealtime } from '../realtime/useRealtime';

export const processingPollMs = 3_000;
/** The shortest time between two reads that signals ask for. */
export const processingSignalGapMs = 500;
/** The longest wait between reads while the server cannot be reached. */
export const processingPollMaxMs = 30_000;

export interface ProcessingJobState {
  job: ProcessingJob | null;
  /** The last read failed for a temporary reason. `job` is the last known. */
  stale: boolean;
  /** Reading stopped for good: the role, the meeting or the session is gone. */
  stopped: DesktopError | null;
}

const stopKinds: readonly DesktopError['kind'][] = [
  'signed-out',
  'forbidden',
  'not-found',
];

/**
 * Follows the meeting's latest processing job (Task 3.21). One read is in
 * flight at a time. Reads stop when the job finishes, on unmount, and on a
 * refusal that a retry cannot fix. A temporary failure keeps the last job,
 * marks it stale and waits longer before the next read.
 *
 * A realtime signal for this meeting (ADR 038) reads at once, so a stage that
 * finishes shows without waiting for the next tick. The timed read stays as a
 * fallback for a stream that is down.
 */
export function useProcessingJob(
  controller: AuthController,
  meetingId: string,
  initial: ProcessingJob | null,
  intervalMs = processingPollMs,
) {
  const [state, setState] = useState<ProcessingJobState>({
    job: initial,
    stale: false,
    stopped: null,
  });
  const polling =
    state.job !== null && !isFinished(state.job.status) && !state.stopped;
  const jobId = state.job?.id;
  useCompanionCondition('processing', polling);
  useCompanionChange(state.job?.status, (before, after) => {
    if (!before || isFinished(before)) return null;
    if (after === 'succeeded') return { type: 'results-ready' };
    return after === 'failed' ? { type: 'processing-failed' } : null;
  });
  /** Asks the running read loop to read now. Null while nothing is polling. */
  const readNow = useRef<(() => void) | null>(null);
  useRealtime(['processing'], { meetingId }, () => readNow.current?.());

  useEffect(() => {
    if (!polling) return;
    let cancelled = false;
    let failures = 0;
    let reading = false;
    let again = false;
    let lastStart = Number.NEGATIVE_INFINITY;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => void read(),
        Math.min(intervalMs * 2 ** failures, processingPollMaxMs),
      );
    };

    async function read() {
      clearTimeout(timer);
      reading = true;
      lastStart = Date.now();
      const result = await runProjectRequest(controller, (bridge) =>
        bridge.getLatestProcessingJob(meetingId),
      );
      reading = false;
      if (cancelled) return;
      if (result.ok) {
        failures = 0;
        setState((previous) => ({
          job: result.value ?? previous.job,
          stale: false,
          stopped: null,
        }));
      } else if (stopKinds.includes(result.error.kind)) {
        setState((previous) => ({ ...previous, stopped: result.error }));
        return;
      } else {
        failures += 1;
        setState((previous) => ({ ...previous, stale: true }));
      }
      if (again) {
        again = false;
        readSoon();
        return;
      }
      schedule();
    }

    /** One read soon, however many signals came. Never two at once. */
    function readSoon() {
      if (reading) {
        again = true;
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(
        () => void read(),
        Math.max(0, lastStart + processingSignalGapMs - Date.now()),
      );
    }

    readNow.current = readSoon;
    schedule();
    return () => {
      cancelled = true;
      readNow.current = null;
      clearTimeout(timer);
    };
  }, [controller, meetingId, intervalMs, polling, jobId]);

  return state;
}
