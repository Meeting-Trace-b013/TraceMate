import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadSigningKey } from '../src/modules/auth/signing-key.js';

describe('JWT signing key', () => {
  let folder: string;
  let file: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'tracemate-jwt-'));
    file = join(folder, 'private', 'jwt-secret');
  });

  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('generates and reuses one private key when the configured value is weak or absent', () => {
    const key = loadSigningKey({ secret: 'short-unusable-value', file });
    expect(key).toHaveLength(32);
    expect(readFileSync(file, 'utf8')).toBe(key.toString('base64url'));
    expect(loadSigningKey({ file })).toEqual(key);
    if (process.platform !== 'win32')
      expect(statSync(file).mode & 0o077).toBe(0);
  });

  it('uses the configured strong key without needing a local key file', () => {
    const key = randomBytes(32);
    expect(loadSigningKey({ secret: key.toString('base64url'), file })).toEqual(
      key,
    );
    expect(() => statSync(file)).toThrow();
  });

  it('fails startup on a malformed persisted key with a sanitized error', () => {
    loadSigningKey({ file });
    writeFileSync(file, 'malformed-test-contents');
    expect(() => loadSigningKey({ file })).toThrow(
      /^Could not load or create the private JWT signing key\.$/,
    );
    expect(readFileSync(file, 'utf8')).toBe('malformed-test-contents');
  });

  it.skipIf(process.platform === 'win32')(
    'rejects a key file readable by other users',
    () => {
      loadSigningKey({ file });
      chmodSync(file, 0o644);
      expect(() => loadSigningKey({ file })).toThrow(
        'Could not load or create the private JWT signing key.',
      );
    },
  );
});
