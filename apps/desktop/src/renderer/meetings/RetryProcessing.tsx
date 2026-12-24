import type { ProcessingJob } from '@tracemate/contracts';
import { useRef, useState } from 'react';
import type { DesktopError } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { newRequestId } from '../services/request-id';
import { Button } from '../ui';
import { retryHelp } from './finalize-labels';

/** Refusals that mean the failed job on screen is no longer the latest. */
const outOfDate = new Set(['job_superseded', 'processing_active']);

/**
 * Continues a failed job as a new one (ADR 033). Shown to the current Meeting
 * Host only; the server checks again.
 */
export function RetryProcessing({
  controller,
  job,
  onRetried,
  onOutOfDate,
}: {
  controller: AuthController;
  job: ProcessingJob;
  onRetried: (job: ProcessingJob) => void;
  onOutOfDate: () => void;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<DesktopError | null>(null);
  const inFlight = useRef(false);
  /** Kept while the outcome is unknown, so a retry cannot start two jobs. */
  const request = useRef<string | null>(null);

  async function retry() {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    request.current ??= newRequestId();
    const requestId = request.current;
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.resumeProcessing({
        meetingId: job.meetingId,
        jobId: job.id,
        requestId,
      }),
    );
    inFlight.current = false;
    setSending(false);
    if (result.ok) {
      onRetried(result.value);
      return;
    }
    const { kind, code } = result.error;
    if (kind !== 'network' && kind !== 'server-unavailable')
      request.current = null;
    if (code && outOfDate.has(code)) {
      onOutOfDate();
      return;
    }
    setError(result.error);
  }

  return (
    <div className="finalize-retry">
      <p className="finalize-sub">{retryHelp(job.failure?.stage)}</p>
      {error && <p role="alert">{error.message}</p>}
      <Button loading={sending} onClick={() => void retry()}>
        Retry processing
      </Button>
    </div>
  );
}
