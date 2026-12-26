/** When a capture's first sample was heard, and what the server may be told. */
import { describe, expect, it } from 'vitest';
import {
  firstSampleHeard,
  sessionStartOn,
} from '../src/main/clock/capture-start';

const heard = (over: Partial<Parameters<typeof firstSampleHeard>[0]> = {}) =>
  firstSampleHeard({
    arrivedAt: 1_000,
    batchMs: 100,
    processedAt: null,
    enabledAt: 0,
    deliveryLatencyMs: 100,
    ...over,
  });

describe('when the first sample was heard (REC-01)', () => {
  it('is within the delivery latency before the batch arrived, without a reference', () => {
    expect(heard()).toEqual({ at: 850, boundMs: 50 });
  });

  it('is never before the capture was enabled, and the bound says so', () => {
    // Enabled at 860: the first sample was heard between 860 and 900.
    expect(heard({ enabledAt: 860 })).toEqual({ at: 880, boundMs: 20 });
    expect(heard({ enabledAt: 900 })).toEqual({ at: 900, boundMs: 0 });
    // A timer that fired early cannot move it before the capture either.
    expect(heard({ enabledAt: 910 })).toEqual({ at: 910, boundMs: 0 });
  });

  it('follows the audio engine, not the arrival, when delivery is late', () => {
    // The engine processed the first sample at 500; the batch waited 400 ms.
    expect(heard({ processedAt: 500 })).toEqual({ at: 450, boundMs: 50 });
    expect(heard({ processedAt: 500, enabledAt: 480 })).toEqual({
      at: 490,
      boundMs: 10,
    });
  });

  it('ignores a reference that cannot be true', () => {
    // Processed before the capture was enabled, or after the batch ended.
    expect(heard({ processedAt: 300, enabledAt: 400 })).toEqual(heard());
    expect(heard({ processedAt: 5_000 })).toEqual(heard());
    expect(heard({ processedAt: Number.NaN })).toEqual(heard());
  });
});

describe('the start a session reports to the server (REC-01, REC-02)', () => {
  const server = 1_000_000;
  const estimate = { serverTimeMs: server + 850, uncertaintyMs: 7 };
  const sample = { at: 850, boundMs: 50 };

  it('is the estimate with both bounds when nothing more is known', () => {
    expect(sessionStartOn(sample, estimate, null)).toEqual({
      startedAtMs: server + 850,
      uncertaintyMs: 57,
    });
  });

  it('keeps an estimate whose whole range is after the consent', () => {
    expect(
      sessionStartOn(sample, estimate, { serverTimeMs: server + 700, at: 750 }),
    ).toEqual({ startedAtMs: server + 850, uncertaintyMs: 57 });
  });

  it.each([
    ['just before the estimate', 820],
    ['at the estimate', 850],
    ['after the estimate but within its bound', 890],
  ])(
    'never reaches before a consent given %s, and still covers the truth',
    (_name, grantedAt) => {
      // The server had recorded the consent by the time this laptop knew, at
      // 800 on its clock, so the first sample is at least that much later.
      const floor = { serverTimeMs: server + grantedAt, at: 800 };
      const start = sessionStartOn(sample, estimate, floor);
      expect(start.startedAtMs - start.uncertaintyMs).toBeGreaterThanOrEqual(
        server + grantedAt,
      );
      // It only narrows the range the estimate already allowed.
      expect(start.startedAtMs + start.uncertaintyMs).toBeGreaterThanOrEqual(
        server + 907,
      );
      expect(start.startedAtMs + start.uncertaintyMs).toBeLessThanOrEqual(
        server + 909,
      );
      expect(start.uncertaintyMs).toBeLessThanOrEqual(57);
    },
  );

  it('does not hide a clock that contradicts the consent', () => {
    // The consent is after everything the estimate allows: the clock is
    // wrong, and the server still decides.
    expect(
      sessionStartOn(sample, estimate, { serverTimeMs: server + 950, at: 800 }),
    ).toEqual({ startedAtMs: server + 850, uncertaintyMs: 57 });
  });

  it('allows for drift when the consent was seen long before the start', () => {
    const hour = 3_600_000;
    // An hour later the laptop's clock may have gained 360 ms on the server.
    const start = sessionStartOn(
      { at: hour, boundMs: 50 },
      { serverTimeMs: server + hour - 300, uncertaintyMs: 7 },
      { serverTimeMs: server, at: 0 },
    );
    expect(start).toEqual({
      startedAtMs: server + hour - 300,
      uncertaintyMs: 57,
    });
  });
});
