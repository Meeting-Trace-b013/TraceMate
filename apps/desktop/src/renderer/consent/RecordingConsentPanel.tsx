import type { PolicySet, RecordingConsentState } from '@tracemate/contracts';
import { useRef, useState } from 'react';
import type { AuthController } from '../auth/auth-controller';
import { PolicyText, type PolicyTarget } from '../auth/PolicyText';
import { formatDateTime } from '../meetings/labels';
import { Button, Dialog, Icon, StatusIndicator } from '../ui';
import type { RecordingConsentController } from './useRecordingConsent';
import './consent.css';

type Tone = 'success' | 'warning' | 'neutral';

/** The account's answer in words (ADR 037). */
export const consentStateCopy: Record<
  RecordingConsentState,
  { label: string; tone: Tone; text: string }
> = {
  consented: {
    label: 'Consented',
    tone: 'success',
    text: 'TraceMate may record your own microphone in meetings you join, from the moment you join a live meeting until it ends.',
  },
  withdrawn: {
    label: 'Withdrawn',
    tone: 'neutral',
    text: 'TraceMate does not record your microphone. Audio recorded before you withdrew is kept and processed for the meetings it belongs to.',
  },
  declined: {
    label: 'No consent',
    tone: 'neutral',
    text: 'You have not agreed to recording, so TraceMate does not record your microphone. You can still join meetings and use everything else.',
  },
  never_asked: {
    label: 'No consent',
    tone: 'neutral',
    text: 'You have not agreed to recording, so TraceMate does not record your microphone. You can still join meetings and use everything else.',
  },
  out_of_date: {
    label: 'Update needed',
    tone: 'warning',
    text: 'The recording notice has changed since you agreed. TraceMate does not record you until you agree to the new version.',
  },
};

const titles: Record<PolicyTarget, string> = {
  terms: 'Terms of Service',
  privacy: 'Privacy Policy',
  recording: 'Recording and AI processing',
};

/**
 * The account's recording consent. Settings shows it in full, with its one
 * action: withdraw it, or give it. The meeting room shows it in short
 * (`compact`): the state in words, the notice and a link to Settings, and no
 * consent button, as ADR 037 decision C1 and FR-008 require. Privacy stop is
 * the way to stop recording from inside a meeting.
 */
