import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { maxChunkBytes, type RecorderStopReason } from '../../recorder';
import { resolveApiOrigin } from '../backend-health';
import {
  checkChunkFile,
  chunkFileName,
  createChunkFiles,
  errorCode,
  managedChunkPaths,
  recordingFolderId,
  sha256,
} from './chunk-store';
import {
  migrateRecordingDatabase,
  recordingTransaction,
} from './recording-database';

export interface RecordingIdentity {
  readonly apiOrigin: string;
  readonly accountId: string;
  readonly meetingId: string;
  readonly participantId: string;
}

export interface RecordingSessionInput extends RecordingIdentity {
  id: string;
  openedAt: string;
  chunkDurationMs: number;
}

export interface ChunkInput {
  sequence: number;
  startOffsetMs: number;
  durationMs: number;
  sampleCount: number;
  startedAt: string;
  clockUncertaintyMs: number;
}

interface SavedChunkFile {
  path: string;
  byteLength: number;
  sha256: string;
}

export interface RecordingSessionWriter {
  writeChunk(input: ChunkInput, bytes: Uint8Array): Promise<SavedChunkFile>;
  finish(endedAt: string, reason: RecorderStopReason): void;
}

export interface RecordingStore {
  initialize(): Promise<void>;
  openSession(input: RecordingSessionInput): RecordingSessionWriter;
}

type FileState = 'staged' | 'available' | 'missing' | 'corrupt';

interface ChunkRow {
  session_id: string;
  sequence: number;
  start_offset_ms: number;
  duration_ms: number;
  sample_count: number;
  captured_at: string;
  relative_path: string;
  byte_length: number;
  sha256: string;
  file_state: FileState;
}

interface StorageOptions {
  root: string;
  platform: NodeJS.Platform;
  fileSystem?: Parameters<typeof createChunkFiles>[1];
}

function sessionDirectory(
  scope: Pick<RecordingSessionInput, 'apiOrigin' | 'accountId' | 'id'>,
): string {
  return [sha256(scope.apiOrigin), scope.accountId, scope.id].join('/');
}

async function entry(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
    return null;
  }
}

