import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const recordingFolderId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function chunkFileName(sequence: number): string {
  return `${String(sequence).padStart(6, '0')}.flac`;
}

export function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error
    ? String(error.code)
    : undefined;
}

export function createChunkFiles(
  platform: NodeJS.Platform,
  fileSystem: Pick<typeof fs, 'open' | 'rename'> = fs,
) {
  async function syncDirectory(path: string): Promise<void> {
    // libuv on Windows cannot open a directory for flushing.
    if (platform === 'win32') return;
    const handle = await fileSystem.open(path, constants.O_RDONLY);
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async function privateDirectory(path: string): Promise<void> {
    try {
      await fs.mkdir(path, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
    }
    if (!(await fs.lstat(path)).isDirectory()) {
      throw new Error('Recording directory is not a directory.');
    }
    await syncDirectory(dirname(path));
  }

  async function syncFile(path: string): Promise<void> {
    const handle = await fileSystem.open(path, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async function publish(partial: string, target: string): Promise<void> {
    await fileSystem.rename(partial, target);
    await syncDirectory(dirname(target));
  }

  return {
    privateDirectory,
    syncDirectory,
    /** Never truncate an earlier attempt, including an interrupted one. */
    async writePartial(path: string, bytes: Uint8Array): Promise<void> {
      const handle = await fileSystem.open(path, 'wx', 0o600);
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await syncDirectory(dirname(path));
    },
    publish,
    async recoverPartial(partial: string, target: string): Promise<void> {
      await syncFile(partial);
      await publish(partial, target);
    },
  };
}

export async function checkChunkFile(
  path: string,
  byteLength: number,
  digest: string,
): Promise<'available' | 'missing' | 'corrupt'> {
  try {
    const entry = await fs.lstat(path);
    if (!entry.isFile() || entry.size !== byteLength) return 'corrupt';
    const handle = await fs.open(path, 'r');
    try {
      // Read at most the expected size plus one, including if a file grows.
      const bytes = Buffer.alloc(byteLength + 1);
      let bytesRead = 0;
      while (bytesRead < bytes.length) {
        const read = await handle.read(
          bytes,
          bytesRead,
          bytes.length - bytesRead,
          bytesRead,
        );
        if (!read.bytesRead) break;
        bytesRead += read.bytesRead;
      }
      return bytesRead === byteLength &&
        sha256(bytes.subarray(0, bytesRead)) === digest
        ? 'available'
        : 'corrupt';
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return 'missing';
    throw error;
  }
}

const storagePathParts = [
  /^[a-f0-9]{64}$/u,
  recordingFolderId,
  recordingFolderId,
  /^\d{6,}\.flac(?:\.partial)?$/u,
];

export async function* managedChunkPaths(
  directory: string,
  parts: string[] = [],
): AsyncGenerator<string> {
  // Enumerate only managed paths. Directory entries are never followed as symlinks.
  for await (const entry of await fs.opendir(directory)) {
    if (!storagePathParts[parts.length]?.test(entry.name)) continue;
    const path = [...parts, entry.name];
    if (path.length === storagePathParts.length) {
      yield path.join('/');
    } else if (entry.isDirectory()) {
      yield* managedChunkPaths(join(directory, entry.name), path);
    }
  }
}
