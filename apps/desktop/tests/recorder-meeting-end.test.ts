/**
 * FIX-03: a remote recorder learns that the leader ended the meeting up to a
 * poll later. Completed chunks wait for a check that began after them, and
 * at a known meeting end the waiting audio is cut there, so no chunk holds
 * audio from after the end and no pre-end chunk is lost to a rejection.
 */
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRecorderService,
  encodeRecordingChunk,
  type CaptureEndReport,
  type MeetingEndResolution,
  type RecorderClock,
  type SavedRecordingChunk,
} from '../src/main/recorder/recorder-service';
import { createRecordingStore } from '../src/main/recorder/recording-store';
import { meetingId, participantId, userId } from './fakes/api';
import { tone } from './fakes/audio';

const identity = Object.freeze({
  apiOrigin: 'https://meet.example',
  accountId: userId,
  meetingId,
  participantId,
});
/** Server time at monotonic zero. The fake clock has no drift. */
const base = Date.parse('2026-12-15T13:04:00.000Z');
const clockBoundMs = 20;
/** The start bound the recorder derives: the clock bound plus half of 100 ms. */
const startBoundMs = clockBoundMs + 50;
const batch = 1_600; // 100 ms at 16 kHz
const signal = tone(16_000 * 12, 330);
const digest = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

const fakeClock: RecorderClock = {
  estimate: (mono) => ({ serverTimeMs: base + mono, uncertaintyMs: 20 }),
  samples: () => [],
  onSample: () => () => undefined,
};

