export type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const microphonePreferenceKey = 'tracemate.microphone.deviceId';

/** Read the remembered microphone. Storage failures behave as no choice. */
export function loadSavedMicrophone(storage: PreferenceStorage): string | null {
  try {
    const value = storage.getItem(microphonePreferenceKey);
    return value ? value : null;
  } catch {
    return null;
  }
}

export function saveMicrophone(
  storage: PreferenceStorage,
  deviceId: string,
): void {
  try {
    storage.setItem(microphonePreferenceKey, deviceId);
  } catch {
    // Remembering the choice is a convenience. The picker keeps working.
  }
}
