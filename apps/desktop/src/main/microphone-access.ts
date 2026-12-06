import type { MicrophoneAccess, MicrophoneAccessStatus } from '../bridge';

type OsMediaStatus =
  'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';

/** The parts of Electron's systemPreferences used here. */
export interface MediaPreferences {
  getMediaAccessStatus?(
    mediaType: 'microphone' | 'camera' | 'screen',
  ): OsMediaStatus;
  askForMediaAccess?(mediaType: 'microphone' | 'camera'): Promise<boolean>;
}

export interface MicrophoneAccessDependencies {
  platform: NodeJS.Platform;
  preferences: MediaPreferences;
  openExternal(url: string): Promise<void>;
}

export interface MicrophoneAccessService {
  read(): MicrophoneAccess;
  request(): Promise<MicrophoneAccess>;
  /** Resolves true when the OS allows (or does not gate) microphone use. */
  ensure(): Promise<boolean>;
  openSettings(): Promise<boolean>;
}

/** Fixed OS deep links. The renderer never supplies a URL. */
export const microphoneSettingsUrls: Partial<Record<NodeJS.Platform, string>> =
  {
    darwin:
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
    win32: 'ms-settings:privacy-microphone',
  };

const knownStatuses = new Set<MicrophoneAccessStatus>([
  'granted',
  'denied',
  'restricted',
  'not-determined',
  'unknown',
]);

export function createMicrophoneAccess({
  platform,
  preferences,
  openExternal,
}: MicrophoneAccessDependencies): MicrophoneAccessService {
  const settingsUrl = microphoneSettingsUrls[platform];
  const canAsk =
    platform === 'darwin' &&
    typeof preferences.askForMediaAccess === 'function';

  function readStatus(): MicrophoneAccessStatus {
    if (platform !== 'darwin' && platform !== 'win32') return 'unknown';
    if (typeof preferences.getMediaAccessStatus !== 'function') {
      return 'unknown';
    }

    try {
      const status = preferences.getMediaAccessStatus('microphone');
      return knownStatuses.has(status) ? status : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  function read(): MicrophoneAccess {
    const status = readStatus();
    return {
      status,
      canRequest: canAsk && status === 'not-determined',
      canOpenSettings: settingsUrl !== undefined,
    };
  }

  async function request(): Promise<MicrophoneAccess> {
    const current = read();
    if (!current.canRequest || !preferences.askForMediaAccess) return current;

    try {
      await preferences.askForMediaAccess('microphone');
    } catch {
      // The status read below reports the outcome.
    }
    return read();
  }

  return {
    read,
    request,
    async ensure() {
      const { status } = await request();
      return status === 'granted' || status === 'unknown';
    },
    async openSettings() {
      if (!settingsUrl) return false;
      try {
        await openExternal(settingsUrl);
        return true;
      } catch {
        return false;
      }
    },
  };
}
