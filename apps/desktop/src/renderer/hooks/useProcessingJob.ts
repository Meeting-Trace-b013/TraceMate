import type { ProcessingJob } from '@tracemate/contracts';
import { useEffect, useState } from 'react';
import type { DesktopError } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { isFinished } from '../meetings/finalize-model';
import { runProjectRequest } from '../projects/project-requests';

export const processingPollMs = 3_000;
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

  useEffect(() => {
    if (!polling) return;
    let cancelled = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      timer = setTimeout(
        () => void read(),
        Math.min(intervalMs * 2 ** failures, processingPollMaxMs),
      );
    };

    async function read() {
      const result = await runProjectRequest(controller, (bridge) =>
        bridge.getLatestProcessingJob(meetingId),
      );
      if (cancelled) return;
      if (result.ok) {
        failures = 0;
        setState((previous) => ({
          job: result.value ?? previous.job,
          stale: false,
          stopped: null,
        }));
        schedule();
        return;
      }
      if (stopKinds.includes(result.error.kind)) {
        setState((previous) => ({ ...previous, stopped: result.error }));
        return;
      }
      failures += 1;
      setState((previous) => ({ ...previous, stale: true }));
      schedule();
    }

    schedule();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [controller, meetingId, intervalMs, polling, jobId]);

  return state;
}
