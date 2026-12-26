import type { RecordingFinalize } from '@tracemate/contracts';
import { estimateServerTime } from '@tracemate/shared';
import { describe, expect, it } from 'vitest';
import {
  buildManifest,
  manifestClockSamples,
  maxManifestClockSamples,
  type ManifestClockSample,
  type ManifestChunk,
  type ManifestInput,
  type ManifestSession,
} from '../src/main/upload/manifest';

/**
 * The API's own finalization parser. Loaded by a path the desktop typecheck
 * does not follow, because the API module depends on its Fastify type
 * augmentation. Vitest runs the real source.
 */
const apiInputs = '../../api/src/modules/recordings/inputs';
const { readRecordingFinalize } = (await import(apiInputs)) as {
  readRecordingFinalize(value: unknown): RecordingFinalize | undefined;
};

const zero = '2026-12-10T10:00:00.000Z';
const at = (ms: number) => new Date(Date.parse(zero) + ms).toISOString();

const session = (
  id: string,
  startMs: number | null,
  over: Partial<ManifestSession> = {},
): ManifestSession => ({
  id,
  startedAt: startMs === null ? null : at(startMs),
  endedAt: startMs === null ? null : at(startMs + 60_000),
  stopReason: 'user',
  interrupted: false,
  ...over,
});

const chunk = (
  apiSequence: number,
  sessionId: string,
  startOffsetMs: number,
  durationMs = 1_000,
): ManifestChunk => ({ apiSequence, sessionId, startOffsetMs, durationMs });

const input = (over: Partial<ManifestInput>): ManifestInput => ({
  apiStartedAt: zero,
  sessions: [session('a', 0)],
  chunks: [chunk(0, 'a', 0)],
  openPauses: new Set(),
  ...over,
});

function build(over: Partial<ManifestInput>) {
  const result = buildManifest(input(over));
  if (!result.ok) throw new Error('The manifest was refused.');
  return result.manifest;
}

describe('recording manifest', () => {
  it('counts every API sequence, whether or not it uploaded, and sends no clock samples when none were journaled', () => {
    // The builder is given every queue row: uploaded, queued and failed alike.
    const manifest = build({
      chunks: [chunk(0, 'a', 0), chunk(1, 'a', 1_000), chunk(2, 'a', 2_000)],
    });
    expect(manifest).toEqual({
      expectedChunkCount: 3,
      captureGaps: [],
      clockSamples: [],
    });
  });

  it('marks a pause inside one session as paused', () => {
    expect(
      build({ chunks: [chunk(0, 'a', 0), chunk(1, 'a', 4_500)] }).captureGaps,
    ).toEqual([{ startOffsetMs: 1_000, endOffsetMs: 4_500, kind: 'paused' }]);
  });

  it('places two local sessions on the API timeline and names how the first ended', () => {
    const chunks = [
      chunk(0, 'a', 0),
      chunk(1, 'b', 0),
      chunk(2, 'b', 3_000),
      chunk(3, 'c', 0),
    ];
    const sessions = [
      session('a', 0),
      session('b', 10_000, { stopReason: 'device-lost' }),
      session('c', 20_000),
    ];
    expect(build({ chunks, sessions }).captureGaps).toEqual([
      // The participant pressed Stop, then Start.
      { startOffsetMs: 1_000, endOffsetMs: 10_000, kind: 'paused' },
      // A pause within the second session.
      { startOffsetMs: 11_000, endOffsetMs: 13_000, kind: 'paused' },
      // The microphone was lost before the third started.
      { startOffsetMs: 14_000, endOffsetMs: 20_000, kind: 'interrupted' },
    ]);
  });

  it.each([
    ['a crash', { interrupted: true, endedAt: null, stopReason: null }],
    ['a sign-out', { stopReason: 'signed-out' }],
    ['a lost authorization', { stopReason: 'authorization-lost' }],
    ['quitting the app', { stopReason: 'app-quit' }],
    ['a storage failure', { stopReason: 'storage-failed' }],
  ])('marks the gap after %s as interrupted', (_name, ending) => {
    expect(
      build({
        sessions: [session('a', 0, ending), session('b', 5_000)],
        chunks: [chunk(0, 'a', 0), chunk(1, 'b', 0)],
      }).captureGaps,
    ).toEqual([
      { startOffsetMs: 1_000, endOffsetMs: 5_000, kind: 'interrupted' },
    ]);
  });

  it('keeps a pause that lasted until Stop, and invents no end for a crash', () => {
    const chunks = [chunk(0, 'a', 0)];
    expect(build({ chunks, openPauses: new Set(['a']) }).captureGaps).toEqual([
      { startOffsetMs: 1_000, endOffsetMs: 60_000, kind: 'paused' },
    ]);
    expect(
      build({
        chunks,
        openPauses: new Set(['a']),
        sessions: [
          session('a', 0, {
            interrupted: true,
            endedAt: null,
            stopReason: null,
          }),
        ],
      }).captureGaps,
    ).toEqual([]);
  });

  it('keeps gaps ordered and apart when sessions overlap after a clock change', () => {
    const gaps = build({
      sessions: [session('a', 0), session('b', -5_000), session('c', 500)],
      chunks: [
        chunk(0, 'a', 0),
        chunk(1, 'a', 3_000),
        chunk(2, 'b', 0),
        chunk(3, 'c', 0, 200),
      ],
    }).captureGaps;
    expect(gaps).toEqual([
      { startOffsetMs: 1_000, endOffsetMs: 3_000, kind: 'paused' },
    ]);
    for (const [index, gap] of gaps.entries()) {
      expect(gap.startOffsetMs).toBeGreaterThanOrEqual(
        gaps[index - 1]?.endOffsetMs ?? 0,
      );
    }
  });

  it('gives the same bytes for the same rows in any order', () => {
    const sessions = [session('a', 0), session('b', 9_000)];
    const chunks = [
      chunk(0, 'a', 0),
      chunk(1, 'a', 2_000),
      chunk(2, 'b', 0),
      chunk(3, 'b', 1_000),
    ];
    const first = JSON.stringify(build({ sessions, chunks }));
    const second = JSON.stringify(
      build({
        sessions: [...sessions].reverse(),
        chunks: [...chunks].reverse(),
      }),
    );
    expect(second).toBe(first);
  });

  it('carries only offsets and the two contract kinds', () => {
    const manifest = build({
      sessions: [
        session('a', 0, { stopReason: 'device-lost' }),
        session('b', 5_000),
      ],
      chunks: [chunk(0, 'a', 0), chunk(1, 'b', 0)],
    });
    expect(Object.keys(manifest)).toEqual([
      'expectedChunkCount',
      'captureGaps',
      'clockSamples',
    ]);
    expect(Object.keys(manifest.captureGaps[0]!)).toEqual([
      'startOffsetMs',
      'endOffsetMs',
      'kind',
    ]);
    expect(JSON.stringify(manifest)).not.toContain('device');
  });

  it.each([
    ['a hole', [chunk(0, 'a', 0), chunk(2, 'a', 1_000)]],
    ['a start above zero', [chunk(1, 'a', 0)]],
    ['a repeat', [chunk(0, 'a', 0), chunk(0, 'a', 1_000)]],
  ])('refuses API sequences with %s', (_name, chunks) => {
    expect(buildManifest(input({ chunks }))).toEqual({ ok: false });
  });
});

