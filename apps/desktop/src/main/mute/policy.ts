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
} from '../../recording-policy';

export interface PolicyCheckInput {
  detectorId: string;
  kind: MuteDetectorKind;
  label: string;
  observation: MuteObservation;
}

export interface PolicyInput {
  consent: RecordingConsent;
  manual: ManualControlState;
  checks: readonly PolicyCheckInput[];
}

export interface PolicyEvaluation {
  decision: RecordingDecision;
  checks: MuteCheckStatus[];
}

/**
 * The effect of one check (SRS mute policies, ADR 042). A known mute blocks.
 * An unknown check lets recording continue, and the recorder screen
 * discloses it.
 */
export function checkVerdict(state: MuteState): MuteCheckVerdict {
  if (state === 'unmuted') return 'pass';
  if (state === 'muted') return 'block';
  return 'allow-unknown';
}

/**
 * Decides whether recording may run. Pure: the same input always gives the
 * same decision, so recorded traces can be replayed (FR-024).
 *
 * - No consent or a Stop means idle: recording never runs.
 * - A muted check means paused.
 * - Otherwise recording runs, even when a check is unknown or no meeting-app
 *   check exists. Observations alone never clear consent or Stop, because
 *   those are separate inputs that only the participant and the server
 *   change.
 */
export function evaluateRecordingPolicy(input: PolicyInput): PolicyEvaluation {
  const checks: MuteCheckStatus[] = input.checks.map((check) => ({
    detectorId: check.detectorId,
    kind: check.kind,
    label: check.label,
    observation: check.observation,
    verdict: checkVerdict(check.observation.state),
  }));

  const blockers: RecordingBlocker[] = [];
  if (input.consent !== 'granted') {
    blockers.push({ kind: 'consent', consent: input.consent });
  }
  if (input.manual === 'stopped') blockers.push({ kind: 'manual-stop' });

  for (const check of checks) {
    if (check.observation.state === 'muted') {
      blockers.push({ kind: 'muted', detectorId: check.detectorId });
    }
  }

  const meetingAppCheckMissing = !checks.some((check) =>
    meetingAppDetectorKinds.includes(check.kind),
  );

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
      // Only a detected mute pauses. `mute_unavailable` stays in the wire
      // contract for heartbeats sent before ADR 042 retired Strict.
      pauseReason: state === 'paused' ? 'mute_detected' : null,
      blockers,
      allowedUnknown,
      meetingAppCheckMissing,
    },
    checks,
  };
}