export function RecordingConsentPanel({
  controller,
  consent,
  compact = false,
  headingId,
  onChanged,
  onOpenSettings,
}: {
  controller: AuthController;
  consent: RecordingConsentController;
  compact?: boolean;
  /** The heading that names this panel, for the status region's label. */
  headingId?: string;
  /** After a change the server or this computer accepted. */
  onChanged?: () => void;
  /** Opens Privacy & recording, from the meeting room. */
  onOpenSettings?: () => void;
}) {
  const { load, view, writing } = consent;
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState<PolicyTarget | null>(null);
  const [policies, setPolicies] = useState<PolicySet | null>(null);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const withdrawButton = useRef<HTMLButtonElement>(null);

  if (load.status === 'loading')
    return (
      <p className="consent-panel-text" role="status">
        Checking your recording consent…
      </p>
    );
  if (load.status === 'error')
    return (
      <div className="consent-panel">
        <p className="consent-panel-alert" role="alert">
          <Icon name="alert" />
          <span>
            TraceMate could not check your recording consent.{' '}
            {load.error.message}
          </span>
        </p>
        <div className="consent-panel-actions">
          <Button onClick={() => void consent.refresh()}>Try again</Button>
        </div>
      </div>
    );

  const status = view?.status ?? null;
  const pending = view?.withdrawalPending ?? false;
  const state = pending ? 'withdrawn' : (status?.state ?? null);
  const copy = state ? consentStateCopy[state] : null;
  const canWithdraw = !compact && state === 'consented';
  const canAgree = !compact && !canWithdraw && !!status && !pending;

  async function openNotice(target: PolicyTarget = 'recording') {
    setPolicyError(null);
    setReading(target);
    if (policies) return;
    const result = await controller.getPolicies().catch(() => null);
    if (result?.ok) setPolicies(result.value);
    else
      setPolicyError(
        result?.error.message ?? 'TraceMate could not load the notice.',
      );
  }

  async function submit(decision: 'granted' | 'withdrawn') {
    setError(null);
    if (!status && decision === 'granted') return;
    const result = await consent.change(decision, status?.noticeVersion ?? '');
    if (!result) return;
    if (result.ok) {
      setConfirming(false);
      onChanged?.();
      return;
    }
    setConfirming(false);
    setError(
      result.error.code === 'policy_version_stale'
        ? 'The recording notice has changed. Read the new version, then agree again.'
        : result.error.message,
    );
    if (decision === 'withdrawn') withdrawButton.current?.focus();
  }

  const document = reading && policies ? policies[reading] : null;

  return (
    <div className="consent-panel" data-compact={compact || undefined}>
      {/* One persistent region, so each change is announced. */}
      <div
        className="consent-panel-state"
        role="status"
        aria-labelledby={headingId}
      >
        {copy ? (
          <>
            <StatusIndicator tone={copy.tone}>{copy.label}</StatusIndicator>
            <p className="consent-panel-text">{copy.text}</p>
          </>
        ) : (
          <p className="consent-panel-text">
            TraceMate could not reach the server to show your recording consent.
          </p>
        )}
      </div>

      {pending && (
        <p className="consent-panel-alert">
          <Icon name="alert" />
          <span>
            Your withdrawal is saved on this computer and is sent when TraceMate
            reaches the server. Recording stays off on this computer until then.
          </span>
        </p>
      )}

      {!compact && status && (
        <dl className="consent-panel-facts">
          <div>
            <dt>Recording notice</dt>
            <dd>
              Version <bdi dir="auto">{status.noticeVersion}</bdi>
            </dd>
          </div>
          {status.decidedAt && !pending && (
            <div>
              <dt>Last changed</dt>
              <dd>
                <time dateTime={status.decidedAt}>
                  {formatDateTime(status.decidedAt)}
                </time>
              </dd>
            </div>
          )}
        </dl>
      )}

      {error && (
        <p className="tm-field-error" role="alert">
          {error}
        </p>
      )}

      {compact && (
        <p className="consent-panel-hint">
          You change this in Privacy & recording. To stop recording now, use
          Privacy stop.
        </p>
      )}

      <div className="consent-panel-actions">
        {canWithdraw ? (
          <Button
            ref={withdrawButton}
            variant="danger"
            loading={writing === 'withdrawn'}
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
          >
            {writing === 'withdrawn'
              ? 'Withdrawing…'
              : 'Withdraw recording consent'}
          </Button>
        ) : (
          canAgree && (
            <Button
              variant="primary"
              loading={writing === 'granted'}
              onClick={() => void submit('granted')}
            >
              {writing === 'granted'
                ? 'Saving…'
                : state === 'out_of_date'
                  ? 'Agree to the new notice'
                  : 'Agree to recording'}
            </Button>
          )
        )}
        <Button variant="ghost" onClick={() => void openNotice()}>
          Read the recording notice
        </Button>
        {onOpenSettings && (
          <Button variant="ghost" onClick={onOpenSettings}>
            Privacy & recording settings
          </Button>
        )}
      </div>
      {canAgree && (
        <p className="consent-panel-hint">
          Agreeing covers every meeting you join until you withdraw. In a live
          meeting where the Host has recording on, recording starts when you
          open its meeting room.
        </p>
      )}

      {!compact && (
        <Dialog
          open={confirming}
          title="Withdraw recording consent?"
          description="TraceMate stops recording your microphone now, on every device you use, including in a meeting in progress. Audio already recorded is kept and processed. You can agree again at any time."
          initialFocus={keepButton}
          onDismiss={() => {
            if (writing !== 'withdrawn') setConfirming(false);
          }}
        >
          <div className="consent-dialog-actions">
            <Button
              ref={keepButton}
              disabled={writing === 'withdrawn'}
              onClick={() => setConfirming(false)}
            >
              Keep consent
            </Button>
            <Button
              variant="danger"
              loading={writing === 'withdrawn'}
              onClick={() => void submit('withdrawn')}
            >
              {writing === 'withdrawn' ? 'Withdrawing…' : 'Withdraw'}
            </Button>
          </div>
        </Dialog>
      )}

      <Dialog
        open={reading !== null}
        title={reading ? titles[reading] : ''}
        description={document ? `Version ${document.version}` : undefined}
        onDismiss={() => setReading(null)}
      >
        {policyError ? (
          <p className="tm-field-error" role="alert">
            {policyError}
          </p>
        ) : document ? (
          <PolicyText
            text={document.text}
            onOpen={(next) => setReading(next)}
          />
        ) : (
          <p className="consent-panel-text" role="status">
            Loading…
          </p>
        )}
        <div className="consent-dialog-actions">
          <Button onClick={() => setReading(null)}>Close</Button>
        </div>
      </Dialog>
    </div>
  );
}
