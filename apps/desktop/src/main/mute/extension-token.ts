import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * The per-install secret shared by TraceMate and its browser extension
 * (Task 2.15, ADR 026). Main generates 32 random bytes once and keeps them in
 * a file only the user can read. The participant copies a pairing code that
 * carries the port and token into the extension. The token never reaches
 * the renderer or a log.
 */

const tokenPattern = /^[A-Za-z0-9_-]{43}$/u;
const fileVersion = 1;

export interface TokenFiles {
  read(path: string): Promise<string>;
  /** Writes with user-only permissions, replacing any existing file. */
  write(path: string, data: string): Promise<void>;
}

export interface TokenStoreOptions {
  path: string;
  files: TokenFiles;
  random?: (size: number) => Buffer;
}

export function isExtensionToken(value: unknown): value is string {
  return typeof value === 'string' && tokenPattern.test(value);
}

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

/**
 * Returns the stored token, or creates and stores a new one when the file is
 * missing or unreadable as a token. A read failure other than a missing file
 * (such as a permission error) is thrown, so the link stays closed.
 */
export async function loadOrCreateExtensionToken({
  path,
  files,
  random = randomBytes,
}: TokenStoreOptions): Promise<string> {
  try {
    const stored: unknown = JSON.parse(await files.read(path));
    if (
      typeof stored === 'object' &&
      stored !== null &&
      (stored as Record<string, unknown>).v === fileVersion &&
      isExtensionToken((stored as Record<string, unknown>).token)
    ) {
      return (stored as { token: string }).token;
    }
  } catch (error) {
    if (!isMissing(error) && !(error instanceof SyntaxError)) throw error;
  }
  const token = random(32).toString('base64url');
  if (!isExtensionToken(token)) throw new Error('Token generation failed.');
  await files.write(path, `${JSON.stringify({ v: fileVersion, token })}\n`);
  return token;
}

/** The code the participant pastes into the extension: `TM1.<port>.<token>`. */
export function formatPairingCode(port: number, token: string): string {
  return `TM1.${port}.${token}`;
}

/**
 * Compares a presented token with the stored one in constant time. Hashing
 * both first gives equal lengths, so the comparison time reveals neither the
 * token nor its length.
 */
export function tokensMatch(expected: string, presented: string): boolean {
  const a = createHash('sha256').update(expected, 'utf8').digest();
  const b = createHash('sha256').update(presented, 'utf8').digest();
  return timingSafeEqual(a, b) && isExtensionToken(presented);
}
