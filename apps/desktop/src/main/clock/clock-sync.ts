/**
 * Clock sync with the server (Task 3.7, FR-026, ADR 010). Main samples
 * `GET /api/v1/time` NTP-style while a microphone lease or a recording is
 * active and maps the server clock onto the local monotonic clock. The
 * recorder asks for an estimate synchronously, so capture never waits for the
 * network.
 *
 * - Sampling: a monotonic reading before the request and after the response.
 *   The server reading applies at their midpoint, with half the round trip
 *   (plus 1 ms resolution) as its uncertainty.
 * - Schedule: a burst of six when activated (the lowest round trip is kept),
 *   then one every 30 seconds. A burst of three after Resume, system resume,
 *   a wall-clock jump or a network recovery, and one sample at Pause. Every
 *   5 seconds after a failure until a sample succeeds again.
 * - One request in flight, with a 2-second timeout. Failures are logged by
 *   outcome class only, once per streak.
 * - The mapping never reads the wall clock: a change to the laptop's time
 *   cannot move it. System sleep starts a new segment, because a monotonic
 *   clock may stop while the laptop sleeps, and no estimate crosses it.
 */
import { serverTimePath } from '@tracemate/contracts';
import {
  clockSampleFromExchange,
  estimateServerTime,
  isRoundTripOutlier,
  lowestRoundTrip,
  type ClockEstimate,
  type ClockSample,
} from '@tracemate/shared';
import type { ApiTransport } from '../api-client';

export const clockSyncDefaults = {
  /** Samples in the burst taken when a lease or recording starts. */
  startBurst: 6,
  /** Samples in the burst after Resume, sleep, a clock jump or reconnection. */
  resampleBurst: 3,
  /** Pause between the requests of one burst. */
  burstSpacingMs: 50,
  /** One sample this long after the previous attempt while active. */
  periodicIntervalMs: 30_000,
  /** The next attempt after a failed one, so a measurement comes back fast. */
  failureRetryMs: 5_000,
  requestTimeoutMs: 2_000,
  /** How often the wall clock is compared with the monotonic clock. */
  jumpCheckIntervalMs: 5_000,
  /** A wall clock that moved this much against the monotonic clock jumped. */
  jumpThresholdMs: 1_000,
  /** Accepted samples kept in memory. The journal keeps its own copy. */
  maxSamples: 512,
  /** Observed round trips that define a normal one for outlier rejection. */
  rttHistory: 16,
} as const;

export type ClockSyncSettings = {
  -readonly [K in keyof typeof clockSyncDefaults]: number;
};

export type ClockSampleReason =
  | 'start'
  | 'periodic'
  | 'resume'
  | 'pause'
  | 'sleep'
  | 'clock_jump'
  | 'network';

export type ClockFailure =
  | 'timeout'
  | 'network'
  | 'configuration'
  | 'signed_out'
  | 'unauthenticated'
  | 'http_error'
  | 'invalid_response';

/** What the log may hold: reasons, outcome classes and rounded numbers. */
export type ClockLogEvent =
  | {
      event: 'sampled';
      reason: ClockSampleReason;
      /** Server minus laptop wall clock, rounded to 10 ms. */
      wallOffsetMs: number;
      rttMs: number;
      uncertaintyMs: number;
    }
  | { event: 'outlier'; reason: ClockSampleReason; rttMs: number }
  | {
      event: 'failed';
      reason: ClockSampleReason;
      outcome: ClockFailure;
      httpStatus: number | null;
    }
  | { event: 'recovered'; failures: number };

/** An accepted sample. `at` is a monotonic reading in milliseconds. */
export interface SyncedClockSample extends ClockSample {
  /** Increments at every system resume. Estimates never cross a segment. */
  segment: number;
}

export interface ClockSyncOptions {
  transport: ApiTransport;
  /** The signed-in account's bearer token, or null when signed out. */
  token: () => Promise<string | null>;
  /** Monotonic clock in milliseconds. */
  monotonicNow?: () => number;
  /** Wall clock in milliseconds since the epoch, for jump detection only. */
  wallNow?: () => number;
  settings?: Partial<ClockSyncSettings>;
  log?: (event: ClockLogEvent) => void;
}

