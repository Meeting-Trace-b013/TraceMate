import type {
  ConferenceApp,
  Meeting,
  ProjectRoleKey,
} from '@tracemate/contracts';
import { useEffect, useRef, useState } from 'react';
import type { MeetingTransitionTarget } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { useCompanionChange, useCompanionCondition } from '../companion';
import { InterruptedRecordings } from '../components/InterruptedRecordings';
import { ParticipantRecorder } from '../components/RecordingPanel';
import { UploadStatusPanel } from '../components/UploadStatusPanel';
import { formatDateTime } from '../meetings/labels';
import { LeaveMeetingDialog } from '../meetings/LeaveMeetingDialog';
import { LifecycleDialog } from '../meetings/LifecycleDialog';
import { isMeetingHost } from '../meetings/useMeetingHost';
import { TransferHostDialog } from '../meetings/TransferHostDialog';
import { roleLabels } from '../meetings/labels';
import { runProjectRequest } from '../projects/project-requests';
import { MeetingPanel, type PanelHost } from '../meetings/MeetingPanel';
import { TakeOverHostDialog } from '../meetings/TakeOverHostDialog';
import { MeetingState } from '../meetings/MeetingState';
import { useMicrophoneReadiness } from '../meetings/useMicrophoneReadiness';
import { ConsentStep, JoinStep, RecordingStep } from '../meetings/MeetingSteps';
import { meetingUnavailable, useMeetingRoom } from '../meetings/useMeetingRoom';
import { useRecordingConsent } from '../consent/useRecordingConsent';
import { PageStrip } from '../shell/PageStrip';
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
 * recording are separate steps. Recording consent belongs to the account
 * (ADR 037): the room shows it and can change it, and any change made
 * elsewhere shows here at once. The current Host can start or end it.
 * While it is live, the Host, the project Leader and its Co-Leaders see every
 * member beside the room (FR-039). If the Host's TraceMate is gone, the
 * Leader or Co-Leader can take over hosting (FEAT-08). Anyone in the live
 * meeting can leave it and join again later; the Host hands hosting on or
 * ends the meeting first (FEAT-09).
 */
