import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';

/** The file handle operations a chunk write needs. */
export interface ChunkFileHandle {
  writeFile(data: Uint8Array): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** The filesystem surface the store uses, so tests can inject failures. */
export interface ChunkFileSystem {
  mkdir(
    path: string,
    options: { recursive: true; mode: number },
  ): Promise<unknown>;
  open(
    path: string,
    flags: string | number,
    mode?: number,
  ): Promise<ChunkFileHandle>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
  lstat(path: string): Promise<unknown>;
}

export const nodeChunkFileSystem: ChunkFileSystem = {
  mkdir: (path, options) => fs.mkdir(path, options),
  open: (path, flags, mode) => fs.open(path, flags, mode),
  rename: (from, to) => fs.rename(from, to),
  unlink: (path) => fs.unlink(path),
  lstat: (path) => fs.lstat(path),
};

export interface SavedChunkFile {
  path: string;
  byteLength: number;
  /** Lowercase hex SHA-256 of the bytes written. */
  sha256: string;
}

export interface SessionFolder {
  readonly path: string;
  /** Publishes one chunk atomically. A failed write leaves no chunk file. */
  writeChunk(sequence: number, bytes: Uint8Array): Promise<SavedChunkFile>;
}

export interface ChunkStore {
  /** Creates the private folder for one account's recording session. */
  openSession(accountId: string, sessionId: string): Promise<SessionFolder>;
}

export interface ChunkStoreOptions {
  /** Private recordings root, normally `<userData>/recordings`. */
  root: string;
  platform: NodeJS.Platform;
  fileSystem?: ChunkFileSystem;
}

/** Canonical lowercase UUID, so an ID can never name another folder. */
const folderId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function chunkFileName(sequence: number): string {
  return `${String(sequence).padStart(6, '0')}.flac`;
}

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error
    ? String(error.code)
    : undefined;
}

/**
 * Stores FLAC chunks under `<root>/<accountId>/<sessionId>/` with owner-only
 * permissions where the OS supports POSIX modes. Each chunk is written to a
 * temporary file, synced, renamed into place and its folder synced, so a
 * visible chunk file is always complete (ADR 004).
 */
export function createChunkStore({
  root,
  platform,
  fileSystem = nodeChunkFileSystem,
}: ChunkStoreOptions): ChunkStore {
  async function syncDirectory(path: string): Promise<void> {
    // Windows cannot open a directory for flushing; NTFS journals the rename.
    if (platform === 'win32') return;
    const handle = await fileSystem.open(path, constants.O_RDONLY);
    try {
      await handle.sync();
    } catch (error) {
      const code = errorCode(error);
      if (code !== 'EINVAL' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP') {
        throw error;
      }
    } finally {
      await handle.close();
    }
  }

  async function removeIfPresent(path: string): Promise<void> {
    try {
      await fileSystem.unlink(path);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
  }

  async function assertAbsent(path: string): Promise<void> {
    try {
      await fileSystem.lstat(path);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return;
      throw error;
    }
    throw new Error('A chunk with this sequence already exists.');
  }

  return {
    async openSession(accountId, sessionId) {
      if (!folderId.test(accountId) || !folderId.test(sessionId)) {
        throw new RangeError('Recording folders need canonical UUIDs.');
      }
      const path = join(root, accountId, sessionId);
      await fileSystem.mkdir(path, { recursive: true, mode: 0o700 });

      return {
        path,
        async writeChunk(sequence, bytes) {
          if (!Number.isSafeInteger(sequence) || sequence < 0) {
            throw new RangeError('The chunk sequence must be nonnegative.');
          }
          const name = chunkFileName(sequence);
          const target = join(path, name);
          const temporary = join(path, `${name}.partial`);
          await assertAbsent(target);

          let current = temporary;
          try {
            const handle = await fileSystem.open(temporary, 'w', 0o600);
            try {
              await handle.writeFile(bytes);
              await handle.sync();
            } finally {
              await handle.close();
            }
            await fileSystem.rename(temporary, target);
            current = target;
            await syncDirectory(path);
          } catch (error) {
            await removeIfPresent(current).catch(() => undefined);
            throw error;
          }

          return {
            path: target,
            byteLength: bytes.byteLength,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          };
        },
      };
    },
  };
}
