import type {
  ConferenceApp,
  Meeting,
  MeetingParticipant,
} from '@tracemate/contracts';
import { useId, useRef, type FormEvent, type ReactNode } from 'react';
import type { AuthController } from '../auth/auth-controller';
import { RecordingConsentPanel } from '../consent/RecordingConsentPanel';
import type { RecordingConsentController } from '../consent/useRecordingConsent';
import { Button, Icon } from '../ui';
import { conferenceAppOptions, formatDateTime } from './labels';
import { formatStayTime, stayTimelineText } from './live-status-labels';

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
  onRejoin,
}: {
  meeting: Meeting;
  participant: MeetingParticipant | null;
  app: ConferenceApp | null;
  busy: boolean;
  error: string | null;
  onAppChange: (app: ConferenceApp) => void;
  onJoin: () => void;
  /** Joins again with the same app after a leave or disconnect (FEAT-09). */
  onRejoin: () => void;
}) {
  const firstChoice = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const stays = participant?.intervals ?? [];
  const latest = stays.at(-1);

  // Out of the live meeting: either they chose Leave, or this computer lost
  // the server for a while and the room is joining again by itself.
  if (
    participant &&
    meeting.status === 'in_progress' &&
    participant.present === false &&
    latest?.leftAt &&
    (latest.leaveReason === 'left' || latest.leaveReason === 'disconnected')
  ) {
    const disconnected = latest.leaveReason === 'disconnected';
    return (
      <MeetingStep
        index={1}
        progress="current"
        title="Join"
        status={disconnected ? 'Disconnected' : 'Left'}
        data-step="join"
      >
        <p className="meeting-step-text">
          {disconnected ? 'Disconnected at ' : 'You left at '}
          <time dateTime={latest.leftAt}>{formatStayTime(latest.leftAt)}</time>
          {disconnected
            ? '. TraceMate is joining again by itself.'
            : '. Join again to take part and record.'}
        </p>
        {error && (
          <p className="tm-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="meeting-step-actions">
          <Button variant="primary" loading={busy} onClick={onRejoin}>
            {busy ? 'Joining…' : 'Join again'}
          </Button>
          {participant.conferenceApp && (
            <p className="meeting-step-hint">
              With {appLabels[participant.conferenceApp]}, as before.
            </p>
          )}
        </div>
      </MeetingStep>
    );
  }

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
        {stays.length > 1 && (
          <p className="meeting-step-hint">{stayTimelineText(stays)}</p>
        )}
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

/** This meeting's record of the account's consent, in words. */
const meetingConsentLabels: Record<MeetingParticipant['consentState'], string> =
  {
    granted: 'Consented',
    withdrawn: 'Withdrawn',
    declined: 'No consent',
    pending: 'No consent',
  };

/**
 * Recording consent belongs to the account (ADR 037, FEAT-03). While the
 * meeting is live, the step shows the state in words and a link to Privacy &
 * recording, where it is changed (FR-008). After the meeting it says what this
 * meeting recorded.
 */
export function ConsentStep({
  meeting,
  participant,
  controller,
  consent,
  onChanged,
  onOpenSettings,
}: {
  meeting: Meeting;
  participant: MeetingParticipant | null;
  controller: AuthController;
  consent: RecordingConsentController;
  onChanged: () => void;
  onOpenSettings?: () => void;
}) {
  const live = meeting.status === 'in_progress';
  const state = participant?.consentState;
  const progress: Progress = live
    ? state === 'granted' && consent.consented
      ? 'done'
      : participant
        ? 'current'
        : 'upcoming'
    : state === 'granted' || state === 'withdrawn'
      ? 'done'
      : 'off';

  return (
    <MeetingStep
      index={2}
      progress={progress}
      title="Recording consent"
      status={
        participant ? meetingConsentLabels[participant.consentState] : undefined
      }
      data-step="consent"
      data-consent={state}
    >
      {live ? (
        <RecordingConsentPanel
          controller={controller}
          consent={consent}
          compact
          headingId="meeting-step-consent"
          onChanged={onChanged}
          onOpenSettings={onOpenSettings}
        />
      ) : (
        <p className="meeting-step-text">
          {!participant
            ? 'No recording decision was made.'
            : state === 'granted'
              ? 'You consented to recording in this meeting. The meeting has ended, so your microphone is off.'
              : state === 'withdrawn'
                ? 'You withdrew recording consent during this meeting. Audio recorded before that is kept.'
                : 'Your account did not agree to recording, so nothing was recorded for you.'}
        </p>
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
  // Chose Leave meeting (FEAT-09). A disconnect is not a leave.
  const left =
    live &&
    participant?.present === false &&
    participant.intervals?.at(-1)?.leaveReason === 'left';
  const notice = authorizationNotice && live && (
    <p className="meeting-step-alert" role="alert">
      <Icon name="alert" />
      <span>{authorizationNotice}</span>
    </p>
  );

  // The mounted recorder reports a lost authorization in its own console
  // (FE-07), so the step notice is only for when the recorder is gone.
  if (granted && live && !left && !blocked && meeting.recordingStartedAt) {
    return (
      <MeetingStep index={3} progress="current" data-step="recording">
        {recorder}
      </MeetingStep>
    );
  }

  const state = participant?.consentState;
  const refused = state === 'withdrawn';
  const text = !live
    ? granted
      ? 'The meeting has ended, so your microphone is off. Audio already saved on this computer keeps uploading.'
      : 'Recording is off.'
    : left
      ? 'Recording is off because you left the meeting. Audio already saved on this computer keeps uploading. Join again to record.'
      : granted && !meeting.recordingStartedAt
        ? 'Waiting for the Host to start recording.'
        : blocked && granted
          ? 'Recording is off on this computer.'
          : state === 'withdrawn'
            ? 'Recording is off because you withdrew consent. If you agree again in Privacy & recording, recording starts here by itself while the Host has recording on.'
            : !participant
              ? 'Join the meeting first. If your account agreed to recording, it starts here by itself while the Host has recording on.'
              : 'Recording is off because your account has not agreed to recording. If you agree in Privacy & recording, recording starts here by itself while the Host has recording on.';

  return (
    <MeetingStep
      index={3}
      progress={!live || left || blocked || refused ? 'off' : 'upcoming'}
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
