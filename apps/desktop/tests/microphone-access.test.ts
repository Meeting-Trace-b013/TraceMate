import { describe, expect, it, vi } from 'vitest';
import {
  createMicrophoneAccess,
  microphoneSettingsUrls,
  type MediaPreferences,
} from '../src/main/microphone-access';

type Status = ReturnType<NonNullable<MediaPreferences['getMediaAccessStatus']>>;

function preferences(initial: Status, afterAsk: Status = initial) {
  let status = initial;
  return {
    getMediaAccessStatus: vi.fn(() => status),
    askForMediaAccess: vi.fn(async () => {
      status = afterAsk;
      return afterAsk === 'granted';
    }),
  };
}

describe('createMicrophoneAccess', () => {
  it('prompts on macOS when the user has not decided, then reports the result', async () => {
    const prefs = preferences('not-determined', 'granted');
    const access = createMicrophoneAccess({
      platform: 'darwin',
      preferences: prefs,
      openExternal: vi.fn(),
    });

    expect(access.read()).toEqual({
      status: 'not-determined',
      canRequest: true,
      canOpenSettings: true,
    });
    await expect(access.request()).resolves.toMatchObject({
      status: 'granted',
      canRequest: false,
    });
    expect(prefs.askForMediaAccess).toHaveBeenCalledExactlyOnceWith(
      'microphone',
    );
    await expect(access.ensure()).resolves.toBe(true);
    expect(prefs.askForMediaAccess).toHaveBeenCalledOnce();
  });

  it('does not prompt again after macOS access was denied', async () => {
    const prefs = preferences('denied');
    const access = createMicrophoneAccess({
      platform: 'darwin',
      preferences: prefs,
      openExternal: vi.fn(),
    });
    await expect(access.ensure()).resolves.toBe(false);
    expect(prefs.askForMediaAccess).not.toHaveBeenCalled();
  });

  it('reports a Windows privacy block without prompting', async () => {
    const prefs = preferences('denied');
    const access = createMicrophoneAccess({
      platform: 'win32',
      preferences: prefs,
      openExternal: vi.fn(),
    });
    expect(access.read()).toEqual({
      status: 'denied',
      canRequest: false,
      canOpenSettings: true,
    });
    await expect(access.ensure()).resolves.toBe(false);
    expect(prefs.askForMediaAccess).not.toHaveBeenCalled();
  });

  it('allows platforms without an OS setting and offers no settings link', async () => {
    const prefs = preferences('denied');
    const access = createMicrophoneAccess({
      platform: 'linux',
      preferences: prefs,
      openExternal: vi.fn(),
    });
    expect(access.read()).toEqual({
      status: 'unknown',
      canRequest: false,
      canOpenSettings: false,
    });
    await expect(access.ensure()).resolves.toBe(true);
    await expect(access.openSettings()).resolves.toBe(false);
    expect(prefs.getMediaAccessStatus).not.toHaveBeenCalled();
  });

  it('treats an unreadable status as unknown', () => {
    const access = createMicrophoneAccess({
      platform: 'win32',
      preferences: {
        getMediaAccessStatus: () => {
          throw new Error('not supported');
        },
      },
      openExternal: vi.fn(),
    });
    expect(access.read().status).toBe('unknown');
  });

  it.each(['darwin', 'win32'] as const)(
    'opens the fixed %s microphone settings page',
    async (platform) => {
      const openExternal = vi.fn(async () => undefined);
      const access = createMicrophoneAccess({
        platform,
        preferences: preferences('denied'),
        openExternal,
      });
      await expect(access.openSettings()).resolves.toBe(true);
      expect(openExternal).toHaveBeenCalledExactlyOnceWith(
        microphoneSettingsUrls[platform],
      );
    },
  );

  it('reports a settings page that could not open', async () => {
    const access = createMicrophoneAccess({
      platform: 'darwin',
      preferences: preferences('denied'),
      openExternal: vi.fn(async () => {
        throw new Error('no handler');
      }),
    });
    await expect(access.openSettings()).resolves.toBe(false);
  });
});
