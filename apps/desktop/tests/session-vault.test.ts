import { describe, expect, it, vi } from 'vitest';
import {
  canEncryptSessions,
  createEncryptedVault,
  createMemoryVault,
  type SafeStorageLike,
  type VaultFiles,
} from '../src/main/session-vault';
import { authSession, secretToken } from './fakes/api';

/** Reversible stand-in for OS encryption. */
function fakeSafeStorage(
  overrides: Partial<SafeStorageLike> = {},
): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text, 'utf8').reverse(),
    decryptString: (data) => Buffer.from(data).reverse().toString('utf8'),
    ...overrides,
  };
}

function fakeFiles(): VaultFiles & { data: Map<string, Buffer> } {
  const data = new Map<string, Buffer>();
  return {
    data,
    read: async (path) => {
      const value = data.get(path);
      if (!value) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return value;
    },
    write: async (path, value) => {
      data.set(path, value);
    },
    remove: async (path) => {
      data.delete(path);
    },
  };
}

describe('canEncryptSessions', () => {
  it('uses OS encryption on Windows and macOS when available', () => {
    expect(canEncryptSessions(fakeSafeStorage(), 'win32')).toBe(true);
    expect(canEncryptSessions(fakeSafeStorage(), 'darwin')).toBe(true);
    expect(
      canEncryptSessions(
        fakeSafeStorage({ isEncryptionAvailable: () => false }),
        'darwin',
      ),
    ).toBe(false);
  });

  it('refuses the Linux plain-text fallback', () => {
    const backend = (name: string) =>
      fakeSafeStorage({ getSelectedStorageBackend: () => name });
    expect(canEncryptSessions(backend('gnome_libsecret'), 'linux')).toBe(true);
    expect(canEncryptSessions(backend('basic_text'), 'linux')).toBe(false);
    expect(canEncryptSessions(backend('unknown'), 'linux')).toBe(false);
    expect(canEncryptSessions(fakeSafeStorage(), 'linux')).toBe(false);
  });
});

describe('createEncryptedVault', () => {
  it('stores the session encrypted and reads it back', async () => {
    const files = fakeFiles();
    const vault = createEncryptedVault({
      safeStorage: fakeSafeStorage(),
      files,
      path: 'session.bin',
    });
    expect(await vault.load()).toBeNull();

    await vault.save(authSession());
    expect(files.data.get('session.bin')?.toString('utf8')).not.toContain(
      secretToken,
    );
    expect(await vault.load()).toEqual(authSession());

    await vault.clear();
    expect(files.data.has('session.bin')).toBe(false);
  });

  it('removes a file it cannot decrypt or validate', async () => {
    const files = fakeFiles();
    files.data.set('session.bin', Buffer.from('garbage'));
    const vault = createEncryptedVault({
      safeStorage: fakeSafeStorage({
        decryptString: vi.fn(() => {
          throw new Error('wrong key');
        }),
      }),
      files,
      path: 'session.bin',
    });
    expect(await vault.load()).toBeNull();
    expect(files.data.has('session.bin')).toBe(false);

    const storage = fakeSafeStorage();
    files.data.set(
      'session.bin',
      storage.encryptString(JSON.stringify({ accessToken: secretToken })),
    );
    const invalid = createEncryptedVault({
      safeStorage: storage,
      files,
      path: 'session.bin',
    });
    expect(await invalid.load()).toBeNull();
    expect(files.data.has('session.bin')).toBe(false);
  });
});

describe('createMemoryVault', () => {
  it('keeps the session only in memory', async () => {
    const vault = createMemoryVault();
    expect(vault.durable).toBe(false);
    await vault.save(authSession());
    expect(await vault.load()).toEqual(authSession());
    await vault.clear();
    expect(await vault.load()).toBeNull();
  });
});
