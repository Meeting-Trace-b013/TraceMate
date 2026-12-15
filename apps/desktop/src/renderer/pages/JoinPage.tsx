import type {
  ConferenceApp,
  Meeting,
  ProjectRoleKey,
} from '@tracemate/contracts';
import { useEffect, useState } from 'react';
import type { MeetingTransitionTarget } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { InterruptedRecordings } from '../components/InterruptedRecordings';
import { ParticipantRecorder } from '../components/RecordingPanel';
import { UploadStatusPanel } from '../components/UploadStatusPanel';
import { formatDateTime } from '../meetings/labels';
import { LifecycleDialog } from '../meetings/LifecycleDialog';
import {
  canManageMeetings,
  canStartMeetings,
} from '../meetings/meeting-fields';
import { MeetingState } from '../meetings/MeetingState';
import { ConsentStep, JoinStep, RecordingStep } from '../meetings/MeetingSteps';
import {
  meetingUnavailable,
  useMeetingRoom,
  type ConsentDecision,
} from '../meetings/useMeetingRoom';
import {
  Button,
  ErrorState,
  Icon,
  LoadingState,
  PageHeader,
  StatusIndicator,
} from '../ui';
import '../meetings/meetings.css';

const titleId = 'join-title';
/** MeetingStep gives each step heading this id. */
const consentHeadingId = 'meeting-step-consent';

const transitionDone: Record<MeetingTransitionTarget, string> = {
  in_progress: 'Meeting started.',
  ended: 'Meeting ended.',
};

/**
 * The meeting room for every state. Joining, recording consent and local
 * recording are separate steps. The leader starts the meeting here, and
 * owners and leaders end it (FIX-05).
 */
