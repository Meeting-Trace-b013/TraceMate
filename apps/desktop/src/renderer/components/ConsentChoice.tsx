import type {
  ConsentNotice,
  Meeting,
  MeetingParticipant,
} from '@tracemate/contracts';
import { Button } from '../ui';

/** The exact versioned notice, scrollable and readable from the keyboard. */
export function ConsentNoticeText({ notice }: { notice: ConsentNotice }) {
  return (
    <figure className="consent-notice">
      <figcaption>
        Recording notice · version <bdi dir="auto">{notice.version}</bdi>
      </figcaption>
      <div
        className="consent-notice-text"
        tabIndex={0}
        role="region"
        aria-label="Recording notice text"
        dir="auto"
      >
        {notice.text}
      </div>
    </figure>
  );
}

export interface ConsentChoiceProps {
  notice: ConsentNotice;
  /** The decision being sent, if any. */
  busy: 'granted' | 'declined' | null;
  onAgree: () => void;
  onDecline: () => void;
}

/**
 * The recording notice with an explicit, equally weighted agree or decline.
 * Nothing is chosen in advance. Either choice keeps the member in the
 * meeting; only agreeing allows the microphone step.
 */
export function ConsentChoice({
  notice,
  busy,
  onAgree,
  onDecline,
}: ConsentChoiceProps) {
  const sending = busy !== null;
  return (
    <div className="consent-choice">
      <ConsentNoticeText notice={notice} />
      <p className="consent-choice-hint">
        You stay in the meeting whichever you choose.
      </p>
      <div className="consent-actions">
        <Button
          data-decision="granted"
          loading={busy === 'granted'}
          disabled={sending && busy !== 'granted'}
          onClick={onAgree}
        >
          {busy === 'granted' ? 'Saving…' : 'Agree to recording'}
        </Button>
        <Button
          data-decision="declined"
          loading={busy === 'declined'}
          disabled={sending && busy !== 'declined'}
          onClick={onDecline}
        >
          {busy === 'declined' ? 'Saving…' : 'Decline recording'}
        </Button>
      </div>
    </div>
  );
}

/**
 * What the member's consent means now. The meeting state matters: once a
 * meeting ends the microphone step is gone, so the copy must not point to it.
 */
export function consentSummary(
  consentState: MeetingParticipant['consentState'],
  meetingStatus: Meeting['status'],
): string {
  const ended = meetingStatus === 'ended';
  switch (consentState) {
    case 'granted':
      return ended
        ? 'You agreed to recording. The meeting has ended, so your microphone is off.'
        : 'You agreed to recording. TraceMate can record only this computer’s microphone, and only after you enable it in Local recording.';
    case 'declined':
      return 'You declined recording. TraceMate will not use your microphone in this meeting.';
    case 'withdrawn':
      return 'You withdrew recording consent. TraceMate will not use your microphone again in this meeting. You remain joined.';
    case 'pending':
      return ended
        ? 'You did not choose before the meeting ended. Nothing was recorded.'
        : 'You joined. Your recording decision is still pending.';
  }
}
