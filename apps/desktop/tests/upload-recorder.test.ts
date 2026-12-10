import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest } from '../src/main/api-client';
import {
  createRecorderService,
  type SavedRecordingChunk,
} from '../src/main/recorder/recorder-service';
import { tone } from './fakes/audio';
import { meetingId, participantId, userId } from './fakes/api';
import {
  apiOrigin,
  consentId,
  createHarness,
  firstStart,
  scope,
  scopeInput,
  sessionOne,
  settle,
  type Harness,
} from './fakes/upload-harness';

const identity = Object.freeze({
  apiOrigin,
  accountId: userId,
  meetingId,
  participantId,
});

/**
 * The real recorder service writing to a real journal, with the real upload
 * manager reading it and a fake API that can go offline. The microphone is
 * synthetic: deterministic tones fed in 100 ms batches.
 */
async function run(options: {
  uploads: boolean;
  outage?: { fromSecond: number; toSecond: number };
  seconds?: number;
}) {
  const h = await createHarness();
  let mono = 0;
  let offline = false;
  const authorization = {
    refresh: async () => ({ ok: true, value: identity }),
    currentIdentity: () => identity,
  };
  const recorder = createRecorderService({
    store: h.store,
    authorization: authorization as never,
    chunkDuration: { ok: true, value: 1_000 },
    monotonicNow: () => mono,
    now: () => Date.parse(firstStart) + mono,
    newSessionId: () => sessionOne,
  });
  (await h.journal()).recordGrant(scope, consentId, '2026-12-09T23:00:00.000Z');
  const manager = options.uploads
    ? h.manager({
        transport: async (request: ApiRequest) =>
          offline ? { kind: 'network' } : h.api.transport(request),
      })
    : null;
  await manager?.start();
  const saved: SavedRecordingChunk[] = [];
  const syncCalls: number[] = [];
  recorder.onChunkSaved((chunk) => {
    saved.push(chunk);
    // The same call the app makes. It must return before any network work.
    const before = h.api.requests.length;
    manager?.notifyChunk(chunk.sessionId);
    syncCalls.push(h.api.requests.length - before);
  });
  const started = await recorder.start({ participantId, deviceId: 'default' });
  if (!started.ok) throw new Error('The recorder did not start.');
  const startSpy = vi.spyOn(recorder, 'start');

  const statuses: string[] = [];
  const waiting: number[] = [];
  const seconds = options.seconds ?? 6;
  for (let second = 0; second < seconds; second += 1) {
    if (options.outage) {
      if (second === options.outage.fromSecond) offline = true;
      if (second === options.outage.toSecond) offline = false;
    }
    for (let batch = 0; batch < 10; batch += 1) {
      const accepted = recorder.append(
        started.value.sessionId,
        started.value.snapshot.captureGeneration ?? 1,
        tone(1_600, 220 + second * 30),
      );
      expect(accepted).toBe(true);
      mono += 100;
    }
    // The write happens off the capture path. Wait for this second's chunk.
    await settle(() => saved.length >= second + 1, 300);
    await settle(undefined, 12);
    if (options.uploads) {
      waiting.push((await manager!.status(scopeInput)).waiting);
    }
    statuses.push(recorder.snapshot().status);
  }
  await recorder.stop('user');
  offline = false;
  return {
    h,
    recorder,
    manager,
    saved,
    syncCalls,
    statuses,
    waiting,
    startSpy,
  };
}

describe('recorder with the real upload queue', () => {
  let open: Harness[] = [];
  beforeEach(() => {
    vi.useFakeTimers({
      now: Date.parse('2026-12-10T10:30:00.000Z'),
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
  });
  afterEach(async () => {
    for (const h of open) await h.dispose();
    open = [];
    vi.useRealTimers();
  });

  it('keeps recording through a network outage, catches up in order and leaves capture untouched', async () => {
    const control = await run({ uploads: false });
    open.push(control.h);
    const withOutage = await run({
      uploads: true,
      outage: { fromSecond: 1, toSecond: 4 },
    });
    open.push(withOutage.h);

    // Capture is identical with and without uploading: same chunks, offsets,
    // durations and bytes, and the recorder was never paused or restarted.
    const shape = (chunks: SavedRecordingChunk[]) =>
      chunks.map(
        ({
          sequence,
          startOffsetMs,
          durationMs,
          sampleCount,
          byteLength,
          sha256,
        }) => ({
          sequence,
          startOffsetMs,
          durationMs,
          sampleCount,
          byteLength,
          sha256,
        }),
      );
    expect(control.saved).toHaveLength(6);
    expect(shape(withOutage.saved)).toEqual(shape(control.saved));
    expect(withOutage.statuses).toEqual(Array(6).fill('recording'));
    expect(withOutage.syncCalls.every((calls) => calls === 0)).toBe(true);

    // While the network was down the waiting count grew.
    expect(Math.max(...withOutage.waiting)).toBeGreaterThanOrEqual(3);
    expect(withOutage.h.api.stored().length).toBeLessThan(6);

    // Back online, everything uploads once, in sequence order.
    const { h, manager } = withOutage;
    for (let round = 0; round < 15 && h.api.stored().length < 6; round += 1) {
      await settle(undefined, 20);
      await vi.advanceTimersByTimeAsync(61_000);
    }
    await settle(undefined, 20);
    expect(h.api.stored().map((entry) => entry.sequence)).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
    expect(h.api.stored().map((entry) => entry.chunk.startOffsetMs)).toEqual([
      0, 1_000, 2_000, 3_000, 4_000, 5_000,
    ]);
    const seq = h.api
      .puts()
      .map((request) => Number(request.path.split('/').pop()));
    // Order never inverts: every sequence's first send precedes the next one's.
    const firsts = [0, 1, 2, 3, 4, 5].map((s) => seq.indexOf(s));
    expect([...firsts].sort((a, b) => a - b)).toEqual(firsts);
    expect(h.api.sessions.size).toBe(1);
    expect(await manager!.status(scopeInput)).toMatchObject({
      saved: 6,
      uploaded: 6,
      waiting: 0,
      phase: 'idle',
    });
    expect(withOutage.startSpy).not.toHaveBeenCalled();
  });

  it('uploads each chunk during the meeting, not only after Stop', async () => {
    const live = await run({ uploads: true, seconds: 4 });
    open.push(live.h);
    // By the time the recorder stopped, most chunks had already gone.
    expect(live.h.api.stored().length).toBeGreaterThanOrEqual(3);
    expect(live.h.api.posts()).toHaveLength(1);
  });

  it('uploads an Interrupted session after a restart without starting capture', async () => {
    const first = await run({ uploads: false, seconds: 3 });
    open.push(first.h);
    // Simulate a forced exit: reopen the journal, which marks the open
    // session Interrupted only if it was never closed. Reopen after Stop works too.
    await first.h.restart();
    const recorder = createRecorderService({
      store: first.h.store,
      authorization: { refresh: vi.fn(), currentIdentity: () => null } as never,
      chunkDuration: { ok: true, value: 1_000 },
    });
    const start = vi.spyOn(recorder, 'start');
    const append = vi.spyOn(recorder, 'append');
    const manager = first.h.manager();
    await manager.start();
    await settle(() => first.h.api.stored().length === 3);
    expect(first.h.api.stored()).toHaveLength(3);
    expect(start).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(recorder.snapshot().status).toBe('idle');
  });
});
