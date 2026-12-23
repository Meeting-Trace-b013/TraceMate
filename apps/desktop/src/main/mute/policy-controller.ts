import type {
  ManualControlState,
  MuteObservation,
  RecordingConsent,
  RecordingPolicySnapshot,
} from '../../recording-policy';
import {
  awaitingObservation,
  failedObservation,
  isMuteDetectorKind,
  isValidDetectorId,
  normalizeDetectorEvent,
  stoppedObservation,
  type MuteDetector,
} from './detector';
import { evaluateRecordingPolicy } from './policy';

/**
 * How long an automatic resume waits for the inputs to settle. A change that
 * stops recording is applied at once. A change that would resume recording
 * from an observation is held this long, and any blocking change in between
 * cancels it, so a flapping control keeps recording paused. Features asks for
 * about half a second.
 */
export const defaultResumeSettleMs = 250;

/**
 * How long after start a check may stay `awaiting` and still count as "still
 * checking" rather than "unknown after checking". Until it passes, the screen
 * shows no warning, so a normal start does not flash a notice while the first
 * readings arrive (Task 2.14).
 */
export const defaultUnknownNoticeDelayMs = 3000;

export interface RecordingPolicyControllerOptions {
  detectors: readonly MuteDetector[];
  consent?: RecordingConsent;
  resumeSettleMs?: number;
  unknownNoticeDelayMs?: number;
  now?: () => number;
}

/**
 * Combines every detector's latest observation with consent and the session's
 * Stop, and publishes the recording decision. Task
 * 2.11 subscribes to start and stop the recorder; the renderer receives the
 * same snapshots through the preload bridge.
 */
export interface RecordingPolicyController {
  /** Starts every detector. A detector that fails to start becomes unknown. */
  start(): Promise<void>;
  /** Ends the session: stops every detector and makes the Stop final. */
  stop(): Promise<void>;
  snapshot(): RecordingPolicySnapshot;
  subscribe(listener: (snapshot: RecordingPolicySnapshot) => void): () => void;
  /** Set by main from the server's consent record, never by the renderer. */
  setConsent(consent: RecordingConsent): void;
}

interface Tracked {
  detector: MuteDetector;
  observation: MuteObservation;
  listening: boolean;
  unsubscribe: (() => void) | null;
}

function decisionKey(snapshot: RecordingPolicySnapshot): string {
  return JSON.stringify([
    snapshot.consent,
    snapshot.manual,
    snapshot.decision,
    snapshot.checking,
    snapshot.checks.map((check) => [
      check.detectorId,
      check.observation.state,
      check.observation.basis,
      check.observation.reason,
      check.observation.controlText,
      check.verdict,
    ]),
  ]);
}

export function createRecordingPolicyController(
  options: RecordingPolicyControllerOptions,
): RecordingPolicyController {
  const now = options.now ?? Date.now;
  const settleMs = options.resumeSettleMs ?? defaultResumeSettleMs;
  let consent: RecordingConsent = options.consent ?? 'pending';
  let manual: ManualControlState = 'active';
  let ended = false;
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<(snapshot: RecordingPolicySnapshot) => void>();
  const graceMs = options.unknownNoticeDelayMs ?? defaultUnknownNoticeDelayMs;
  const createdAt = now();
  let graceOver = graceMs <= 0;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;

  const tracked = new Map<string, Tracked>();
  for (const detector of options.detectors) {
    if (!isValidDetectorId(detector.id) || !isMuteDetectorKind(detector.kind)) {
      throw new Error(`Mute detector ${String(detector.id)} is invalid.`);
    }
    if (tracked.has(detector.id)) {
      throw new Error(`Mute detector ${detector.id} is registered twice.`);
    }
    tracked.set(detector.id, {
      detector,
      observation: awaitingObservation(now()),
      listening: false,
      unsubscribe: null,
    });
  }

  function graceElapsed(): boolean {
    return graceOver || now() - createdAt >= graceMs;
  }

  /** A check has not reported yet and the start-up grace period still runs. */
  function isChecking(): boolean {
    return (
      !ended &&
      !graceElapsed() &&
      [...tracked.values()].some(
        (entry) => entry.observation.basis === 'awaiting',
      )
    );
  }

  function compute(): RecordingPolicySnapshot {
    const { decision, checks } = evaluateRecordingPolicy({
      consent,
      manual,
      checks: [...tracked.values()].map(({ detector, observation }) => ({
        detectorId: detector.id,
        kind: detector.kind,
        label: detector.label,
        observation,
      })),
    });
    return {
      consent,
      manual,
      decision,
      checks,
      checking: isChecking(),
      decidedAt: now(),
    };
  }

  let published = compute();
  let publishedKey = decisionKey(published);

  function cancelResume(): void {
    if (resumeTimer !== null) {
      clearTimeout(resumeTimer);
      resumeTimer = null;
    }
  }

  function publish(next: RecordingPolicySnapshot): void {
    const key = decisionKey(next);
    published = next;
    if (key === publishedKey) return;
    publishedKey = key;
    for (const listener of [...listeners]) {
      try {
        listener(next);
      } catch {
        // A failing listener must not stop the others or the detectors.
      }
    }
  }

  /**
   * `observation` changes wait for the settle window before resuming.
   * Participant and consent changes apply immediately.
   */
  function update(source: 'observation' | 'control'): void {
    const next = compute();
    const resuming =
      next.decision.state === 'recording' &&
      published.decision.state !== 'recording';
    if (resuming && source === 'observation') {
      resumeTimer ??= setTimeout(() => {
        resumeTimer = null;
        publish(compute());
      }, settleMs);
      return;
    }
    cancelResume();
    publish(next);
  }

  function record(entry: Tracked, observation: MuteObservation): void {
    // An older reading arriving late never replaces a newer one.
    if (
      entry.observation.basis !== 'awaiting' &&
      observation.observedAt < entry.observation.observedAt
    ) {
      return;
    }
    entry.observation = observation;
    update('observation');
  }

  async function startDetector(entry: Tracked): Promise<void> {
    entry.listening = true;
    entry.unsubscribe = entry.detector.subscribe((event) => {
      if (ended || !entry.listening) return;
      record(entry, normalizeDetectorEvent(event, now()));
    });
    try {
      await entry.detector.start();
    } catch {
      if (!ended) record(entry, failedObservation(now()));
    }
  }

  return {
    async start() {
      if (ended) throw new Error('This recording session has ended.');
      if (!graceOver && graceTimer === null) {
        graceTimer = setTimeout(() => {
          graceTimer = null;
          graceOver = true;
          if (!ended) update('observation');
        }, graceMs);
        graceTimer.unref?.();
      }
      await Promise.all(
        [...tracked.values()]
          .filter((entry) => !entry.listening)
          .map((entry) => startDetector(entry)),
      );
    },

    async stop() {
      if (ended) return;
      ended = true;
      cancelResume();
      if (graceTimer !== null) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      manual = 'stopped';
      const entries = [...tracked.values()];
      for (const entry of entries) {
        entry.listening = false;
        entry.unsubscribe?.();
        entry.unsubscribe = null;
        entry.observation = stoppedObservation(now());
      }
      publish(compute());
      await Promise.all(
        entries.map((entry) => entry.detector.stop().catch(() => undefined)),
      );
    },

    snapshot: () => published,

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    setConsent(next) {
      if (ended || next === consent) return;
      consent = next;
      update('control');
    },
  };
}
