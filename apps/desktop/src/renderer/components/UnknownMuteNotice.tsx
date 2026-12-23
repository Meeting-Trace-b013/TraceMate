import { useEffect, useRef, useState } from 'react';
import type { DesktopResult } from '../../bridge';
import {
  meetingAppDetectorKinds,
  type MuteCheckStatus,
  type MuteObservationBasis,
  type OverrideAction,
  type RecordingPolicySnapshot,
} from '../../recording-policy';
import { Button } from '../ui';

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
  /** Strict is waiting for the first readings. Quiet, no override. */
  | 'checking'
  /** Strict is paused on unknown checks and offers the override. */
  | 'strict-unknown'
  /** The participant chose to record through unknown checks. */
  | 'override-active'
  /** Default records while some checks are unknown. */
  | 'default-unknown';

/**
 * Which notice the policy needs. A detected mute, missing consent and Stop
 * never offer the override, so they show no notice here.
 */
export function noticeKind(policy: RecordingPolicySnapshot | null): NoticeKind {
  if (!policy || policy.decision.state === 'idle') return 'none';
  if (policy.override) return 'override-active';
  if (policy.mode === 'default') {
    if (policy.decision.allowedUnknown.length === 0) return 'none';
    // No disclosure while a check is only waiting for its first reading.
    return policy.checking ? 'checking' : 'default-unknown';
  }
  const { blockers } = policy.decision;
  if (
    policy.manual !== 'active' ||
    blockers.some(
      (blocker) => blocker.kind === 'muted' || blocker.kind === 'consent',
    )
  )
    return 'none';
  if (
    !blockers.some(
      (b) => b.kind === 'unknown' || b.kind === 'meeting-app-check-missing',
    )
  )
    return 'none';
  return policy.checking ? 'checking' : 'strict-unknown';
}

function checkLine(check: MuteCheckStatus): string {
  return `${check.label} ${basisText[check.observation.basis]}. ${check.observation.reason}`;
}

/** The checks the participant is asked about, in plain words. */
export function unknownLines(policy: RecordingPolicySnapshot): string[] {
  const lines = policy.checks
    .filter(
      (check) =>
        check.observation.state === 'unknown' &&
        check.verdict !== 'pass' &&
        check.verdict !== 'overridden',
    )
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

export interface UnknownMuteNoticeProps {
  policy: RecordingPolicySnapshot | null;
  sessionId: string | null;
  onOverride(action: OverrideAction): Promise<DesktopResult<unknown>>;
}

/**
 * Explains an unknown mute state and, in Strict, lets the participant record
 * anyway (Task 2.14, ADR 025). It shows the check's basis and short reason,
 * never the control text. Focus moves only after the participant's own
 * action, so a notice that appears by itself never steals it.
 */
export function UnknownMuteNotice({
  policy,
  sessionId,
  onOverride,
}: UnknownMuteNoticeProps) {
  const kind = noticeKind(policy);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const focusAfter = useRef<'end' | 'notice' | null>(null);
  const endRef = useRef<HTMLButtonElement>(null);
  const noticeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (kind === 'override-active' && focusAfter.current === 'end') {
      endRef.current?.focus();
      focusAfter.current = null;
    } else if (kind === 'strict-unknown' && focusAfter.current === 'notice') {
      noticeRef.current?.focus();
      focusAfter.current = null;
    }
  }, [kind]);

  if (kind === 'none' || !policy) return null;

  async function change(action: OverrideAction) {
    if (!sessionId || pending) return;
    setPending(true);
    setError(null);
    focusAfter.current = action === 'start' ? 'end' : 'notice';
    const result = await onOverride(action).catch(() => null);
    setPending(false);
    if (!result?.ok) {
      focusAfter.current = null;
      setError(
        result?.error.message ?? 'TraceMate could not change this setting.',
      );
    }
  }

  if (kind === 'checking') {
    return (
      <p className="recorder-note" role="status" data-notice="checking">
        Checking whether your microphone is muted…
      </p>
    );
  }

  if (kind === 'default-unknown') {
    const unknown = policy.checks.filter(
      (check) => check.verdict === 'allow-unknown',
    );
    return (
      <div
        className="notice mute-notice"
        role="status"
        data-notice="default-unknown"
      >
        <p>
          <strong>
            Recording continues while some checks are unavailable.
          </strong>
        </p>
        <p>
          Default mode records when TraceMate cannot read a mute check. If you
          are muted in the meeting, your audio may still be saved here.
        </p>
        <ul>
          {unknown.map((check) => (
            <li key={check.detectorId}>{checkLine(check)}</li>
          ))}
        </ul>
      </div>
    );
  }

  if (kind === 'override-active') {
    return (
      <div
        className="notice mute-notice"
        role="status"
        data-notice="override-active"
      >
        <p>
          <strong>Override on.</strong> You told TraceMate you are unmuted, so
          recording continues even though these checks are unknown:
        </p>
        <ul>
          {unknownLines(policy).length > 0 ? (
            unknownLines(policy).map((line) => <li key={line}>{line}</li>)
          ) : (
            <li>All covered checks are now known.</li>
          )}
        </ul>
        <p>
          A detected mute or a new unknown check ends this override and pauses
          recording. Privacy stop ends it too.
        </p>
        <div className="recorder-section-actions">
          <Button
            ref={endRef}
            aria-disabled={pending || undefined}
            onClick={() => void change('end')}
          >
            End override
          </Button>
        </div>
        {error && (
          <p className="recorder-problem" role="alert">
            {error}
          </p>
        )}
      </div>
    );
  }

  const lines = unknownLines(policy);
  return (
    <div
      className="notice mute-notice"
      role="alert"
      tabIndex={-1}
      ref={noticeRef}
      data-notice="strict-unknown"
    >
      <p>
        <strong>
          Recording is paused: TraceMate cannot tell if you are muted.
        </strong>
      </p>
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p>
        Recording stays paused until the checks show you are unmuted.
        {!policy.unknownOverrideDisabled &&
          ' If you are sure you are unmuted, you can record anyway. TraceMate saves that choice on this computer. It ends if a check reports mute, if a new check becomes unknown, or if you use Privacy stop.'}
      </p>
      {!policy.unknownOverrideDisabled && (
        <>
          <div className="recorder-section-actions">
            <Button
              variant="primary"
              aria-disabled={pending || undefined}
              onClick={() => void change('start')}
            >
              I’m unmuted, record anyway
            </Button>
          </div>
          {error && (
            <p className="recorder-problem" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </div>
  );
}
