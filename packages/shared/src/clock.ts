/**
 * NTP-style clock estimation (ADR 010, FR-026). Pure functions only, so the
 * desktop sampler, the desktop manifest and the API tests share one model.
 *
 * A sample pairs a position on a local timeline (a monotonic clock reading or
 * a media offset, in milliseconds) with the server's UTC time at that position.
 * The server read its clock somewhere between the request leaving and the
 * response arriving, so the true server time at the midpoint of the exchange
 * is within half the round trip of the value it returned, whatever the split
 * between the two directions. Asymmetric latency cannot be corrected, only
 * bounded.
 */

export interface ClockSample {
  /** Position on the local timeline, in milliseconds. */
  at: number;
  /** Estimated server time at `at`, in milliseconds since the epoch. */
  serverTimeMs: number;
  /** Bound on the error of `serverTimeMs`, in whole milliseconds. */
  uncertaintyMs: number;
  /** Round trip of the exchange, in milliseconds. */
  rttMs: number;
}

export interface ClockEstimate {
  serverTimeMs: number;
  uncertaintyMs: number;
}

/** The server returns milliseconds, so its reading can be up to 1 ms early. */
export const serverTimeResolutionMs = 1;

/**
 * Assumed worst-case drift between a laptop's monotonic clock and the server
 * clock while extrapolating beyond the nearest sample: 100 ppm, or 6 ms per
 * minute. Ordinary crystals are within about 50 ppm.
 */
export const clockDriftPpm = 100;

/** A sample whose round trip exceeds this multiple of the recent median... */
export const outlierRttFactor = 3;
/** ...plus this slack is an outlier: queueing, not the network path. */
export const outlierRttSlackMs = 20;
/** Fewer accepted round trips than this cannot define "normal". */
export const outlierMinimumHistory = 3;

const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u;

/**
 * Turns one exchange into a sample. `sentAt` and `receivedAt` are monotonic
 * readings taken just before the request and just after the response.
 * Returns null for a negative round trip or an unusable server time.
 */
export function clockSampleFromExchange(exchange: {
  sentAt: number;
  receivedAt: number;
  serverTime: string;
}): ClockSample | null {
  const { sentAt, receivedAt, serverTime } = exchange;
  const rttMs = receivedAt - sentAt;
  if (!Number.isFinite(rttMs) || rttMs < 0) return null;
  if (!utcTimestamp.test(serverTime)) return null;
  const serverTimeMs = Date.parse(serverTime);
  if (!Number.isFinite(serverTimeMs)) return null;
  return {
    at: sentAt + rttMs / 2,
    serverTimeMs,
    uncertaintyMs: Math.ceil(rttMs / 2) + serverTimeResolutionMs,
    rttMs,
  };
}

/** The sample with the lowest round trip, the tightest bound of a burst. */
export function lowestRoundTrip<T extends Pick<ClockSample, 'rttMs'>>(
  samples: readonly T[],
): T | undefined {
  let best: T | undefined;
  for (const sample of samples) {
    if (!best || sample.rttMs < best.rttMs) best = sample;
  }
  return best;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/**
 * True when a round trip is far above the recent ones. Such a sample is not
 * wrong (its bound still holds) but it is loose, and keeping only tight
 * samples keeps the interpolated uncertainty small.
 */
export function isRoundTripOutlier(
  rttMs: number,
  recentRttMs: readonly number[],
): boolean {
  if (recentRttMs.length < outlierMinimumHistory) return false;
  return rttMs > outlierRttFactor * median(recentRttMs) + outlierRttSlackMs;
}

/** Extra uncertainty for using a sample `distanceMs` away from where it was taken. */
export function driftAllowanceMs(distanceMs: number): number {
  return Math.ceil((Math.abs(distanceMs) * clockDriftPpm) / 1_000_000);
}

/**
 * Estimates the server time at `at` from samples sorted by `at`: linear
 * between the two neighbouring samples, the nearest sample beyond either end.
 * The offset (server time minus local position) is what is interpolated, so
 * the local timeline's own rate carries the estimate between samples.
 */
export function estimateServerTime(
  samples: readonly ClockSample[],
  at: number,
): ClockEstimate | null {
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || !last || !Number.isFinite(at)) return null;
  const offset = (sample: ClockSample) => sample.serverTimeMs - sample.at;
  if (at <= first.at)
    return {
      serverTimeMs: at + offset(first),
      uncertaintyMs: first.uncertaintyMs + driftAllowanceMs(first.at - at),
    };
  if (at >= last.at)
    return {
      serverTimeMs: at + offset(last),
      uncertaintyMs: last.uncertaintyMs + driftAllowanceMs(at - last.at),
    };
  let low = 0;
  let high = samples.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (samples[middle]!.at <= at) low = middle;
    else high = middle;
  }
  const before = samples[low]!;
  const after = samples[high]!;
  const span = after.at - before.at;
  const fraction = span > 0 ? (at - before.at) / span : 0;
  return {
    serverTimeMs:
      at + offset(before) + (offset(after) - offset(before)) * fraction,
    uncertaintyMs: Math.max(before.uncertaintyMs, after.uncertaintyMs),
  };
}

/**
 * Keeps at most `max` samples spread over the timeline: always the first and
 * the last, and in each equal slice between them the one with the lowest
 * uncertainty. Input and output are sorted by `at`.
 */
export function thinClockSamples<
  T extends Pick<ClockSample, 'at' | 'uncertaintyMs'>,
>(samples: readonly T[], max: number): T[] {
  if (samples.length <= max) return [...samples];
  if (max <= 0) return [];
  const first = samples[0]!;
  if (max === 1) return [first];
  const last = samples.at(-1)!;
  const slices = max - 2;
  const span = last.at - first.at;
  const picked: (T | undefined)[] = new Array<T | undefined>(slices);
  for (const sample of samples.slice(1, -1)) {
    const index =
      span > 0
        ? Math.min(
            slices - 1,
            Math.floor(((sample.at - first.at) / span) * slices),
          )
        : 0;
    const current = picked[index];
    if (!current || sample.uncertaintyMs < current.uncertaintyMs)
      picked[index] = sample;
  }
  return [
    first,
    ...picked.filter((sample): sample is T => sample !== undefined),
    last,
  ];
}
