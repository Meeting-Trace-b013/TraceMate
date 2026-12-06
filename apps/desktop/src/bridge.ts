export const checkBackendChannel = 'tracemate:check-backend';
export const getMicrophoneAccessChannel = 'tracemate:get-microphone-access';
export const requestMicrophoneAccessChannel =
  'tracemate:request-microphone-access';
export const openMicrophoneSettingsChannel =
  'tracemate:open-microphone-settings';

export type BackendHealth =
  | { status: 'connected'; version: string }
  | { status: 'unavailable'; message: string };

/**
 * Operating-system microphone consent. `unknown` means the platform has no
 * readable setting (Linux) and the browser-level request decides.
 */
export type MicrophoneAccessStatus =
  'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';

export interface MicrophoneAccess {
  status: MicrophoneAccessStatus;
  /** The OS can still show its own consent prompt (macOS before a choice). */
  canRequest: boolean;
  /** TraceMate can open the OS microphone privacy settings. */
  canOpenSettings: boolean;
}

export interface DesktopBridge {
  checkBackend(): Promise<BackendHealth>;
  getMicrophoneAccess(): Promise<MicrophoneAccess>;
  requestMicrophoneAccess(): Promise<MicrophoneAccess>;
  openMicrophoneSettings(): Promise<boolean>;
}
