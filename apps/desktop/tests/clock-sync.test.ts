import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../src/main/api-client';
import {
  createClockSync,
  type ClockLogEvent,
  type ClockSyncOptions,
} from '../src/main/clock/clock-sync';

const base = Date.parse('2026-12-13T10:00:00.000Z');
const token = 'secret-access-token';

describe('clock sync with the server (Task 3.7)', () => {
  /** Server clock minus the fake monotonic clock, beyond `base`. */
  let serverOffset: number;
  /** The laptop's wall clock error. */
  let wallSkew: number;
  let rtts: number[];
  let failures: ApiResponse[];
  let inFlight: number;
  let maxInFlight: number;
  let requests: ApiRequest[];
  let logs: ClockLogEvent[];

  const monotonicNow = () => Date.now() - base;
  const sleep = (ms: number, signal?: AbortSignal) =>
    new Promise<boolean>((resolve) => {
      const handle = setTimeout(() => resolve(true), ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(handle);
        resolve(false);
      });
    });

  async function transport(request: ApiRequest): Promise<ApiResponse> {
    requests.push(request);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      const rtt = rtts.shift() ?? 20;
      if (!(await sleep(rtt / 2, request.signal))) return { kind: 'network' };
      const serverTime = new Date(Date.now() + serverOffset).toISOString();
      if (!(await sleep(rtt / 2, request.signal))) return { kind: 'network' };
      const failure = failures.shift();
      if (failure) return failure;
      return { kind: 'ok', status: 200, body: { serverTime } };
    } finally {
      inFlight -= 1;
    }
  }

  function setup(overrides: Partial<ClockSyncOptions> = {}) {
    return createClockSync({
      transport,
      token: async () => token,
      monotonicNow,
      wallNow: () => Date.now() + wallSkew,
      log: (event) => logs.push(event),
      ...overrides,
    });
  }

  /** The exact server time at a monotonic reading. */
  const truth = (monotonicMs: number) => base + monotonicMs + serverOffset;

  beforeEach(() => {
    vi.useFakeTimers({
      now: base,
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    serverOffset = 4_321;
    wallSkew = 0;
    rtts = [];
    failures = [];
    inFlight = 0;
    maxInFlight = 0;
    requests = [];
    logs = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('takes a burst of six on activation and keeps the lowest round trip', async () => {
    rtts = [40, 12, 30, 20, 16, 50];
    const clock = setup();
    expect(clock.estimate(0)).toBeNull();
    clock.activate();
    clock.activate();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(requests).toHaveLength(6);
    expect(maxInFlight).toBe(1);
    for (const request of requests)
      expect(request).toMatchObject({
        method: 'GET',
        path: '/api/v1/time',
        token,
        timeoutMs: 2_000,
      });
    expect(clock.samples()).toHaveLength(1);
    expect(clock.samples()[0]).toMatchObject({ rttMs: 12, uncertaintyMs: 7 });
    // The midpoint mapping is exact for a symmetric path. 300 ms is past
    // the sample, which adds 1 ms of drift allowance.
    expect(clock.estimate(300)).toEqual({
      serverTimeMs: truth(300),
      uncertaintyMs: 8,
    });
    expect(logs).toEqual([
      {
        event: 'sampled',
        reason: 'start',
        wallOffsetMs: 4_320,
        rttMs: 12,
        uncertaintyMs: 7,
      },
    ]);
    clock.dispose();
  });

  it('samples every 30 seconds and resamples after Pause and Resume, one request at a time', async () => {
    const clock = setup();
    clock.activate();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests).toHaveLength(6);

    await vi.advanceTimersByTimeAsync(28_000);
    expect(requests).toHaveLength(6);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requests).toHaveLength(7);
    expect(clock.samples()).toHaveLength(2);

    // Requests asked for while one is in flight wait and merge.
    rtts = [400];
    await vi.advanceTimersByTimeAsync(29_500);
    expect(inFlight).toBe(1);
    clock.resample('pause');
    clock.resample('resume');
    clock.resample('resume');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(maxInFlight).toBe(1);
    // The periodic one, then a single burst of three for Resume.
    expect(requests).toHaveLength(8 + 3);
    expect(logs.filter((event) => event.event === 'sampled')).toEqual([
      expect.objectContaining({ reason: 'start' }),
      expect.objectContaining({ reason: 'resume' }),
    ]);

    clock.resample('pause');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests).toHaveLength(12);
    clock.dispose();
  });

  it('interpolates between samples while the laptop clock drifts', async () => {
    const clock = setup();
    clock.activate();
    await vi.advanceTimersByTimeAsync(1_000);
    const first = clock.samples()[0]!;
    // The laptop's monotonic clock runs 100 ppm slow for the next 30 s.
    serverOffset += 3;
    await vi.advanceTimersByTimeAsync(30_000);
    const second = clock.samples()[1]!;
    const middle = (first.at + second.at) / 2;
    expect(clock.estimate(middle)!.serverTimeMs).toBeCloseTo(
      base + middle + 4_321 + 1.5,
      6,
    );
    clock.dispose();
  });

  it('keeps an offline start unmeasured, retries every 5 seconds and bursts on recovery', async () => {
    failures = Array.from({ length: 12 }, () => ({ kind: 'timeout' }) as const);
    const clock = setup();
    clock.activate();
    await vi.advanceTimersByTimeAsync(1_000);
    // A burst of six timeouts: no sample, so the recorder falls back.
    expect(requests).toHaveLength(6);
    expect(clock.estimate(500)).toBeNull();
    expect(logs).toEqual([
      {
        event: 'failed',
        reason: 'start',
        outcome: 'timeout',
        httpStatus: null,
      },
    ]);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(requests).toHaveLength(7);
    // Still failing: logged once per streak.
    expect(logs).toHaveLength(1);

    failures = [];
    await vi.advanceTimersByTimeAsync(5_000);
    expect(logs).toContainEqual({ event: 'recovered', failures: 2 });
    await vi.advanceTimersByTimeAsync(1_000);
    // The single periodic success is followed by a burst of three.
    expect(requests).toHaveLength(8 + 3);
    expect(clock.estimate(500)).not.toBeNull();
    expect(JSON.stringify(logs)).not.toContain(token);
    clock.dispose();
  });

  it('classifies refusals without retrying them within the burst', async () => {
    failures = [{ kind: 'error', status: 401, error: null }];
    const clock = setup();
    clock.activate();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests).toHaveLength(1);
    expect(logs).toEqual([
      {
        event: 'failed',
        reason: 'start',
        outcome: 'unauthenticated',
        httpStatus: 401,
      },
    ]);
    clock.dispose();

    logs = [];
    requests = [];
    const signedOut = setup({ token: async () => null });
    signedOut.activate();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests).toHaveLength(0);
    expect(logs).toEqual([
      {
        event: 'failed',
        reason: 'start',
        outcome: 'signed_out',
        httpStatus: null,
      },
    ]);
    signedOut.dispose();

    logs = [];
    failures = [{ kind: 'ok', status: 200, body: { serverTime: 'later' } }];
    const invalid = setup();
    invalid.activate();
    await vi.advanceTimersByTimeAsync(1_000);
    // A malformed reading is skipped; the rest of the burst still counts.
    expect(invalid.samples()).toHaveLength(1);
    invalid.dispose();
  });

  it('rejects a round trip far above the recent ones', async () => {
    rtts = [10, 10, 10, 10, 10, 10, 10, 200];
    const clock = setup();
    clock.activate();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(clock.samples().map((sample) => sample.rttMs)).toEqual([10, 10]);
    expect(logs).toContainEqual({
      event: 'outlier',
      reason: 'periodic',
      rttMs: 200,
    });
    clock.dispose();
  });

  it('keeps the mapping when the wall clock jumps and resamples', async () => {
    const clock = setup();
    clock.activate();
    await vi.advanceTimersByTimeAsync(1_000);
    const before = clock.estimate(900);
    // Someone moves the laptop clock two minutes ahead.
    wallSkew = 120_000;
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests).toHaveLength(6 + 3);
    expect(clock.estimate(900)!.serverTimeMs).toBe(before!.serverTimeMs);
    expect(clock.estimate(5_900)!.serverTimeMs).toBe(truth(5_900));
    expect(logs.at(-1)).toMatchObject({
      event: 'sampled',
      reason: 'clock_jump',
      wallOffsetMs: 4_320 - 120_000,
    });
    clock.dispose();
  });

  it('starts a new segment after system sleep and never estimates across it', async () => {
    const clock = setup();
    clock.activate();
    await vi.advanceTimersByTimeAsync(1_000);
    const asleepAt = monotonicNow();
    const beforeSleep = clock.estimate(asleepAt - 100)!;
    // A monotonic clock that stopped for a minute: the server moved on.
    serverOffset += 60_000;
    rtts = [400];
    clock.resample('network');
    await vi.advanceTimersByTimeAsync(100);
    // The wake arrives during that request, which is discarded.
    clock.systemResumed();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(clock.samples().map((sample) => sample.segment)).toEqual([0, 1]);
    expect(clock.estimate(asleepAt - 100)).toEqual(beforeSleep);
    const after = monotonicNow();
    expect(clock.estimate(after)!.serverTimeMs).toBe(truth(after));
    expect(logs.at(-1)).toMatchObject({ event: 'sampled', reason: 'sleep' });
    clock.dispose();
  });

  it('does nothing while inactive and cancels a request on deactivate', async () => {
    const clock = setup();
    clock.resample('resume');
    clock.systemResumed();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveLength(0);

    rtts = [1_000];
    clock.activate();
    await vi.advanceTimersByTimeAsync(100);
    clock.deactivate();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.signal?.aborted).toBe(true);
    expect(clock.samples()).toEqual([]);
    clock.dispose();
  });
});
