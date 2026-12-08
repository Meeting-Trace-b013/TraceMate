import type { ReactNode } from 'react';
import type {
  ConferenceApp,
  ConsentNotice,
  MeetingParticipant,
} from '@tracemate/contracts';
import { conferenceAppOptions } from '../meetings/labels';

export interface ConsentChoiceProps {
  notice: ConsentNotice;
  conferenceApp: ConferenceApp | null;
  busy: boolean;
  onConferenceAppChange: (app: ConferenceApp) => void;
  onAgree: () => void;
  onDecline: () => void;
}

/**
 * The recording notice with an explicit agree or decline. Nothing is chosen
 * in advance: the member picks a meeting app and one of the two buttons.
 * Declining still joins the meeting, without recording.
 */
export function ConsentChoice({
  notice,
  conferenceApp,
  busy,
  onConferenceAppChange,
  onAgree,
  onDecline,
}: ConsentChoiceProps) {
  const ready = conferenceApp !== null && !busy;

  return (
    <section className="panel consent" aria-labelledby="consent-title">
      <h2 id="consent-title">Recording notice</h2>
      <p className="detail">Notice version {notice.version}</p>
      <div className="notice-text" tabIndex={0} aria-label="Notice text">
        {notice.text}
      </div>

      <fieldset className="choice-group" disabled={busy}>
        <legend>Which app are you using for this meeting?</legend>
        {conferenceAppOptions.map((option) => (
          <label key={option.value} className="choice">
            <input
              type="radio"
              name="conference-app"
              value={option.value}
              checked={conferenceApp === option.value}
              onChange={() => onConferenceAppChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </fieldset>

      {conferenceApp === null && (
        <p className="detail">Choose your meeting app to continue.</p>
      )}
      <div className="actions">
        <button
          type="button"
          className="primary"
          data-decision="granted"
          disabled={!ready}
          onClick={onAgree}
        >
          Agree and join
        </button>
        <button
          type="button"
          data-decision="declined"
          disabled={!ready}
          onClick={onDecline}
        >
          Decline and join without recording
        </button>
      </div>
    </section>
  );
}

const outcomeText: Record<MeetingParticipant['consentState'], string> = {
  granted:
    'You agreed to recording. Enable your microphone below when you are ready.',
  declined:
    'You joined without recording. TraceMate will not capture your microphone in this meeting.',
  withdrawn:
    'Your recording consent for this meeting is withdrawn. You remain joined without recording.',
  pending: 'You joined. Your recording decision is still pending.',
};

/** What the member's attendance and consent state mean for them. */
export function JoinOutcome({
  participant,
  children,
}: {
  participant: MeetingParticipant;
  children?: ReactNode;
}) {
  return (
    <section
      className="panel join-outcome"
      aria-labelledby="join-outcome-title"
      data-consent={participant.consentState}
    >
      <h2 id="join-outcome-title">You are in this meeting</h2>
      <p role="status">{outcomeText[participant.consentState]}</p>
      {children && <div className="actions">{children}</div>}
    </section>
  );
}
