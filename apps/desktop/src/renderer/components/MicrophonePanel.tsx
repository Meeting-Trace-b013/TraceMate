import type { CSSProperties } from 'react';
import type { LevelReading } from '../audio/level-meter';
import type { PickerState } from '../audio/microphone-picker';
import { useMicrophonePicker } from '../hooks/useMicrophonePicker';
import { RecordedTime } from './RecordedTime';

const statusLabels: Record<PickerState['status'], string> = {
  checking: 'Checking microphone access',
  'needs-access': 'Microphone access needed',
  blocked: 'Microphone blocked',
  opening: 'Opening microphone',
  live: 'Microphone ready',
  'no-device': 'No microphone',
  error: 'Microphone unavailable',
};

function LevelMeter({ reading }: { reading: LevelReading }) {
  const percent = Math.round(reading.level * 100);
  const style = {
    '--level': reading.level.toFixed(3),
    '--peak': reading.peak.toFixed(3),
  } as CSSProperties;

  return (
    <div className="level">
      <div
        className="level-meter"
        role="meter"
        aria-label="Input level"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`${Math.round(reading.rmsDb)} dB`}
        style={style}
      >
        <span className="level-fill" />
        <span className="level-peak" />
      </div>
      <p className="detail level-hint" aria-live="polite">
        {reading.digitalSilence
          ? 'No signal. The input is digitally silent.'
          : 'Speak to check that the bar moves.'}
      </p>
    </div>
  );
}

/**
 * Self-contained microphone picker with a live input level. Recorded time is
 * supplied by the recorder, which owns the timer.
 */
export function MicrophonePanel({ recordedMs = 0 }: { recordedMs?: number }) {
  const { state, select, requestAccess, checkAgain, openSettings } =
    useMicrophonePicker();
  const { status, devices, selectedId, error, notice, access } = state;
  const showPicker = devices.length > 0 && status !== 'blocked';
  const showMeter = status === 'live' || status === 'opening';

  return (
    <section className="panel microphone" aria-labelledby="microphone-title">
      <div className="panel-heading">
        <h2 id="microphone-title">Microphone</h2>
        <RecordedTime elapsedMs={recordedMs} />
      </div>

      <div className="microphone-state" role="status" aria-atomic="true">
        <p className="status" data-status={status}>
          <span className="status-dot" aria-hidden="true" />
          {statusLabels[status]}
        </p>
        {error && <p className="detail">{error.message}</p>}
        {!error && notice && <p className="detail">{notice}</p>}
        {status === 'needs-access' && (
          <p className="detail">
            TraceMate needs your permission before it can hear your microphone.
          </p>
        )}
      </div>

      {showPicker && (
        <div className="field">
          <label htmlFor="microphone-select">Input device</label>
          <select
            id="microphone-select"
            value={selectedId ?? ''}
            onChange={(event) => select(event.target.value)}
            disabled={status === 'checking'}
          >
            {selectedId === null && (
              <option value="">Choose a microphone</option>
            )}
            {devices.map((device) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label}
              </option>
            ))}
          </select>
        </div>
      )}

      {showMeter && <LevelMeter reading={state.reading} />}

      <div className="actions">
        {status === 'needs-access' && (
          <button type="button" onClick={requestAccess}>
            Allow Microphone
          </button>
        )}
        {status === 'blocked' && access.canOpenSettings && (
          <button type="button" onClick={openSettings}>
            Open Settings
          </button>
        )}
        {(status === 'blocked' ||
          status === 'error' ||
          status === 'no-device') && (
          <button type="button" className="secondary" onClick={checkAgain}>
            Check Again
          </button>
        )}
      </div>
    </section>
  );
}
