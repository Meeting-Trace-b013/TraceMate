import type { ConferenceApp } from '@tracemate/contracts';
import type {
  BrowserExtensionLinkState,
  BrowserExtensionStatus,
  BrowserMeetingPresence,
} from '../../browser-extension';
import type { MuteState } from '../../recording-policy';
import type { MuteDetector, MuteDetectorEvent } from './detector';
import type { ExtensionLink, ExtensionLinkState } from './extension-link';
import type {
  ExtensionMessage,
  ExtensionReadingDetail,
} from './extension-protocol';

/**
 * Turns validated extension messages into one browser-meeting reading for
 * the Smart Mute policy (FR-023, FR-025, ADR 026). A tab reports at least
 * every few seconds. A tab that stops reporting, a closed tab, a dead
 * extension, a link that is not running and a meeting without a readable
 * control all become unknown, never unmuted (ADR 002, ADR 003).
 */

/** A tab that has not reported for this long is dropped (three heartbeats). */
export const sourceTimeoutMs = 6_000;
/**
 * The extension counts as connected this long after any valid message. Its
 * service worker says hello every 30 seconds while no Meet tab reports.
 */
export const presenceTimeoutMs = 75_000;
/** More tabs than this is not a real meeting. The oldest is dropped. */
export const maxSources = 16;

export interface BrowserReading {
  state: MuteState;
  /** A fixed explanation. Page text never appears here. */
  reason: string;
  /** The label of the participant's own toggle, shown locally only. */
  controlText: string | null;
}

export const browserReasons = {
  linkDown: 'The browser extension link is not running on this computer.',
  notConnected: 'The TraceMate browser extension is not connected.',
  stoppedReporting:
    'Google Meet stopped reporting. The browser or the extension may have closed.',
  noTab: 'No Google Meet tab is reporting.',
  notInCall: 'Google Meet is open but you are not in a call.',
  severalCalls: 'More than one Google Meet call is open.',
  muted: 'Google Meet reports that you are muted.',
  unmuted: 'Google Meet reports that you are unmuted.',
  'control-not-found': 'Google Meet’s microphone button was not found.',
  ambiguous: 'Google Meet’s microphone button shows conflicting states.',
  unreadable: 'Google Meet’s microphone button has no readable state.',
} as const;

interface Source {
  state: MuteState;
  detail: ExtensionReadingDetail;
  controlText: string | null;
  /** The extension's reading time, to drop reordered reports. */
  observedAt: number;
  /** When main accepted the latest report from this tab. */
  seenAt: number;
}

