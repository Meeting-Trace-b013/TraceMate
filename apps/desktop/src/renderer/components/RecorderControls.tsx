import type { RecorderViewState } from '../audio/recorder-controller';

export type RecorderDisplay =
  'ready' | 'starting' | 'recording' | 'stopping' | 'stopped' | 'interrupted';

const labels: Record<RecorderDisplay, string> = {
  ready: 'Not recording',
  starting: 'Starting recording…',
  recording: 'Recording',
  stopping: 'Saving the last chunk…',
  stopped: 'Recording stopped',
  interrupted: 'Recording interrupted',
};

export interface RecorderControlsProps {
  view: RecorderViewState;
  /** The participant this screen records, to ignore other meetings' state. */
  participantId: string;
  /** A microphone is open and selected in the picker. */
  canStart: boolean;
  onStart: () => void;
  onStop: () => void;
}

/** Which state to show, from the renderer phase and main's last session. */
export function recorderDisplay(
  view: RecorderViewState,
  participantId: string,
): RecorderDisplay {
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

/**
 * Start and Stop for the participant's own microphone, with the local saved
 * count. It describes local capture only: uploading is a separate step.
 */
export function RecorderControls({
  view,
  participantId,
  canStart,
  onStart,
  onStop,
}: RecorderControlsProps) {
  const display = recorderDisplay(view, participantId);
  const { snapshot } = view;
  const active = display === 'recording' || display === 'stopping';
  const busy = display === 'starting' || display === 'stopping';
  const showSaved =
    active || display === 'stopped' || display === 'interrupted';
  const chunkSeconds = Math.round(
    (snapshot.session?.chunkDurationMs ?? 10_000) / 1000,
  );

  return (
    <div className="recorder" data-recorder={display}>
      <div className="recorder-state" role="status" aria-atomic="true">
        <p className="status" data-status={`recorder-${display}`}>
          <span className="status-dot" aria-hidden="true" />
          {labels[display]}
        </p>
      </div>
      {display === 'ready' && (
        <p className="detail">
          Nothing is recorded until you start. TraceMate records only this
          microphone and saves it on this computer.
        </p>
      )}
      {showSaved && (
        <p className="detail">
          {display === 'recording' && snapshot.chunksSaved === 0
            ? `TraceMate saves your audio on this computer every ${chunkSeconds} seconds.`
            : savedText(snapshot.chunksSaved)}
        </p>
      )}
      {display === 'interrupted' && snapshot.error && (
        <p className="form-error" role="alert">
          {snapshot.error.message}
        </p>
      )}
      {view.error && (
        <p className="form-error" role="alert">
          {view.error}
        </p>
      )}
      <div className="actions">
        {/* One button keeps keyboard focus from Start to Stop. During a
            transition it is marked unavailable rather than disabled, because
            disabling a focused button moves focus to the page. */}
        <button
          type="button"
          className={active ? undefined : 'primary'}
          data-action={active ? 'stop-recording' : 'start-recording'}
          disabled={!active && !busy && !canStart}
          aria-disabled={busy || undefined}
          aria-busy={busy || undefined}
          onClick={busy ? undefined : active ? onStop : onStart}
        >
          {active ? 'Stop recording' : 'Start recording'}
        </button>
      </div>
    </div>
  );
}
