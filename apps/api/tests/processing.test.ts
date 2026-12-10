import { describe, expect, it } from 'vitest';
import { stagePercent } from '../src/modules/processing/store.js';
import { missingSequenceRanges } from '../src/modules/recordings/coverage.js';
import { readRecordingFinalize } from '../src/modules/recordings/inputs.js';

describe('recording manifests', () => {
  it('represents sparse receipts as inclusive ranges without expanding large manifests', () => {
    expect(missingSequenceRanges(null, [{ sequence: 1 }])).toEqual([]);
    expect(missingSequenceRanges(0, [])).toEqual([]);
    expect(
      missingSequenceRanges(Number.MAX_SAFE_INTEGER, [
        { sequence: 1 },
        { sequence: 3 },
        { sequence: 4 },
      ]),
    ).toEqual([
      { first: 0, last: 0 },
      { first: 2, last: 2 },
      { first: 5, last: Number.MAX_SAFE_INTEGER - 1 },
    ]);
  });

  it('validates unsigned counts and ordered gap and clock sample offsets', () => {
    const valid = { expectedChunkCount: 1, captureGaps: [], clockSamples: [] };
    expect(readRecordingFinalize(valid)).toEqual(valid);
    expect(
      readRecordingFinalize({ ...valid, expectedChunkCount: -1 }),
    ).toBeUndefined();
    expect(
      readRecordingFinalize({
        ...valid,
        captureGaps: [
          { startOffsetMs: 0, endOffsetMs: 10, kind: 'paused' },
          { startOffsetMs: 5, endOffsetMs: 12, kind: 'interrupted' },
        ],
      }),
    ).toBeUndefined();
    const sample = {
      offsetMs: 1,
      estimatedServerTime: '2026-12-10T00:00:00Z',
      uncertaintyMs: 0,
    };
    expect(
      readRecordingFinalize({ ...valid, clockSamples: [sample] })?.clockSamples,
    ).toEqual([{ ...sample, estimatedServerTime: '2026-12-10T00:00:00.000Z' }]);
    expect(
      readRecordingFinalize({ ...valid, clockSamples: [sample, sample] }),
    ).toBeUndefined();
  });
});

describe('processing progress', () => {
  it('reserves stage boundaries for committed transitions', () => {
    expect(stagePercent('preparing', 1)).toBe(9);
    expect(stagePercent('transcribing', 0.75)).toBe(40);
    expect(stagePercent('validating', 1)).toBe(99);
    expect(() => stagePercent('preparing', NaN)).toThrow(RangeError);
    expect(() => stagePercent('preparing', 1.01)).toThrow(RangeError);
  });
});
