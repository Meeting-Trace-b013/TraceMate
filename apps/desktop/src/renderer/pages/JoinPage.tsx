import type {
  ConferenceApp,
  ConsentNotice,
  Meeting,
  MeetingParticipant,
} from '@tracemate/contracts';
import { useEffect, useRef, useState } from 'react';
import type { AuthController } from '../auth/auth-controller';
import { ConsentChoice, JoinOutcome } from '../components/ConsentChoice';
import { ParticipantRecorder } from '../components/RecordingPanel';
import { UploadStatusPanel } from '../components/UploadStatusPanel';
import { InterruptedRecordings } from '../components/InterruptedRecordings';
import { meetingStatusLabels, meetingTimeLabel } from '../meetings/labels';
import { newRequestId } from '../services/request-id';
import { PageHeader } from '../ui';

type LoadState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; meeting: Meeting; notice: ConsentNotice };

type Decision = 'granted' | 'declined' | 'withdrawn';

interface Submission {
  decision: Decision;
  conferenceApp: ConferenceApp;
  noticeVersion: string;
  requestId: string;
}

export function JoinPage({
  controller,
  meeting: listed,
}: {
  controller: AuthController;
  meeting: Meeting;
}) {
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [conferenceApp, setConferenceApp] = useState<ConferenceApp | null>(
    null,
  );
  const [authorizationNotice, setAuthorizationNotice] = useState<string | null>(
    null,
  );
  const consentRevision = useRef(0);
  const [localConsentBlocked, setLocalConsentBlocked] = useState(false);
  const [reviewDecision, setReviewDecision] = useState(false);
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
      controller.run((bridge) => bridge.getOwnAttendance(listed.id)),
    ]).then(([meeting, notice, attendance]) => {
      if (!active) return;
      if (!meeting.ok) {
        setLoad({ status: 'error', message: meeting.error.message });
      } else if (!notice.ok) {
        setLoad({ status: 'error', message: notice.error.message });
      } else if (!attendance.ok) {
        setLoad({ status: 'error', message: attendance.error.message });
      } else {
        setParticipant(attendance.value.participant);
        setLoad({
          status: 'ready',
          meeting: { ...meeting.value, status: attendance.value.meetingStatus },
          notice: notice.value,
        });
      }
    });
    return () => {
      active = false;
    };
  }, [controller, listed.id, attempt]);

  useEffect(() => {
    let active = true;
    const unsubscribe = window.traceMate?.onMicrophoneAuthorizationLost(
      (message) => {
        const revision = consentRevision.current;
        setAuthorizationNotice(message);
        void controller
          .run((bridge) => bridge.getOwnAttendance(listed.id))
          .then((result) => {
            if (!active || revision !== consentRevision.current || !result.ok)
              return;
            setParticipant(result.value.participant);
            const status = result.value.meetingStatus;
            setLoad((current) =>
              current.status === 'ready'
                ? { ...current, meeting: { ...current.meeting, status } }
                : current,
            );
          });
      },
    );
    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [controller, listed.id]);

  function reload(): void {
    setLoad({ status: 'loading' });
    setAttempt((previous) => previous + 1);
  }

  async function choose(decision: Decision): Promise<void> {
    if (load.status !== 'ready' || busy) return;
    const chosenApp = conferenceApp ?? participant?.conferenceApp;
    if (!chosenApp) return;
    const previous = lastSubmission.current;
    const submission: Submission =
      previous &&
      previous.decision === decision &&
      previous.conferenceApp === chosenApp &&
      previous.noticeVersion === load.notice.version
        ? previous
        : {
            decision,
            conferenceApp: chosenApp,
            noticeVersion: load.notice.version,
            requestId: newRequestId(),
          };
    lastSubmission.current = submission;

    consentRevision.current += 1;
    if (decision !== 'granted') setLocalConsentBlocked(true);
    setBusy(true);
    setError(null);
    const result = await controller.run((bridge) =>
      bridge.joinMeeting({ meetingId: listed.id, ...submission }),
    );
    consentRevision.current += 1;
    setBusy(false);
    if (result.ok) {
      setParticipant(result.value.participant);
      setReviewDecision(false);
      if (decision === 'granted') setLocalConsentBlocked(false);
      return;
    }
    setError(result.error.message);
    if (result.error.code === 'stale_consent_notice') reload();
    if (result.error.code === 'meeting_not_live') reload();
  }

  const meeting = load.status === 'ready' ? load.meeting : listed;
  const deciding =
    load.status === 'ready' &&
    (!participant ||
      participant.consentState === 'pending' ||
      reviewDecision) &&
    load.meeting.status === 'in_progress';

  const showPanel =
    load.status !== 'ready' ||
    error !== null ||
    load.meeting.status !== 'in_progress' ||
    deciding;

  return (
    <>
      <PageHeader
        id="join-title"
        title={meeting.title}
        description={
          <span className="item-meta">
            <span className="badge" data-meeting-status={meeting.status}>
              {meetingStatusLabels[meeting.status]}
            </span>
            <span>{meetingTimeLabel(meeting)}</span>
          </span>
        }
      />
      {showPanel && (
        <section className="panel join-panel" aria-label="Recording consent">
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
          {load.status === 'ready' && load.meeting.status !== 'in_progress' && (
            <p className="detail">
              {load.meeting.status === 'scheduled'
                ? 'This meeting has not started. You can join when it is live.'
                : 'This meeting has ended.'}
            </p>
          )}
          {deciding && (
            <ConsentChoice
              notice={load.notice}
              conferenceApp={
                conferenceApp ?? participant?.conferenceApp ?? null
              }
              busy={busy}
              onConferenceAppChange={setConferenceApp}
              onAgree={() => void choose('granted')}
              onDecline={() => void choose('declined')}
            />
          )}
        </section>
      )}

      {authorizationNotice && (
        <p className="form-error" role="alert">
          {authorizationNotice}
        </p>
      )}
      {participant && (
        <JoinOutcome participant={participant}>
          {participant.consentState === 'granted' && (
            <button
              type="button"
              disabled={busy || load.status !== 'ready'}
              onClick={() => void choose('withdrawn')}
            >
              Withdraw recording consent
            </button>
          )}
          {participant.consentState === 'declined' &&
            meeting.status === 'in_progress' &&
            !reviewDecision && (
              <button type="button" onClick={() => setReviewDecision(true)}>
                Review recording consent
              </button>
            )}
        </JoinOutcome>
      )}
      {participant?.consentState === 'granted' &&
        meeting.status === 'in_progress' &&
        !localConsentBlocked && (
          <ParticipantRecorder participant={participant} />
        )}
      {/* The recorder is gone once the meeting ends. Uploading and closing
          the recording are not. */}
      {participant && meeting.status === 'ended' && (
        <UploadStatusPanel
          meetingId={participant.meetingId}
          participantId={participant.id}
        />
      )}
      {participant && (
        <InterruptedRecordings
          key={participant.id}
          meetingId={participant.meetingId}
          participantId={participant.id}
        />
      )}
    </>
  );
}
