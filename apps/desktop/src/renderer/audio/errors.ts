export type MicrophoneErrorKind = 'blocked' | 'missing' | 'busy' | 'unknown';

export interface MicrophoneError {
  kind: MicrophoneErrorKind;
  message: string;
}

function errorName(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error) {
    return String((error as { name: unknown }).name);
  }
  return '';
}

/**
 * Map a getUserMedia failure to a state the picker can explain. The message
 * never repeats the raw error text, which can name devices.
 */
export function describeMicrophoneError(error: unknown): MicrophoneError {
  switch (errorName(error)) {
    case 'NotAllowedError':
    case 'SecurityError':
      return {
        kind: 'blocked',
        message:
          'Microphone access is blocked. Allow TraceMate to use the microphone in your system privacy settings, then check again.',
      };
    case 'NotFoundError':
    case 'OverconstrainedError':
      return {
        kind: 'missing',
        message: 'The selected microphone is not available.',
      };
    case 'NotReadableError':
    case 'AbortError':
      return {
        kind: 'busy',
        message:
          'The microphone could not be opened. Another app may be using it, or the system may be blocking access.',
      };
    default:
      return {
        kind: 'unknown',
        message: 'The microphone could not be opened.',
      };
  }
}
