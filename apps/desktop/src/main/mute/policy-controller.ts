import type { MuteMode } from '@tracemate/contracts';
import {
  meetingAppDetectorKinds,
  type ManualControlState,
  type ManualIntent,
  type MuteObservation,
  type OverrideEndReason,
  type RecordingConsent,
  type RecordingPolicySnapshot,
  type UnknownOverride,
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
import { applyManualIntent, evaluateRecordingPolicy } from './policy';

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
 * shows no warning and offers no override, so a normal start does not flash a
 * notice while the first readings arrive (Task 2.14, ADR 025).
 */
export const defaultUnknownNoticeDelayMs = 3000;

export interface RecordingPolicyControllerOptions {
  detectors: readonly MuteDetector[];
  mode: MuteMode;
  consent?: RecordingConsent;
  resumeSettleMs?: number;
  unknownNoticeDelayMs?: number;
  now?: () => number;
}

/**
 * One edge of a participant override, for the local journal. It carries only
 * detector IDs and observation bases, never control text or reasons.
 */
export interface OverrideEvent {
  type: 'start' | 'end';
  mode: MuteMode;
  checks: UnknownOverride['checks'];
  coversMissingMeetingApp: boolean;
  /** Why the override ended. Null for a start. */
  reason: OverrideEndReason | null;
  /** Milliseconds since the epoch. */
  at: number;
}

export interface IntentResult {
  accepted: boolean;
  snapshot: RecordingPolicySnapshot;
}

/**
 * Combines every detector's latest observation with the mode, consent and the
 * participant's manual control, and publishes the recording decision. Task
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
  applyIntent(intent: ManualIntent): IntentResult;
  /** Set by main from the server's consent record, never by the renderer. */
  setConsent(consent: RecordingConsent): void;
  setMode(mode: MuteMode): void;
  /**
   * The participant chooses to record through the checks that are unknown
   * now. Strict only. Rejected for a detected mute, missing consent, a manual
   * Pause or Stop, and while checks are still starting. Main calls this only
   * for a validated request from the participant's own renderer.
   */
  startOverride(): IntentResult;
  /** The participant ends the override. Recording pauses again if still unknown. */
  endOverride(): IntentResult;
  /** Reports each override start and end, in order, for the local journal. */
  subscribeOverrides(listener: (event: OverrideEvent) => void): () => void;
}

interface Tracked {
  detector: MuteDetector;
  observation: MuteObservation;
  listening: boolean;
  unsubscribe: (() => void) | null;
}

function decisionKey(snapshot: RecordingPolicySnapshot): string {
  return JSON.stringify([
    snapshot.mode,
    snapshot.consent,
    snapshot.manual,
    snapshot.decision,
    snapshot.override,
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
  let mode = options.mode;
  let consent: RecordingConsent = options.consent ?? 'pending';
  let manual: ManualControlState = 'active';
  let ended = false;
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<(snapshot: RecordingPolicySnapshot) => void>();
  const overrideListeners = new Set<(event: OverrideEvent) => void>();
  const graceMs = options.unknownNoticeDelayMs ?? defaultUnknownNoticeDelayMs;
  const createdAt = now();
  let graceOver = graceMs <= 0;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let override: UnknownOverride | null = null;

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

  /** Checks that are unknown after checking, as an override would cover them. */
  function settledUnknown(): Tracked[] {
    return [...tracked.values()].filter(
      (entry) =>
        entry.observation.state === 'unknown' &&
        (entry.observation.basis !== 'awaiting' || graceElapsed()),
    );
  }

  function meetingAppCheckMissing(): boolean {
    return ![...tracked.values()].some((entry) =>
      meetingAppDetectorKinds.includes(entry.detector.kind),
    );
  }

  function emitOverride(
    type: OverrideEvent['type'],
    current: UnknownOverride,
    reason: OverrideEndReason | null,
  ): void {
    const event: OverrideEvent = {
      type,
      mode,
      checks: current.checks.map((check) => ({ ...check })),
      coversMissingMeetingApp: current.coversMissingMeetingApp,
      reason,
      at: now(),
    };
    for (const listener of [...overrideListeners]) {
      try {
        listener(event);
      } catch {
        // A failing journal listener must not change the decision.
      }
    }
  }

  function endOverrideNow(reason: OverrideEndReason): void {
    if (!override) return;
    const previous = override;
    override = null;
    emitOverride('end', previous, reason);
  }

  /**
   * Ends the override when any condition that covers it no longer holds.
   * Muted wins over everything, then a covered check that now reports a known
   * state, then a new unknown check that the participant never saw.
   */
  function reconcileOverride(): void {
    if (!override) return;
    const entries = [...tracked.values()];
    let reason: OverrideEndReason | null = null;
    if (consent !== 'granted') reason = 'consent';
    else if (manual === 'stopped') reason = 'stop';
    else if (manual === 'paused') reason = 'manual_pause';
    else if (mode !== 'strict') reason = 'mode_switch';
    else if (entries.some((entry) => entry.observation.state === 'muted'))
      reason = 'muted';
    else {
      const covered = new Set(override.checks.map((check) => check.detectorId));
      if (
        entries.some(
          (entry) =>
            covered.has(entry.detector.id) &&
            entry.observation.state !== 'unknown',
        )
      )
        reason = 'known_state';
      else if (
        settledUnknown().some((entry) => !covered.has(entry.detector.id))
      )
        reason = 'new_unknown';
    }
    if (reason) endOverrideNow(reason);
  }

  function compute(): RecordingPolicySnapshot {
    const { decision, checks } = evaluateRecordingPolicy({
      mode,
      consent,
      manual,
      override,
      checks: [...tracked.values()].map(({ detector, observation }) => ({
        detectorId: detector.id,
        kind: detector.kind,
        label: detector.label,
        observation,
      })),
    });
    return {
      mode,
      consent,
      manual,
      decision,
      checks,
      override: override
        ? {
            ...override,
            checks: override.checks.map((check) => ({ ...check })),
          }
        : null,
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
    reconcileOverride();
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
      endOverrideNow('session_end');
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

    applyIntent(intent) {
      const transition = applyManualIntent(manual, intent);
      if (transition.accepted) {
        manual = transition.state;
        update('control');
      }
      return { accepted: transition.accepted, snapshot: published };
    },

    setConsent(next) {
      if (ended || next === consent) return;
      consent = next;
      update('control');
    },

    setMode(next) {
      if (ended || next === mode) return;
      endOverrideNow('mode_switch');
      mode = next;
      update('control');
    },

    startOverride() {
      const entries = [...tracked.values()];
      const covered = settledUnknown();
      const missing = meetingAppCheckMissing();
      if (
        ended ||
        override ||
        mode !== 'strict' ||
        consent !== 'granted' ||
        manual !== 'active' ||
        isChecking() ||
        entries.some((entry) => entry.observation.state === 'muted') ||
        (covered.length === 0 && !missing)
      ) {
        return { accepted: false, snapshot: published };
      }
      override = {
        startedAt: now(),
        checks: covered.map((entry) => ({
          detectorId: entry.detector.id,
          basis: entry.observation.basis,
        })),
        coversMissingMeetingApp: missing,
      };
      emitOverride('start', override, null);
      update('control');
      return { accepted: true, snapshot: published };
    },

    endOverride() {
      if (ended || !override) return { accepted: false, snapshot: published };
      endOverrideNow('participant');
      update('control');
      return { accepted: true, snapshot: published };
    },

    subscribeOverrides(listener) {
      overrideListeners.add(listener);
      return () => overrideListeners.delete(listener);
    },
  };
}
