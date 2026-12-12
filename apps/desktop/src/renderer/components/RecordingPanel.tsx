import type { MeetingParticipant } from '@tracemate/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useBrowserExtension } from '../hooks/useBrowserExtension';
import { useMicrophonePicker } from '../hooks/useMicrophonePicker';
import { useRecorder } from '../hooks/useRecorder';
import { useRecordingPolicy } from '../hooks/useRecordingPolicy';
import { useReportRecorderPhase } from '../shell/recording-activity';
import { BrowserExtensionPanel } from './BrowserExtensionPanel';
import { UnknownMuteNotice } from './UnknownMuteNotice';
import { UploadStatusPanel } from './UploadStatusPanel';
import { MicrophonePanel } from './MicrophonePanel';
import { MuteChecks } from './MuteChecks';
import { RecordedTime } from './RecordedTime';
import { RecorderControls } from './RecorderControls';

function MicrophonePreview({
  participantId,
  locked,
  onDeviceChange,
}: {
  participantId: string;
  locked: boolean;
  onDeviceChange(deviceId: string | null): void;
}) {
  const picker = useMicrophonePicker(participantId);
  const deviceId =
    picker.state.status === 'live' ? picker.state.selectedId : null;
  useEffect(() => {
    onDeviceChange(deviceId);
    return () => onDeviceChange(null);
  }, [deviceId, onDeviceChange]);
  return <MicrophonePanel picker={picker} locked={locked} />;
}

export function RecordingPanel({
  participant,
}: {
  participant: MeetingParticipant;
}) {
  const scope = useMemo(
    () => ({ meetingId: participant.meetingId, participantId: participant.id }),
    [participant.meetingId, participant.id],
  );
  const recorder = useRecorder();
  const policy = useRecordingPolicy();
  const usesMeet = participant.conferenceApp === 'google_meet';
  const extension = useBrowserExtension(usesMeet);
  const { phase, snapshot, error } = recorder.state;
  useReportRecorderPhase(phase);
  const [preview, setPreview] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [authorizationError, setAuthorizationError] = useState<string | null>(
    null,
  );
  const generation = useRef(0);
  const hasStarted = useRef(false);
  const ownSession = snapshot.session?.participantId === participant.id;

  useEffect(() => {
    const bridge = window.traceMate;
    const unsubscribe = bridge?.onMicrophoneAuthorizationLost(() => {
      generation.current += 1;
      setPreview(false);
      setEnabling(false);
    });
    return () => {
      generation.current += 1;
      unsubscribe?.();
      void bridge?.disableMicrophone(scope).catch(() => undefined);
    };
  }, [scope]);

  useEffect(() => {
    if (!hasStarted.current) return;
    const stopped =
      phase === 'idle' && (snapshot.stopReason !== null || error !== null);
    const interrupted =
      snapshot.status === 'stopping' && snapshot.stopReason !== 'user';
    if (!stopped && !interrupted) return;
    hasStarted.current = false;
    setPreview(false);
    void window.traceMate?.disableMicrophone(scope).catch(() => undefined);
  }, [phase, snapshot.status, snapshot.stopReason, error, scope]);

  async function enable() {
    const request = ++generation.current;
    setEnabling(true);
    setAuthorizationError(null);
    const result = await window.traceMate
      ?.enableMicrophone(scope)
      .catch(() => null);
    if (request !== generation.current) return;
    setEnabling(false);
    if (result?.ok) setPreview(true);
    else
      setAuthorizationError(
        result?.error.message ??
          'TraceMate could not verify recording authorization.',
      );
  }

  return (
    <section className="panel" aria-label="Local recording">
      <div className="panel-heading">
        <h2>Local recording</h2>
        <RecordedTime elapsedMs={ownSession ? snapshot.recordedMs : 0} />
        <RecordedTime
          elapsedMs={ownSession ? snapshot.elapsedMs : 0}
          label="Elapsed"
        />
      </div>
      {authorizationError && (
        <p className="form-error" role="alert">
          {authorizationError}
        </p>
      )}
      {preview &&
      phase !== 'paused' &&
      phase !== 'stopping' &&
      snapshot.status !== 'paused' ? (
        <>
          <MicrophonePreview
            key={snapshot.captureGeneration ?? 1}
            participantId={participant.id}
            locked={phase !== 'idle'}
            onDeviceChange={setSelected}
          />
          {phase === 'idle' && (
            <button
              type="button"
              onClick={() => {
                setPreview(false);
                void window.traceMate
                  ?.disableMicrophone(scope)
                  .catch(() => undefined);
              }}
            >
              Disable microphone
            </button>
          )}
        </>
      ) : !preview && phase === 'idle' ? (
        <button
          type="button"
          disabled={enabling || phase !== 'idle'}
          onClick={() => void enable()}
        >
          {enabling ? 'Checking consent…' : 'Enable microphone'}
        </button>
      ) : null}
      <RecorderControls
        view={recorder.state}
        participantId={participant.id}
        canStart={preview && selected !== null && phase === 'idle'}
        onStart={() => {
          if (preview && selected !== null) {
            hasStarted.current = true;
            recorder.start(participant.id, selected);
          }
        }}
        onStop={() => {
          setPreview(false);
          recorder.stop();
        }}
        onPause={recorder.pause}
        onResume={recorder.resume}
      />
      <UploadStatusPanel
        meetingId={participant.meetingId}
        participantId={participant.id}
      />
      {ownSession &&
        (snapshot.status === 'recording' || snapshot.status === 'paused') && (
          <UnknownMuteNotice
            policy={policy}
            sessionId={snapshot.session?.sessionId ?? null}
            onOverride={(action) =>
              window.traceMate?.requestUnknownOverride(
                snapshot.session?.sessionId ?? '',
                action,
              ) ??
              Promise.resolve({
                ok: false as const,
                error: {
                  kind: 'configuration' as const,
                  message: 'TraceMate could not change this setting.',
                },
              })
            }
            onStayPaused={recorder.pause}
          />
        )}
      {ownSession &&
        (snapshot.status === 'recording' || snapshot.status === 'paused') && (
          <MuteChecks policy={policy} />
        )}
      {usesMeet && (
        <BrowserExtensionPanel
          status={extension}
          onCopy={() =>
            window.traceMate?.copyExtensionPairingCode() ??
            Promise.resolve({
              ok: false as const,
              error: {
                kind: 'configuration' as const,
                message: 'TraceMate could not copy the pairing code.',
              },
            })
          }
        />
      )}
    </section>
  );
}

export function ParticipantRecorder({
  participant,
}: {
  participant: MeetingParticipant;
}) {
  return participant.consentState === 'granted' ? (
    <RecordingPanel participant={participant} />
  ) : null;
}
