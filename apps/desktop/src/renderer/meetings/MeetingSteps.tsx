import type {
  ConferenceApp,
  ConsentNotice,
  Meeting,
  MeetingParticipant,
} from '@tracemate/contracts';
import { useId, useRef, type FormEvent, type ReactNode } from 'react';
import {
  ConsentChoice,
  ConsentNoticeText,
  consentSummary,
} from '../components/ConsentChoice';
import { Button, Icon } from '../ui';
import { conferenceAppOptions, formatDateTime } from './labels';
import type { ConsentDecision } from './useMeetingRoom';

type Progress = 'done' | 'current' | 'upcoming' | 'off';

const appLabels = Object.fromEntries(
  conferenceAppOptions.map((option) => [option.value, option.label]),
) as Record<ConferenceApp, string>;

/**
 * One step of the meeting room. The marker is decorative; the ordered list
 * gives the position and each step has its own heading.
 */
function MeetingStep({
  index,
  progress,
  title,
  status,
  children,
  ...data
}: {
  index: number;
  progress: Progress;
  /** Omit when the content brings its own heading (the recorder). */
  title?: string;
  status?: ReactNode;
  children?: ReactNode;
  'data-step': string;
  'data-consent'?: string;
}) {
  // A stable id, so the page can move focus to a step after it changes.
  const headingId = `meeting-step-${data['data-step']}`;
  return (
    <li
      className="meeting-step"
      data-progress={progress}
      aria-current={progress === 'current' ? 'step' : undefined}
      aria-labelledby={title ? headingId : undefined}
      {...data}
    >
      <span className="meeting-step-marker" aria-hidden="true">
        {progress === 'done' ? <Icon name="check" /> : index}
      </span>
      <div className="meeting-step-body">
        {title && (
          <div className="meeting-step-heading">
            <h2 id={headingId} tabIndex={-1}>
              {title}
            </h2>
            {status && <span className="meeting-step-status">{status}</span>}
          </div>
        )}
        {children}
      </div>
    </li>
  );
}

export function JoinStep({
  meeting,
  participant,
  app,
  busy,
  error,
  onAppChange,
  onJoin,
}: {
  meeting: Meeting;
  participant: MeetingParticipant | null;
  app: ConferenceApp | null;
  busy: boolean;
  error: string | null;
  onAppChange: (app: ConferenceApp) => void;
  onJoin: () => void;
}) {
  const firstChoice = useRef<HTMLInputElement>(null);
  const errorId = useId();

  if (participant) {
    return (
      <MeetingStep
        index={1}
        progress="done"
        title="Join"
        status="Joined"
        data-step="join"
      >
        <p className="meeting-step-text">
          Joined{' '}
          <time dateTime={participant.joinedAt}>
            {formatDateTime(participant.joinedAt)}
          </time>
          {participant.conferenceApp &&
            ` · ${appLabels[participant.conferenceApp]}`}
        </p>
      </MeetingStep>
    );
  }

  if (meeting.status !== 'in_progress') {
    return (
      <MeetingStep index={1} progress="off" title="Join" data-step="join">
        <p className="meeting-step-text">You did not join this meeting.</p>
      </MeetingStep>
    );
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!app) {
      firstChoice.current?.focus();
    }
    onJoin();
  }

  return (
    <MeetingStep index={1} progress="current" title="Join" data-step="join">
      <form className="meeting-join" noValidate onSubmit={submit}>
        <fieldset
          className="meeting-app-choice"
          disabled={busy}
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error ? true : undefined}
        >
          <legend>Which app are you using for this meeting?</legend>
          <div className="meeting-app-options">
            {conferenceAppOptions.map((option, position) => (
              <label key={option.value} className="meeting-app-option">
                <input
                  ref={position === 0 ? firstChoice : undefined}
                  type="radio"
                  name="conference-app"
                  value={option.value}
                  checked={app === option.value}
                  onChange={() => onAppChange(option.value)}
                />
                {option.label}
              </label>
            ))}
          </div>
        </fieldset>
        {error && (
          <p id={errorId} className="tm-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="meeting-step-actions">
          <Button type="submit" variant="primary" loading={busy}>
            {busy ? 'Joining…' : 'Join meeting'}
          </Button>
          <p className="meeting-step-hint">Joining does not record anything.</p>
        </div>
      </form>
    </MeetingStep>
  );
}

