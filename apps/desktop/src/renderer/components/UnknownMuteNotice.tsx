import {
  meetingAppDetectorKinds,
  type MuteCheckStatus,
  type MuteObservationBasis,
  type RecordingPolicySnapshot,
} from '../../recording-policy';

const basisText: Record<MuteObservationBasis, string> = {
  reported: 'reported a state',
  awaiting: 'has not reported yet',
  unavailable: 'cannot be read',
  error: 'failed',
  invalid: 'sent a reading TraceMate could not use',
  stopped: 'is stopped',
};

export type NoticeKind =
  | 'none'
  /** Waiting for the first readings. Quiet. */
  | 'checking'
  /** Recording continues while some checks are unknown (ADR 042). */
  | 'unknown';

/**
 * Which notice the policy needs. It appears only while recording runs: a
 * detected mute, missing consent and Stop are shown by the recorder state, and
 * "recording continues" would be untrue while one of them holds.
 */
export function noticeKind(policy: RecordingPolicySnapshot | null): NoticeKind {
  if (!policy || policy.decision.state !== 'recording') return 'none';
  if (
    policy.decision.allowedUnknown.length === 0 &&
    !policy.decision.meetingAppCheckMissing
  )
    return 'none';
  // No disclosure while a check is only waiting for its first reading.
  return policy.checking ? 'checking' : 'unknown';
}

function checkLine(check: MuteCheckStatus): string {
  return `${check.label} ${basisText[check.observation.basis]}. ${check.observation.reason}`;
}

/** The checks TraceMate cannot read, in plain words. */
export function unknownLines(policy: RecordingPolicySnapshot): string[] {
  const lines = policy.checks
    .filter((check) => check.verdict === 'allow-unknown')
    .map(checkLine);
  if (
    policy.decision.meetingAppCheckMissing &&
    !policy.checks.some((check) => meetingAppDetectorKinds.includes(check.kind))
  ) {
    lines.push(
      'Meeting app check is not available on this computer, so TraceMate cannot see the meeting’s own mute button.',
    );
  }
  return lines;
}

/**
 * Tells the participant that recording continues while TraceMate cannot tell
 * whether they are muted (Task 2.14, ADR 042). It shows each check's basis
 * and short reason, never the control text. It is a polite status, so it
 * never takes focus.
 */
export function UnknownMuteNotice({
  policy,
}: {
  policy: RecordingPolicySnapshot | null;
}) {
  const kind = noticeKind(policy);
  if (kind === 'none' || !policy) return null;

  if (kind === 'checking') {
    return (
      <p className="recorder-note" role="status" data-notice="checking">
        Checking whether your microphone is muted…
      </p>
    );
  }

  return (
    <div className="notice mute-notice" role="status" data-notice="unknown">
      <p>
        <strong>Recording continues while some checks are unavailable.</strong>
      </p>
      <p>
        TraceMate records when it cannot read a mute check. If you are muted in
        the meeting, your audio may still be saved here. Use Privacy stop if you
        do not want to be recorded.
      </p>
      <ul>
        {unknownLines(policy).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
