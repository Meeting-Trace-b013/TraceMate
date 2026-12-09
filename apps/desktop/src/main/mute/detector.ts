import {
  muteDetectorKinds,
  type MuteDetectorKind,
  type MuteObservation,
  type MuteState,
} from '../../recording-policy';

/**
 * The interface every Smart Mute check implements: system microphone mute
 * (Task 2.13), digital silence, desktop meeting apps and the browser
 * extension (Task 2.15). The controller only reads these events, so a new
 * detector plugs in without changing the policy. See ADR 002.
 */
export interface MuteDetector {
  /** Stable and unique within one recording session, for example `os-mic`. */
  readonly id: string;
  readonly kind: MuteDetectorKind;
  /** Short name shown in the recorder, for example "Zoom desktop". */
  readonly label: string;
  /** Begins observing. A rejection makes the check unknown. */
  start(): Promise<void>;
  /** Stops observing. The detector must not emit events after it resolves. */
  stop(): Promise<void>;
  /** Registers a listener and returns a function that removes it. */
  subscribe(listener: (event: MuteDetectorEvent) => void): () => void;
}

/**
 * What a detector reports. `unavailable` and `error` both become `unknown`:
 * a check that cannot read its source never counts as unmuted.
 */
export type MuteDetectorEvent =
  | {
      type: 'observation';
      state: MuteState;
      reason: string;
      observedAt: number;
      /** The exact control text read, when the check reads a control. */
      controlText?: string | null;
    }
  | { type: 'unavailable'; reason: string; observedAt: number }
  | { type: 'error'; error: unknown; observedAt: number };

export const maxReasonLength = 200;
export const maxControlTextLength = 200;
const maxIdLength = 64;
const detectorIdPattern = /^[a-z0-9][a-z0-9-]*$/u;

export function isMuteDetectorKind(value: unknown): value is MuteDetectorKind {
  return (
    typeof value === 'string' &&
    (muteDetectorKinds as readonly string[]).includes(value)
  );
}

export function isValidDetectorId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maxIdLength &&
    detectorIdPattern.test(value)
  );
}

function isState(value: unknown): value is MuteState {
  return value === 'muted' || value === 'unmuted' || value === 'unknown';
}

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function isTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** The observation a check holds before its detector reports. */
export function awaitingObservation(now: number): MuteObservation {
  return {
    state: 'unknown',
    basis: 'awaiting',
    reason: 'Waiting for the first reading.',
    observedAt: now,
    controlText: null,
  };
}

export function stoppedObservation(now: number): MuteObservation {
  return {
    state: 'unknown',
    basis: 'stopped',
    reason: 'The check is stopped.',
    observedAt: now,
    controlText: null,
  };
}

/**
 * The observation for a detector that failed. The error itself is not kept
 * or shown, because it may contain raw platform output.
 */
export function failedObservation(now: number): MuteObservation {
  return {
    state: 'unknown',
    basis: 'error',
    reason: 'The check failed.',
    observedAt: now,
    controlText: null,
  };
}

/**
 * Validates a detector event and turns it into the observation the policy
 * reads. Anything malformed becomes `unknown`, never `unmuted`. `now` is used
 * when the event carries no usable timestamp.
 */
export function normalizeDetectorEvent(
  event: unknown,
  now: number,
): MuteObservation {
  const invalid: MuteObservation = {
    state: 'unknown',
    basis: 'invalid',
    reason: 'The check sent an invalid reading.',
    observedAt: now,
    controlText: null,
  };
  if (typeof event !== 'object' || event === null) return invalid;
  const record = event as Record<string, unknown>;
  const observedAt = isTime(record.observedAt) ? record.observedAt : now;

  switch (record.type) {
    case 'observation': {
      const controlText = record.controlText ?? null;
      if (
        !isState(record.state) ||
        !isText(record.reason, maxReasonLength) ||
        !(controlText === null || isText(controlText, maxControlTextLength))
      ) {
        return { ...invalid, observedAt };
      }
      return {
        state: record.state,
        basis: record.state === 'unknown' ? 'unavailable' : 'reported',
        reason: record.reason,
        observedAt,
        controlText,
      };
    }
    case 'unavailable':
      return {
        state: 'unknown',
        basis: 'unavailable',
        reason: isText(record.reason, maxReasonLength)
          ? record.reason
          : 'The check is unavailable.',
        observedAt,
        controlText: null,
      };
    case 'error':
      return failedObservation(observedAt);
    default:
      return { ...invalid, observedAt };
  }
}
