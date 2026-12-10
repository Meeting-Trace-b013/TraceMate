import type { MeetingApp, MeetingReading } from '../protocol';
import type { MeetMicrophoneReading } from './detect';

/** Coalesces a burst of DOM changes into one reading within this time. */
export const debounceMs = 100;
/** Re-reads the page in case the observer missed a change. */
export const pollMs = 1_000;
/** Resends the current reading so the desktop can tell the page is alive. */
export const heartbeatMs = 2_000;

/** Attributes that can change the toggle's identity, state or visibility. */
const watchedAttributes = [
  'aria-label',
  'data-is-muted',
  'data-tooltip',
  'title',
  'hidden',
  'aria-hidden',
  'inert',
  'role',
];

export interface ObserverLike {
  observe(target: Node, options: MutationObserverInit): void;
  disconnect(): void;
}

export interface MeetWatcherOptions {
  app: MeetingApp;
  target: Node;
  read(): MeetMicrophoneReading;
  send(reading: MeetingReading): void;
  createObserver(callback: () => void): ObserverLike;
  now?(): number;
}

export interface MeetWatcher {
  start(): void;
  stop(): void;
  readonly running: boolean;
}

function sameReading(
  a: MeetMicrophoneReading | null,
  b: MeetMicrophoneReading,
): boolean {
  return (
    a !== null &&
    a.state === b.state &&
    a.detail === b.detail &&
    a.controlText === b.controlText
  );
}

/**
 * Watches the page with a MutationObserver plus a slow poll. It sends a
 * reading when the state, detail or control text changes, at most once per
 * debounce window, and otherwise repeats the last reading every heartbeat.
 */
export function createMeetWatcher(options: MeetWatcherOptions): MeetWatcher {
  const now = options.now ?? Date.now;
  let observer: ObserverLike | null = null;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let poll: ReturnType<typeof setInterval> | null = null;
  let last: MeetMicrophoneReading | null = null;
  let lastSentAt = 0;

  function evaluate(forceSend: boolean): void {
    const reading = options.read();
    const changed = !sameReading(last, reading);
    const due = now() - lastSentAt >= heartbeatMs;
    if (!changed && !forceSend && !due) return;
    last = reading;
    lastSentAt = now();
    options.send({ app: options.app, ...reading, observedAt: lastSentAt });
  }

  function onMutation(): void {
    // The first change in a burst schedules one read. Later changes in the
    // same window join it, so a busy page cannot postpone the read.
    debounce ??= setTimeout(() => {
      debounce = null;
      if (observer) evaluate(false);
    }, debounceMs);
  }

  return {
    get running() {
      return observer !== null;
    },
    start() {
      if (observer) return;
      observer = options.createObserver(onMutation);
      observer.observe(options.target, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: watchedAttributes,
      });
      poll = setInterval(() => evaluate(false), pollMs);
      evaluate(true);
    },
    stop() {
      observer?.disconnect();
      observer = null;
      if (debounce !== null) clearTimeout(debounce);
      if (poll !== null) clearInterval(poll);
      debounce = null;
      poll = null;
      last = null;
    },
  };
}