export interface ClockSync {
  /** Starts sampling with a start burst. Repeated calls change nothing. */
  activate(): void;
  /** Stops sampling and cancels a request in flight. Samples are kept. */
  deactivate(): void;
  isActive(): boolean;
  /** Asks for a resample. Ignored while inactive. */
  resample(reason: Exclude<ClockSampleReason, 'start' | 'periodic'>): void;
  /** The system woke: start a new segment and resample. */
  systemResumed(): void;
  /** The server time at a monotonic reading, or null without a usable sample. */
  estimate(monotonicMs: number): ClockEstimate | null;
  /** Accepted samples, oldest first. */
  samples(): readonly SyncedClockSample[];
  onSample(listener: (sample: SyncedClockSample) => void): () => void;
  dispose(): void;
}

function isServerTime(value: unknown): value is { serverTime: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'serverTime' in value &&
    typeof value.serverTime === 'string'
  );
}

export function createClockSync(options: ClockSyncOptions): ClockSync {
  const {
    transport,
    token,
    monotonicNow = () => performance.now(),
    wallNow = () => Date.now(),
    log,
  } = options;
  const settings: ClockSyncSettings = {
    ...clockSyncDefaults,
    ...options.settings,
  };

  const accepted: SyncedClockSample[] = [];
  const recentRtt: number[] = [];
  /** Monotonic readings at which a new segment begins. */
  const breaks: number[] = [];
  const listeners = new Set<(sample: SyncedClockSample) => void>();
  let segment = 0;
  let active = false;
  let disposed = false;
  let running = false;
  let pending: { reason: ClockSampleReason; count: number } | null = null;
  let abort: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let jumpTimer: ReturnType<typeof setInterval> | null = null;
  let wallBase = 0;
  let failures = 0;

  const emitLog = (event: ClockLogEvent) => {
    try {
      log?.(event);
    } catch {
      // Logging never affects sampling.
    }
  };

  function clearTimer() {
    if (timer) clearTimeout(timer);
    timer = null;
  }

  function scheduleNext(delayMs: number) {
    clearTimer();
    if (!active || disposed) return;
    timer = setTimeout(() => {
      timer = null;
      request('periodic', 1);
    }, delayMs);
    timer.unref?.();
  }

  function request(reason: ClockSampleReason, count: number) {
    if (!active || disposed) return;
    // Merge with a waiting request: the larger burst wins.
    if (!pending || count > pending.count) pending = { reason, count };
    void run();
  }

  function wait(delayMs: number, signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      const handle = setTimeout(resolve, delayMs);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(handle);
          resolve();
        },
        { once: true },
      );
    });
  }

  type Attempt =
    | { ok: true; sample: SyncedClockSample }
    | { ok: false; outcome: ClockFailure; httpStatus: number | null };

  async function attempt(signal: AbortSignal): Promise<Attempt> {
    const bearer = await token();
    if (!bearer) return { ok: false, outcome: 'signed_out', httpStatus: null };
    if (signal.aborted)
      return { ok: false, outcome: 'network', httpStatus: null };
    const startSegment = segment;
    const sentAt = monotonicNow();
    const response = await transport({
      method: 'GET',
      path: serverTimePath,
      token: bearer,
      timeoutMs: settings.requestTimeoutMs,
      signal,
    });
    const receivedAt = monotonicNow();
    if (response.kind === 'configuration')
      return { ok: false, outcome: 'configuration', httpStatus: null };
    if (response.kind === 'error')
      return {
        ok: false,
        outcome: response.status === 401 ? 'unauthenticated' : 'http_error',
        httpStatus: response.status,
      };
    if (response.kind !== 'ok')
      return { ok: false, outcome: response.kind, httpStatus: null };
    const sample = isServerTime(response.body)
      ? clockSampleFromExchange({
          sentAt,
          receivedAt,
          serverTime: response.body.serverTime,
        })
      : null;
    // An exchange that straddles a system resume has no usable midpoint.
    if (!sample || segment !== startSegment)
      return { ok: false, outcome: 'invalid_response', httpStatus: null };
    return { ok: true, sample: { ...sample, segment } };
  }

  function accept(
    sample: SyncedClockSample,
    reason: ClockSampleReason,
    observedRtt: readonly number[],
  ) {
    const outlier = isRoundTripOutlier(sample.rttMs, recentRtt);
    // Every observed round trip defines "normal", so a lasting change in the
    // network becomes the new normal instead of being rejected forever.
    recentRtt.push(...observedRtt);
    recentRtt.splice(0, Math.max(0, recentRtt.length - settings.rttHistory));
    if (outlier) {
      emitLog({ event: 'outlier', reason, rttMs: Math.round(sample.rttMs) });
      return;
    }
    accepted.push(sample);
    if (accepted.length > settings.maxSamples) accepted.shift();
    if (reason !== 'periodic') {
      // Laptop wall clock at the midpoint, for the log only.
      const wallAtMidpoint = wallNow() - (monotonicNow() - sample.at);
      emitLog({
        event: 'sampled',
        reason,
        wallOffsetMs:
          Math.round((sample.serverTimeMs - wallAtMidpoint) / 10) * 10,
        rttMs: Math.round(sample.rttMs),
        uncertaintyMs: sample.uncertaintyMs,
      });
    }
    for (const listener of listeners) {
      try {
        listener(sample);
      } catch {
        // A listener never stops sampling.
      }
    }
  }

  async function run(): Promise<void> {
    if (running) return;
    running = true;
    try {
      while (pending && active && !disposed) {
        const { reason, count } = pending;
        pending = null;
        clearTimer();
        const controller = new AbortController();
        abort = controller;
        const successes: SyncedClockSample[] = [];
        let failure: Extract<Attempt, { ok: false }> | null = null;
        for (let index = 0; index < count; index += 1) {
          if (controller.signal.aborted) break;
          if (index > 0) await wait(settings.burstSpacingMs, controller.signal);
          if (controller.signal.aborted) break;
          let result: Attempt;
          try {
            result = await attempt(controller.signal);
          } catch {
            result = { ok: false, outcome: 'network', httpStatus: null };
          }
          if (controller.signal.aborted) break;
          if (result.ok) successes.push(result.sample);
          else {
            failure = result;
            // A refused or signed-out request will not succeed in this burst.
            if (
              result.outcome !== 'timeout' &&
              result.outcome !== 'network' &&
              result.outcome !== 'invalid_response'
            )
              break;
          }
        }
        if (abort === controller) abort = null;
        if (controller.signal.aborted) continue;

        const best = lowestRoundTrip(successes);
        if (best) {
          const recovered = failures > 0;
          if (recovered) emitLog({ event: 'recovered', failures });
          failures = 0;
          accept(
            best,
            reason,
            successes.map((sample) => sample.rttMs),
          );
          // A single sample after an outage gets a proper burst.
          if (recovered && count < settings.resampleBurst && !pending)
            pending = { reason: 'network', count: settings.resampleBurst };
          scheduleNext(settings.periodicIntervalMs);
        } else {
          if (failure && failures === 0)
            emitLog({
              event: 'failed',
              reason,
              outcome: failure.outcome,
              httpStatus: failure.httpStatus,
            });
          failures += 1;
          scheduleNext(settings.failureRetryMs);
        }
      }
    } finally {
      running = false;
    }
  }

  function checkJump() {
    const base = wallNow() - monotonicNow();
    if (Math.abs(base - wallBase) >= settings.jumpThresholdMs) {
      wallBase = base;
      request('clock_jump', settings.resampleBurst);
    }
  }

  function segmentAt(monotonicMs: number) {
    let index = 0;
    while (index < breaks.length && breaks[index]! <= monotonicMs) index += 1;
    return index;
  }

  return {
    activate() {
      if (active || disposed) return;
      active = true;
      wallBase = wallNow() - monotonicNow();
      jumpTimer = setInterval(checkJump, settings.jumpCheckIntervalMs);
      jumpTimer.unref?.();
      request('start', settings.startBurst);
    },
    deactivate() {
      active = false;
      pending = null;
      clearTimer();
      if (jumpTimer) clearInterval(jumpTimer);
      jumpTimer = null;
      abort?.abort();
      abort = null;
    },
    isActive: () => active,
    resample(reason) {
      request(reason, reason === 'pause' ? 1 : settings.resampleBurst);
    },
    systemResumed() {
      breaks.push(monotonicNow());
      segment = breaks.length;
      // A request in flight across the sleep is discarded.
      abort?.abort();
      if (!active) return;
      wallBase = wallNow() - monotonicNow();
      request('sleep', settings.resampleBurst);
    },
    estimate(monotonicMs) {
      const wanted = segmentAt(monotonicMs);
      return estimateServerTime(
        accepted.filter((sample) => sample.segment === wanted),
        monotonicMs,
      );
    },
    samples: () => accepted,
    onSample(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      this.deactivate();
      disposed = true;
      listeners.clear();
    },
  };
}
