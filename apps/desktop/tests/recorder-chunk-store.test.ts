import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  checkChunkFile,
  chunkFileName,
  createChunkFiles,
  sha256,
} from '../src/main/recorder/chunk-store';

const bytes = new TextEncoder().encode('fLaC test bytes for one chunk');

describe('recorder chunk files', () => {
  let root: string;
  let partial: string;
  let target: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'tracemate-chunks-'));
    partial = join(root, '000000.flac.partial');
    target = join(root, '000000.flac');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('flushes the temporary file and publishes it under the final name', async () => {
    const files = createChunkFiles(process.platform);
    await files.writePartial(partial, bytes);
    expect(await checkChunkFile(target, bytes.length, sha256(bytes))).toBe(
      'missing',
    );
    await files.publish(partial, target);
    expect(await checkChunkFile(target, bytes.length, sha256(bytes))).toBe(
      'available',
    );
    expect(await checkChunkFile(partial, bytes.length, sha256(bytes))).toBe(
      'missing',
    );
    expect(chunkFileName(1_234_567)).toBe('1234567.flac');
  });

  it('keeps an earlier partial on a duplicate write', async () => {
    const files = createChunkFiles(process.platform);
    await writeFile(partial, 'earlier attempt');
    await expect(files.writePartial(partial, bytes)).rejects.toMatchObject({
      code: 'EEXIST',
    });
    expect(await readFile(partial, 'utf8')).toBe('earlier attempt');
  });

  it.skipIf(process.platform === 'win32')(
    'keeps directories and temporary files private on POSIX',
    async () => {
      const files = createChunkFiles(process.platform);
      const folder = join(root, 'new');
      await files.privateDirectory(folder);
      await files.writePartial(join(folder, 'new.partial'), bytes);
      expect((await stat(folder)).mode & 0o777).toBe(0o700);
      expect((await stat(join(folder, 'new.partial'))).mode & 0o777).toBe(
        0o600,
      );
    },
  );
});
