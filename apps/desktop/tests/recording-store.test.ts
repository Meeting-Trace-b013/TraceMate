import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256 } from '../src/main/recorder/chunk-store';
import { encodeRecordingChunk } from '../src/main/recorder/recorder-service';
import {
  createRecordingStore,
  type ChunkInput,
  type RecordingSessionInput,
} from '../src/main/recorder/recording-store';
import { meetingId, otherUserId, participantId, userId } from './fakes/api';

const sessionId = 'c1cd9053-8f42-4504-8ae6-f4a6802f1c75';
const apiOrigin = 'https://recorder.example';
const openedAt = '2026-12-08T10:00:00.000Z';
const endedAt = '2026-12-08T10:00:04.000Z';
const input: RecordingSessionInput = {
  id: sessionId,
  apiOrigin,
  accountId: userId,
  meetingId,
  participantId,
  openedAt,
  chunkDurationMs: 1_000,
};
const chunk: ChunkInput = {
  sequence: 0,
  startOffsetMs: 0,
  durationMs: 1_000,
  sampleCount: 16_000,
  startedAt: openedAt,
  clockUncertaintyMs: 50,
};
const bytes = encodeRecordingChunk(new Int16Array(chunk.sampleCount).fill(10));

function relativePath(scope = input, file = '000000.flac') {
  return [sha256(scope.apiOrigin), scope.accountId, scope.id, file].join('/');
}

