import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  unlink,
} from 'node:fs/promises';
import { join } from 'node:path';
import { isNull, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import { audioChunks, audioStorageIdentity } from '../../db/schema.js';
import type { Transaction } from '../idempotency.js';

const filePattern =
  /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(flac|tmp)$/;
const ownerClass = 1414350677;
const ownerObject = 1;
export const storageIdentityFile = '.tracemate-audio-volume';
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
  if (
    !entry.isDirectory() ||
    (entry.mode & 0o077) !== 0 ||
    entry.uid !== process.getuid?.()
  )
    throw new Error('Audio storage requires a private directory.');
}

export interface AudioStorage {
  assertOwned(tx: Transaction): Promise<void>;
  close(): void;
  save(bytes: Buffer): Promise<string>;
  discard(key: string): Promise<void>;
  verify(key: string, length: number, digest: string): Promise<void>;
  /**
   * Returns the stored bytes only after the file's length, private mode and
   * SHA-256 match the receipt (ADR 018, ADR 030). It never returns bytes that
   * failed a check. It does not change or delete anything: a missing or damaged
   * file throws and the receipt stays as it is.
   */
  readVerified(key: string, length: number, digest: string): Promise<Buffer>;
}

type StoredFiles = Pick<
  AudioStorage,
  'save' | 'discard' | 'verify' | 'readVerified'
>;

async function readVolumeMarker(root: string, namespace: string) {
  let handle;
  try {
    handle = await open(
      join(root, storageIdentityFile),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.size !== 74 ||
      (stat.mode & 0o077) !== 0 ||
      stat.uid !== process.getuid?.()
    )
      throw new Error('Audio storage identity metadata is invalid.');
    const bytes = Buffer.alloc(75);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const marker = bytes.toString('utf8', 0, bytesRead);
    const match =
      /^([0-9a-f-]{36}) ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\n$/.exec(
        marker,
      );
    if (match?.[1] !== namespace || !match[2])
      throw new Error('Audio storage identity does not match this database.');
    return match[2];
  } finally {
    await handle.close();
  }
}

async function publishVolumeMarker(
  root: string,
  namespace: string,
  id: string,
) {
  const staging = join(root, '.' + randomUUID() + '.volume');
  const handle = await open(staging, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(namespace + ' ' + id + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
    // A hard link publishes atomically without replacing a marker created by another database.
    await link(staging, join(root, storageIdentityFile));
  } finally {
    await unlink(staging);
  }
  await syncDirectory(root);
}

async function bindStorage(database: ApiDatabase, root: string) {
  return database.transaction(
    async (tx) => {
      // Any upload that survived a lost ownership connection still holds the shared lock.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${storageLock})`);
      const [identity] = await tx.select().from(audioStorageIdentity);
      if (!identity) throw new Error('Audio storage namespace is unavailable.');
      await assertPrivateDirectory(root);
      const marker = await readVolumeMarker(root, identity.namespace);
      if (identity.volumeId && marker !== identity.volumeId)
        throw new Error(
          'Audio storage identity is missing or does not match this database.',
        );

      const path = join(root, identity.namespace);
      const files = fileStorage(path);
      const receipts = await tx
        .select({
          key: audioChunks.storageKey,
          length: audioChunks.byteLength,
          digest: audioChunks.sha256,
        })
        .from(audioChunks);

      if (identity.volumeId || receipts.length)
        await assertPrivateDirectory(path);
      else await createPrivateDirectory(path);

      const volumeId = identity.volumeId ?? marker ?? randomUUID();
      if (!identity.volumeId) {
        // An upgrade can adopt existing audio only after locating every committed file.
        for (const { key, length, digest } of receipts)
          await files.verify(key, length, digest);
        if (!marker)
          await publishVolumeMarker(root, identity.namespace, volumeId);
        else await syncDirectory(root);
        await tx.execute(sql`SET LOCAL synchronous_commit = on`);
        await tx
          .update(audioStorageIdentity)
          .set({ volumeId })
          .where(isNull(audioStorageIdentity.volumeId));
      }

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
      return { files, path, namespace: identity.namespace, volumeId };
    },
    { isolationLevel: 'read committed' },
  );
}

export async function initializeAudioStorage(
  database: ApiDatabase,
  root: string,
): Promise<AudioStorage> {
  const owner = await database.$client.connect();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    owner.release(true);
  }
  owner.once('error', close);
  owner.once('end', close);
  try {
    const {
      rows: [lock],
    } = await owner.query<{ held: boolean; pid: number }>(
      'SELECT pg_try_advisory_lock($1::integer, $2::integer) AS held, pg_backend_pid() AS pid',
      [ownerClass, ownerObject],
    );
    if (!lock?.held)
      throw new Error('Another API instance owns the audio volume.');
    const { files, path, namespace, volumeId } = await bindStorage(
      database,
      root,
    );
    if (closed) throw new Error('Audio storage ownership was lost.');
    return {
      ...files,
      close,
      async assertOwned(tx) {
        if (closed) throw new Error('Audio storage ownership was lost.');
        const {
          rows: [result],
        } = await tx.execute<{ held: boolean }>(sql`
          SELECT EXISTS (
            SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted
            AND classid = ${ownerClass}::oid AND objid = ${ownerObject}::oid
            AND objsubid = 2 AND pid = ${lock.pid}
          ) AS held
        `);
        if (!result?.held || closed)
          throw new Error('Audio storage ownership was lost.');
        await assertPrivateDirectory(root);
        await assertPrivateDirectory(path);
        if ((await readVolumeMarker(root, namespace)) !== volumeId)
          throw new Error('Audio storage identity was lost.');
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}

/** Opens a stored chunk without following links and checks it against its receipt. */
async function readChecked(
  path: string,
  key: string,
  length: number,
  digest: string,
): Promise<Buffer> {
  const handle = await open(
    join(path, key + '.flac'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const entry = await handle.stat();
    if (!entry.isFile() || entry.size !== length || (entry.mode & 0o077) !== 0)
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
    if (offset !== length || sha256(bytes.subarray(0, length)) !== digest)
      throw new Error('Stored audio checksum does not match.');
    return bytes.subarray(0, length);
  } finally {
    await handle.close();
  }
}

function fileStorage(path: string): StoredFiles {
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
      await readChecked(path, key, length, digest);
    },
    readVerified(key, length, digest) {
      return readChecked(path, key, length, digest);
    },
  };
}
