import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createChunkStore,
  type ChunkStore,
} from '../src/main/recorder/chunk-store';
import { readChunkDurationMs } from '../src/main/recorder/config';

import {
  createRecorderService,
  encodeRecordingChunk,
  type RecorderServiceOptions,
  type SavedRecordingChunk,
} from '../src/main/recorder/recorder-service';
import type { RecorderSnapshot } from '../src/recorder';
import { otherUserId, participantId, userId } from './fakes/api';
import { tone } from './fakes/audio';

const sessionId = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const clock = Date.parse('2026-12-08T10:00:00.000Z');
const digest = (data: Uint8Array) =>
  createHash('sha256').update(data).digest('hex');

describe('recorder service', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tracemate-recorder-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function setup(
    overrides: Partial<RecorderServiceOptions> = {},
    consent: 'granted' | 'declined' | 'pending' | 'withdrawn' = 'granted',
  ) {
    let authorized = consent === 'granted';
    const gate = {
      clear: () => {
        authorized = false;
      },
    };
    const currentUserId = overrides.currentUserId ?? (async () => userId);
    const authorization: RecorderServiceOptions['authorization'] = {
      async refresh(id) {
        return authorized &&
          id === participantId &&
          (await currentUserId()) === userId
          ? { ok: true, value: null }
          : {
              ok: false,
              error: { kind: 'forbidden', message: 'Consent required.' },
            };
      },
      valid: () => authorized,
    };
    const store =
      overrides.store ?? createChunkStore({ root, platform: process.platform });
    const openSession = vi.spyOn(store, 'openSession');
    const recorder = createRecorderService({
      store,
      authorization,
      currentUserId: async () => userId,
      chunkDuration: { ok: true, value: 1_000 },
      now: () => clock,
      newSessionId: () => sessionId,
      ...overrides,
    });
    const snapshots: RecorderSnapshot[] = [];
    const chunks: SavedRecordingChunk[] = [];
    recorder.subscribe((snapshot) => snapshots.push(snapshot));
    recorder.onChunkSaved((chunk) => chunks.push(chunk));
    return { recorder, gate, openSession, snapshots, chunks };
  }

  /** Sends a signal in renderer-sized batches of 100 ms. */
  function send(
    recorder: ReturnType<typeof setup>['recorder'],
    signal: Int16Array,
    batch = 1_600,
  ) {
    const accepted: boolean[] = [];
    for (let offset = 0; offset < signal.length; offset += batch) {
      accepted.push(
        recorder.append(sessionId, signal.slice(offset, offset + batch)),
      );
    }
    return accepted;
  }

  it.each(['pending', 'declined', 'withdrawn'] as const)(
    'refuses to start while consent is %s and saves nothing',
    async (consent) => {
      const { recorder, openSession } = setup({}, consent);
      await expect(
        recorder.start({ participantId, deviceId: 'default' }),
      ).resolves.toMatchObject({ ok: false, error: { kind: 'forbidden' } });
      expect(recorder.append(sessionId, tone(1_600, 440))).toBe(false);
      expect(openSession).not.toHaveBeenCalled();
      expect(await readdir(root)).toEqual([]);
      expect(recorder.snapshot().status).toBe('idle');
    },
  );

  it('refuses a participant main has not seen, another account and a signed-out user', async () => {
    const unseen = setup();
    unseen.gate.clear();
    await expect(
      unseen.recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'forbidden' } });

    const other = setup({ currentUserId: async () => otherUserId });
    await expect(
      other.recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'forbidden' } });

    const signedOut = setup({ currentUserId: async () => null });
    await expect(
      signedOut.recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'signed-out' } });
    expect(await readdir(root)).toEqual([]);
  });

  it('reports accepted audio before a complete chunk and stops at a capture gap', async () => {
    let time = 0;
    const { recorder, chunks } = setup({ monotonicNow: () => time });
    await recorder.start({ participantId, deviceId: 'default' });
    expect(recorder.append(sessionId, tone(1_600, 440))).toBe(true);
    expect(recorder.snapshot()).toMatchObject({
      recordedMs: 100,
      chunksSaved: 0,
    });
    time = 1_600;
    expect(recorder.append(sessionId, tone(1_600, 440))).toBe(false);
    const result = await recorder.stop('user');
    expect(result).toMatchObject({
      stopReason: 'audio-gap',
      recordedMs: 100,
      chunksSaved: 1,
    });
    expect(chunks[0]?.sampleCount).toBe(1_600);
  });

  it('stops on the watchdog when samples cease or the authorization expires', async () => {
    let time = 0;
    const gap = setup({ monotonicNow: () => time });
    await gap.recorder.start({ participantId, deviceId: 'default' });
    time = 4_100;
    gap.recorder.checkCaptureGap();
    expect(await gap.recorder.stop('user')).toMatchObject({
      stopReason: 'audio-gap',
    });

    const auth = setup({
      newSessionId: () => '33333333-3333-4333-8333-333333333333',
    });
    await auth.recorder.start({ participantId, deviceId: 'default' });
    auth.gate.clear();
    auth.recorder.checkCaptureGap();
    expect(await auth.recorder.stop('user')).toMatchObject({
      stopReason: 'authorization-lost',
    });
  });

  it('records contiguous chunks, seals the partial one on stop and keeps them on disk', async () => {
    const { recorder, chunks, snapshots } = setup({
      chunkDuration: readChunkDurationMs('10000'),
    });
    await expect(
      recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toEqual({
      ok: true,
      value: { sessionId, sampleRate: 16_000, chunkDurationMs: 10_000 },
    });

    const signal = tone(25 * 16_000 + 9, 440);
    expect(send(recorder, signal).every(Boolean)).toBe(true);
    const stopped = await recorder.stop('user');

    expect(
      chunks.map(({ sequence, startOffsetMs, durationMs, sampleCount }) => ({
        sequence,
        startOffsetMs,
        durationMs,
        sampleCount,
      })),
    ).toEqual([
      {
        sequence: 0,
        startOffsetMs: 0,
        durationMs: 10_000,
        sampleCount: 160_000,
      },
      {
        sequence: 1,
        startOffsetMs: 10_000,
        durationMs: 10_000,
        sampleCount: 160_000,
      },
      {
        sequence: 2,
        startOffsetMs: 20_000,
        durationMs: 5_001,
        sampleCount: 80_009,
      },
    ]);

    const folder = join(root, userId, sessionId);
    expect((await readdir(folder)).sort()).toEqual([
      '000000.flac',
      '000001.flac',
      '000002.flac',
    ]);
    for (const chunk of chunks) {
      const onDisk = new Uint8Array(await readFile(chunk.path));
      expect(chunk.sha256).toBe(digest(onDisk));
      expect(chunk.byteLength).toBe(onDisk.length);
      const start = chunk.startOffsetMs * 16;
      expect(onDisk).toEqual(
        encodeRecordingChunk(signal.subarray(start, start + chunk.sampleCount)),
      );
    }

    expect(stopped).toEqual({
      status: 'idle',
      session: {
        sessionId,
        participantId,
        // The first batch (100 ms) ended at the clock; half the 100 ms
        // delivery allowance is the uncertainty.
        startedAt: new Date(clock - 100 - 50).toISOString(),
        clockUncertaintyMs: 50,
        chunkDurationMs: 10_000,
      },
      chunksSaved: 3,
      recordedMs: 25_000,
      stopReason: 'user',
      error: null,
    });
    const statuses = snapshots.map((snapshot) => snapshot.status);
    expect(statuses.slice(0, 2)).toEqual(['starting', 'recording']);
    expect(statuses.at(-1)).toBe('idle');
    expect(statuses).toContain('stopping');
    const saved = snapshots.map((snapshot) => snapshot.chunksSaved);
    expect(saved).toEqual([...saved].sort((left, right) => left - right));
    expect(recorder.append(sessionId, tone(1_600, 440))).toBe(false);
  });

  it('reports a disconnected microphone and keeps the saved audio', async () => {
    const { recorder, chunks } = setup();
    await recorder.start({ participantId, deviceId: 'usb-headset' });
    send(recorder, tone(16_000 + 800, 300));
    const stopped = await recorder.stop('device-lost', sessionId);

    expect(chunks.map((chunk) => chunk.sampleCount)).toEqual([16_000, 800]);
    expect(stopped).toMatchObject({
      status: 'idle',
      chunksSaved: 2,
      stopReason: 'device-lost',
      error: { kind: 'device-lost' },
    });
    expect(stopped.error?.message).toMatch(/disconnected/u);
    expect(await readdir(join(root, userId, sessionId))).toHaveLength(2);
  });

  it('stops on a storage failure, keeps earlier chunks and drops later audio', async () => {
    const real = createChunkStore({ root, platform: process.platform });
    let writes = 0;
    const store: ChunkStore = {
      async openSession(account, session) {
        const folder = await real.openSession(account, session);
        return {
          path: folder.path,
          writeChunk: (sequence, bytes) =>
            ++writes === 2
              ? Promise.reject(new Error('disk full'))
              : folder.writeChunk(sequence, bytes),
        };
      },
    };
    const { recorder, chunks, snapshots } = setup({ store });
    await recorder.start({ participantId, deviceId: 'default' });
    send(recorder, tone(3 * 16_000, 500));
    await vi.waitFor(() => expect(recorder.snapshot().status).toBe('idle'));

    expect(chunks.map((chunk) => chunk.sequence)).toEqual([0]);
    expect(recorder.snapshot()).toMatchObject({
      chunksSaved: 1,
      stopReason: 'storage-failed',
      error: { kind: 'storage' },
    });
    expect(snapshots.at(-1)?.status).toBe('idle');
    expect(recorder.append(sessionId, tone(1_600, 500))).toBe(false);
    expect(await readdir(join(root, userId, sessionId))).toEqual([
      '000000.flac',
    ]);
  });

  it('allows one session at a time and refuses a misconfigured chunk length', async () => {
    const { recorder } = setup();
    await recorder.start({ participantId, deviceId: 'default' });
    await expect(
      recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'conflict' } });
    await recorder.stop('user');

    const misconfigured = setup({
      chunkDuration: readChunkDurationMs('31000'),
    });
    await expect(
      misconfigured.recorder.start({ participantId, deviceId: 'default' }),
    ).resolves.toMatchObject({
      ok: false,
      error: { kind: 'configuration' },
    });
  });

  it('drops audio for another session and batches over one second', async () => {
    const { recorder, chunks } = setup();
    await recorder.start({ participantId, deviceId: 'default' });
    expect(
      recorder.append('00000000-0000-4000-8000-000000000000', tone(1_600, 440)),
    ).toBe(false);
    expect(recorder.append(sessionId, tone(16_001, 440))).toBe(false);
    expect(recorder.append(sessionId, new Int16Array(0))).toBe(false);
    expect(recorder.snapshot().session?.startedAt).toBeNull();
    await recorder.stop('user');
    expect(chunks).toEqual([]);
    expect(recorder.snapshot()).toMatchObject({
      chunksSaved: 0,
      recordedMs: 0,
    });
  });

  it('closes a session stopped while its folder was opening', async () => {
    const real = createChunkStore({ root, platform: process.platform });
    const opening: { release: (() => void) | null } = { release: null };
    const store: ChunkStore = {
      openSession: (account, session) =>
        new Promise((resolve) => {
          opening.release = () => resolve(real.openSession(account, session));
        }),
    };
    const { recorder } = setup({ store });
    const started = recorder.start({ participantId, deviceId: 'default' });
    expect(recorder.snapshot().status).toBe('starting');
    const stopped = recorder.stop('window-closed');
    await vi.waitFor(() => expect(opening.release).not.toBeNull());
    opening.release?.();

    await expect(started).resolves.toMatchObject({
      ok: false,
      error: { kind: 'conflict' },
    });
    await expect(stopped).resolves.toMatchObject({
      status: 'idle',
      stopReason: 'window-closed',
    });
    expect(recorder.append(sessionId, tone(1_600, 440))).toBe(false);
  });

  it('ignores a stop for another session and a stop when idle', async () => {
    const { recorder } = setup();
    await expect(recorder.stop('user')).resolves.toMatchObject({
      status: 'idle',
      stopReason: null,
    });
    await recorder.start({ participantId, deviceId: 'default' });
    await recorder.stop('user', '00000000-0000-4000-8000-000000000000');
    expect(recorder.snapshot().status).toBe('recording');
  });

  it.each([
    [undefined, 10_000],
    ['', 10_000],
    ['1000', 1_000],
    ['25000', 25_000],
  ])('reads TRACEMATE_RECORDER_CHUNK_MS=%j as %i ms', (value, expected) => {
    expect(readChunkDurationMs(value)).toEqual({ ok: true, value: expected });
  });

  it.each(['999', '25001', '10.5', '-1', '1e4', 'ten'])(
    'refuses TRACEMATE_RECORDER_CHUNK_MS=%j',
    (value) => {
      expect(readChunkDurationMs(value)).toMatchObject({ ok: false });
    },
  );
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

