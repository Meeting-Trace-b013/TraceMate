import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../src/main/api-client';
import { createPresenceReporter } from '../src/main/presence/presence-reporter';
import {
  createRecorderService,
  type SavedRecordingChunk,
} from '../src/main/recorder/recorder-service';
import { idleUploadStatus } from '../src/upload';
import { tone } from './fakes/audio';
import { meetingId, participantId, userId } from './fakes/api';
import {
  apiOrigin,
  createHarness,
  firstStart,
  sessionOne,
  settle,
  token,
  type Harness,
} from './fakes/upload-harness';

const identity = Object.freeze({
  apiOrigin,
  accountId: userId,
  meetingId,
  participantId,
});
const scope = { accountId: userId, meetingId, participantId };

type Failure = ApiResponse | 'hang' | 'throw';

/**
 * The real recorder service writing to a real journal, with the real presence
 * reporter reading it. The presence API fails in one of several ways. The
 * microphone is synthetic: deterministic tones in 100 ms batches.
 */
async function recordWhileReporting(failure: Failure, seconds = 12) {
  const h = await createHarness();
  let mono = 0;
  const recorder = createRecorderService({
    store: h.store,
    authorization: {
      refresh: async () => ({ ok: true, value: identity }),
      currentIdentity: () => identity,
    } as never,
    chunkDuration: { ok: true, value: 1_000 },
    monotonicNow: () => mono,
    now: () => Date.parse(firstStart) + mono,
    newSessionId: () => sessionOne,
  });
  const saved: SavedRecordingChunk[] = [];
  recorder.onChunkSaved((chunk) => saved.push(chunk));
  const requests: ApiRequest[] = [];
  const reporter = createPresenceReporter({
    transport: async (request) => {
      requests.push(request);
      if (failure === 'throw') throw new Error('network down');
      if (failure === 'hang') return new Promise<ApiResponse>(() => undefined);
      return failure;
    },
    account: async () => h.account,
    recorder,
    uploads: {
      status: async (input) => ({
        ...idleUploadStatus(input),
        saved: saved.length,
        uploaded: 0,
        waiting: saved.length,
      }),
    },
    muteMode: 'default',
    now: () => Date.now(),
  });
  reporter.start(scope);
  const started = await recorder.start({ participantId, deviceId: 'default' });
  if (!started.ok) throw new Error('The recorder did not start.');

  const statuses: string[] = [];
  for (let second = 0; second < seconds; second += 1) {
    for (let batch = 0; batch < 10; batch += 1) {
      expect(
        recorder.append(
          started.value.sessionId,
          started.value.snapshot.captureGeneration ?? 1,
          tone(1_600, 220 + second * 30),
        ),
      ).toBe(true);
      mono += 100;
      await vi.advanceTimersByTimeAsync(100);
    }
    await settle(() => saved.length >= second + 1, 300);
    statuses.push(recorder.snapshot().status);
  }
  await recorder.stop('user');
  reporter.dispose();
  return { h, saved, statuses, requests, recorder };
}

describe('recording while the presence report fails (FR-019, ADR 005)', () => {
  let open: Harness[] = [];
  beforeEach(() => {
    vi.useFakeTimers({
      now: Date.parse('2026-12-11T10:30:00.000Z'),
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
  });
  afterEach(async () => {
    for (const h of open) await h.dispose();
    open = [];
    vi.useRealTimers();
  });

  const cases: [string, Failure][] = [
    ['no network', { kind: 'network' }],
    ['a timeout', { kind: 'timeout' }],
    ['a server error', { kind: 'error', status: 503, error: null }],
    ['an exception', 'throw'],
    ['a request that never answers', 'hang'],
  ];

  it('captures the same audio with a working report as with none at all', async () => {
    const working = await recordWhileReporting({
      kind: 'ok',
      status: 200,
      body: {},
    });
    open.push(working.h);
    const down = await recordWhileReporting({ kind: 'network' });
    open.push(down.h);
    const shape = (chunks: SavedRecordingChunk[]) =>
      chunks.map(({ sequence, startOffsetMs, durationMs, sha256 }) => ({
        sequence,
        startOffsetMs,
        durationMs,
        sha256,
      }));
    expect(working.saved).toHaveLength(12);
    expect(shape(down.saved)).toEqual(shape(working.saved));
  });

  it.each(cases)(
    'keeps recording and saving every chunk with %s',
    async (_label, failure) => {
      const run = await recordWhileReporting(failure);
      open.push(run.h);
      // The recorder was never paused or stopped by the failing report.
      expect(run.statuses).toEqual(Array(12).fill('recording'));
      expect(run.saved.map((chunk) => chunk.sequence)).toEqual(
        Array.from({ length: 12 }, (_, index) => index),
      );
      expect(run.recorder.snapshot().stopReason).toBe('user');
      expect(run.recorder.snapshot().error).toBeNull();
      // The reports went out on schedule and used the real journal's token.
      expect(run.requests.length).toBeGreaterThan(0);
      for (const request of run.requests) expect(request.token).toBe(token);
      if (failure !== 'hang') {
        // 12 seconds of audio at one report per 5 seconds, plus the start and
        // the change to recording: no burst after a failure.
        expect(run.requests.length).toBeLessThanOrEqual(5);
      } else {
        // A request that never answers is the only one, so nothing overlaps.
        expect(run.requests).toHaveLength(1);
      }
    },
  );
});
