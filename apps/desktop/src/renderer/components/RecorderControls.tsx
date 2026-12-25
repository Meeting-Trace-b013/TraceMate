import type { ReactNode } from 'react';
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
  /**
   * The microphone as the meeting room starts it by itself (FR-040).
   * Omitted, it counts as not open.
   */
  microphone?: MicrophoneSetup;
  /** The participant's Privacy stop holds for this meeting. */
  held?: boolean;
  /** Privacy stop: ends recording and holds it off until Record again. */
  onStop: () => void;
  /** Lifts the participant's own Privacy stop. */
  onRecordAgain: () => void;
  /** Starts again after an interruption or a failed consent check. */
  onRetry: () => void;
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
    view.phase === 'recording' &&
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

type MainAction = 'stop' | 'record-again' | 'retry';

const mainLabels: Record<MainAction, string> = {
  stop: 'Privacy stop',
  'record-again': 'Record again',
  retry: 'Try again',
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
  microphone: setup,
  held = false,
  onStop,
  onRecordAgain,
  onRetry,
  policy = null,
  clocks,
}: RecorderControlsProps) {
  const microphone: MicrophoneSetup = setup ?? {
    stage: 'off',
    enabled: false,
  };
  const last = recorderDisplay(view, participantId);
  // Starting again after a stop or an interruption shows the new start, not
  // the last session's end.
  const display: RecorderDisplay =
    (last === 'stopped' || last === 'interrupted') &&
    (microphone.stage === 'enabling' ||
      microphone.stage === 'opening' ||
      microphone.stage === 'ready')
      ? 'ready'
      : last;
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
  const captureStarting = display === 'starting' && active;
  const headline = recorderHeadline(state, {
    snapshot,
    microphone,
    policy,
    held,
    resuming: captureStarting && (snapshot.captureGeneration ?? 0) > 1,
  });
  const showSaved =
    active || display === 'stopped' || display === 'interrupted';
  const chunkSeconds = Math.round(
    (snapshot.session?.chunkDurationMs ?? 10_000) / 1000,
  );

  // The meeting room starts recording by itself, so the main button is
  // Privacy stop from the start, even while the microphone opens. After a
  // Privacy stop it is Record again; after an interruption or a failed
  // consent check, Try again. It is the same element throughout, and a
  // transition marks it unavailable instead of disabling it, because
  // disabling a focused button moves focus to the page.
  const failed =
    display === 'interrupted' ||
    display === 'stopped' ||
    (microphone.stage === 'unavailable' && !microphone.enabled);
  const action: MainAction = active
    ? 'stop'
    : held
      ? 'record-again'
      : failed
        ? 'retry'
        : 'stop';
  const busy = display === 'stopping';
  const onMain =
    action === 'stop'
      ? onStop
      : action === 'record-again'
        ? onRecordAgain
        : onRetry;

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
              : action === 'retry'
                ? 'refresh'
                : 'record'
          }
          className="recorder-main-action"
          data-action={action === 'stop' ? 'privacy-stop' : action}
          loading={busy}
          onClick={onMain}
        >
          {mainLabels[action]}
        </Button>
        {ownSession && snapshot.session && snapshot.chunksSaved > 0 && (
          <RecordingFolderButton sessionId={snapshot.session.sessionId} />
        )}
      </div>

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
