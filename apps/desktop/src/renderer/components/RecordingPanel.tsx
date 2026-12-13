import type { MeetingParticipant } from '@tracemate/contracts';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { PickerStatus } from '../audio/microphone-picker';
import { useBrowserExtension } from '../hooks/useBrowserExtension';
import { useMicrophonePicker } from '../hooks/useMicrophonePicker';
import { useRecorder } from '../hooks/useRecorder';
import { useRecordingPolicy } from '../hooks/useRecordingPolicy';
import { useReportRecorderPhase } from '../shell/recording-activity';
import { Button } from '../ui';
import { BrowserExtensionPanel } from './BrowserExtensionPanel';
import { MicrophonePanel } from './MicrophonePanel';
import { microphoneSetup, muteModeCopy } from './recorder-copy';
import { RecorderClocks } from './RecorderClocks';
import { RecorderControls } from './RecorderControls';
import { SmartMutePanel } from './SmartMutePanel';
import { UnknownMuteNotice } from './UnknownMuteNotice';
import { UploadStatusPanel } from './UploadStatusPanel';
import './recorder.css';

function MicrophonePreview({
  participantId,
  locked,
  onDeviceChange,
  onStatusChange,
  onDisable,
}: {
  participantId: string;
  locked: boolean;
  onDeviceChange(deviceId: string | null): void;
  onStatusChange(status: PickerStatus | null): void;
  /** Close the preview before recording starts. */
  onDisable: (() => void) | null;
}) {
  const picker = useMicrophonePicker(participantId);
  const { status } = picker.state;
  const deviceId = status === 'live' ? picker.state.selectedId : null;
  useEffect(() => {
    onDeviceChange(deviceId);
    return () => onDeviceChange(null);
  }, [deviceId, onDeviceChange]);
  useEffect(() => {
    onStatusChange(status);
    return () => onStatusChange(null);
  }, [status, onStatusChange]);
  return (
    <MicrophonePanel picker={picker} locked={locked}>
      {onDisable && (
        <div className="recorder-section-actions">
          <Button variant="ghost" onClick={onDisable}>
            Disable microphone
          </Button>
        </div>
      )}
    </MicrophonePanel>
  );
}

/**
 * Publishes the sticky console's height as `--recorder-sticky-size` on the
 * panel, so controls that receive focus below it scroll clear of it.
 */
function useStickySize(
  panel: RefObject<HTMLElement | null>,
  sticky: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const host = panel.current;
    const target = sticky.current;
    if (!host || !target || typeof ResizeObserver === 'undefined')
      return undefined;
    const observer = new ResizeObserver(() => {
      host.style.setProperty(
        '--recorder-sticky-size',
        `${Math.ceil(target.getBoundingClientRect().height)}px`,
      );
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [panel, sticky]);
}

/** Shown while main has released the microphone during a pause. */
function MicrophoneReleased({ stopping }: { stopping: boolean }) {
  return (
    <section
      className="recorder-section microphone"
      aria-labelledby="microphone-released-title"
    >
      <div className="recorder-section-head">
        <h3 id="microphone-released-title">Microphone</h3>
      </div>
      <p className="microphone-status" data-status="released">
        <span className="microphone-status-dot" aria-hidden="true" />
        {stopping ? 'Microphone closing' : 'Microphone off while paused'}
      </p>
      <p className="recorder-note">
        {stopping
          ? 'TraceMate is saving the last chunk and closing the microphone.'
          : 'TraceMate closed the microphone. It opens it again when recording resumes.'}
      </p>
    </section>
  );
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
  const [pickerStatus, setPickerStatus] = useState<PickerStatus | null>(null);
  const [authorizationError, setAuthorizationError] = useState<string | null>(
    null,
  );
  const generation = useRef(0);
  const hasStarted = useRef(false);
  const panelRef = useRef<HTMLElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  useStickySize(panelRef, stickyRef);
  const ownSession = snapshot.session?.participantId === participant.id;
  const sessionActive =
    ownSession &&
    (snapshot.status === 'recording' || snapshot.status === 'paused');

  useEffect(() => {
    const bridge = window.traceMate;
    // While the recorder is on screen it reports the loss itself, so the
    // meeting step does not repeat it.
    const unsubscribe = bridge?.onMicrophoneAuthorizationLost((message) => {
      generation.current += 1;
      setPreview(false);
      setEnabling(false);
      setAuthorizationError(message);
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

  function disable() {
    setPreview(false);
    void window.traceMate?.disableMicrophone(scope).catch(() => undefined);
  }

  const microphone = microphoneSetup({
    preview,
    enabling,
    authorizationError,
    picker: pickerStatus,
    selected: selected !== null,
  });
  const showPreview =
    preview &&
    phase !== 'paused' &&
    phase !== 'stopping' &&
    snapshot.status !== 'paused';
  const released =
    !showPreview &&
    ownSession &&
    (phase === 'paused' ||
      phase === 'stopping' ||
      snapshot.status === 'paused');

  return (
    <section
      ref={panelRef}
      className="recorder-panel"
      aria-label="Local recording"
      data-recorder-phase={phase}
      data-capture={phase === 'idle' ? undefined : 'open'}
    >
      <div className="recorder-panel-head">
        <h2>Local recording</h2>
        {policy && (
          <p className="recorder-panel-mode">
            Smart Mute: {muteModeCopy[policy.mode].label}
          </p>
        )}
      </div>

      <div ref={stickyRef} className="recorder-sticky">
        <RecorderControls
          view={recorder.state}
          participantId={participant.id}
          canStart={preview && selected !== null && phase === 'idle'}
          microphone={microphone}
          onEnable={() => void enable()}
          policy={policy}
          clocks={
            <RecorderClocks snapshot={snapshot} ownSession={ownSession} />
          }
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
      </div>

      {showPreview && (
        <MicrophonePreview
          key={snapshot.captureGeneration ?? 1}
          participantId={participant.id}
          locked={phase !== 'idle'}
          onDeviceChange={setSelected}
          onStatusChange={setPickerStatus}
          onDisable={phase === 'idle' ? disable : null}
        />
      )}
      {released && <MicrophoneReleased stopping={phase === 'stopping'} />}

      <SmartMutePanel
        policy={policy}
        sessionActive={sessionActive}
        notice={
          sessionActive && (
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
          )
        }
      />

      <UploadStatusPanel
        meetingId={participant.meetingId}
        participantId={participant.id}
      />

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
