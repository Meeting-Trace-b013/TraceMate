import { randomBytes } from 'node:crypto';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface SigningKeySettings {
  secret?: string;
  file?: string;
}

function decodeKey(value: string | undefined): Buffer | undefined {
  if (!value || value.length < 43) return undefined;
  const key = Buffer.from(value, 'base64url');
  if (key.length >= 32 && key.toString('base64url') === value) return key;
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

function readKeyFile(path: string): Buffer {
  const file = lstatSync(path);
  if (!file.isFile() || (process.platform !== 'win32' && file.mode & 0o077)) {
    throw new Error('Signing key file must be private.');
  }
  const key = decodeKey(readFileSync(path, 'utf8').trim());
  if (!key) throw new Error('Invalid signing key file.');
  return key;
}

export function loadSigningKey(settings: SigningKeySettings = {}): Buffer {
  const supplied = decodeKey(settings.secret);
  if (supplied) return supplied;

  const path = settings.file ?? join(homedir(), '.tracemate', 'jwt-secret');
  try {
    try {
      return readKeyFile(path);
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
    }

    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const staging = mkdtempSync(join(dirname(path), '.jwt-secret-'));
    try {
      const keyFile = join(staging, 'key');
      writeFileSync(keyFile, randomBytes(32).toString('base64url'), {
        mode: 0o600,
        flag: 'wx',
      });
      // Publish a complete file without overwriting a concurrent process's key.
      try {
        linkSync(keyFile, path);
      } catch (error) {
        if (!hasCode(error, 'EEXIST')) throw error;
      }
      return readKeyFile(path);
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  } catch {
    throw new Error('Could not load or create the private JWT signing key.');
  }
}
