import type { ConferenceApp } from '@tracemate/contracts';
import { join } from 'node:path';
import type { MuteDetector } from './detector';
import {
  createHelperMuteDetector,
  type HelperDetectorOptions,
  type HelperProtocol,
} from './system-mute-helper';

const zoomProtocol: HelperProtocol = {
  id: 'macos-zoom-mute',
  kind: 'desktop-meeting-app',
  label: 'Zoom Desktop',
  warmupTimeoutMs: 1_500,
  restarts: true,
  keptMuteReason:
    'Zoom was muted when TraceMate last read it. Recording stays paused until Zoom shows your microphone on.',
  freshness: { maxAgeMs: 300, reason: 'The Zoom mute reading expired.' },
  replies: {
    muted: {
      state: 'muted',
      reason: 'Your Zoom microphone is muted.',
      controlText: 'Unmute my audio',
    },
    unmuted: {
      state: 'unmuted',
      reason: 'Your Zoom microphone is unmuted.',
      controlText: 'Mute my audio',
    },
    disconnected: {
      state: 'unknown',
      reason: 'Zoom computer audio is disconnected.',
      controlText: 'Join audio',
    },
    'missing-control': {
      state: 'unknown',
      reason:
        'The Zoom microphone control is unavailable. Keep meeting controls visible in Zoom.',
    },
    'missing-window': {
      state: 'unknown',
      reason: 'The Zoom meeting window is unavailable or minimized.',
    },
    'not-in-meeting': {
      state: 'unknown',
      reason: 'You are not in a Zoom meeting.',
      endsMute: true,
    },
    minimized: {
      state: 'unknown',
      reason: 'The Zoom meeting window is minimized.',
    },
    ambiguous: {
      state: 'unknown',
      reason: 'TraceMate could not identify a unique Zoom microphone control.',
    },
    'permission-denied': {
      state: 'unknown',
      reason:
        'macOS Accessibility permission is unavailable for the Zoom check.',
      endsMute: true,
    },
    'app-closed': {
      state: 'unknown',
      reason: 'Zoom Desktop is unavailable.',
      endsMute: true,
    },
    'app-terminated': {
      invalidate: 'The observed Zoom Desktop process ended.',
      endsMute: true,
    },
    'binding-changed': {
      invalidate: 'The observed Zoom process or meeting window changed.',
    },
    'untrusted-app': {
      state: 'unknown',
      reason: 'TraceMate could not verify the Zoom Desktop process.',
      endsMute: true,
    },
    unrecognized: {
      state: 'unknown',
      reason:
        'The Zoom microphone control did not expose a recognized English state.',
    },
    'read-failed': {
      state: 'unknown',
      reason: 'macOS could not read the Zoom microphone control.',
    },
  },
  reasons: {
    stopped: 'The Zoom Accessibility helper stopped.',
    permission: 'macOS microphone permission is unavailable.',
    timeout: 'The Zoom Accessibility helper did not respond in time.',
    invalid: 'The Zoom Accessibility helper sent an invalid reading.',
    launchFailed: 'The Zoom Accessibility helper could not start.',
  },
};

export function createMacOSZoomMuteDetector(
  options: Omit<HelperDetectorOptions, 'binding'>,
): MuteDetector {
  return createHelperMuteDetector(zoomProtocol, {
    ...options,
    binding: { args: [] },
  });
}

interface ZoomOptions extends Omit<
  HelperDetectorOptions,
  'binding' | 'helperPath'
> {
  platform: NodeJS.Platform;
  /** An internal beta build, which always has the helper (ADR 045). */
  beta: boolean;
  developmentRenderer: boolean;
  optIn: string | undefined;
  conferenceApp: ConferenceApp | null;
  mainDirectory: string;
}

/**
 * The macOS Zoom check runs when Zoom is the meeting app, in an internal beta
 * build (ADR 045) or in a development session with the dev renderer and
 * TRACEMATE_DEV_ZOOM_AX=1. A Zoom mute pauses recording; an unknown reading
 * keeps it running and is disclosed (ADR 042). No other build contains the
 * helper (ADR 002).
 */
export function macOSZoomDetectors({
  platform,
  beta,
  developmentRenderer,
  optIn,
  conferenceApp,
  mainDirectory,
  ...options
}: ZoomOptions): MuteDetector[] {
  if (
    platform !== 'darwin' ||
    conferenceApp !== 'zoom' ||
    (!beta && (!developmentRenderer || optIn !== '1'))
  )
    return [];

  return [
    createMacOSZoomMuteDetector({
      ...options,
      helperPath: join(mainDirectory, 'tracemate-macos-zoom-mute'),
    }),
  ];
}
