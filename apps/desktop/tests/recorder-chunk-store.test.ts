import { createHash } from 'node:crypto';
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  chunkFileName,
  createChunkStore,
  nodeChunkFileSystem,
  type ChunkFileSystem,
} from '../src/main/recorder/chunk-store';

const account = '0b8f3c1e-8f7a-4c1b-9a51-1e3f1d2c4b5a';
const session = '7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const bytes = new TextEncoder().encode('fLaC test bytes for one chunk');
const digest = (data: Uint8Array) =>
  createHash('sha256').update(data).digest('hex');

describe('recorder chunk store', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tracemate-chunks-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function store(fileSystem: ChunkFileSystem = nodeChunkFileSystem) {
    return createChunkStore({ root, platform: process.platform, fileSystem });
  }

  it('publishes each chunk under the account and session with a matching SHA-256', async () => {
    const folder = await store().openSession(account, session);
    expect(folder.path).toBe(join(root, account, session));

    const saved = await folder.writeChunk(0, bytes);
    const onDisk = await readFile(join(folder.path, '000000.flac'));
    expect(new Uint8Array(onDisk)).toEqual(bytes);
    expect(saved).toEqual({
      path: join(folder.path, '000000.flac'),
      byteLength: bytes.length,
      sha256: digest(onDisk),
    });
    await folder.writeChunk(12, bytes);
    expect((await readdir(folder.path)).sort()).toEqual([
      '000000.flac',
      '000012.flac',
    ]);
    expect(chunkFileName(1_234_567)).toBe('1234567.flac');
  });

  it.skipIf(process.platform === 'win32')(
    'keeps folders and files private to the owner on POSIX systems',
    async () => {
      const folder = await store().openSession(account, session);
      await folder.writeChunk(0, bytes);
      expect((await stat(join(root, account))).mode & 0o777).toBe(0o700);
      expect((await stat(folder.path)).mode & 0o777).toBe(0o700);
      expect((await stat(join(folder.path, '000000.flac'))).mode & 0o777).toBe(
        0o600,
      );
    },
  );

  it.each([
    ['../escape', session],
    [account, '..'],
    [account.toUpperCase(), session],
    ['', session],
    [account, `${session}/x`],
  ])('refuses the folder IDs %j and %j', async (accountId, sessionId) => {
    await expect(store().openSession(accountId, sessionId)).rejects.toThrow(
      RangeError,
    );
    expect(await readdir(root)).toEqual([]);
  });

  it('never replaces a saved chunk', async () => {
    const folder = await store().openSession(account, session);
    await folder.writeChunk(3, bytes);
    await expect(
      folder.writeChunk(3, new TextEncoder().encode('different')),
    ).rejects.toThrow(/already exists/u);
    expect(
      new Uint8Array(await readFile(join(folder.path, '000003.flac'))),
    ).toEqual(bytes);
  });

  type Failure = 'open' | 'write' | 'sync' | 'rename' | 'directory-sync';

  function failing(failure: Failure): ChunkFileSystem {
    const boom = () =>
      Promise.reject(Object.assign(new Error(failure), { code: 'EIO' }));
    return {
      ...nodeChunkFileSystem,
      async open(path, flags, mode) {
        if (failure === 'open' && flags === 'w') return boom();
        if (failure === 'directory-sync' && flags !== 'w') {
          return { writeFile: boom, sync: boom, close: async () => undefined };
        }
        const handle = await nodeChunkFileSystem.open(path, flags, mode);
        return {
          writeFile: async (data) => {
            if (failure === 'write') {
              // Leave a partial temporary file behind, as a full disk would.
              await handle.writeFile(data.subarray(0, 4));
              return boom();
            }
            return handle.writeFile(data);
          },
          sync: () => (failure === 'sync' ? boom() : handle.sync()),
          close: () => handle.close(),
        };
      },
      rename: (from, to) =>
        failure === 'rename' ? boom() : nodeChunkFileSystem.rename(from, to),
    };
  }

  it.each<Failure>(['open', 'write', 'sync', 'rename', 'directory-sync'])(
    'leaves no visible or partial file when the %s step fails',
    async (failure) => {
      // Directory sync runs on POSIX; force that path on every OS here.
      const folder = await createChunkStore({
        root,
        platform: 'linux',
        fileSystem: failing(failure),
      }).openSession(account, session);
      await expect(folder.writeChunk(0, bytes)).rejects.toThrow(failure);
      expect(await readdir(folder.path)).toEqual([]);
    },
  );

  it('replaces a stale temporary file left by an earlier attempt', async () => {
    const folder = await store().openSession(account, session);
    await writeFile(join(folder.path, '000000.flac.partial'), 'stale');
    await folder.writeChunk(0, bytes);
    expect(await readdir(folder.path)).toEqual(['000000.flac']);
  });
});
