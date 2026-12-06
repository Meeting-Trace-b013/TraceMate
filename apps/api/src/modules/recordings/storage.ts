import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import { audioChunks, audioStorageIdentity } from '../../db/schema.js';

const filePattern =
  /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(flac|tmp)$/;
const storageLock = sql`hashtextextended('tracemate-audio-storage', 0)`;

export const lockAudioWrite = sql`SELECT pg_advisory_xact_lock_shared(${storageLock})`;

export function sha256(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function syncDirectory(path: string) {
  const handle = await open(path, constants.O_RDONLY);
  try {
    await handle.sync();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EINVAL' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP')
      throw error;
  } finally {
    await handle.close();
  }
}

async function createPrivateDirectory(path: string) {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  await assertPrivateDirectory(path);
}

async function assertPrivateDirectory(path: string) {
  const entry = await lstat(path);
  if (!entry.isDirectory() || (entry.mode & 0o077) !== 0)
    throw new Error('Audio storage requires a private directory.');
}

export interface AudioStorage {
  save(bytes: Buffer): Promise<string>;
  discard(key: string): Promise<void>;
  verify(key: string, length: number, digest: string): Promise<void>;
}

export async function initializeAudioStorage(
  database: ApiDatabase,
  root: string,
): Promise<AudioStorage> {
  return database.transaction(
    async (tx) => {
      // All files produced by an upload are created under the shared transaction lock.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${storageLock})`);
      const [identity] = await tx.select().from(audioStorageIdentity);
      if (!identity) throw new Error('Audio storage namespace is unavailable.');
      await assertPrivateDirectory(root);
      const path = join(root, identity.namespace);
      await createPrivateDirectory(path);
      await syncDirectory(root);
      const receipts = await tx
        .select({ key: audioChunks.storageKey })
        .from(audioChunks);
      const retained = new Set(receipts.map(({ key }) => key));
      for (const entry of await readdir(path, { withFileTypes: true })) {
        const match = filePattern.exec(entry.name);
        if (
          match &&
          entry.isFile() &&
          (match[2] === 'tmp' || !retained.has(match[1]!))
        )
          await unlink(join(path, entry.name));
      }
      await syncDirectory(path);

      return {
        async save(bytes) {
          const key = randomUUID();
          const temporary = join(path, key + '.tmp');
          let current = temporary;
          const file = await open(temporary, 'wx', 0o600);
          try {
            try {
              await file.writeFile(bytes);
              await file.sync();
            } finally {
              await file.close();
            }
            await rename(temporary, join(path, key + '.flac'));
            current = join(path, key + '.flac');
            await syncDirectory(path);
          } catch (error) {
            try {
              await unlink(current);
            } catch (cleanupError) {
              if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT')
                throw cleanupError;
            }
            throw error;
          }
          // An uncertain database commit leaves the final file for reconciliation.
          return key;
        },
        async discard(key) {
          await unlink(join(path, key + '.flac'));
          await syncDirectory(path);
        },
        async verify(key, length, digest) {
          const handle = await open(
            join(path, key + '.flac'),
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          );
          try {
            const entry = await handle.stat();
            if (
              !entry.isFile() ||
              entry.size !== length ||
              (entry.mode & 0o077) !== 0
            )
              throw new Error('Stored audio metadata does not match.');
            const bytes = Buffer.alloc(length + 1);
            let offset = 0;
            while (offset < bytes.length) {
              const { bytesRead } = await handle.read(
                bytes,
                offset,
                bytes.length - offset,
                offset,
              );
              if (!bytesRead) break;
              offset += bytesRead;
            }
            if (
              offset !== length ||
              sha256(bytes.subarray(0, length)) !== digest
            )
              throw new Error('Stored audio checksum does not match.');
          } finally {
            await handle.close();
          }
        },
      };
    },
    { isolationLevel: 'read committed' },
  );
}
