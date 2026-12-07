import type { MuteMode, PauseReason } from '@tracemate/contracts';

/**
 * Smart Mute and recording-policy types shared by main, preload and renderer.
 * This file holds types and constants only, so the renderer can import it
 * without pulling in main-process code. See ADR 002 and ADR 003.
 */

/** The four kinds of check that Smart Mute combines (Features, p. 4). */
export const muteDetectorKinds = [
  'system-microphone',
  'digital-silence',
  'desktop-meeting-app',
  'browser-meeting-app',
] as const;

export type MuteDetectorKind = (typeof muteDetectorKinds)[number];

/** Checks that read a conferencing app's own mute control. */
export const meetingAppDetectorKinds: readonly MuteDetectorKind[] = [
  'desktop-meeting-app',
  'browser-meeting-app',
];

export type MuteState = 'muted' | 'unmuted' | 'unknown';

/**
 * Why a check holds its current state. Everything except `reported` is
 * `unknown`: a check that cannot read its source never counts as unmuted.
 *
 * - `reported`: the detector read its source.
 * - `awaiting`: the detector has not reported yet.
 * - `unavailable`: the source cannot be read (app closed, unsupported).
 * - `error`: the detector failed to start or failed while running.
 * - `invalid`: the detector sent a report that failed validation.
 * - `stopped`: the detector was stopped.
 */
export type MuteObservationBasis =
  'reported' | 'awaiting' | 'unavailable' | 'error' | 'invalid' | 'stopped';

/** The latest reading of one check, as kept in main and shown locally. */
export interface MuteObservation {
  state: MuteState;
  basis: MuteObservationBasis;
  /** Short explanation shown in the recorder's transparency view. */
  reason: string;
  /** When the detector made the reading, in milliseconds since the epoch. */
  observedAt: number;
  /**
   * The exact control text the detector read, such as "Unmute my audio".
   * Null when the check reads no control. Shown locally and never uploaded.
   */
  controlText: string | null;
}

/** How a check's state affects recording under the current mode. */
export type MuteCheckVerdict = 'pass' | 'block' | 'allow-unknown';

export interface MuteCheckStatus {
  detectorId: string;
  kind: MuteDetectorKind;
  label: string;
  observation: MuteObservation;
  verdict: MuteCheckVerdict;
}

/** The participant's server-side consent for this meeting. */
export type RecordingConsent = 'pending' | 'granted' | 'declined' | 'withdrawn';

/**
 * The participant's own control. `active` means capture is requested,
 * `paused` holds a manual Pause and `stopped` is final for the session.
 */
export type ManualControlState = 'active' | 'paused' | 'stopped';

export const manualIntents = ['pause', 'resume', 'stop'] as const;
export type ManualIntent = (typeof manualIntents)[number];

/** One reason that recording may not run now. */
export type RecordingBlocker =
  | { kind: 'consent'; consent: Exclude<RecordingConsent, 'granted'> }
  | { kind: 'manual-stop' }
  | { kind: 'manual-pause' }
  | { kind: 'muted'; detectorId: string }
  | { kind: 'unknown'; detectorId: string }
  | { kind: 'meeting-app-check-missing' };

/**
 * Whether recording may run. `idle` means it may not run at all (no consent
 * or Stop). `paused` means it may resume automatically once every blocker
 * clears, except a manual Pause, which only Resume clears.
 */
export interface RecordingDecision {
  state: 'recording' | 'paused' | 'idle';
  /** The wire pause reason while paused, otherwise null. */
  pauseReason: PauseReason | null;
  blockers: RecordingBlocker[];
  /**
   * Default mode only: checks that are unknown but let recording continue.
   * The Task 2.14 notice discloses these to the participant.
   */
  allowedUnknown: string[];
  /** No desktop or browser meeting-app check is registered. */
  meetingAppCheckMissing: boolean;
}

/** Everything the recorder screen needs to show the decision and checks. */
export interface RecordingPolicySnapshot {
  mode: MuteMode;
  consent: RecordingConsent;
  manual: ManualControlState;
  decision: RecordingDecision;
  checks: MuteCheckStatus[];
  /** When this decision was made, in milliseconds since the epoch. */
  decidedAt: number;
}