export function JoinPage({
  controller,
  meeting: listed,
  role = null,
  onLiveStatus,
  onFinalize,
  onResults,
  onBack,
}: {
  controller: AuthController;
  meeting: Meeting;
  role?: ProjectRoleKey | null;
  onLiveStatus?: (meeting: Meeting) => void;
  /** Opens Finalize & process for an ended meeting (Task 3.21). */
  onFinalize?: (meeting: Meeting) => void;
  /** Opens the transcript and summary of an ended meeting. */
  onResults?: (meeting: Meeting) => void;
  onBack?: () => void;
}) {
  const room = useMeetingRoom(controller, listed);
  const { meeting, participant, notice, load } = room;
  const manage = canManageMeetings(role);
  const start = canStartMeetings(role);
  const live = meeting.status === 'in_progress';
  const ready = load.status === 'ready';

  const [app, setApp] = useState<ConferenceApp | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<MeetingTransitionTarget | null>(
    null,
  );
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [message, setMessage] = useState<{
    tone: 'success' | 'warning';
    text: string;
  } | null>(null);
  const [focusRequest, setFocusRequest] = useState<{
    id: string;
    count: number;
  } | null>(null);

  // The control that completed a step unmounts with it, so focus moves to
  // where the page continues: the title after a start or end, the consent
  // step after joining or deciding.
  useEffect(() => {
    if (focusRequest) document.getElementById(focusRequest.id)?.focus();
  }, [focusRequest]);

  const moveFocus = (id: string) =>
    setFocusRequest((current) => ({ id, count: (current?.count ?? 0) + 1 }));

  async function join() {
    setJoinError(null);
    if (!app) {
      setJoinError('Choose the app you are using for this meeting.');
      return;
    }
    const result = await room.attend(app);
    if (!result) return;
    if (result.ok) {
      moveFocus(consentHeadingId);
      return;
    }
    setJoinError(
      result.error.code === 'meeting_not_live'
        ? 'This meeting is no longer live, so you cannot join it.'
        : result.error.message,
    );
  }

  async function decide(decision: ConsentDecision) {
    setConsentError(null);
    const result = await room.decide(decision, app);
    if (!result) return;
    if (result.ok) {
      moveFocus(consentHeadingId);
      return;
    }
    setConsentError(
      result.error.code === 'stale_consent_notice'
        ? 'The recording notice has changed. Read the new notice, then choose again.'
        : result.error.code === 'meeting_not_live'
          ? 'This meeting is no longer live. Your earlier decision is unchanged.'
          : result.error.message,
    );
  }

  async function confirmTransition(target: MeetingTransitionTarget) {
    setDialogError(null);
    const result = await room.transition(target);
    if (!result) return;
    if (result.ok) {
      setConfirming(null);
      setMessage({ tone: 'success', text: transitionDone[target] });
      moveFocus(titleId);
      return;
    }
    const { error } = result;
    if (error.kind === 'conflict') {
      setConfirming(null);
      setMessage({
        tone: 'warning',
        text: 'This meeting had already changed. TraceMate refreshed it, so check its current state.',
      });
      moveFocus(titleId);
    } else if (meetingUnavailable(error)) {
      setConfirming(null);
      setMessage({
        tone: 'warning',
        text:
          error.kind === 'forbidden'
            ? 'Your project role no longer allows starting or ending meetings.'
            : error.message,
      });
      moveFocus(titleId);
    } else {
      // Recoverable: keep the dialog so the same action can be retried.
      setDialogError(error.message);
    }
  }

  function openConfirm(target: MeetingTransitionTarget) {
    setDialogError(null);
    setMessage(null);
    setConfirming(target);
  }

  const lifecycleAction =
    manage && ready ? (
      meeting.status === 'scheduled' ? (
        start && (
          <Button
            key="start"
            variant="primary"
            onClick={() => openConfirm('in_progress')}
          >
            Start meeting
          </Button>
        )
      ) : live ? (
        <Button key="end" onClick={() => openConfirm('ended')}>
          End meeting
        </Button>
      ) : null
    ) : null;

  return (
    <>
      <PageHeader
        id={titleId}
        title={meeting.title}
        description={
          // A meeting that is gone has no current state to show.
          load.status !== 'unavailable' && <MeetingState meeting={meeting} />
        }
        actions={
          <>
            <Button
              variant="ghost"
              icon="refresh"
              loading={room.refreshing}
              disabled={load.status === 'loading'}
              onClick={() => {
                setMessage(null);
                void room.refresh();
              }}
            >
              Refresh
            </Button>
            {manage && live && ready && onLiveStatus && (
              <Button
                onClick={() => onLiveStatus(meeting)}
                aria-label={`Live status for ${meeting.title}`}
              >
                Live status
              </Button>
            )}
            {ready && meeting.status === 'ended' && onResults && (
              <Button
                onClick={() => onResults(meeting)}
                aria-label={`Results of ${meeting.title}`}
              >
                Results
              </Button>
            )}
            {manage && ready && meeting.status === 'ended' && onFinalize && (
              <Button
                variant="primary"
                onClick={() => onFinalize(meeting)}
                aria-label={`Finalize & process ${meeting.title}`}
              >
                Finalize & process
              </Button>
            )}
            {lifecycleAction}
          </>
        }
      />

      <div className="meeting-room">
        {load.status !== 'unavailable' && <MeetingFacts meeting={meeting} />}

        <div className="meeting-live-region" role="status">
          {message?.tone === 'success' && (
            <StatusIndicator tone="success">{message.text}</StatusIndicator>
          )}
        </div>
        {message?.tone === 'warning' && (
          <p className="meeting-step-alert" role="alert">
            <Icon name="alert" />
            <span>{message.text}</span>
          </p>
        )}
        {room.refreshError && (
          <ErrorState
            title="Could not refresh this meeting"
            description={room.refreshError.message}
            action={
              <Button onClick={() => void room.refresh()}>Try again</Button>
            }
          />
        )}

        {load.status === 'loading' && <LoadingState title="Loading meeting…" />}
        {load.status === 'error' && (
          <ErrorState
            title="Could not load this meeting"
            description={load.error.message}
            action={
              <Button onClick={() => void room.refresh()}>Try again</Button>
            }
          />
        )}
        {load.status === 'unavailable' && (
          <ErrorState
            title="This meeting is unavailable"
            description={
              load.error.kind === 'forbidden'
                ? 'Your project role no longer allows access to it.'
                : 'It may have been removed, or you are no longer a member of this project.'
            }
            action={
              onBack && <Button onClick={onBack}>Back to meetings</Button>
            }
          />
        )}

        {ready && meeting.status === 'scheduled' && (
          <section
            className="meeting-note"
            aria-labelledby="meeting-not-started"
          >
            <h2 id="meeting-not-started">Not started yet</h2>
            <p>
              {start
                ? 'Start the meeting when the team is ready. Members can then join and choose whether TraceMate records their microphone.'
                : manage
                  ? 'Only the project leader starts meetings. Members can join once the leader starts it. Select Refresh to check again.'
                  : 'You can join after the project leader starts this meeting. Select Refresh to check again.'}
            </p>
          </section>
        )}

        {ready && meeting.status === 'ended' && !participant && (
          <section className="meeting-note" aria-labelledby="meeting-ended">
            <h2 id="meeting-ended">This meeting has ended</h2>
            <p>You did not join it, so nothing was recorded for you.</p>
          </section>
        )}

        {ready && (live || (meeting.status === 'ended' && participant)) && (
          <ol className="meeting-steps" aria-label="Your participation">
            <JoinStep
              meeting={meeting}
              participant={participant}
              app={app}
              busy={room.writing === 'attend'}
              error={joinError}
              onAppChange={(next) => {
                setApp(next);
                setJoinError(null);
              }}
              onJoin={() => void join()}
            />
            <ConsentStep
              meeting={meeting}
              participant={participant}
              notice={notice}
              reviewing={room.reviewing}
              writing={room.writing}
              error={consentError}
              onDecide={(decision) => void decide(decision)}
              onReview={(reviewing) => {
                setConsentError(null);
                room.setReviewing(reviewing);
                moveFocus(consentHeadingId);
              }}
            />
            <RecordingStep
              meeting={meeting}
              participant={participant}
              blocked={room.localConsentBlocked}
              authorizationNotice={room.authorizationNotice}
              recorder={
                participant &&
                live && <ParticipantRecorder participant={participant} />
              }
              upload={
                // The recorder is gone once the meeting ends. Uploading and
                // closing the recording are not.
                participant &&
                meeting.status === 'ended' && (
                  <UploadStatusPanel
                    meetingId={participant.meetingId}
                    participantId={participant.id}
                  />
                )
              }
            />
          </ol>
        )}

        {participant && (
          <InterruptedRecordings
            key={participant.id}
            meetingId={participant.meetingId}
            participantId={participant.id}
          />
        )}
      </div>

      <LifecycleDialog
        target={confirming}
        pending={room.transitioning !== null}
        error={dialogError}
        onConfirm={(target) => void confirmTransition(target)}
        onDismiss={() => {
          if (room.transitioning) return;
          setConfirming(null);
          setDialogError(null);
        }}
      />
    </>
  );
}

function MeetingFacts({ meeting }: { meeting: Meeting }) {
  const facts: [string, string | null][] = [
    ['Scheduled', meeting.startsAt],
    ['Started', meeting.startedAt],
    ['Ended', meeting.endedAt],
  ];
  return (
    <dl className="meeting-facts">
      {facts
        .filter((fact): fact is [string, string] => fact[1] !== null)
        .map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              <time dateTime={value}>{formatDateTime(value)}</time>
            </dd>
          </div>
        ))}
    </dl>
  );
}
