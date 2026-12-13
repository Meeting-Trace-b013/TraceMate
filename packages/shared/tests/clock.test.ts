import { describe, expect, it } from 'vitest';
import {
  clockSampleFromExchange,
  driftAllowanceMs,
  estimateServerTime,
  isRoundTripOutlier,
  lowestRoundTrip,
  thinClockSamples,
  type ClockSample,
} from '../src/index.js';

const sample = (
  at: number,
  serverTimeMs: number,
  uncertaintyMs = 10,
  rttMs = 18,
): ClockSample => ({ at, serverTimeMs, uncertaintyMs, rttMs });

describe('clock samples (ADR 010)', () => {
  it('places the server reading at the midpoint with half the round trip as its bound', () => {
    expect(
      clockSampleFromExchange({
        sentAt: 1_000,
        receivedAt: 1_041,
        serverTime: '2026-12-13T10:00:00.000Z',
      }),
    ).toEqual({
      at: 1_020.5,
      serverTimeMs: Date.parse('2026-12-13T10:00:00.000Z'),
      // ceil(41 / 2) plus 1 ms for the server's millisecond resolution.
      uncertaintyMs: 22,
      rttMs: 41,
    });
  });

  it('refuses a negative round trip and anything but a UTC timestamp', () => {
    const base = { sentAt: 10, receivedAt: 20 };
    expect(
      clockSampleFromExchange({
        sentAt: 20,
        receivedAt: 10,
        serverTime: '2026-12-13T10:00:00.000Z',
      }),
    ).toBeNull();
    for (const serverTime of [
      '2026-12-13T12:00:00.000+02:00',
      '2026-12-13 10:00:00Z',
      'yesterday',
      '2026-13-40T10:00:00.000Z',
    ])
      expect(clockSampleFromExchange({ ...base, serverTime })).toBeNull();
  });

  it('keeps the lowest round trip of a burst', () => {
    const burst = [
      sample(1, 0, 30, 58),
      sample(2, 0, 6, 9),
      sample(3, 0, 12, 22),
    ];
    expect(lowestRoundTrip(burst)).toBe(burst[1]);
    expect(lowestRoundTrip([])).toBeUndefined();
  });

  it('rejects a round trip far above the recent median only with enough history', () => {
    expect(isRoundTripOutlier(500, [10, 12])).toBe(false);
    // Median 12: the limit is 3 × 12 + 20 = 56 ms.
    expect(isRoundTripOutlier(56, [10, 12, 14])).toBe(false);
    expect(isRoundTripOutlier(57, [10, 12, 14])).toBe(true);
  });

  it('interpolates the offset linearly between neighbours and keeps the larger bound', () => {
    // Offset 5,000 ms at 0 and 5,010 ms at 1,000: the laptop runs slow.
    const samples = [sample(0, 5_000, 8), sample(1_000, 6_010, 12)];
    expect(estimateServerTime(samples, 500)).toEqual({
      serverTimeMs: 500 + 5_005,
      uncertaintyMs: 12,
    });
    expect(estimateServerTime(samples, 0)).toEqual({
      serverTimeMs: 5_000,
      uncertaintyMs: 8,
    });
  });

  it('uses the nearest sample beyond either end and adds drift for the distance', () => {
    const samples = [sample(10_000, 20_000, 8), sample(20_000, 30_004, 9)];
    // 60 s before the first sample: 100 ppm adds 6 ms.
    expect(estimateServerTime(samples, -50_000)).toEqual({
      serverTimeMs: -50_000 + 10_000,
      uncertaintyMs: 8 + 6,
    });
    expect(estimateServerTime(samples, 80_000)).toEqual({
      serverTimeMs: 80_000 + 10_004,
      uncertaintyMs: 9 + 6,
    });
    expect(driftAllowanceMs(-1)).toBe(1);
    expect(estimateServerTime([], 0)).toBeNull();
    expect(estimateServerTime(samples, Number.NaN)).toBeNull();
  });

  it('thins a long series to an even spread of the tightest samples, keeping both ends', () => {
    const series = Array.from({ length: 100 }, (_, index) =>
      sample(index * 1_000, index * 1_000, index % 7),
    );
    const thinned = thinClockSamples(series, 12);
    expect(thinned).toHaveLength(12);
    expect(thinned[0]).toBe(series[0]);
    expect(thinned.at(-1)).toBe(series.at(-1));
    const offsets = thinned.map((entry) => entry.at);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
    // Each of the ten slices keeps its lowest uncertainty.
    expect(
      thinned.slice(1, -1).every((entry) => entry.uncertaintyMs === 0),
    ).toBe(true);
    expect(thinClockSamples(series.slice(0, 5), 12)).toEqual(
      series.slice(0, 5),
    );
    expect(thinClockSamples(series, 1)).toEqual([series[0]]);
  });
});
