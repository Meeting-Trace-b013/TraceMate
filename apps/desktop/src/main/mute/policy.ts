import type { MuteMode, PauseReason } from '@tracemate/contracts';
import {
  meetingAppDetectorKinds,
  type ManualControlState,
  type MuteCheckStatus,
  type MuteCheckVerdict,
  type MuteDetectorKind,
  type MuteObservation,
  type MuteState,
  type RecordingBlocker,
  type RecordingConsent,
  type RecordingDecision,
  type UnknownOverride,
} from '../../recording-policy';

export interface PolicyCheckInput {
  detectorId: string;
  kind: MuteDetectorKind;
  label: string;
  observation: MuteObservation;
}

export interface PolicyInput {
  mode: MuteMode;
  consent: RecordingConsent;
  manual: ManualControlState;
  checks: readonly PolicyCheckInput[];
  /**
   * The participant's Strict-mode override (Task 2.14). It clears only the
   * unknown blockers for the checks it names. It never touches a muted
   * check, consent or Stop, and Default ignores it.
   */
  override?: Pick<UnknownOverride, 'checks' | 'coversMissingMeetingApp'> | null;
}

export interface PolicyEvaluation {
  decision: RecordingDecision;
  checks: MuteCheckStatus[];
}

/**
 * The effect of one check under a mode (SRS mute policies, ADR 003). A known
 * mute blocks in both modes. Unknown blocks only in Strict.
 */
export function checkVerdict(
  state: MuteState,
  mode: MuteMode,
): MuteCheckVerdict {
  if (state === 'unmuted') return 'pass';
  if (state === 'muted') return 'block';
  return mode === 'strict' ? 'block' : 'allow-unknown';
}

/**
 * Decides whether recording may run. Pure: the same input always gives the
 * same decision, so recorded traces can be replayed under each mode (FR-024).
 *
 * - No consent or a Stop means idle: recording never runs.
 * - A muted check, or in Strict an unknown check or a missing meeting-app
 *   check, means paused.
 * - Otherwise recording runs. Observations alone never clear consent or Stop,
 *   because those are separate inputs that only the participant and the
 *   server change.
 */
export function evaluateRecordingPolicy(input: PolicyInput): PolicyEvaluation {
  const override = input.mode === 'strict' ? (input.override ?? null) : null;
  const overridden = new Set(override?.checks.map((c) => c.detectorId));
  const checks: MuteCheckStatus[] = input.checks.map((check) => {
    const verdict = checkVerdict(check.observation.state, input.mode);
    return {
      detectorId: check.detectorId,
      kind: check.kind,
      label: check.label,
      observation: check.observation,
      verdict:
        verdict === 'block' &&
        check.observation.state === 'unknown' &&
        overridden.has(check.detectorId)
          ? 'overridden'
          : verdict,
    };
  });

  const blockers: RecordingBlocker[] = [];
  if (input.consent !== 'granted') {
    blockers.push({ kind: 'consent', consent: input.consent });
  }
  if (input.manual === 'stopped') blockers.push({ kind: 'manual-stop' });

  for (const check of checks) {
    if (check.observation.state === 'muted') {
      blockers.push({ kind: 'muted', detectorId: check.detectorId });
    } else if (check.verdict === 'block') {
      blockers.push({ kind: 'unknown', detectorId: check.detectorId });
    }
  }

  const meetingAppCheckMissing = !checks.some((check) =>
    meetingAppDetectorKinds.includes(check.kind),
  );
  // Strict pauses until the required conferencing detection is available
  // and reports unmuted (SRS mute policies). No registered check counts as
  // unavailable detection.
  if (
    meetingAppCheckMissing &&
    input.mode === 'strict' &&
    !override?.coversMissingMeetingApp
  ) {
    blockers.push({ kind: 'meeting-app-check-missing' });
  }

  const allowedUnknown = checks
    .filter((check) => check.verdict === 'allow-unknown')
    .map((check) => check.detectorId);

  const idle = input.consent !== 'granted' || input.manual === 'stopped';
  const state: RecordingDecision['state'] = idle
    ? 'idle'
    : blockers.length > 0
      ? 'paused'
      : 'recording';

  return {
    decision: {
      state,
      pauseReason: state === 'paused' ? pauseReasonFor(blockers) : null,
      blockers,
      allowedUnknown,
      meetingAppCheckMissing,
    },
    checks,
  };
}

/** A detected mute wins over unavailable detection. */
function pauseReasonFor(blockers: readonly RecordingBlocker[]): PauseReason {
  return blockers.some((blocker) => blocker.kind === 'muted')
    ? 'mute_detected'
    : 'mute_unavailable';
}
