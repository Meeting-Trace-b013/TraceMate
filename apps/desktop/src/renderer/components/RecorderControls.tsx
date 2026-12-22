import { useId, type ReactNode } from 'react';
import type { RecordingPolicySnapshot } from '../../recording-policy';
import type { RecorderViewState } from '../audio/recorder-controller';
import { Button } from '../ui';
import {
  interruptionNextStep,
  panelState,
  recorderHeadline,
  type MicrophoneSetup,
  type RecorderDisplay,
} from './recorder-copy';
import { RecordingFolderButton } from './RecordingFolderButton';

export type { RecorderDisplay } from './recorder-copy';

export interface RecorderControlsProps {
  view: RecorderViewState;
  /** The participant this screen records, to ignore other meetings' state. */
  participantId: string;
  /** A microphone is open and selected in the picker. */
  canStart: boolean;
  groupManaged?: boolean;
  onStart: () => void;
  onStop: () => void;
  onPause: () => void;
  onResume: () => void;
  /**
   * The microphone before Start. When the participant has not enabled it,
   * the main button enables it, so one button carries keyboard focus from
   * Enable to Start to Stop. Omitted, Start depends on `canStart` alone.
   */
  microphone?: MicrophoneSetup;
  onEnable?: () => void;
  /** Main's Smart Mute decision, to name the check behind a pause. */
  policy?: RecordingPolicySnapshot | null;
  /** The elapsed and captured clocks, shown beside the state. */
  clocks?: ReactNode;
}

/** Which state to show, from the renderer phase and main's last session. */
export function recorderDisplay(
  view: RecorderViewState,
  participantId: string,
): RecorderDisplay {
  if (
    view.phase === 'paused' &&
    view.snapshot.reconnecting &&
    view.snapshot.session?.participantId === participantId.toLowerCase()
  )
    return 'reconnecting';
  if (view.phase !== 'idle') return view.phase;
  const { snapshot } = view;
  const ownSession =
    snapshot.session?.participantId === participantId.toLowerCase();
  if (!ownSession || snapshot.stopReason === null) return 'ready';
  return snapshot.error ? 'interrupted' : 'stopped';
}

function savedText(count: number): string {
  return count === 1
    ? '1 chunk saved on this computer.'
    : `${count} chunks saved on this computer.`;
}

type MainAction = 'enable' | 'start' | 'stop';

const mainLabels: Record<MainAction, string> = {
  enable: 'Enable microphone',
  start: 'Start recording',
  stop: 'Stop recording',
};

/**
 * The participant's recording console: the state and its reason, the
 * controls, then the clocks and the saved count. The controls come straight
 * after the state so Stop stays in reach in a compact window. It describes
 * local capture only; uploading is a separate step. One status region
 * announces each change of state; the clocks and counts stay out of it.
 */