export interface BrowserMeetingTracker {
  current(): BrowserReading;
  status(): BrowserExtensionStatus;
  /** Called after any change to the reading or the status. */
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

export interface TrackerOptions {
  link: Pick<ExtensionLink, 'state' | 'subscribe'>;
  now?(): number;
}

function linkState(state: ExtensionLinkState): BrowserExtensionLinkState {
  if (state === 'running') return 'running';
  return state === 'starting' ? 'starting' : 'unavailable';
}

/**
 * Long-lived and app-wide, so a new recording session gets the extension's
 * current reading at once instead of waiting for the next heartbeat.
 */
export function createBrowserMeetingTracker({
  link,
  now = Date.now,
}: TrackerOptions): BrowserMeetingTracker {
  const sources = new Map<string, Source>();
  const listeners = new Set<() => void>();
  let lastSeenAt: number | null = null;
  /**
   * A tab timed out without saying `closed`. Leaving Meet or closing the tab
   * sends `closed`, so silence means the extension or the browser stopped.
   * Only a message that arrives after the timeout clears it.
   */
  let silent = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function notify(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // A failing listener must not stop the others.
      }
    }
  }

  function connected(at: number): boolean {
    return (
      !silent && lastSeenAt !== null && at - lastSeenAt < presenceTimeoutMs
    );
  }

  function expire(at: number): void {
    for (const [id, source] of sources) {
      if (at - source.seenAt < sourceTimeoutMs) continue;
      sources.delete(id);
      silent = true;
    }
  }

  function schedule(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const at = now();
    const deadlines = [...sources.values()].map(
      (source) => source.seenAt + sourceTimeoutMs,
    );
    if (connected(at) && lastSeenAt !== null) {
      deadlines.push(lastSeenAt + presenceTimeoutMs);
    }
    if (deadlines.length === 0) return;
    const delay = Math.max(0, Math.min(...deadlines) - at);
    timer = setTimeout(() => {
      timer = null;
      expire(now());
      schedule();
      notify();
    }, delay);
    timer.unref?.();
  }

  function record(message: ExtensionMessage): void {
    const at = now();
    lastSeenAt = at;
    silent = false;
    if (message.kind === 'closed') {
      sources.delete(message.source);
    } else if (message.kind === 'report') {
      const previous = sources.get(message.source);
      // A report that left the browser before the current one is stale.
      if (previous && message.observedAt < previous.observedAt) return;
      if (!previous && sources.size >= maxSources) {
        const oldest = [...sources.entries()].sort(
          (a, b) => a[1].seenAt - b[1].seenAt,
        )[0];
        if (oldest) sources.delete(oldest[0]);
      }
      sources.set(message.source, {
        state: message.state,
        detail: message.detail,
        controlText: message.controlText,
        observedAt: message.observedAt,
        seenAt: at,
      });
    }
    expire(at);
    schedule();
    notify();
  }

  const unsubscribe = link.subscribe((event) => {
    if (event.type === 'message') {
      record(event.message);
    } else {
      if (event.state !== 'running') {
        sources.clear();
        lastSeenAt = null;
        silent = false;
        schedule();
      }
      notify();
    }
  });

  function inCall(): Source[] {
    return [...sources.values()].filter(
      (source) => source.detail !== 'not-in-call',
    );
  }

  return {
    current() {
      const at = now();
      expire(at);
      if (link.state !== 'running') {
        return {
          state: 'unknown',
          reason: browserReasons.linkDown,
          controlText: null,
        };
      }
      if (sources.size === 0) {
        return {
          state: 'unknown',
          reason: silent
            ? browserReasons.stoppedReporting
            : connected(at)
              ? browserReasons.noTab
              : browserReasons.notConnected,
          controlText: null,
        };
      }
      const calls = inCall();
      if (calls.length === 0) {
        return {
          state: 'unknown',
          reason: browserReasons.notInCall,
          controlText: null,
        };
      }
      const latest = [...calls].sort((a, b) => b.seenAt - a.seenAt)[0]!;
      if (calls.length > 1) {
        const agreed =
          calls.every((source) => source.detail === 'read') &&
          new Set(calls.map((source) => source.state)).size === 1;
        if (!agreed) {
          return {
            state: 'unknown',
            reason: browserReasons.severalCalls,
            controlText: null,
          };
        }
      }
      if (latest.detail === 'read' && latest.state !== 'unknown') {
        return {
          state: latest.state,
          reason: browserReasons[latest.state],
          controlText: latest.controlText,
        };
      }
      return {
        state: 'unknown',
        reason:
          latest.detail === 'read'
            ? browserReasons.unreadable
            : browserReasons[
                latest.detail as Exclude<
                  ExtensionReadingDetail,
                  'read' | 'not-in-call'
                >
              ],
        controlText: latest.controlText,
      };
    },

    status() {
      const at = now();
      expire(at);
      const running = link.state === 'running';
      const meeting: BrowserMeetingPresence =
        sources.size === 0
          ? 'none'
          : inCall().length > 0
            ? 'in-call'
            : 'not-in-call';
      return {
        link: linkState(link.state),
        connected: running && (connected(at) || sources.size > 0),
        meeting: running ? meeting : 'none',
        lastSeenAt,
      };
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    dispose() {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
      timer = null;
      listeners.clear();
    },
  };
}

export const browserDetectorId = 'browser-extension';
export const browserDetectorLabel = 'Google Meet in the browser';

/**
 * The `browser-meeting-app` MuteDetector for one recording session. It reads
 * the shared tracker, emits the current reading when it starts and then
 * every change until it stops.
 */
export function createBrowserExtensionDetector({
  tracker,
  now = Date.now,
}: {
  tracker: Pick<BrowserMeetingTracker, 'current' | 'subscribe'>;
  now?: () => number;
}): MuteDetector {
  const listeners = new Set<(event: MuteDetectorEvent) => void>();
  let running = false;
  let unsubscribe: (() => void) | null = null;
  let last: BrowserReading | null = null;
  let lastAt = 0;

  function emit(force: boolean): void {
    if (!running) return;
    const reading = tracker.current();
    if (
      !force &&
      last !== null &&
      last.state === reading.state &&
      last.reason === reading.reason &&
      last.controlText === reading.controlText
    ) {
      return;
    }
    last = reading;
    // Never older than the previous reading, so the controller keeps it.
    lastAt = Math.max(lastAt, now());
    const event: MuteDetectorEvent =
      reading.state === 'unknown' && reading.controlText === null
        ? { type: 'unavailable', reason: reading.reason, observedAt: lastAt }
        : {
            type: 'observation',
            state: reading.state,
            reason: reading.reason,
            observedAt: lastAt,
            controlText: reading.controlText,
          };
    for (const listener of [...listeners]) listener(event);
  }

  return {
    id: browserDetectorId,
    kind: 'browser-meeting-app',
    label: browserDetectorLabel,
    async start() {
      if (running) return;
      running = true;
      last = null;
      unsubscribe = tracker.subscribe(() => emit(false));
      emit(true);
    },
    async stop() {
      running = false;
      unsubscribe?.();
      unsubscribe = null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * The browser check applies to a participant who joined with Google Meet,
 * as the server records it. Other participants keep the missing
 * conferencing check of ADR 003 and ADR 025 until their app's adapter lands.
 */
export function browserDetectorsFor(
  conferenceApp: ConferenceApp | null,
  create: () => MuteDetector,
): MuteDetector[] {
  return conferenceApp === 'google_meet' ? [create()] : [];
}
