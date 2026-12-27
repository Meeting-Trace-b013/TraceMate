/**
 * The recorder's use of the measured server clock (Task 3.7, ADR 010): the
 * session start sent to the API, journaled samples by media offset, the
 * upgrade of an offline start and the session end on the same clock.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { estimateServerTime } from '@tracemate/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncedClockSample } from '../src/main/clock/clock-sync';
import type { MuteDetectorEvent } from '../src/main/mute/detector';
import { createRecordingPolicyController } from '../src/main/mute/policy-controller';
import {
  createRecorderService,
  encodeRecordingChunk,
  type RecorderClock,
  type RecorderServiceOptions,
  type SavedRecordingChunk,
} from '../src/main/recorder/recorder-service';
import { createRecordingStore } from '../src/main/recorder/recording-store';
import { meetingId, participantId, userId } from './fakes/api';
import { tone } from './fakes/audio';

const sessionId = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const identity = {
  apiOrigin: 'https://meet.example',
  accountId: userId,
  meetingId,
  participantId,
};
/** The server's clock at monotonic zero. */
const server = Date.parse('2026-12-13T10:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

function fakeClock() {
  const samples: SyncedClockSample[] = [];
  const listeners = new Set<(sample: SyncedClockSample) => void>();
  const clock: RecorderClock & {
    add(at: number, uncertaintyMs?: number): void;
  } = {
    samples: () => samples,
    estimate: (at) => estimateServerTime(samples, at),
    onSample(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    add(at, uncertaintyMs = 6) {
      const sample = {
        at,
        serverTimeMs: server + at,
        uncertaintyMs,
        rttMs: 10,
        segment: 0,
      };
      samples.push(sample);
      for (const listener of listeners) listener(sample);
    },
  };
  return clock;
}

describe('recorder start time from the server clock (Task 3.7)', () => {
  let root: string;
  let stores: ReturnType<typeof createRecordingStore>[];
  let mono: number;

  beforeEach(async () => {
    stores = [];
    mono = 0;
    root = await mkdtemp(join(tmpdir(), 'tracemate-recorder-clock-'));
  });

  afterEach(async () => {
    for (const store of stores) await store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  function setup(
    skewMs: number,
    overrides: Partial<RecorderServiceOptions> = {},
  ) {
    const store = createRecordingStore({
      root: join(root, 'recordings'),
      platform: process.platform,
    });
    stores.push(store);
    const clock = fakeClock();
    const recorder = createRecorderService({
      store,
      authorization: {
        refresh: async () => ({ ok: true, value: identity }),
        currentIdentity: () => identity,
      },
      chunkDuration: { ok: true, value: 1_000 },
      monotonicNow: () => mono,
      // The laptop's own wall clock is wrong by `skewMs`.
      now: () => server + mono + skewMs,
      newSessionId: () => sessionId,
      clock,
      ...overrides,
    });
    const chunks: SavedRecordingChunk[] = [];
    recorder.onChunkSaved((chunk) => chunks.push(chunk));
    return { recorder, clock, chunks, store };
  }

  /** Delivers 100 ms batches in real time on the monotonic clock. */
  function play(recorder: ReturnType<typeof setup>['recorder'], ms: number) {
    for (let elapsed = 0; elapsed < ms; elapsed += 100) {
      mono += 100;
      expect(recorder.append(sessionId, 1, tone(1_600, 440))).toBe(true);
    }
  }

  function journal() {
    return new DatabaseSync(join(root, 'recordings/v1/journal.sqlite'), {
      readOnly: true,
    });
  }

  it.each([
    ['ahead', 120_000],
    ['behind', -120_000],
  ])(
    'sends the measured start from a laptop two minutes %s and journals samples by media offset',
    async (_label, skewMs) => {
      const { recorder, clock, chunks } = setup(skewMs);
      // A sample from the start burst, before the session opens.
      mono = -500;
      clock.add(-500);
      mono = 700;
      expect(
        (await recorder.start({ participantId, deviceId: 'default' })).ok,
      ).toBe(true);
      mono = 900;
      play(recorder, 100);
      // The first batch arrived at 1,000: its first sample was captured at
      // 1,000 − 100 − 50 = 850 on the monotonic clock.
      const startedAt = iso(server + 850);
      expect(recorder.snapshot().session).toMatchObject({
        startedAt,
        // 6 ms sample bound, 1 ms drift over 1.35 s, 50 ms delivery bound.
        clockUncertaintyMs: 57,
      });
      expect(recorder.clockPending(sessionId)).toBeNull();

      play(recorder, 2_000);
      clock.add(mono - 5);
      play(recorder, 500);
      await recorder.stop('user');
      expect(chunks.length).toBeGreaterThan(1);

      using db = journal();
      expect(
        db
          .prepare(
            'SELECT started_at, clock_uncertainty_ms, clock_source, ended_at FROM recording_sessions',
          )
          .get(),
      ).toEqual({
        started_at: startedAt,
        clock_uncertainty_ms: 57,
        clock_source: 'measured',
        // The end is on the same clock as the start, not the laptop's.
        ended_at: iso(server + mono),
      });
      expect(
        db
          .prepare(
            'SELECT offset_ms, server_time, uncertainty_ms, rtt_ms FROM recording_clock_samples ORDER BY offset_ms',
          )
          .all(),
      ).toEqual([
        {
          offset_ms: -1_350,
          server_time: iso(server - 500),
          uncertainty_ms: 6,
          rtt_ms: 10,
        },
        {
          offset_ms: 3_000 - 5 - 850,
          server_time: iso(server + 3_000 - 5),
          uncertainty_ms: 6,
          rtt_ms: 10,
        },
      ]);
      expect(
        db
          .prepare(
            'SELECT captured_at FROM recording_chunks WHERE sequence = 1',
          )
          .get(),
      ).toEqual({ captured_at: iso(server + 850 + 1_000) });
    },
  );

  /** The consent gate with a server time it had seen by `at`. */
  const authorizedSince = (serverTimeMs: number, at: number) => ({
    refresh: async () => ({ ok: true as const, value: identity }),
    currentIdentity: () => identity,
    captureFloor: () => ({ serverTimeMs, at }),
  });

  it.each([
    ['at once', 0],
    ['20 ms late', 20],
    ['100 ms late', 100],
    ['400 ms late', 400],
  ])(
    'a start never reaches before a consent the microphone opened right after, with audio delivered %s',
    async (_case, lateMs) => {
      // The server recorded it at 820 and this laptop saw that at once.
      const { recorder, clock } = setup(0, {
        authorization: authorizedSince(server + 820, 820),
      });
      mono = -500;
      clock.add(-500);
      mono = 820;
      await recorder.start({ participantId, deviceId: 'default' });
      mono = 920 + lateMs;
      play(recorder, 100);
      const session = recorder.snapshot().session!;
      const startedAt = Date.parse(session.startedAt!) - server;
      const bound = session.clockUncertaintyMs!;
      // What the server checks (ADR 018).
      expect(startedAt - bound).toBeGreaterThanOrEqual(820);
      // Every moment the first sample can have been heard stays in the range.
      expect(startedAt + bound).toBeGreaterThanOrEqual(820 + lateMs);
      expect(bound).toBeLessThanOrEqual(57);
      await recorder.stop('user');
    },
  );

  it('a start that contradicts the Host’s press by more than its uncertainty stays as it is', async () => {
    const { recorder, clock } = setup(0, {
      authorization: authorizedSince(server + 950, 700),
    });
    mono = -500;
    clock.add(-500);
    mono = 700;
    await recorder.start({ participantId, deviceId: 'default' });
    mono = 900;
    play(recorder, 100);
    expect(recorder.snapshot().session).toMatchObject({
      startedAt: iso(server + 850),
      clockUncertaintyMs: 57,
    });
    await recorder.stop('user');
  });

  it('never dates the first sample before the capture was opened (REC-01)', async () => {
    const { recorder, clock } = setup(0);
    mono = -500;
    clock.add(-500);
    mono = 900;
    await recorder.start({ participantId, deviceId: 'default' });
    // It arrives as soon as it can: the first sample was heard at 900.
    play(recorder, 100);
    expect(recorder.snapshot().session).toMatchObject({
      startedAt: iso(server + 900),
      clockUncertaintyMs: 7,
    });
    await recorder.stop('user');
  });

  /** A meeting app whose mute state the test sets. */
  function scriptedMute() {
    let tell: (event: MuteDetectorEvent) => void = () => undefined;
    const observe = (state: 'muted' | 'unmuted') =>
      tell({ type: 'observation', state, reason: 'Test.', observedAt: mono });
    const createPolicy = () =>
      createRecordingPolicyController({
        resumeSettleMs: 0,
        now: () => mono,
        detectors: [
          {
            id: 'script',
            kind: 'desktop-meeting-app',
            label: 'Script',
            start: async () => observe('unmuted'),
            stop: async () => undefined,
            subscribe: (listener) => ((tell = listener), () => undefined),
          },
        ],
      });
    return { observe, createPolicy };
  }

  it('dates audio that was delivered late from the audio engine, and a resumed stretch too (REC-01, REC-04)', async () => {
    const { observe, createPolicy } = scriptedMute();
    const { recorder, clock, chunks } = setup(120_000, { createPolicy });
    const wall = () => server + mono + 120_000;
    clock.add(0);
    mono = 100;
    await recorder.start({ participantId, deviceId: 'default' });
    // The engine processed the first sample at 300. Its batch was ready at
    // 400 and reached main at 1,100, because something was busy.
    mono = 1_100;
    const processedAt = wall() - 800;
    expect(recorder.append(sessionId, 1, tone(1_600, 440), processedAt)).toBe(
      true,
    );
    // Heard between 200 and 300, on the server's clock.
    expect(recorder.snapshot().session).toMatchObject({
      startedAt: iso(server + 250),
      clockUncertaintyMs: 57,
    });

    mono = 2_000;
    observe('muted');
    expect(recorder.snapshot().status).toBe('paused');
    mono = 5_000;
    observe('unmuted');
    await vi.waitFor(() =>
      expect(recorder.snapshot().status).toBe('recording'),
    );
    // Processed from 5,200 on, and again 700 ms late.
    mono = 6_000;
    expect(recorder.append(sessionId, 2, tone(1_600, 440), wall() - 800)).toBe(
      true,
    );
    await recorder.stop('user');
    await vi.waitFor(() => expect(chunks).toHaveLength(2));
    // Heard between 5,100 and 5,200: the mute keeps its length.
    expect(chunks.map((chunk) => chunk.startOffsetMs)).toEqual([0, 4_900]);
    expect(chunks.map((chunk) => chunk.sampleCount)).toEqual([1_600, 1_600]);
  });

  it('keeps nothing heard after the meeting end when a resumed stretch is placed less precisely than the first (REC-04)', async () => {
    const { observe, createPolicy } = scriptedMute();
    const { recorder, clock, chunks } = setup(0, {
      createPolicy,
      confirmBeforeWrite: true,
    });
    clock.add(0);
    mono = 100;
    await recorder.start({ participantId, deviceId: 'default' });
    // Delivered at once: placed exactly.
    play(recorder, 100);
    mono = 1_000;
    observe('muted');
    mono = 2_000;
    observe('unmuted');
    await vi.waitFor(() =>
      expect(recorder.snapshot().status).toBe('recording'),
    );
    // Heard from 2,100 at the latest and placed at 2,050.
    mono = 2_200;
    for (let batch = 0; batch < 8; batch += 1) {
      expect(recorder.append(sessionId, 2, tone(1_600, 440))).toBe(true);
      mono += 100;
    }
    await recorder.stop(
      'authorization-lost',
      undefined,
      undefined,
      async () => ({
        kind: 'ended',
        endedAt: iso(server + 2_600),
      }),
    );
    const last = chunks.at(-1)!;
    // Whenever its first sample was heard, 2,100 included, it ends in time.
    expect(2_100 + last.sampleCount / 16).toBeLessThanOrEqual(2_600);
    expect(last.sampleCount / 16).toBeGreaterThan(400);
  });

  it('waits before the microphone opens when a new consent must fit an earlier session’s wider bound (REC-02)', async () => {
    const waits: number[] = [];
    const { recorder, store, clock } = setup(0, {
      authorization: {
        ...authorizedSince(server + 5_000, 5_010),
        consentId: () => 'new-consent',
      },
      wait: async (ms) => {
        waits.push(ms);
        mono += ms;
      },
    });
    await store.initialize();
    // The participant's first session, under an earlier consent.
    const earlier = store.openSession({
      ...identity,
      id: '11111111-2222-4333-8444-555555555555',
      openedAt: iso(server),
      chunkDurationMs: 1_000,
      consentId: 'old-consent',
    });
    await earlier.writeChunk(
      {
        sequence: 0,
        startOffsetMs: 0,
        durationMs: 100,
        sampleCount: 1_600,
        startedAt: iso(server),
        clockUncertaintyMs: 180,
        clockSource: 'measured',
      },
      encodeRecordingChunk(tone(1_600, 440)),
    );
    earlier.finish(iso(server + 100), 'authorization-lost');
    clock.add(4_000);
    mono = 5_020;
    expect(
      (await recorder.start({ participantId, deviceId: 'default' })).ok,
    ).toBe(true);
    expect(waits).toHaveLength(1);
    play(recorder, 100);
    // The server judges it with the first session's 180 ms.
    expect(
      Date.parse(recorder.snapshot().session!.startedAt!) - 180,
    ).toBeGreaterThanOrEqual(server + 5_000);
    // Not longer than that needs.
    expect(waits[0]).toBeLessThanOrEqual(180);
    await recorder.stop('user');
  });

  it('does not wait for a first session or an unchanged consent', async () => {
    const wait = vi.fn(async () => undefined);
    const { recorder } = setup(0, {
      authorization: {
        ...authorizedSince(server + 890, 895),
        consentId: () => 'consent',
      },
      wait,
    });
    mono = 900;
    await recorder.start({ participantId, deviceId: 'default' });
    play(recorder, 100);
    await recorder.stop('user');
    expect(wait).not.toHaveBeenCalled();
  });

  it('refuses a correction once the queue was told to go on with the start (REC-04)', async () => {
    const { recorder, clock, chunks } = setup(500, {
      measuredStartWaitMs: 2_000,
    });
    mono = 700;
    await recorder.start({ participantId, deviceId: 'default' });
    mono = 900;
    play(recorder, 2_200);
    await vi.waitFor(() => expect(chunks).toHaveLength(2));
    // The wait is over: a chunk may already be on its way with this start.
    expect(recorder.clockPending(sessionId)).toBeNull();
    clock.add(mono);
    play(recorder, 100);
    await recorder.stop('user');
    using db = journal();
    expect(
      db
        .prepare('SELECT started_at, clock_source FROM recording_sessions')
        .get(),
    ).toEqual({ started_at: iso(server + 500 + 850), clock_source: 'assumed' });
  });

  it('upgrades an offline start when the first sample arrives, before anything is sent', async () => {
    const skewMs = 120_000;
    const { recorder, clock, chunks } = setup(skewMs);
    mono = 700;
    await recorder.start({ participantId, deviceId: 'default' });
    mono = 900;
    play(recorder, 100);
    // No sample: the laptop's clock, with the wider bound.
    expect(recorder.snapshot().session).toMatchObject({
      startedAt: iso(server + skewMs + 850),
      clockUncertaintyMs: 1_050,
    });
    // The upload queue waits for a measured start, a second at a time.
    expect(recorder.clockPending(sessionId)).toBe(1_000);
    expect(recorder.clockPending('another-session')).toBeNull();
    play(recorder, 1_000);
    await vi.waitFor(() => expect(chunks).toHaveLength(1));

    clock.add(mono);
    await vi.waitFor(() =>
      expect(recorder.snapshot().session).toMatchObject({
        startedAt: iso(server + 850),
        clockUncertaintyMs: 57,
      }),
    );
    expect(recorder.clockPending(sessionId)).toBeNull();

    // Later chunks are written with the new start without a conflict.
    play(recorder, 1_500);
    await recorder.stop('user');
    expect(recorder.snapshot().error).toBeNull();
    using db = journal();
    expect(
      db
        .prepare(
          'SELECT started_at, clock_uncertainty_ms, clock_source FROM recording_sessions',
        )
        .get(),
    ).toEqual({
      started_at: iso(server + 850),
      clock_uncertainty_ms: 57,
      clock_source: 'measured',
    });
    // The chunk written before the upgrade now has the measured time too.
    expect(
      db
        .prepare(
          'SELECT sequence, captured_at FROM recording_chunks ORDER BY sequence',
        )
        .all(),
    ).toEqual([
      { sequence: 0, captured_at: iso(server + 850) },
      { sequence: 1, captured_at: iso(server + 850 + 1_000) },
      { sequence: 2, captured_at: iso(server + 850 + 2_000) },
    ]);
    expect(
      db.prepare('SELECT offset_ms FROM recording_clock_samples').all(),
    ).toEqual([{ offset_ms: 2_000 - 850 }]);
  });

  it('keeps the laptop start once the upload queue has used it, and stops waiting after the limit', async () => {
    const skewMs = -90_000;
    const { recorder, clock, chunks } = setup(skewMs, {
      measuredStartWaitMs: 5_000,
    });
    mono = 700;
    await recorder.start({ participantId, deviceId: 'default' });
    mono = 900;
    play(recorder, 1_100);
    await vi.waitFor(() => expect(chunks).toHaveLength(1));
    const assumed = iso(server + skewMs + 850);

    // The queue gave up waiting and drafted the API session with it.
    {
      using db = new DatabaseSync(join(root, 'recordings/v1/journal.sqlite'), {
        timeout: 2_000,
      });
      db.exec('PRAGMA foreign_keys = ON');
      db.prepare(
        `INSERT INTO upload_sessions
          (api_origin, account_id, meeting_id, participant_id, consent_id,
           idempotency_key, anchor_session_id, started_at, clock_uncertainty_ms, mute_mode)
         VALUES (?, ?, ?, ?, 'consent', 'key', ?, ?, 1050, 'default')`,
      ).run(
        identity.apiOrigin,
        userId,
        meetingId,
        participantId,
        sessionId,
        assumed,
      );
    }
    play(recorder, 4_000);
    expect(recorder.clockPending(sessionId)).toBeNull();
    clock.add(mono);
    play(recorder, 500);
    await recorder.stop('user');

    using db = journal();
    expect(
      db
        .prepare('SELECT started_at, clock_source FROM recording_sessions')
        .get(),
    ).toEqual({ started_at: assumed, clock_source: 'assumed' });
    // The sample is still journaled for the manifest.
    expect(
      db.prepare('SELECT count(*) AS n FROM recording_clock_samples').get(),
    ).toEqual({ n: 1 });
  });

  it('records without a clock exactly as before, from the laptop clock', async () => {
    const { recorder } = setup(0, { clock: undefined });
    mono = 700;
    await recorder.start({ participantId, deviceId: 'default' });
    mono = 900;
    play(recorder, 100);
    expect(recorder.snapshot().session).toMatchObject({
      startedAt: iso(server + 850),
      clockUncertaintyMs: 1_050,
    });
    await recorder.stop('user');
  });
});