export function ConsentStep({
  meeting,
  participant,
  notice,
  reviewing,
  writing,
  error,
  onDecide,
  onReview,
}: {
  meeting: Meeting;
  participant: MeetingParticipant | null;
  notice: ConsentNotice | null;
  reviewing: boolean;
  writing: ConsentDecision | 'attend' | null;
  error: string | null;
  onDecide: (decision: ConsentDecision) => void;
  onReview: (reviewing: boolean) => void;
}) {
  const live = meeting.status === 'in_progress';
  const state = participant?.consentState;
  const choosing =
    live &&
    !!notice &&
    (state === 'pending' || (state === 'declined' && reviewing));
  const decided =
    state === 'granted' || state === 'declined' || state === 'withdrawn';
  const progress: Progress = choosing
    ? 'current'
    : decided
      ? 'done'
      : participant || !live
        ? 'off'
        : 'upcoming';
  const statusLabel =
    state === 'granted'
      ? 'Agreed'
      : state === 'declined'
        ? 'Declined'
        : state === 'withdrawn'
          ? 'Withdrawn'
          : undefined;
  const busy = writing === 'granted' || writing === 'declined' ? writing : null;

  return (
    <MeetingStep
      index={2}
      progress={progress}
      title="Recording consent"
      status={statusLabel}
      data-step="consent"
      data-consent={state}
    >
      {/* One persistent status line, so each decision is announced. */}
      <p className="meeting-step-text" role="status">
        {!participant
          ? live
            ? 'After you join, read the recording notice and choose whether TraceMate records your microphone.'
            : 'No recording decision was made.'
          : choosing
            ? reviewing
              ? 'Read the notice again, then choose.'
              : 'Read the notice, then choose whether TraceMate records your microphone.'
            : consentSummary(participant.consentState, meeting.status)}
      </p>
      {choosing && notice && (
        <ConsentChoice
          notice={notice}
          busy={busy}
          onAgree={() => onDecide('granted')}
          onDecline={() => onDecide('declined')}
        />
      )}
      {error && (
        <p className="tm-field-error" role="alert">
          {error}
        </p>
      )}
      {choosing && reviewing && (
        <div className="meeting-step-actions">
          <Button
            variant="ghost"
            disabled={busy !== null}
            onClick={() => onReview(false)}
          >
            Keep my decision
          </Button>
        </div>
      )}
      {state === 'granted' && (
        <div className="meeting-step-actions">
          <Button
            loading={writing === 'withdrawn'}
            disabled={writing !== null && writing !== 'withdrawn'}
            onClick={() => onDecide('withdrawn')}
          >
            {writing === 'withdrawn'
              ? 'Withdrawing…'
              : 'Withdraw recording consent'}
          </Button>
          <p className="meeting-step-hint">
            {live
              ? 'Withdrawing turns recording off on this computer and is final for this meeting.'
              : 'Withdrawing is final for this meeting.'}
          </p>
        </div>
      )}
      {state === 'declined' && live && !reviewing && (
        <div className="meeting-step-actions">
          <Button onClick={() => onReview(true)}>
            Review recording consent
          </Button>
        </div>
      )}
      {decided && notice && !choosing && (
        <details className="consent-notice-disclosure">
          <summary>
            <Icon name="chevron-right" />
            Read the recording notice
          </summary>
          <ConsentNoticeText notice={notice} />
        </details>
      )}
    </MeetingStep>
  );
}

export function RecordingStep({
  meeting,
  participant,
  blocked,
  authorizationNotice,
  recorder,
  upload,
}: {
  meeting: Meeting;
  participant: MeetingParticipant | null;
  blocked: boolean;
  authorizationNotice: string | null;
  /** The participant recorder, mounted only while it may capture. */
  recorder: ReactNode;
  /** Upload status after the meeting ends. */
  upload: ReactNode;
}) {
  const live = meeting.status === 'in_progress';
  const granted = participant?.consentState === 'granted';
  const notice = authorizationNotice && live && (
    <p className="meeting-step-alert" role="alert">
      <Icon name="alert" />
      <span>{authorizationNotice}</span>
    </p>
  );

  // The mounted recorder reports a lost authorization in its own console
  // (FE-07), so the step notice is only for when the recorder is gone.
  if (granted && live && !blocked) {
    return (
      <MeetingStep index={3} progress="current" data-step="recording">
        {recorder}
      </MeetingStep>
    );
  }

  const state = participant?.consentState;
  const refused = state === 'declined' || state === 'withdrawn';
  const text = !live
    ? granted
      ? 'The meeting has ended, so your microphone is off. Audio already saved on this computer keeps uploading.'
      : 'Recording is off.'
    : state === 'declined'
      ? 'Available only if you agree to recording.'
      : state === 'withdrawn'
        ? 'Recording stays off for the rest of this meeting.'
        : blocked
          ? 'Recording is off on this computer.'
          : 'Available after you agree to recording. TraceMate asks for your microphone only then.';

  return (
    <MeetingStep
      index={3}
      progress={!live || blocked || refused ? 'off' : 'upcoming'}
      title="Local recording"
      status="Off"
      data-step="recording"
    >
      {notice}
      <p className="meeting-step-text">{text}</p>
      {upload}
    </MeetingStep>
  );
}