/** Main owns these connections and files for the lifetime of the profile lock. */
export function createRecordingStore({
  root,
  platform,
  fileSystem,
}: StorageOptions) {
  const directory = join(root, 'v1');
  const audio = join(directory, 'audio');
  const files = createChunkFiles(platform, fileSystem);
  let database: DatabaseSync | null = null;
  let initializing: Promise<void> | null = null;

  async function findChunk(row: ChunkRow): Promise<FileState> {
    let parent = audio;
    for (const part of row.relative_path.split('/').slice(0, -1)) {
      parent = join(parent, part);
      const info = await entry(parent);
      if (!info) return 'missing';
      if (!info.isDirectory()) return 'corrupt';
    }
    const target = join(audio, row.relative_path);
    const current = await checkChunkFile(target, row.byte_length, row.sha256);
    if (current !== 'missing') {
      if (current === 'available' && row.file_state !== 'available') {
        await files.syncDirectory(parent);
      }
      return current;
    }

    const partial = `${target}.partial`;
    const staged = await checkChunkFile(partial, row.byte_length, row.sha256);
    if (staged !== 'available') return staged;
    await files.recoverPartial(partial, target);
    return 'available';
  }

  function updateState(db: DatabaseSync, row: ChunkRow, state: FileState) {
    db.prepare(
      'UPDATE recording_chunks SET file_state = ? WHERE session_id = ? AND sequence = ?',
    ).run(state, row.session_id, row.sequence);
  }

  async function reconcile(db: DatabaseSync) {
    const rows = db
      .prepare(
        `SELECT c.*, s.api_origin, s.account_id FROM recording_chunks c
       JOIN recording_sessions s ON s.id = c.session_id`,
      )
      .all() as unknown as (ChunkRow & {
      api_origin: string;
      account_id: string;
    })[];

    for (const row of rows) {
      const accountId = row.account_id;
      const id = row.session_id;
      const folder = sessionDirectory({
        apiOrigin: row.api_origin,
        accountId,
        id,
      });
      if (
        !recordingFolderId.test(accountId) ||
        !recordingFolderId.test(id) ||
        row.relative_path !== `${folder}/${chunkFileName(row.sequence)}`
      )
        throw new Error('Invalid recording reference.');
      const state = await findChunk(row);
      if (state !== row.file_state) updateState(db, row, state);
    }

    const known = db.prepare(
      'SELECT file_state FROM recording_chunks WHERE relative_path = ?',
    );
    const recordOrphan = db.prepare(
      'INSERT OR IGNORE INTO recording_orphans VALUES (?, ?)',
    );
    const discoveredAt = new Date().toISOString();
    for await (const path of managedChunkPaths(audio)) {
      const partial = path.endsWith('.partial');
      const row = known.get(partial ? path.slice(0, -'.partial'.length) : path);
      if (!row || (partial && row.file_state === 'available')) {
        recordOrphan.run(path, discoveredAt);
      }
    }
  }

  async function initialize() {
    await files.privateDirectory(root);
    await files.privateDirectory(directory);
    await files.privateDirectory(audio);
    const journal = join(directory, 'journal.sqlite');
    const existing = await entry(journal);
    if (existing && !existing.isFile())
      throw new Error('Invalid recording database file.');
    if (!existing) {
      const handle = await open(journal, 'wx', 0o600);
      await handle.close();
    }
    const db = new DatabaseSync(journal, { timeout: 2_000 });
    try {
      db.exec('PRAGMA journal_mode = DELETE');
      migrateRecordingDatabase(db);
      await files.syncDirectory(directory);
      await reconcile(db);
      database = db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  return {
    initialize(): Promise<void> {
      if (database) return Promise.resolve();
      initializing ??= initialize().finally(() => {
        initializing = null;
      });
      return initializing;
    },
    async close(): Promise<void> {
      await initializing?.catch(() => undefined);
      database?.close();
      database = null;
    },
    openSession(input: RecordingSessionInput): RecordingSessionWriter {
      const db = database;
      if (!db) throw new Error('Recording database is unavailable.');
      if (
        ![
          input.accountId,
          input.id,
          input.meetingId,
          input.participantId,
        ].every((id) => recordingFolderId.test(id)) ||
        input.apiOrigin !== resolveApiOrigin(input.apiOrigin)?.origin
      )
        throw new Error('Invalid recording identity.');

      const sessionId = input.id;
      const folder = sessionDirectory(input);
      db.prepare(
        `INSERT INTO recording_sessions
           (id, api_origin, account_id, meeting_id, participant_id, opened_at, chunk_duration_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        sessionId,
        input.apiOrigin,
        input.accountId,
        input.meetingId,
        input.participantId,
        input.openedAt,
        input.chunkDurationMs,
      );

      let busy = false;
      let finished = false;
      return {
        async writeChunk(chunk, bytes) {
          if (busy || finished)
            throw new Error('Recording session is not writable.');
          busy = true;
          try {
            return await writeChunk(db, sessionId, folder, chunk, bytes);
          } finally {
            busy = false;
          }
        },
        finish(endedAt, reason) {
          if (busy || finished)
            throw new Error('Recording session cannot be closed.');
          db.prepare(
            'UPDATE recording_sessions SET ended_at = ?, stop_reason = ? WHERE id = ?',
          ).run(endedAt, reason, sessionId);
          finished = true;
        },
      };
    },
  };

  async function writeChunk(
    db: DatabaseSync,
    sessionId: string,
    folder: string,
    chunk: ChunkInput,
    bytes: Uint8Array,
  ): Promise<SavedChunkFile> {
    if (
      !Number.isSafeInteger(chunk.sequence) ||
      chunk.sequence < 0 ||
      !bytes.byteLength ||
      bytes.byteLength > maxChunkBytes
    ) {
      throw new RangeError('Invalid recording chunk.');
    }
    const relative = `${folder}/${chunkFileName(chunk.sequence)}`;
    const path = join(audio, relative);
    const partial = `${path}.partial`;
    const hash = sha256(bytes);
    const capturedAt = new Date(
      Date.parse(chunk.startedAt) + chunk.startOffsetMs,
    ).toISOString();
    const saved = { path, byteLength: bytes.byteLength, sha256: hash };
    const previous = db
      .prepare(
        `SELECT c.*, s.started_at, s.clock_uncertainty_ms FROM recording_chunks c
       JOIN recording_sessions s ON s.id = c.session_id
       WHERE c.session_id = ? AND c.sequence = ?`,
      )
      .get(sessionId, chunk.sequence) as unknown as
      | (ChunkRow & { started_at: string; clock_uncertainty_ms: number })
      | undefined;

    if (previous) {
      if (
        previous.start_offset_ms !== chunk.startOffsetMs ||
        previous.duration_ms !== chunk.durationMs ||
        previous.sample_count !== chunk.sampleCount ||
        previous.started_at !== chunk.startedAt ||
        previous.clock_uncertainty_ms !== chunk.clockUncertaintyMs ||
        previous.captured_at !== capturedAt ||
        previous.relative_path !== relative ||
        previous.byte_length !== bytes.byteLength ||
        previous.sha256 !== hash
      )
        throw new Error('Conflicting recording chunk.');

      const state = await findChunk(previous);
      if (state === 'available') {
        if (previous.file_state !== state) updateState(db, previous, state);
        return saved;
      }
      if (previous.file_state !== state) updateState(db, previous, state);
      if (state === 'corrupt')
        throw new Error('Recording chunk failed integrity verification.');
    }

    let dir = audio;
    for (const part of folder.split('/')) {
      dir = join(dir, part);
      await files.privateDirectory(dir);
    }
    if ((await entry(path)) || (await entry(partial))) {
      throw new Error('Recording chunk path already exists.');
    }

    recordingTransaction(db, () => {
      const started = db
        .prepare(
          `UPDATE recording_sessions SET started_at = ?, clock_uncertainty_ms = ?
         WHERE id = ? AND (started_at IS NULL OR (started_at = ? AND clock_uncertainty_ms = ?))`,
        )
        .run(
          chunk.startedAt,
          chunk.clockUncertaintyMs,
          sessionId,
          chunk.startedAt,
          chunk.clockUncertaintyMs,
        );
      if (!started.changes)
        throw new Error('Conflicting recording start time.');
      if (previous) {
        updateState(db, previous, 'staged');
      } else {
        db.prepare(
          `INSERT INTO recording_chunks
             (session_id, sequence, start_offset_ms, duration_ms, sample_count,
              captured_at, staged_at, relative_path, byte_length, sha256, file_state)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'staged')`,
        ).run(
          sessionId,
          chunk.sequence,
          chunk.startOffsetMs,
          chunk.durationMs,
          chunk.sampleCount,
          capturedAt,
          new Date().toISOString(),
          relative,
          bytes.byteLength,
          hash,
        );
      }
    });

    // The committed intent lets the next launch verify either filename.
    await files.writePartial(partial, bytes);
    await files.publish(partial, path);
    db.prepare(
      "UPDATE recording_chunks SET file_state = 'available' WHERE session_id = ? AND sequence = ?",
    ).run(sessionId, chunk.sequence);
    return saved;
  }
}
