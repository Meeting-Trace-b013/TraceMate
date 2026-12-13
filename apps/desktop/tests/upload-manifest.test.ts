import { describe, expect, it } from 'vitest';
import {
  buildManifest,
  type ManifestChunk,
  type ManifestInput,
  type ManifestSession,
} from '../src/main/upload/manifest';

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
  it('counts every API sequence, whether or not it uploaded, and sends no clock samples', () => {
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
