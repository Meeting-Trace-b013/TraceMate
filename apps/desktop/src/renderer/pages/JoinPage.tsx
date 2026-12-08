import type {
  ConferenceApp,
  ConsentNotice,
  Meeting,
  MeetingParticipant,
} from '@tracemate/contracts';
import { useEffect, useRef, useState } from 'react';
import type { ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { ConsentChoice, JoinOutcome } from '../components/ConsentChoice';
import { ParticipantRecorder } from '../components/RecordingPanel';
import { meetingStatusLabels, meetingTimeLabel } from '../meetings/labels';
import { newRequestId } from '../services/request-id';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; meeting: Meeting; notice: ConsentNotice };

type Decision = 'granted' | 'declined';

interface Submission {
  decision: Decision;
  conferenceApp: ConferenceApp;
  noticeVersion: string;
  requestId: string;
}

/**
 * Where the microphone picker appears once the member agrees. Before then
 * this screen never opens the microphone.
 */
function MicrophoneSlot() {
  return (
    <section
      className="panel slot"
      data-slot="microphone-picker"
      aria-labelledby="microphone-slot-title"
    >
      <h2 id="microphone-slot-title">Microphone</h2>
      <p className="detail">
        After you agree to recording, choose your microphone here. TraceMate
        does not open your microphone before you agree.
      </p>
    </section>
  );
}

export function JoinPage({
  controller,
  summary,
  meeting: listed,
  onBack,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  meeting: Meeting;
  onBack: () => void;
}) {
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [conferenceApp, setConferenceApp] = useState<ConferenceApp | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [participant, setParticipant] = useState<MeetingParticipant | null>(
    null,
  );
  // Retrying the same choice reuses its Idempotency-Key.
  const lastSubmission = useRef<Submission | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      controller.run((bridge) => bridge.getMeeting(listed.id)),
      controller.run((bridge) => bridge.getConsentNotice(listed.id)),
    ]).then(([meeting, notice]) => {
      if (!active) return;
      if (!meeting.ok) {
        setLoad({ status: 'error', message: meeting.error.message });
      } else if (!notice.ok) {
        setLoad({ status: 'error', message: notice.error.message });
      } else {
        setLoad({
          status: 'ready',
          meeting: meeting.value,
          notice: notice.value,
        });
      }
    });
    return () => {
      active = false;
    };
  }, [controller, listed.id, attempt]);

  function reload(): void {
    setLoad({ status: 'loading' });
    setAttempt((previous) => previous + 1);
  }

  async function choose(decision: Decision): Promise<void> {
    if (load.status !== 'ready' || !conferenceApp) return;
    const previous = lastSubmission.current;
    const submission: Submission =
      previous &&
      previous.decision === decision &&
      previous.conferenceApp === conferenceApp &&
      previous.noticeVersion === load.notice.version
        ? previous
        : {
            decision,
            conferenceApp,
            noticeVersion: load.notice.version,
            requestId: newRequestId(),
          };
    lastSubmission.current = submission;

    setBusy(true);
    setError(null);
    const result = await controller.run((bridge) =>
      bridge.joinMeeting({ meetingId: listed.id, ...submission }),
    );
    setBusy(false);
    if (result.ok) {
      setParticipant(result.value.participant);
      return;
    }
    setError(result.error.message);
    if (result.error.code === 'stale_consent_notice') reload();
    if (result.error.code === 'meeting_not_live') reload();
  }

  const meeting = load.status === 'ready' ? load.meeting : listed;
  const deciding =
    load.status === 'ready' &&
    !participant &&
    load.meeting.status === 'in_progress';

  return (
    <>
      <section className="panel" aria-labelledby="join-title">
        <button type="button" className="link back" onClick={onBack}>
          ← {summary.project.name}
        </button>
        <h2 id="join-title">{meeting.title}</h2>
        <p className="item-meta">
          <span className="badge" data-meeting-status={meeting.status}>
            {meetingStatusLabels[meeting.status]}
          </span>
          <span>{meetingTimeLabel(meeting)}</span>
        </p>
        {load.status === 'loading' && (
          <p className="detail" role="status">
            Loading the recording notice…
          </p>
        )}
        {load.status === 'error' && (
          <div className="form-error" role="alert">
            <p>{load.message}</p>
            <button type="button" onClick={reload}>
              Try again
            </button>
          </div>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {load.status === 'ready' &&
          !participant &&
          load.meeting.status !== 'in_progress' && (
            <p className="detail">
              {load.meeting.status === 'scheduled'
                ? 'This meeting has not started. You can join when it is live.'
                : 'This meeting has ended.'}
            </p>
          )}
      </section>

      {participant && <JoinOutcome participant={participant} />}
      {participant && <ParticipantRecorder participant={participant} />}
      {deciding && (
        <ConsentChoice
          notice={load.notice}
          conferenceApp={conferenceApp}
          busy={busy}
          onConferenceAppChange={setConferenceApp}
          onAgree={() => void choose('granted')}
          onDecline={() => void choose('declined')}
        />
      )}
      {deciding && <MicrophoneSlot />}
    </>
  );
}