describe('recorder at the meeting end (FIX-03)', () => {
  let root: string;
  let stores: ReturnType<typeof createRecordingStore>[];

  beforeEach(async () => {
    stores = [];
    root = await mkdtemp(join(tmpdir(), 'tracemate-meeting-end-'));
  });
  afterEach(async () => {
    for (const store of stores) await store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  async function setup(options: { clock?: RecorderClock | null } = {}) {
    // The microphone opens 50 ms before the first sample is heard.
    let time = -50;
    const store = createRecordingStore({
      root: join(root, 'recordings'),
      platform: process.platform,
    });
    stores.push(store);
    // What the journal receives when the session closes.
    const finished: { endedAt: string; reason: string }[] = [];
    const openSession = store.openSession.bind(store);
    vi.spyOn(store, 'openSession').mockImplementation((input) => {
      const writer = openSession(input);
      const finish = writer.finish.bind(writer);
      writer.finish = (endedAt, reason, elapsedMs) => {
        finished.push({ endedAt, reason });
        finish(endedAt, reason, elapsedMs);
      };
      return writer;
    });
    const reports: CaptureEndReport[] = [];
    const recorder = createRecorderService({
      store,
      authorization: {
        refresh: async () => ({ ok: true, value: identity }),
        currentIdentity: () => identity,
      },
      chunkDuration: { ok: true, value: 1_000 },
      monotonicNow: () => time,
      now: () => base + time,
      newSessionId: () => '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
      clock: options.clock === null ? undefined : (options.clock ?? fakeClock),
      confirmBeforeWrite: true,
      onCaptureEnded: (report) => reports.push(report),
    });
    const saved: SavedRecordingChunk[] = [];
    recorder.onChunkSaved((chunk) => saved.push(chunk));
    const started = await recorder.start({ participantId, deviceId: 'mic' });
    if (!started.ok) throw new Error('The recorder did not start.');
    const { sessionId } = started.value;
    const generation = started.value.snapshot.captureGeneration ?? 1;
    let fed = 0;
    // The first batch arrives at 150 ms, so its first sample is dated 0 ms
    // (150 − 100 ms of audio − 50 ms delivery). Media offsets and server
    // times then line up with monotonic time, and the batch holding offset x
    // arrives at x + 150 ms.
    time = 150;
    return {
      recorder,
      saved,
      reports,
      finished,
      store,
      get time() {
        return time;
      },
      /**
       * Feeds audio up to `untilOffsetMs`. Each second a poll begins; while
       * the server time is before `endedAtMono` it finds the meeting live.
       */
      feed(untilOffsetMs: number, endedAtMono = Infinity) {
        while (fed * 100 < untilOffsetMs) {
          expect(
            recorder.append(
              sessionId,
              generation,
              signal.subarray(fed * batch, (fed + 1) * batch),
            ),
          ).toBe(true);
          fed += 1;
          time = 150 + fed * 100;
          if ((fed * 100) % 1_000 === 0 && time < endedAtMono)
            recorder.confirmCapture(identity, time);
        }
      },
      startedAt: () => recorder.snapshot().session?.startedAt ?? null,
    };
  }

  const ended =
    (endedAt: number) => async (): Promise<MeetingEndResolution> => ({
      kind: 'ended',
      endedAt: new Date(endedAt).toISOString(),
    });
  const samplesAt = (fromMs: number, toMs: number) =>
    signal.subarray(fromMs * 16, toMs * 16);

  it('writes a completed chunk only after a check that began after it', async () => {
    const h = await setup();
    h.feed(1_000, 0); // no live check yet
    await vi.waitFor(() =>
      expect(h.recorder.snapshot().status).toBe('recording'),
    );
    expect(h.saved).toHaveLength(0);
    // Chunk 0 filled when the batch ending at 1,000 ms arrived, at 1,050 ms.
    // A check that began before that releases nothing.
    h.recorder.confirmCapture(identity, 1_049);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.saved).toHaveLength(0);
    // One that began at or after it releases it.
    h.recorder.confirmCapture(identity, 1_050);
    await vi.waitFor(() => expect(h.saved).toHaveLength(1));
    // Another participant's identity never releases audio.
    h.feed(2_000, 0);
    h.recorder.confirmCapture({ ...identity }, 5_000);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.saved).toHaveLength(1);
    await h.recorder.stop('user');
    expect(h.saved.map((chunk) => chunk.sequence)).toEqual([0, 1]);
  });

  for (const delayMs of [500, 1_000, 2_000]) {
    it(`cuts at the end when the end is seen ${delayMs} ms late, mid-chunk`, async () => {
      const h = await setup();
      const startedAt = base;
      // The leader ends the meeting 2.5 s into the recording.
      const endOffset = 2_500;
      h.feed(endOffset + delayMs, endOffset);
      expect(Date.parse(h.startedAt()!)).toBe(startedAt);
      await h.recorder.stop(
        'authorization-lost',
        undefined,
        undefined,
        ended(startedAt + endOffset),
      );

      const cut = endOffset - startBoundMs;
      expect(h.saved.map((chunk) => chunk.sequence)).toEqual([0, 1, 2]);
      const last = h.saved.at(-1)!;
      expect(last).toMatchObject({
        startOffsetMs: 2_000,
        durationMs: cut - 2_000,
        sampleCount: (cut - 2_000) * 16,
      });
      expect(last.sha256).toBe(
        digest(encodeRecordingChunk(samplesAt(2_000, cut))),
      );
      // Nothing written ends after the server's end, the rule the API checks.
      for (const chunk of h.saved)
        expect(
          startedAt + chunk.startOffsetMs + chunk.durationMs,
        ).toBeLessThanOrEqual(startedAt + endOffset);
      expect(h.reports).toEqual([
        expect.objectContaining({
          stopReason: 'authorization-lost',
          meetingEnd: 'ended',
          cutBasis: 'measured',
          cutMarginMs: startBoundMs,
          trimmedChunks: 1,
          // Whole chunks that began after the cut.
          droppedChunks: Math.floor((endOffset + delayMs - 1) / 1_000) - 2,
          removedMs: delayMs + startBoundMs,
          finalSequence: 2,
          finalDurationMs: cut - 2_000,
        }),
      ]);
    });
  }

  it('cuts the chunk that ends on the meeting end and drops the next', async () => {
    const h = await setup();
    const startedAt = base;
    h.feed(2_600, 2_000);
    await h.recorder.stop(
      'authorization-lost',
      undefined,
      undefined,
      ended(startedAt + 2_000),
    );
    // Chunk 1 ends on the end, but no check after it saw the meeting live,
    // so it keeps only what its bound proves was before the end.
    expect(
      h.saved.map(({ sequence, durationMs }) => [sequence, durationMs]),
    ).toEqual([
      [0, 1_000],
      [1, 1_000 - startBoundMs],
    ]);
    expect(h.reports[0]).toMatchObject({ trimmedChunks: 1, droppedChunks: 1 });
  });

  it('keeps a chunk whole when a live check began after it, even inside the bound', async () => {
    const h = await setup();
    const startedAt = base;
    h.feed(2_000, 1_500);
    // A poll that began at 2,060 ms, after chunk 1 filled at 2,050 ms, still
    // found the meeting live: chunk 1 was captured before any end.
    h.recorder.confirmCapture(identity, 2_060);
    await vi.waitFor(() => expect(h.saved).toHaveLength(2));
    h.feed(2_300);
    // The meeting ended at 2,065 ms, so the cut lies at 1,995 ms.
    await h.recorder.stop(
      'authorization-lost',
      undefined,
      undefined,
      ended(startedAt + 2_065),
    );
    // Chunk 1 stays whole; chunk 2 began after the cut and is dropped.
    expect(
      h.saved.map(({ sequence, durationMs }) => [sequence, durationMs]),
    ).toEqual([
      [0, 1_000],
      [1, 1_000],
    ]);
    expect(h.reports[0]).toMatchObject({ trimmedChunks: 0, droppedChunks: 1 });
  });

  it('uses the start bound without a server clock sample', async () => {
    const h = await setup({ clock: null });
    const startedAt = base;
    h.feed(3_400, 3_000);
    await h.recorder.stop(
      'authorization-lost',
      undefined,
      undefined,
      ended(startedAt + 3_200),
    );
    // Laptop clock: 1,000 ms assumed plus half the delivery bound.
    expect(h.saved.at(-1)).toMatchObject({ sequence: 2, durationMs: 150 });
    expect(h.reports[0]).toMatchObject({
      cutBasis: 'nominal',
      cutMarginMs: 1_050,
    });
  });

  it('writes everything as captured when the end is unknown or the meeting is live', async () => {
    for (const kind of ['unknown', 'live'] as const) {
      const h = await setup();
      h.feed(2_500, 1_000);
      await h.recorder.stop(
        'authorization-lost',
        undefined,
        undefined,
        async () => ({
          kind,
        }),
      );
      // The API, not the laptop, then refuses any audio after an end it has.
      expect(
        h.saved.map(({ sequence, durationMs }) => [sequence, durationMs]),
      ).toEqual([
        [0, 1_000],
        [1, 1_000],
        [2, 500],
      ]);
      expect(h.reports.at(-1)).toMatchObject({
        meetingEnd: kind,
        cutBasis: null,
        trimmedChunks: 0,
        droppedChunks: 0,
      });
      await h.store.close();
      stores.splice(stores.indexOf(h.store), 1);
      await rm(join(root, 'recordings'), { recursive: true, force: true });
    }
  });

  it('never treats a withdrawal or another stop as a meeting end', async () => {
    const h = await setup();
    h.feed(1_500, 0);
    // A consent decision passes no meeting-end source (see meeting-end.ts).
    await h.recorder.stop('authorization-lost');
    expect(h.saved.map((chunk) => chunk.durationMs)).toEqual([1_000, 500]);
    expect(h.reports[0]).toMatchObject({ meetingEnd: 'not_checked' });
  });

  it('resolves the end once for repeated end notifications', async () => {
    const h = await setup();
    const startedAt = base;
    h.feed(1_800, 1_000);
    const source = vi.fn(ended(startedAt + 1_500));
    const first = h.recorder.stop(
      'authorization-lost',
      undefined,
      undefined,
      source,
    );
    const second = h.recorder.stop(
      'authorization-lost',
      undefined,
      undefined,
      source,
    );
    await Promise.all([first, second]);
    await h.recorder.stop('authorization-lost', undefined, undefined, source);
    expect(source).toHaveBeenCalledTimes(1);
    expect(h.reports).toHaveLength(1);
    expect(h.saved.map((chunk) => chunk.sequence)).toEqual([0, 1]);
  });

  it('ends the journaled session at the cut, not after the meeting end', async () => {
    const h = await setup();
    const startedAt = base;
    h.feed(4_000, 2_000);
    await h.recorder.stop(
      'authorization-lost',
      undefined,
      undefined,
      ended(startedAt + 2_500),
    );
    // A trailing pause in the manifest is then never measured past the end.
    expect(h.finished).toEqual([
      {
        endedAt: new Date(startedAt + 2_500 - startBoundMs).toISOString(),
        reason: 'authorization-lost',
      },
    ]);
    expect(h.recorder.snapshot().recordedMs).toBe(2_500 - startBoundMs);
  });
});