export function JoinPage({
  controller,
  meeting: listed,
  role = null,
  onPanelChange,
  onAccessLost,
  onFinalize,
  onResults,
  onBack,
  onPrivacy,
}: {
  controller: AuthController;
  meeting: Meeting;
  role?: ProjectRoleKey | null;
  /** The member panel appeared or went away, so the shell can widen. */
  onPanelChange?: (shown: boolean) => void;
  /** The server refused the member panel, so the role is read again. */
  onAccessLost?: () => void;
  /** Opens Finalize & process for an ended meeting (Task 3.21). */
  onFinalize?: (meeting: Meeting) => void;
  /** Opens the transcript and summary of an ended meeting. */
  onResults?: (meeting: Meeting) => void;
  onBack?: () => void;
  /** Opens Privacy & recording (ADR 037). */
  onPrivacy?: () => void;
}) {
  const room = useMeetingRoom(controller, listed);
  const consent = useRecordingConsent(controller);
  const { meeting, participant, load } = room;
  const manage = isMeetingHost(controller, meeting);
  const live = meeting.status === 'in_progress';
  const ready = load.status === 'ready';
  const projectManager = role === 'leader' || role === 'co_leader';
  // In the meeting now. An older server sends no presence, so a participant
  // counts as present.
  const present = !!participant && participant.present !== false;
  // Chose Leave meeting. A disconnected computer did not choose anything:
  // its open recording goes on and the room joins again by itself.
  const left =
    live &&
    participant?.present === false &&
    participant.intervals?.at(-1)?.leaveReason === 'left';
  const showPanel = ready && live && (manage || projectManager);
  // The Host as the panel last read them, for an emergency takeover.
  const [host, setHost] = useState<PanelHost | null>(null);
  const hostGone =
    showPanel && !manage && projectManager && host?.online === false;
  const [takeOverOpen, setTakeOverOpen] = useState(false);
  // A Host who comes back closes the offer; it never reopens by itself.
  useEffect(() => {
    if (!hostGone) setTakeOverOpen(false);
  }, [hostGone]);
  const auth = controller.getState();
  const ownUserId = auth.status === 'signed-in' ? auth.session.user.id : null;

  useCompanionCondition('in-meeting', ready && live && present);
  useCompanionChange(ready ? meeting.status : null, (before, after) =>
    before === 'in_progress' && after === 'ended'
      ? { type: 'meeting-ended' }
      : null,
  );

  useEffect(() => {
    onPanelChange?.(showPanel);
  }, [showPanel, onPanelChange]);
  useEffect(() => () => onPanelChange?.(false), [onPanelChange]);

  // Only someone who joined a live meeting has a microphone that matters.
  useMicrophoneReadiness(live && participant && !left ? meeting.id : null);

  const [transferOpen, setTransferOpen] = useState(false);
  // The Host chose Transfer hosting and leave (FEAT-09).
  const [transferAndLeave, setTransferAndLeave] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const [recordingBusy, setRecordingBusy] = useState(false);
  async function toggleRecording() {
    setMessage(null);
    setRecordingBusy(true);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.setGroupRecording(meeting.id, !meeting.recordingStartedAt),
    );
    setRecordingBusy(false);
    if (result.ok) room.updateMeeting(result.value);
    else {
      setMessage({ tone: 'warning', text: result.error.message });
      void room.refresh({ quiet: true });
    }
  }

  const [app, setApp] = useState<ConferenceApp | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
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

  // Hosting can arrive or go while the room is open: a transfer, a takeover,
  // or the automatic change after the Host was gone for a minute (FR-049).
  // Only a change seen in an open room is told, not the role it opened with.
  const hosting = ready && live ? manage : null;
  const wasHosting = useRef<boolean | null>(null);
  const gaveHostingAway = useRef(false);
  useEffect(() => {
    if (hosting === null) return;
    const before = wasHosting.current;
    wasHosting.current = hosting;
    const own = gaveHostingAway.current;
    gaveHostingAway.current = false;
    if (before === null || before === hosting || own) return;
    setMessage(
      hosting
        ? {
            tone: 'success',
            text: 'You are now the Meeting Host. You control recording and can end the meeting.',
          }
        : {
            tone: 'warning',
            text: 'You are no longer the Meeting Host. Hosting moved to someone else in the meeting while your TraceMate was disconnected.',
          },
    );
  }, [hosting]);

  // The control that completed a step unmounts with it, so focus moves to
  // where the page continues: the title after a start or end, the consent
  // step after joining.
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

  /** Joins again after a leave or a disconnect, with the same app. */
  async function rejoin() {
    setJoinError(null);
    const result = await room.attend(participant?.conferenceApp ?? 'other');
    if (result && !result.ok)
      setJoinError(
        result.error.code === 'meeting_not_live'
          ? 'This meeting is no longer live, so you cannot join it.'
          : result.error.message,
      );
  }

  function openLeave() {
    setLeaveError(null);
    setMessage(null);
    setLeaveOpen(true);
  }

  /** After a leave the room has nothing left to do: back to the list. */
  function leftMeeting() {
    setLeaveOpen(false);
    if (onBack) onBack();
    else {
      setMessage({ tone: 'success', text: 'You left the meeting.' });
      moveFocus(titleId);
    }
  }

  /** Leaves from the dialog (FEAT-09). */
  async function leave() {
    setLeaveError(null);
    const result = await room.leave();
    if (!result) return;
    if (result.ok) {
      leftMeeting();
      return;
    }
    const { error } = result;
    if (error.code === 'host_must_transfer') {
      // Hosting came to this account meanwhile, so the choice changes.
      setLeaveError(
        'You are the Meeting Host now. Transfer hosting or end the meeting before you leave.',
      );
    } else if (error.code === 'meeting_not_live' || meetingUnavailable(error)) {
      setLeaveOpen(false);
      setMessage({
        tone: 'warning',
        text:
          error.code === 'meeting_not_live'
            ? 'This meeting has already ended.'
            : error.message,
      });
      moveFocus(titleId);
    } else setLeaveError(error.message);
  }

  /** The second half of Transfer hosting and leave. */
  async function leaveAfterTransfer() {
    const result = await room.leave();
    if (!result) return;
    if (result.ok) {
      leftMeeting();
      return;
    }
    // The transfer stands even when the leave failed.
    setMessage({
      tone: 'warning',
      text: `Hosting transferred, but you are still in the meeting. ${result.error.message} Select Leave meeting to try again.`,
    });
    moveFocus(titleId);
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
            ? 'Only the current Meeting Host can start or end this meeting.'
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
        manage && (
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

  function refresh(): void {
    setMessage(null);
    void room.refresh();
  }

  return (
    <>
      <PageHeader
        id={titleId}
        title={meeting.title}
        description={
          // A meeting that is gone has no current state to show.
          load.status !== 'unavailable' && (
            <span className="meeting-header-meta">
              <MeetingState meeting={meeting} />
              <span className="meeting-header-roles">
                {role && `Project role: ${roleLabels[role]} · `}Meeting role:{' '}
                {manage ? 'Host' : 'Participant'}
              </span>
            </span>
          )
        }
        actions={
          <>
            <Button
              variant="ghost"
              icon="refresh"
              loading={room.refreshing}
              disabled={load.status === 'loading'}
              onClick={refresh}
            >
              Refresh
            </Button>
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
            {ready && live && present && (
              <Button onClick={openLeave}>Leave meeting</Button>
            )}
            {lifecycleAction}
          </>
        }
      />
      <PageStrip
        actions={[
          {
            icon: 'refresh',
            label: 'Refresh',
            loading: room.refreshing,
            disabled: load.status === 'loading',
            onSelect: refresh,
          },
        ]}
      />

      <div className="meeting-layout" data-panel={showPanel || undefined}>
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

          {load.status === 'loading' && (
            <LoadingState title="Loading meeting…" />
          )}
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

          {hostGone && host && (
            <section
              className="meeting-note meeting-takeover"
              aria-labelledby="meeting-host-gone"
            >
              <h2 id="meeting-host-gone">The Host is disconnected</h2>
              <p>
                <bdi dir="auto">{host.displayName}</bdi>’s TraceMate is closed,
                signed out, or has not reached the server for over 45 seconds.
                Recording continues on each member’s computer. If nobody takes
                over, TraceMate soon moves hosting to someone in the meeting.
              </p>
              {participant ? (
                <div className="project-row-actions">
                  <Button
                    variant="primary"
                    onClick={() => {
                      setMessage(null);
                      setTakeOverOpen(true);
                    }}
                  >
                    Take over hosting
                  </Button>
                </div>
              ) : (
                <p>Join the meeting below, then you can take over hosting.</p>
              )}
            </section>
          )}

          {ready && (live || (manage && meeting.status === 'ended')) && (
            <section
              className="meeting-note"
              aria-labelledby="meeting-group-recording"
            >
              <h2 id="meeting-group-recording">Recording</h2>
              <p role="status">
                {meeting.recordingStartedAt
                  ? 'Recording is on. Each member who joined and agreed to recording records automatically.'
                  : 'Recording is off.'}
              </p>
              {manage && (
                <div className="project-row-actions">
                  {live && (
                    <Button
                      loading={recordingBusy}
                      onClick={() => void toggleRecording()}
                    >
                      {meeting.recordingStartedAt
                        ? 'Stop recording'
                        : 'Start recording'}
                    </Button>
                  )}
                  <Button onClick={() => setTransferOpen(true)}>
                    Transfer hosting
                  </Button>
                </div>
              )}
            </section>
          )}

          {ready && meeting.status === 'scheduled' && (
            <section
              className="meeting-note"
              aria-labelledby="meeting-not-started"
            >
              <h2 id="meeting-not-started">Not started yet</h2>
              <p>
                {manage
                  ? 'Start the meeting when the team is ready. Members can then join. When you select Start recording, everyone who joined and agreed to recording records automatically.'
                  : 'You can join after the Host starts this meeting.'}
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
                onRejoin={() => void rejoin()}
              />
              <ConsentStep
                meeting={meeting}
                participant={participant}
                controller={controller}
                consent={consent}
                onChanged={() => void room.refresh({ quiet: true })}
                onOpenSettings={onPrivacy}
              />
              <RecordingStep
                meeting={meeting}
                participant={participant}
                // A withdrawal hides the recorder before the server confirms,
                // and while it waits on this computer for the server.
                blocked={
                  consent.writing === 'withdrawn' ||
                  (consent.load.status === 'ready' && !consent.consented)
                }
                authorizationNotice={room.authorizationNotice}
                recorder={
                  participant &&
                  live &&
                  !left &&
                  meeting.recordingStartedAt && (
                    <ParticipantRecorder
                      key={meeting.recordingStartedAt}
                      participant={participant}
                    />
                  )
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
        {showPanel && (
          <MeetingPanel
            key={meeting.id}
            controller={controller}
            meetingId={meeting.id}
            recordingStartedAt={meeting.recordingStartedAt}
            onAccessLost={onAccessLost}
            onHost={setHost}
          />
        )}
      </div>

      {hostGone && host && participant && ownUserId && takeOverOpen && (
        <TakeOverHostDialog
          controller={controller}
          meeting={meeting}
          userId={ownUserId}
          hostName={host.displayName}
          onDismiss={() => setTakeOverOpen(false)}
          onTakenOver={(updated) => {
            room.updateMeeting(updated);
            setTakeOverOpen(false);
            setMessage({
              tone: 'success',
              text: 'You are now the Meeting Host. You control recording and can end the meeting.',
            });
            moveFocus(titleId);
          }}
          onRefused={(error) => {
            setTakeOverOpen(false);
            setMessage({
              tone: 'warning',
              text:
                error.code === 'host_active'
                  ? `${host.displayName} is connected again, so they are still the Host. Ask them to transfer hosting.`
                  : error.code === 'host_target_ineligible'
                    ? 'Join the meeting before you take over hosting.'
                    : error.message,
            });
            void room.refresh({ quiet: true });
            moveFocus(titleId);
          }}
        />
      )}

      {manage && ready && transferOpen && (
        <TransferHostDialog
          controller={controller}
          meeting={meeting}
          andLeave={transferAndLeave}
          onDismiss={() => {
            setTransferOpen(false);
            setTransferAndLeave(false);
          }}
          onTransferred={(updated) => {
            gaveHostingAway.current = true;
            room.updateMeeting(updated);
            setTransferOpen(false);
            if (transferAndLeave) {
              setTransferAndLeave(false);
              void leaveAfterTransfer();
              return;
            }
            setMessage({ tone: 'success', text: 'Hosting transferred.' });
            moveFocus(titleId);
          }}
        />
      )}
      {leaveOpen && ready && live && present && (
        <LeaveMeetingDialog
          open
          host={manage}
          pending={room.writing === 'leave'}
          error={leaveError}
          onLeave={() => void leave()}
          onTransfer={() => {
            setLeaveOpen(false);
            setTransferAndLeave(true);
            setTransferOpen(true);
          }}
          onEnd={() => {
            setLeaveOpen(false);
            openConfirm('ended');
          }}
          onDismiss={() => {
            if (room.writing === 'leave') return;
            setLeaveOpen(false);
            setLeaveError(null);
          }}
        />
      )}
      <LifecycleDialog
        target={manage ? confirming : null}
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

/** A meeting started within a minute of its planned time was never scheduled. */
const startedAsPlanned = (meeting: Meeting) =>
  meeting.startedAt !== null &&
  Math.abs(Date.parse(meeting.startedAt) - Date.parse(meeting.startsAt)) <
    60_000;

function MeetingFacts({ meeting }: { meeting: Meeting }) {
  const facts: [string, string | null][] = [
    // New meeting starts at once (FR-005), so its planned time adds nothing.
    ['Scheduled', startedAsPlanned(meeting) ? null : meeting.startsAt],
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