export function RecorderControls({
  view,
  participantId,
  canStart,
  groupManaged = false,
  onStart,
  onStop,
  onPause,
  onResume,
  microphone: setup,
  onEnable,
  policy = null,
  clocks,
}: RecorderControlsProps) {
  const hintId = useId();
  const display = recorderDisplay(view, participantId);
  const microphone: MicrophoneSetup = setup ?? {
    stage: 'ready',
    enabled: true,
  };
  const state = panelState(display, microphone);
  const { snapshot } = view;
  const ownSession =
    snapshot.session?.participantId === participantId.toLowerCase();
  const active =
    display === 'recording' ||
    display === 'paused' ||
    display === 'reconnecting' ||
    display === 'stopping' ||
    (display === 'starting' && ownSession && snapshot.status === 'recording');
  const busy = (display === 'starting' && !active) || display === 'stopping';
  const manualPause = snapshot.pauseReason === 'manual';
  const resumeUnavailable = display === 'reconnecting' && manualPause;
  const captureStarting = display === 'starting' && active;
  const headline = recorderHeadline(state, {
    snapshot,
    microphone,
    policy,
    resuming: captureStarting && (snapshot.captureGeneration ?? 0) > 1,
  });
  const showSaved =
    active || display === 'stopped' || display === 'interrupted';
  const chunkSeconds = Math.round(
    (snapshot.session?.chunkDurationMs ?? 10_000) / 1000,
  );

  // Before Start the main button enables the microphone, then starts; once
  // capture is active it stops. It is the same element throughout, and a
  // transition marks it unavailable instead of disabling it, because
  // disabling a focused button moves focus to the page.
  const action: MainAction = active
    ? 'stop'
    : !busy && onEnable && !microphone.enabled
      ? 'enable'
      : 'start';
  const enabling = action === 'enable' && microphone.stage === 'enabling';
  const unavailable = busy || enabling || (action === 'start' && !canStart);
  const onMain =
    action === 'stop' ? onStop : action === 'start' ? onStart : onEnable;

  const second =
    display === 'recording' ||
    display === 'paused' ||
    display === 'reconnecting' ||
    captureStarting
      ? manualPause
        ? 'resume'
        : display === 'paused' || display === 'reconnecting'
          ? 'keep-paused'
          : 'pause'
      : null;

  const interruption =
    display === 'interrupted' && snapshot.error ? snapshot.error : null;
  const viewError =
    view.error && view.error !== interruption?.message ? view.error : null;

  return (
    <div
      className="recorder-console"
      data-recorder={state}
      data-tone={headline.tone}
    >
      <div className="recorder-state" role="status" aria-atomic="true">
        <p className="recorder-state-title" data-status={`recorder-${state}`}>
          <span className="recorder-state-dot" aria-hidden="true" />
          {headline.title}
        </p>
        {headline.detail && (
          <p className="recorder-state-detail">{headline.detail}</p>
        )}
      </div>

      {interruption && (
        <div className="recorder-problem" role="alert">
          <p>{interruption.message}</p>
          <p>
            <strong>Next step:</strong>{' '}
            {interruptionNextStep[interruption.kind]}
          </p>
        </div>
      )}
      {viewError && (
        <p className="recorder-problem" role="alert">
          {viewError}
        </p>
      )}

      <div className="recorder-actions">
        <Button
          variant={action === 'stop' ? 'secondary' : 'primary'}
          icon={
            action === 'stop'
              ? 'stop'
              : action === 'enable'
                ? 'microphone'
                : 'record'
          }
          className="recorder-main-action"
          data-action={`${action === 'enable' ? 'enable-microphone' : `${action}-recording`}`}
          loading={busy || enabling}
          aria-disabled={unavailable || undefined}
          onClick={onMain}
        >
          {enabling
            ? 'Checking consent…'
            : groupManaged && action === 'stop'
              ? 'Privacy stop'
              : groupManaged && action === 'start'
                ? 'Preparing microphone…'
                : mainLabels[action]}
        </Button>
        {second && !groupManaged && (
          <Button
            variant={second === 'resume' ? 'primary' : 'secondary'}
            icon={second === 'resume' ? 'play' : 'pause'}
            data-action={second}
            aria-disabled={resumeUnavailable || undefined}
            aria-describedby={second === 'keep-paused' ? hintId : undefined}
            onClick={second === 'resume' ? onResume : onPause}
          >
            {second === 'resume'
              ? 'Resume'
              : second === 'keep-paused'
                ? 'Keep paused'
                : 'Pause'}
          </Button>
        )}
        {ownSession && snapshot.session && snapshot.chunksSaved > 0 && (
          <RecordingFolderButton sessionId={snapshot.session.sessionId} />
        )}
      </div>
      {second === 'keep-paused' && (
        <p id={hintId} className="recorder-hint">
          Keep paused holds the pause until you select Resume, even after
          TraceMate can record again.
        </p>
      )}

      {(clocks || showSaved) && (
        <div className="recorder-readouts">
          {clocks}
          {showSaved && (
            <p className="recorder-saved">
              {snapshot.chunksSaved > 0
                ? savedText(snapshot.chunksSaved)
                : display === 'recording'
                  ? `TraceMate saves your audio on this computer every ${chunkSeconds} seconds.`
                  : 'No audio saved yet.'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
