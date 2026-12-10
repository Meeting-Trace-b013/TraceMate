import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatPairingCode,
  isExtensionToken,
  loadOrCreateExtensionToken,
  tokensMatch,
} from '../src/main/mute/extension-token';

function memoryFiles(initial?: string) {
  let content = initial;
  return {
    read: vi.fn(async () => {
      if (content === undefined) {
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      }
      return content;
    }),
    write: vi.fn(async (_path: string, data: string) => {
      content = data;
    }),
    content: () => content,
  };
}

describe('per-install extension token', () => {
  let directory: string | null = null;
  afterEach(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
    directory = null;
  });

  it('creates 32 random bytes once and reuses them', async () => {
    const files = memoryFiles();
    const first = await loadOrCreateExtensionToken({ path: 'p', files });
    expect(isExtensionToken(first)).toBe(true);
    expect(Buffer.from(first, 'base64url')).toHaveLength(32);
    expect(JSON.parse(files.content()!)).toEqual({ v: 1, token: first });
    const second = await loadOrCreateExtensionToken({ path: 'p', files });
    expect(second).toBe(first);
    expect(files.write).toHaveBeenCalledOnce();
  });

  it('replaces a corrupt or foreign file with a new token', async () => {
    for (const content of [
      'not json',
      '{"v":2,"token":"x"}',
      '{"v":1,"token":"short"}',
      'null',
    ]) {
      const files = memoryFiles(content);
      const token = await loadOrCreateExtensionToken({ path: 'p', files });
      expect(isExtensionToken(token)).toBe(true);
      expect(files.write).toHaveBeenCalledOnce();
    }
  });

  it('keeps the link closed when the file cannot be read', async () => {
    const files = memoryFiles();
    files.read.mockRejectedValueOnce(
      Object.assign(new Error('denied'), { code: 'EACCES' }),
    );
    await expect(
      loadOrCreateExtensionToken({ path: 'p', files }),
    ).rejects.toThrow('denied');
    expect(files.write).not.toHaveBeenCalled();
  });

  it('writes a file only the user can read', async () => {
    directory = await mkdtemp(join(tmpdir(), 'tracemate-token-'));
    const path = join(directory, 'extension-link.json');
    const token = await loadOrCreateExtensionToken({
      path,
      files: {
        read: (file) => readFile(file, 'utf8'),
        write: (file, data) => writeFile(file, data, { mode: 0o600 }),
      },
    });
    expect(JSON.parse(await readFile(path, 'utf8')).token).toBe(token);
    if (process.platform !== 'win32') {
      // Windows keeps the profile folder private through its ACL instead.
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
  });

  it('formats the pairing code with the port', () => {
    expect(formatPairingCode(47615, 'A'.repeat(43))).toBe(
      `TM1.47615.${'A'.repeat(43)}`,
    );
  });

  it('compares tokens in constant time and refuses near misses', () => {
    const token = 'A'.repeat(43);
    expect(tokensMatch(token, token)).toBe(true);
    expect(tokensMatch(token, `${token}A`)).toBe(false);
    expect(tokensMatch(token, token.slice(1))).toBe(false);
    expect(tokensMatch(token, '')).toBe(false);
    expect(tokensMatch(token, 'B'.repeat(43))).toBe(false);
  });
});
