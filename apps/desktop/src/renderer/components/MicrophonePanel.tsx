import type { CSSProperties, ReactNode } from 'react';
import {
  levelStatus,
  type LevelReading,
  type LevelStatus,
} from '../audio/level-meter';
import type { PickerState } from '../audio/microphone-picker';
import type { useMicrophonePicker } from '../hooks/useMicrophonePicker';
import { Button, Select } from '../ui';

export type MicrophonePickerView = ReturnType<typeof useMicrophonePicker>;

export const microphoneStatusLabels: Record<PickerState['status'], string> = {
  checking: 'Checking microphone access',
  'needs-access': 'Microphone access needed',
  blocked: 'Microphone blocked',
  opening: 'Opening microphone',
  live: 'Microphone ready',
  'no-device': 'No microphone',
  error: 'Microphone unavailable',
};

const levelHints: Record<LevelStatus, string> = {
  signal: 'Speak to check that the bar moves.',
  silent: 'No signal. The input is digitally silent.',
  loud: 'Very loud. Lower the input level to avoid distortion.',
};

/**
 * The input level from the picker's own analyser of this microphone. The
 * fill covers the RMS level and the marker the held peak, both on a −60 to
 * 0 dBFS scale, and the colour bands stay at fixed levels. The hint is the
 * only live part and changes only with the level's status, so it is not
 * spoken on every reading.
 */
export function LevelMeter({ reading }: { reading: LevelReading }) {
  const percent = Math.round(reading.level * 100);
  const status = levelStatus(reading);
  const style = {
    '--level': reading.level.toFixed(3),
    '--peak': reading.peak.toFixed(3),
  } as CSSProperties;

  return (
    <div className="level" data-level={status}>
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
      <p className="level-hint" aria-live="polite">
        {levelHints[status]}
      </p>
    </div>
  );
}

/**
 * Microphone access, the device and its live input level. The caller owns
 * the picker and the recorder: `locked` keeps the device fixed while the
 * recorder switches to a newly chosen one.
 */
export function MicrophonePanel({
  picker,
  locked = false,
  children,
}: {
  picker: MicrophonePickerView;
  locked?: boolean;
  children?: ReactNode;
}) {
  const { state, select, requestAccess, checkAgain, openSettings } = picker;
  const { status, devices, selectedId, error, notice, access } = state;
  const showPicker = devices.length > 0 && status !== 'blocked';
  const showMeter = status === 'live' || status === 'opening';

  return (
    <section
      className="recorder-section microphone"
      aria-labelledby="microphone-title"
    >
      <div className="recorder-section-head">
        <h3 id="microphone-title">Microphone</h3>
      </div>

      <div className="microphone-state" role="status" aria-atomic="true">
        <p className="microphone-status" data-status={status}>
          <span className="microphone-status-dot" aria-hidden="true" />
          {microphoneStatusLabels[status]}
        </p>
        {error && <p className="recorder-note">{error.message}</p>}
        {!error && notice && <p className="recorder-note">{notice}</p>}
        {status === 'needs-access' && (
          <p className="recorder-note">
            TraceMate needs your permission before it can hear your microphone.
          </p>
        )}
      </div>

      {showPicker && (
        <div className="microphone-device">
          <label htmlFor="microphone-select">Input device</label>
          <Select
            id="microphone-select"
            value={selectedId ?? ''}
            onChange={(event) => select(event.target.value)}
            disabled={status === 'checking' || locked}
            aria-describedby={locked ? 'microphone-locked' : undefined}
          >
            {selectedId === null && (
              <option value="">Choose a microphone</option>
            )}
            {devices.map((device) => (
              <option key={device.deviceId} value={device.deviceId}>
                {device.label}
              </option>
            ))}
          </Select>
          {locked && (
            <p id="microphone-locked" className="recorder-note">
              Switching to this microphone…
            </p>
          )}
        </div>
      )}

      {showMeter && <LevelMeter reading={state.reading} />}

      {children}

      {(status === 'needs-access' ||
        status === 'blocked' ||
        status === 'error' ||
        status === 'no-device') && (
        <div className="recorder-section-actions">
          {status === 'needs-access' && (
            <Button variant="primary" onClick={requestAccess}>
              Allow Microphone
            </Button>
          )}
          {status === 'blocked' && access.canOpenSettings && (
            <Button onClick={openSettings}>Open Settings</Button>
          )}
          {(status === 'blocked' ||
            status === 'error' ||
            status === 'no-device') && (
            <Button variant="ghost" icon="refresh" onClick={checkAgain}>
              Check Again
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
