import type { MuteDetector } from './detector';
import {
  createHelperMuteDetector,
  type HelperDetectorOptions,
  type HelperProtocol,
} from './system-mute-helper';

const changed = {
  invalidate: 'The macOS default input changed or became unavailable.',
} as const;

export const macOSMuteProtocol: HelperProtocol = {
  id: 'macos-system-mute',
  label: 'macOS microphone',
  warmupTimeoutMs: 1_500,
  freshness: { maxAgeMs: 300, reason: 'The macOS microphone reading expired.' },
  replies: {
    muted: { state: 'muted', reason: 'The macOS input is muted.' },
    'volume-zero': { state: 'muted', reason: 'The macOS input volume is 0.' },
    unmuted: { state: 'unmuted', reason: 'The macOS input is unmuted.' },
    unsupported: {
      state: 'unknown',
      reason: 'This input does not report both macOS mute and input volume.',
    },
    'read-failed': {
      state: 'unknown',
      reason: 'macOS could not read the input mute or volume.',
    },
    'device-changed': changed,
    'device-unavailable': changed,
  },
  reasons: {
    stopped: 'The macOS microphone check stopped.',
    permission: 'macOS microphone permission is unavailable.',
    timeout: 'The macOS microphone check did not respond in time.',
    invalid: 'The macOS microphone check sent an invalid reading.',
    launchFailed: 'The macOS microphone check could not start.',
  },
};

interface Options extends Omit<HelperDetectorOptions, 'binding'> {
  deviceId: string;
}

/** Only Chromium's default alias has a supported mapping to the HAL input. */
export function createMacOSSystemMuteDetector({
  deviceId,
  ...options
}: Options): MuteDetector {
  return createHelperMuteDetector(macOSMuteProtocol, {
    ...options,
    binding:
      deviceId === 'default'
        ? { args: [] }
        : { unmapped: 'Select System default to check macOS input mute.' },
  });
}
