/**
 * When a capture's first sample was heard, and the start a recording session
 * reports to the server for it (ADR 010, "Use"). Pure functions only.
 *
 * Both answers are ranges built from what is known, not a guess with an
 * allowance: the reported value is the middle of the range and the reported
 * uncertainty is half its width, so the truth is always inside.
 */
import { driftAllowanceMs, type ClockEstimate } from '@tracemate/shared';

/** A monotonic reading and how far from it the truth can be. */
export interface HeardAt {
  at: number;
  boundMs: number;
}

/**
 * The server's clock had reached `serverTimeMs` by the monotonic reading `at`:
 * a server answer received then already showed something recorded at that time.
 */
export interface CaptureFloor {
  serverTimeMs: number;
  at: number;
}

/**
 * The first sample of a capture was heard
 * - at the latest when the audio engine processed it. `processedAt` is that
 *   reading. Without it, the batch had at least its own length to go;
 * - at the earliest `deliveryLatencyMs` before that, the longest a device may
 *   hold a sample back;
 * - never before the capture was enabled, because the stream opens after it.
 *
 * With `processedAt`, a page or main process that was busy when the batch
 * arrived no longer moves the start.
 */
export function firstSampleHeard({
  arrivedAt,
  batchMs,
  processedAt,
  enabledAt,
  deliveryLatencyMs,
}: {
  arrivedAt: number;
  batchMs: number;
  /** Null when the page did not say. */
  processedAt: number | null;
  enabledAt: number;
  deliveryLatencyMs: number;
}): HeardAt {
  let latest = arrivedAt - batchMs;
  // A reading outside the capture cannot be true, for example after the
  // laptop's clock was set while the batch was on its way.
  if (processedAt !== null && processedAt >= enabledAt)
    latest = Math.min(latest, processedAt);
  const earliest = Math.max(enabledAt, latest - deliveryLatencyMs);
  latest = Math.max(latest, earliest);
  return { at: (earliest + latest) / 2, boundMs: (latest - earliest) / 2 };
}

/**
 * The session start for a first sample, from the clock's estimate of the
 * server time at `sample.at`.
 *
 * The estimate's range can reach back before the consent or the Host's press
 * although the capture opened after the server had recorded both. That part of
 * the range is impossible, so it is left out. The server refuses a session
 * that claims it (ADR 018), and would lose the whole recording.
 *
 * When nothing of the range is left, the clock itself is wrong. The estimate
 * is then reported as it is and the server decides.
 */
export function sessionStartOn(
  sample: HeardAt,
  estimate: ClockEstimate,
  floor: CaptureFloor | null,
): { startedAtMs: number; uncertaintyMs: number } {
  const bound = estimate.uncertaintyMs + sample.boundMs;
  const start = {
    startedAtMs: Math.round(estimate.serverTimeMs),
    uncertaintyMs: Math.ceil(bound),
  };
  if (!floor) return start;
  const sinceSeen = sample.at - sample.boundMs - floor.at;
  const earliest = Math.ceil(
    floor.serverTimeMs + sinceSeen - driftAllowanceMs(sinceSeen),
  );
  const latest = Math.ceil(estimate.serverTimeMs + bound);
  if (start.startedAtMs - start.uncertaintyMs >= earliest || earliest > latest)
    return start;
  const uncertaintyMs = Math.ceil((latest - earliest) / 2);
  return { startedAtMs: earliest + uncertaintyMs, uncertaintyMs };
}