describe('manifest clock samples (Task 3.7)', () => {
  /** A sample whose server time is the API timeline plus a fixed error. */
  const sample = (
    offsetMs: number,
    sessionStartMs: number,
    errorMs = 0,
    uncertaintyMs = 7,
  ): ManifestClockSample => ({
    offsetMs,
    serverTime: at(sessionStartMs + offsetMs + errorMs),
    uncertaintyMs,
  });

  it('places samples by media offset, with the estimate where each session starts', () => {
    const manifest = build({
      sessions: [session('a', 0), session('b', 90_000)],
      chunks: [chunk(0, 'a', 0), chunk(1, 'b', 0)],
      clockSamples: new Map([
        // A pre-roll sample before the first audio informs only offset 0.
        ['a', [sample(30_000, 0, 4), sample(-1_200, 0, 2), sample(60_000, 0)]],
        ['b', [sample(-400, 90_000, 9, 5), sample(30_000, 90_000, 9, 5)]],
      ]),
    });
    expect(manifest.clockSamples).toEqual([
      // Between -1,200 (error 2) and 30,000 (error 4): interpolated at 0.
      {
        offsetMs: 0,
        estimatedServerTime: at(2),
        uncertaintyMs: 7,
      },
      { offsetMs: 30_000, estimatedServerTime: at(30_004), uncertaintyMs: 7 },
      { offsetMs: 60_000, estimatedServerTime: at(60_000), uncertaintyMs: 7 },
      // Session b starts 90 s into the API timeline. Its laptop clock was
      // 9 ms off by then, which the samples say and the start does not.
      { offsetMs: 90_000, estimatedServerTime: at(90_009), uncertaintyMs: 5 },
      { offsetMs: 120_000, estimatedServerTime: at(120_009), uncertaintyMs: 5 },
    ]);
  });

  it('keeps offsets strictly increasing and inside the API timeline', () => {
    const samples = manifestClockSamples(
      Date.parse(zero),
      [session('early', -5_000), session('a', 0), session('none', null)],
      new Map([
        // Its start is before zero and dropped; its sample lands on 0.
        ['early', [sample(5_000, -5_000, 0, 9)]],
        ['a', [sample(0, 0, 0, 3), sample(2_000, 0)]],
        // A session that never captured audio has no place.
        ['none', [sample(500, 0)]],
      ]),
    );
    const offsets = samples.map((entry) => entry.offsetMs);
    expect(offsets).toEqual([0, 2_000]);
    // Two estimates for offset 0, from two sessions: the tighter one is kept.
    expect(samples[0]!.uncertaintyMs).toBe(3);
  });

  /** Where the speech worker puts an offset (ADR 010). */
  const placed = (manifest: RecordingFinalize, offsetMs: number) =>
    estimateServerTime(
      manifest.clockSamples.map((entry) => ({
        at: entry.offsetMs,
        serverTimeMs: Date.parse(entry.estimatedServerTime),
        uncertaintyMs: entry.uncertaintyMs,
        rttMs: 0,
      })),
      offsetMs,
    )!.serverTimeMs - Date.parse(zero);

  it.each([
    ['later', 57],
    ['earlier', -40],
    ['by a wrong laptop clock', 900],
  ])(
    'a second window whose start was corrected (%s) leaves the first one where it was (REC-03)',
    (_name, correctionMs) => {
      const first = {
        sessions: [session('a', 0)],
        chunks: [chunk(0, 'a', 0), chunk(1, 'a', 1_000), chunk(2, 'a', 9_000)],
        clockSamples: new Map([['a', [sample(-200, 0), sample(500, 0)]]]),
      };
      const alone = build(first);
      const both = build({
        sessions: [...first.sessions, session('b', 12_000)],
        chunks: [...first.chunks, chunk(3, 'b', 0), chunk(4, 'b', 1_000)],
        clockSamples: new Map([
          ...first.clockSamples,
          // Its reported start is `correctionMs` after the measured one.
          [
            'b',
            [
              sample(-200, 12_000, -correctionMs),
              sample(1_500, 12_000, -correctionMs),
            ],
          ],
        ]),
      });
      // Every moment of the first window's audio, up to its last.
      for (const offset of [0, 700, 1_999, 9_000, 9_500, 10_000])
        expect(placed(both, offset)).toBe(placed(alone, offset));
      // The second window keeps its own measured time.
      expect(placed(both, 12_000)).toBe(12_000 - correctionMs);
      expect(placed(both, 14_000)).toBe(14_000 - correctionMs);
      expect(readRecordingFinalize(JSON.parse(JSON.stringify(both)))).toEqual(
        both,
      );
    },
  );

  it('keeps a window that never had a clock sample at its own start (REC-03)', () => {
    const manifest = build({
      sessions: [
        session('a', 0, { clockUncertaintyMs: 1_050 }),
        session('b', 12_000, { clockUncertaintyMs: 57 }),
      ],
      chunks: [chunk(0, 'a', 0), chunk(1, 'a', 5_000), chunk(2, 'b', 0)],
      clockSamples: new Map([['b', [sample(-200, 12_000, -50)]]]),
    });
    for (const offset of [0, 900, 5_999])
      expect(placed(manifest, offset)).toBe(offset);
    expect(placed(manifest, 12_000)).toBe(11_950);
    expect(manifest.clockSamples[0]).toEqual({
      offsetMs: 0,
      estimatedServerTime: zero,
      uncertaintyMs: 1_050,
    });
  });

  it('keeps windows apart when they touch and after thinning (REC-03)', () => {
    const many = (startMs: number, errorMs: number) =>
      Array.from({ length: 300 }, (_, index) =>
        sample(index * 1_000 + 500, startMs, errorMs, 4),
      );
    const chunks = (id: string, from: number) =>
      Array.from({ length: 300 }, (_, index) =>
        chunk(from + index, id, index * 1_000),
      );
    const manifest = build({
      sessions: [session('a', 0), session('b', 300_000)],
      chunks: [...chunks('a', 0), ...chunks('b', 300)],
      clockSamples: new Map([
        ['a', many(0, 0)],
        ['b', many(300_000, -57)],
      ]),
    });
    expect(manifest.clockSamples.length).toBeLessThanOrEqual(
      maxManifestClockSamples,
    );
    for (const offset of [0, 299_000, 299_900])
      expect(placed(manifest, offset)).toBe(offset);
    for (const offset of [300_000, 300_400, 599_000])
      expect(placed(manifest, offset)).toBe(offset - 57);
  });

  it('thins a long recording, and the server validation accepts the result', () => {
    const minutes = 8 * 60;
    const long = Array.from({ length: minutes * 2 }, (_, index) =>
      sample(index * 30_000 + 15_000, 0, index % 5, 4 + (index % 3)),
    );
    const manifest = build({
      chunks: [chunk(0, 'a', 0)],
      clockSamples: new Map([['a', long]]),
    });
    expect(manifest.clockSamples).toHaveLength(maxManifestClockSamples);
    const offsets = manifest.clockSamples.map((entry) => entry.offsetMs);
    expect(
      offsets.every((offset, index) => !index || offset > offsets[index - 1]!),
    ).toBe(true);
    expect(offsets[0]).toBe(0);
    expect(offsets.at(-1)).toBe(long.at(-1)!.offsetMs);
    const body = JSON.stringify(manifest);
    expect(body.length).toBeLessThan(256 * 1024);
    // The exact parser the API runs on PUT .../finalization.
    expect(readRecordingFinalize(JSON.parse(body))).toEqual(manifest);
  });
});
