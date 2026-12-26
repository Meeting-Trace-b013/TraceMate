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
import {
  createRecorderService,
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
    await rm(root, { recursive: true, force: true });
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
      mono = 900;
      expect(
        (await recorder.start({ participantId, deviceId: 'default' })).ok,
      ).toBe(true);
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

  it.each([
    ['moves to the press', 'within its uncertainty', 870, 870],
    ['stays as it is', 'by more than its uncertainty', 950, 850],
    ['stays as it is', 'not at all', 800, 850],
  ])(
    'a start that %s when it is earlier than the Host’s press %s',
    async (_result, _case, pressedAt, expected) => {
      const { recorder, clock } = setup(0, {
        authorization: {
          refresh: async () => ({ ok: true, value: identity }),
          currentIdentity: () => identity,
          recordingWindow: () => ({
            startedAt: iso(server + pressedAt),
            meetingId,
          }),
        },
      });
      mono = -500;
      clock.add(-500);
      mono = 900;
      await recorder.start({ participantId, deviceId: 'default' });
      // The estimated start is 850, with an uncertainty of 57 ms.
      play(recorder, 100);
      expect(recorder.snapshot().session).toMatchObject({
        startedAt: iso(server + expected),
        clockUncertaintyMs: 57,
      });
      await recorder.stop('user');
    },
  );

  it('upgrades an offline start when the first sample arrives, before anything is sent', async () => {
    const skewMs = 120_000;
    const { recorder, clock, chunks } = setup(skewMs);
    mono = 900;
    await recorder.start({ participantId, deviceId: 'default' });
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
    mono = 900;
    await recorder.start({ participantId, deviceId: 'default' });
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
    mono = 900;
    await recorder.start({ participantId, deviceId: 'default' });
    play(recorder, 100);
    expect(recorder.snapshot().session).toMatchObject({
      startedAt: iso(server + 850),
      clockUncertaintyMs: 1_050,
    });
    await recorder.stop('user');
  });
});