describe('local recording persistence', () => {
  let tmp: string;
  let root: string;
  let journal: string;
  let store: ReturnType<typeof createRecordingStore>;
  const create = (
    fileSystem?: Parameters<typeof createRecordingStore>[0]['fileSystem'],
  ) => createRecordingStore({ root, platform: process.platform, fileSystem });
  const db = () => new DatabaseSync(journal);
  const path = (file?: string) =>
    join(root, 'v1', 'audio', relativePath(input, file));

  beforeEach(async () => {
    tmp = await fs.mkdtemp(join(tmpdir(), 'tracemate-journal-'));
    root = join(tmp, 'recordings');
    journal = join(root, 'v1', 'journal.sqlite');
    store = create();
  });

  afterEach(async () => {
    await store.close();
    await fs.rm(tmp, { recursive: true, force: true });
  });

  async function restart() {
    await store.close();
    store = create();
    await store.initialize();
  }

  function state() {
    using read = db();
    return read
      .prepare('SELECT file_state, upload_state FROM recording_chunks')
      .get();
  }

  it('keeps complete session and chunk metadata and FLAC across store instances', async () => {
    await store.initialize();
    const writer = store.openSession(input);
    const saved = await writer.writeChunk(chunk, bytes);
    writer.finish(endedAt, 'user');
    await restart();

    using read = db();
    expect(read.prepare('SELECT * FROM recording_sessions').get()).toEqual({
      id: sessionId,
      api_origin: apiOrigin,
      account_id: userId,
      meeting_id: meetingId,
      participant_id: participantId,
      opened_at: openedAt,
      chunk_duration_ms: 1_000,
      started_at: openedAt,
      clock_uncertainty_ms: 50,
      ended_at: endedAt,
      stop_reason: 'user',
      status: 'closed',
      interrupted_at: null,
      elapsed_ms: null,
      // Schema v5 (Task 3.6). The test opens the session without a mode.
      mute_mode: null,
      // Schema v7 (Task 3.7). The chunk names no source: the laptop's clock.
      clock_source: 'assumed',
      // Schema v8 (FEAT-03). The test opens the session without a grant.
      consent_id: null,
    });
    expect(read.prepare('SELECT * FROM recording_chunks').get()).toEqual({
      session_id: sessionId,
      sequence: 0,
      start_offset_ms: 0,
      duration_ms: 1_000,
      sample_count: 16_000,
      captured_at: openedAt,
      staged_at: expect.any(String),
      relative_path: relativePath(),
      byte_length: bytes.length,
      sha256: sha256(bytes),
      file_state: 'available',
      upload_state: 'pending',
    });
    expect(saved.path).toBe(path());
    expect(new Uint8Array(await fs.readFile(saved.path))).toEqual(bytes);
    if (process.platform !== 'win32') {
      expect((await fs.stat(journal)).mode & 0o777).toBe(0o600);
      expect((await fs.stat(saved.path)).mode & 0o777).toBe(0o600);
    }
  });

  it('upgrades a Task 2.10 v1 journal in place and preserves both closed and interrupted recordings', async () => {
    const closedId = 'aabbccdd-1122-4334-8566-778899001122';
    await fs.mkdir(join(root, 'v1'), { recursive: true });
    {
      using legacy = db();
      legacy.exec(
        await fs.readFile(
          new URL('./fakes/recording-journal-v1.sql', import.meta.url),
          'utf8',
        ),
      );
      for (const id of [sessionId, closedId]) {
        const file = relativePath({ ...input, id });
        const target = join(root, 'v1', 'audio', file);
        await fs.mkdir(join(target, '..'), { recursive: true });
        await fs.writeFile(target, bytes);
        legacy
          .prepare(
            `INSERT INTO recording_sessions
             (id, api_origin, account_id, meeting_id, participant_id, opened_at,
             chunk_duration_ms, started_at, clock_uncertainty_ms, ended_at, stop_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            apiOrigin,
            userId,
            meetingId,
            participantId,
            openedAt,
            1_000,
            openedAt,
            50,
            id === closedId ? endedAt : null,
            id === closedId ? 'user' : null,
          );
        legacy
          .prepare(
            `INSERT INTO recording_chunks VALUES (?, 0, 0, 1000, 16000, ?, ?, ?, ?, ?, 'available', 'uploaded')`,
          )
          .run(id, openedAt, endedAt, file, bytes.length, sha256(bytes));
      }
      legacy
        .prepare('INSERT INTO recording_orphans VALUES (?, ?)')
        .run(relativePath(input, '000023.flac'), endedAt);
    }

    await store.initialize();
    expect(await store.interrupted(input)).toEqual([
      {
        sessionId,
        openedAt,
        interruptedAt: expect.any(String),
        lastKnownElapsedMs: null,
        recordedMs: 1_000,
        chunksSaved: 1,
        unavailableChunks: 0,
      },
    ]);
    using read = db();
    expect(read.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 12,
    });
    expect(read.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(
      read
        .prepare(
          'SELECT id, status, started_at, clock_uncertainty_ms FROM recording_sessions ORDER BY id',
        )
        .all(),
    ).toEqual([
      {
        id: closedId,
        status: 'closed',
        started_at: openedAt,
        clock_uncertainty_ms: 50,
      },
      {
        id: sessionId,
        status: 'interrupted',
        started_at: openedAt,
        clock_uncertainty_ms: 50,
      },
    ]);
    const saved = read
      .prepare(
        'SELECT relative_path, sha256, upload_state FROM recording_chunks',
      )
      .all();
    expect(saved).toHaveLength(2);
    for (const row of saved) {
      expect(row).toMatchObject({
        sha256: sha256(bytes),
        upload_state: 'uploaded',
      });
      expect(
        new Uint8Array(
          await fs.readFile(
            join(root, 'v1', 'audio', String(row.relative_path)),
          ),
        ),
      ).toEqual(bytes);
    }
    expect(read.prepare('SELECT * FROM recording_orphans').all()).toEqual([
      {
        relative_path: relativePath(input, '000023.flac'),
        discovered_at: endedAt,
      },
    ]);
    expect(read.prepare('SELECT * FROM recording_events').all()).toEqual([]);
  });

  it('rejects session ID reuse and keeps the same chunk sequence separate by session, account and origin', async () => {
    await store.initialize();
    const alternate = [
      { ...input, accountId: otherUserId },
      { ...input, apiOrigin: 'https://preview.example' },
      { ...input, meetingId: otherUserId },
      { ...input, participantId: otherUserId },
    ];
    await store.openSession(input).writeChunk(chunk, bytes);
    for (const [index, scope] of alternate.entries()) {
      expect(() => store.openSession(scope)).toThrow(/UNIQUE/u);
      const newScope = {
        ...scope,
        id: `00000000-0000-4000-8000-00000000000${index}`,
      };
      const result = await store.openSession(newScope).writeChunk(chunk, bytes);
      expect(result.path).toBe(
        join(root, 'v1', 'audio', relativePath(newScope)),
      );
    }

    using read = db();
    expect(
      read.prepare('SELECT COUNT(*) AS sessions FROM recording_sessions').get(),
    ).toEqual({ sessions: 5 });
    expect(
      read
        .prepare(
          'SELECT account_id, api_origin, meeting_id, participant_id FROM recording_sessions WHERE id = ?',
        )
        .get(sessionId),
    ).toEqual({
      account_id: userId,
      api_origin: apiOrigin,
      meeting_id: meetingId,
      participant_id: participantId,
    });
  });

  it.each(['accountId', 'meetingId', 'participantId', 'id'] as const)(
    'rejects invalid %s before creating session data',
    async (field) => {
      await store.initialize();
      expect(() =>
        store.openSession({ ...input, [field]: '../escape' }),
      ).toThrow(/identity/u);
      using read = db();
      expect(read.prepare('SELECT * FROM recording_sessions').all()).toEqual(
        [],
      );
    },
  );

  it.each(['before', 'after'] as const)(
    'corrects the start of audio still waiting for the server, %s the first chunk is written (REC-04)',
    async (moment) => {
      const flip = (data: Uint8Array) => data.map((byte) => byte ^ 0x5a);
      await store.close();
      store = createRecordingStore({
        root,
        platform: process.platform,
        cipher: { available: () => true, seal: flip, open: flip },
      });
      await store.initialize();
      const writer = store.openSession(input);
      if (moment === 'after') await writer.writeChunk(chunk, bytes);
      writer.holdChunk!(
        {
          sequence: 1,
          startOffsetMs: 1_000,
          durationMs: 1_000,
          startedAt: openedAt,
          clockUncertaintyMs: 1_000,
          clockSource: 'assumed',
          elapsedMs: 2_000,
          windowStartedAt: null,
        },
        new Int16Array(16_000),
      );
      const startedAt = new Date(Date.parse(openedAt) - 700).toISOString();
      expect(writer.upgradeStart!({ startedAt, clockUncertaintyMs: 12 })).toBe(
        true,
      );
      using read = db();
      expect(
        read
          .prepare(
            'SELECT started_at, clock_uncertainty_ms, clock_source FROM held_chunks',
          )
          .get(),
      ).toEqual({
        started_at: startedAt,
        clock_uncertainty_ms: 12,
        clock_source: 'measured',
      });
    },
  );

  it('serializes a session writer and accepts only a byte-for-byte, metadata-identical retry', async () => {
    await store.initialize();
    const writer = store.openSession(input);
    const first = writer.writeChunk(chunk, bytes);
    await expect(writer.writeChunk(chunk, bytes)).rejects.toThrow(
      /not writable/u,
    );
    const saved = await first;
    await expect(writer.writeChunk(chunk, bytes)).resolves.toEqual(saved);
    await expect(
      writer.writeChunk({ ...chunk, clockUncertaintyMs: 60 }, bytes),
    ).rejects.toThrow(/Conflicting/u);
    await expect(
      writer.writeChunk({ ...chunk, startOffsetMs: 20 }, bytes),
    ).rejects.toThrow(/Conflicting/u);
    await expect(writer.writeChunk(chunk, bytes.toReversed())).rejects.toThrow(
      /Conflicting/u,
    );
    expect(new Uint8Array(await fs.readFile(saved.path))).toEqual(bytes);
    expect(await fs.readdir(join(saved.path, '..'))).toEqual(['000000.flac']);
  });

  it.each(['missing', 'corrupt'] as const)(
    'marks a %s final file without changing its upload metadata',
    async (problem) => {
      await store.initialize();
      await store.openSession(input).writeChunk(chunk, bytes);
      const tampered = bytes.toReversed(); // Same byte length but a different digest.
      if (problem === 'missing') await fs.unlink(path());
      else await fs.writeFile(path(), tampered);

      await restart();
      expect(state()).toEqual({ file_state: problem, upload_state: 'pending' });
      if (problem === 'corrupt') {
        expect(new Uint8Array(await fs.readFile(path()))).toEqual(tampered);
      }
    },
  );

  it.each(['open', 'write', 'sync', 'rename', 'directory-sync'] as const)(
    'retains a committed write intent and verifies disk contents after a failure at %s',
    async (step) => {
      let renamed = false;
      const diskError = () =>
        Object.assign(new Error(step), { code: 'ENOSPC' });
      store = create({
        async open(file, flags, mode) {
          if (step === 'open' && flags === 'wx') throw diskError();
          if (step === 'directory-sync' && renamed) throw diskError();
          const handle = await fs.open(file, flags, mode);
          if (flags === 'wx' && step === 'write') {
            const write = handle.writeFile.bind(handle);
            vi.spyOn(handle, 'writeFile').mockImplementation(async () => {
              await write(bytes.subarray(0, 4));
              throw diskError();
            });
          }
          if (flags === 'wx' && step === 'sync') {
            vi.spyOn(handle, 'sync').mockRejectedValueOnce(diskError());
          }
          return handle;
        },
        async rename(from, to) {
          if (
            step === 'rename' ||
            (step === 'directory-sync' && process.platform === 'win32')
          ) {
            throw diskError();
          }
          await fs.rename(from, to);
          renamed = true;
        },
      });
      await store.initialize();
      await expect(
        store.openSession(input).writeChunk(chunk, bytes),
      ).rejects.toMatchObject({ code: 'ENOSPC' });
      expect(state()?.file_state).toBe('staged');

      await restart();
      const expected =
        step === 'open'
          ? 'missing'
          : step === 'write'
            ? 'corrupt'
            : 'available';
      expect(state()).toEqual({
        file_state: expected,
        upload_state: 'pending',
      });
      if (expected === 'available') {
        expect(new Uint8Array(await fs.readFile(path()))).toEqual(bytes);
        await expect(
          fs.stat(path('000000.flac.partial')),
        ).rejects.toMatchObject({ code: 'ENOENT' });
      }
      if (step === 'write')
        expect(await fs.readFile(path('000000.flac.partial'))).toHaveLength(4);
    },
  );

  it('reconciles a durable final file after the SQLite acknowledgement fails', async () => {
    await store.initialize();
    const writer = store.openSession(input);
    {
      using other = db();
      other.exec(`CREATE TRIGGER fail_ack BEFORE UPDATE OF file_state ON recording_chunks
        WHEN NEW.file_state = 'available' BEGIN SELECT RAISE(ABORT, 'test write failure'); END`);
      await expect(writer.writeChunk(chunk, bytes)).rejects.toThrow(
        /test write failure/u,
      );
      expect(state()?.file_state).toBe('staged');
      expect(new Uint8Array(await fs.readFile(path()))).toEqual(bytes);
      other.exec('DROP TRIGGER fail_ack');
    }
    await restart();
    expect(state()?.file_state).toBe('available');
  });

  it('preserves orphan files and Task 2.9 files without attaching them to an account or meeting', async () => {
    await store.initialize();
    const writer = store.openSession(input);
    await writer.writeChunk(chunk, bytes);
    const orphan = path('000001.flac');
    const orphanPartial = path('000002.flac.partial');
    const legacy = join(root, userId, sessionId, '000000.flac');
    await fs.mkdir(join(legacy, '..'), { recursive: true });
    for (const file of [orphan, orphanPartial, legacy])
      await fs.writeFile(file, bytes);
    await expect(
      writer.writeChunk({ ...chunk, sequence: 1, startOffsetMs: 1000 }, bytes),
    ).rejects.toThrow(/already exists/u);

    await restart();
    using read = db();
    expect(
      read
        .prepare(
          'SELECT relative_path FROM recording_orphans ORDER BY relative_path',
        )
        .all(),
    ).toEqual([
      { relative_path: relativePath(input, '000001.flac') },
      { relative_path: relativePath(input, '000002.flac.partial') },
    ]);
    expect(read.prepare('SELECT sequence FROM recording_chunks').all()).toEqual(
      [{ sequence: 0 }],
    );
    for (const file of [orphan, orphanPartial, legacy]) {
      expect(new Uint8Array(await fs.readFile(file))).toEqual(bytes);
    }
  });

  it('refuses an unreadable database and can retry after the problem is resolved', async () => {
    await fs.mkdir(join(root, 'v1'), { recursive: true });
    const broken = 'not sqlite';
    await fs.writeFile(journal, broken);
    await expect(store.initialize()).rejects.toThrow(/not a database/u);
    expect(() => store.openSession(input)).toThrow(/unavailable/u);
    expect(await fs.readFile(journal, 'utf8')).toBe(broken);
    await fs.rename(journal, `${journal}.damaged`);
    await store.initialize();
    expect(() => store.openSession(input)).not.toThrow();
  });
});