describe.skipIf(!hasFfmpeg)('recorder chunks decoded by FFmpeg', () => {
  it('decodes every saved chunk on its own back to the captured samples', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tracemate-recorder-ffmpeg-'));
    try {
      const chunks: SavedRecordingChunk[] = [];
      const recorder = createRecorderService({
        store: createChunkStore({ root, platform: process.platform }),
        authorization: {
          refresh: async () => ({ ok: true, value: null }),
          valid: () => true,
        },
        currentUserId: async () => userId,
        chunkDuration: { ok: true, value: 2_000 },
        newSessionId: () => sessionId,
      });
      recorder.onChunkSaved((chunk) => chunks.push(chunk));
      await recorder.start({ participantId, deviceId: 'default' });
      const signal = tone(5 * 16_000 + 321, 440);
      for (let offset = 0; offset < signal.length; offset += 1_600) {
        recorder.append(sessionId, signal.slice(offset, offset + 1_600));
      }
      await recorder.stop('user');

      expect(chunks).toHaveLength(3);
      for (const chunk of chunks) {
        const { stdout } = await promisify(execFile)(
          'ffmpeg',
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-xerror',
            '-err_detect',
            'crccheck+explode',
            '-f',
            'flac',
            '-i',
            chunk.path,
            '-f',
            's16le',
            'pipe:1',
          ],
          { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 },
        );
        const decoded = new Int16Array(
          stdout.buffer.slice(
            stdout.byteOffset,
            stdout.byteOffset + stdout.length,
          ),
        );
        const start = chunk.startOffsetMs * 16;
        expect(decoded).toEqual(
          signal.subarray(start, start + chunk.sampleCount),
        );
        expect(Math.ceil(decoded.length / 16)).toBe(chunk.durationMs);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
