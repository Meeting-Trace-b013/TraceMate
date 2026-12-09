import type { MuteDetector } from './detector';
import {
  createHelperMuteDetector,
  type HelperDetectorOptions,
  type HelperProtocol,
} from './system-mute-helper';

const changed = {
  invalidate: 'The Windows default input changed or became unavailable.',
} as const;

export const windowsMuteProtocol: HelperProtocol = {
  id: 'windows-system-mute',
  label: 'Windows microphone',
  replies: {
    muted: { state: 'muted', reason: 'The Windows input is muted.' },
    // Features p. 4 lists "muted or volume 0" for this check. ADR 002.
    'volume-zero': { state: 'muted', reason: 'The Windows input volume is 0.' },
    unmuted: { state: 'unmuted', reason: 'The Windows input is unmuted.' },
    unsupported: {
      state: 'unknown',
      reason: 'This input does not report a Windows mute state.',
    },
    'read-failed': {
      state: 'unknown',
      reason: 'Windows could not read the input mute state.',
    },
    'device-changed': changed,
    'device-unavailable': changed,
  },
  reasons: {
    stopped: 'The Windows microphone check stopped.',
    permission: 'Windows microphone permission is unavailable.',
    timeout: 'The Windows microphone check did not respond in time.',
    invalid: 'The Windows microphone check sent an invalid reading.',
    launchFailed: 'The Windows microphone check could not start.',
  },
  // A cold .NET Framework start of a newly built helper took 2.8 s on the
  // development laptop while Defender scanned it. Later requests use 300 ms.
  startupTimeoutMs: 5_000,
};

/**
 * Chromium passes these two aliases unhashed and opens them with
 * GetDefaultAudioEndpoint(eCapture, eConsole | eCommunications). Every other
 * ID is an origin-scoped HMAC with no supported endpoint lookup. ADR 002.
 */
const roles: Readonly<Record<string, string>> = {
  default: 'console',
  communications: 'communications',
};

interface Options extends Omit<HelperDetectorOptions, 'binding'> {
  deviceId: string;
}

export function createWindowsSystemMuteDetector({
  deviceId,
  ...options
}: Options): MuteDetector {
  const role = Object.hasOwn(roles, deviceId) ? roles[deviceId] : undefined;
  return createHelperMuteDetector(windowsMuteProtocol, {
    ...options,
    binding: role
      ? { args: [role] }
      : { unmapped: 'Select System default to check Windows input mute.' },
  });
}
