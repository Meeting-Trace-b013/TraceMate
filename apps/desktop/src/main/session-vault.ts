import type { AuthSession } from '@tracemate/contracts';
import { isAuthSession } from './api-validation';

/**
 * Where main keeps the session between launches. See ADR 017 (proposed).
 * The renderer never reads the vault or the token it holds.
 */
export interface SessionVault {
  /** True when the vault survives an app restart. */
  readonly durable: boolean;
  load(): Promise<AuthSession | null>;
  save(session: AuthSession): Promise<void>;
  clear(): Promise<void>;
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  getSelectedStorageBackend?(): string;
}

export interface VaultFiles {
  read(path: string): Promise<Buffer>;
  write(path: string, data: Buffer): Promise<void>;
  remove(path: string): Promise<void>;
}

/** Keeps the session for this launch only. */
export function createMemoryVault(): SessionVault {
  let stored: AuthSession | null = null;
  return {
    durable: false,
    load: async () => stored,
    save: async (session) => {
      stored = session;
    },
    clear: async () => {
      stored = null;
    },
  };
}

/**
 * Electron safeStorage is usable when the OS supplies the key: Keychain on
 * macOS, DPAPI on Windows, and a secret service or KWallet on Linux. Linux
 * `basic_text` uses a hard-coded key, so it counts as unavailable.
 */
export function canEncryptSessions(
  safeStorage: SafeStorageLike,
  platform: NodeJS.Platform,
): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  if (platform !== 'linux') return true;
  const backend = safeStorage.getSelectedStorageBackend?.() ?? 'unknown';
  return backend !== 'basic_text' && backend !== 'unknown';
}

/**
 * Encrypts audio that waits for the server's confirmation with the OS key
 * (ADR 024). `safeStorage` takes text, so the bytes travel as base64.
 */
export function createHeldAudioCipher(
  safeStorage: SafeStorageLike,
  platform: NodeJS.Platform,
) {
  return {
    available: () => canEncryptSessions(safeStorage, platform),
    seal: (bytes: Uint8Array): Uint8Array =>
      safeStorage.encryptString(Buffer.from(bytes).toString('base64')),
    open: (sealed: Uint8Array): Uint8Array =>
      Buffer.from(safeStorage.decryptString(Buffer.from(sealed)), 'base64'),
  };
}

/**
 * Stores the session encrypted with the OS key in a private file. A file that
 * cannot be read, decrypted or validated is removed and the user signs in.
 */
export function createEncryptedVault({
  safeStorage,
  files,
  path,
}: {
  safeStorage: SafeStorageLike;
  files: VaultFiles;
  path: string;
}): SessionVault {
  async function clear(): Promise<void> {
    try {
      await files.remove(path);
    } catch {
      // Already absent.
    }
  }

  return {
    durable: true,
    async load() {
      let encrypted: Buffer;
      try {
        encrypted = await files.read(path);
      } catch {
        return null;
      }
      try {
        const session: unknown = JSON.parse(
          safeStorage.decryptString(encrypted),
        );
        if (isAuthSession(session)) return session;
      } catch {
        // Fall through and discard the unreadable file.
      }
      await clear();
      return null;
    },
    async save(session) {
      await files.write(
        path,
        safeStorage.encryptString(JSON.stringify(session)),
      );
    },
    clear,
  };
}
