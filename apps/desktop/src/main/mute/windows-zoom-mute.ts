import type { ConferenceApp } from '@tracemate/contracts';
import { join } from 'node:path';
import type { MuteDetector } from './detector';
import {
  createHelperMuteDetector,
  type HelperDetectorOptions,
  type HelperProtocol,
} from './system-mute-helper';

/**
 * The fixed protocol of the Windows Zoom Desktop helper. It reads the
 * accessible name of Zoom's own microphone button and sends only these codes.
 * Main shows the matching verified label locally. ADR 002.
 */
export const windowsZoomProtocol: HelperProtocol = {
  id: 'windows-zoom-mute',
  kind: 'desktop-meeting-app',
  label: 'Zoom Desktop',
  freshness: { maxAgeMs: 300, reason: 'The Zoom mute reading expired.' },
  replies: {
    // The helper's fixed answer to the first request, sent before it reads Zoom.
    starting: {
      state: 'unknown',
      reason: 'The Zoom check is starting.',
    },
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
      reason: 'The Zoom meeting window is unavailable.',
      endsMute: true,
    },
    minimized: {
      state: 'unknown',
      reason:
        'The Zoom meeting window is minimized. Restore it so TraceMate can read your microphone state.',
    },
    ambiguous: {
      state: 'unknown',
      reason:
        'TraceMate could not identify a unique Zoom meeting or microphone control.',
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
      invalidate: 'The observed Zoom meeting window changed.',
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
    // Zoom is too busy to answer because its window is being dragged or resized.
    moving: {
      state: 'unknown',
      reason: 'The Zoom window is being moved.',
      transient: true,
      holdMs: 3_000,
    },
    'read-failed': {
      state: 'unknown',
      reason: 'Windows could not read the Zoom microphone control.',
      transient: true,
    },
  },
  reasons: {
    stopped: 'The Zoom accessibility helper stopped.',
    permission: 'Windows microphone permission is unavailable.',
    timeout: 'The Zoom accessibility helper did not respond in time.',
    invalid: 'The Zoom accessibility helper sent an invalid reading.',
    launchFailed: 'The Zoom accessibility helper could not start.',
  },
  // A cold .NET Framework start while Defender scans a newly built helper can
  // take seconds, as for the Windows input check. A known reading that late
  // would already be stale, so the helper answers the first request with
  // `starting` and binds in the background. Later requests use 300 ms.
  startupTimeoutMs: 5_000,
  // Zoom rebuilds its toolbar when the meeting window is restored, resized or
  // gains a panel, and that read can outlast the 300 ms freshness limit.
  slowReadLimitMs: 5_000,
  // Zoom also answers late when it is briefly busy. Holding the last reading for
  // one second keeps that from pausing the recording.
  holdMs: 1_000,
  restarts: true,
  keptMuteReason:
    'Zoom was muted when TraceMate last read it. Recording stays paused until Zoom shows your microphone on.',
};

export function createWindowsZoomMuteDetector(
  options: Omit<HelperDetectorOptions, 'binding'>,
): MuteDetector {
  return createHelperMuteDetector(windowsZoomProtocol, {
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
 * The Windows Zoom check runs when Zoom is the meeting app, in an internal beta
 * build (ADR 045) or in a development session with the dev renderer and
 * TRACEMATE_DEV_ZOOM_MSAA=1. A Zoom mute pauses recording; an unknown reading
 * keeps it running and is disclosed (ADR 042). No other build contains the
 * helper. ADR 002, ADR 003.
 */
export function windowsZoomDetectors({
  platform,
  beta,
  developmentRenderer,
  optIn,
  conferenceApp,
  mainDirectory,
  ...options
}: ZoomOptions): MuteDetector[] {
  if (
    platform !== 'win32' ||
    conferenceApp !== 'zoom' ||
    (!beta && (!developmentRenderer || optIn !== '1'))
  )
    return [];

  return [
    createWindowsZoomMuteDetector({
      ...options,
      helperPath: join(mainDirectory, 'tracemate-windows-zoom-mute.exe'),
    }),
  ];
}
