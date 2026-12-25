import type { MeetingParticipant } from '@tracemate/contracts';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { privacyHoldCode, type DesktopResult } from '../../bridge';
import type { PickerStatus } from '../audio/microphone-picker';
import { useBrowserExtension } from '../hooks/useBrowserExtension';
import { useMicrophonePicker } from '../hooks/useMicrophonePicker';
import { useRecorder } from '../hooks/useRecorder';
import { useRecordingPolicy } from '../hooks/useRecordingPolicy';
import { useReportRecorderPhase } from '../shell/recording-activity';
import { WaveLine } from '../ui';
import { BrowserExtensionPanel } from './BrowserExtensionPanel';
import { MicrophonePanel } from './MicrophonePanel';
import { microphoneSetup } from './recorder-copy';
import { RecorderClocks } from './RecorderClocks';
import { RecorderControls } from './RecorderControls';
import { SmartMutePanel } from './SmartMutePanel';
import { useStickyConsole } from './sticky-console';
import { UnknownMuteNotice } from './UnknownMuteNotice';
import { UploadStatusPanel } from './UploadStatusPanel';
import './recorder.css';

// Their props do not change with the recorder snapshot, which main sends with
// every 100 ms audio batch, so they skip those renders (FIX-02).
const UploadStatusSection = memo(UploadStatusPanel);
const BrowserExtensionSection = memo(BrowserExtensionPanel);

/**
 * Memoized: it re-renders for its own level readings, not for every recorder
 * snapshot main sends with each audio batch (FIX-02).
 */
const MicrophonePreview = memo(function MicrophonePreview({
  participantId,
  locked,
  recording,
  onDeviceChange,
  onStatusChange,
}: {
  participantId: string;
  locked: boolean;
  /** Capture is running, so a change starts a new recording. */
  recording: boolean;
  onDeviceChange(deviceId: string | null): void;
  onStatusChange(status: PickerStatus | null): void;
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
      {/* Verified capture only, and only as loud as this microphone. */}
      {recording && !locked && status === 'live' && (
        <WaveLine
          className="microphone-wave"
          level={picker.state.reading.level}
        />
      )}
      {recording && !locked && (
        <p className="recorder-note">
          If you choose another microphone, TraceMate saves what it recorded and
          goes on recording with the new one.
        </p>
      )}
    </MicrophonePanel>
  );
});

function copyPairingCode(): Promise<DesktopResult<null>> {
  return (
    window.traceMate?.copyExtensionPairingCode() ??
    Promise.resolve({
      ok: false as const,
      error: {
        kind: 'configuration' as const,
        message: 'TraceMate could not copy the pairing code.',
      },
    })
  );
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

/** Waits before each automatic try after a failed consent check (ADR 034). */
const retryDelaysMs = [1_000, 2_000, 4_000, 5_000] as const;

type EnableResult = DesktopResult<null> | null;

/**
 * The participant's recorder in the meeting room. It starts by itself once
 * the Host's group recording is on (FR-040): the room mounts it only while
 * the meeting is live, a group recording window is open and the account
 * consents, and the server checks the same again. The participant presses
 * nothing to record. Privacy stop holds recording off for this meeting
 * until they select Record again.
 */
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
  const [held, setHeld] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [pickerStatus, setPickerStatus] = useState<PickerStatus | null>(null);
  const [authorizationError, setAuthorizationError] = useState<string | null>(
    null,
  );
  const generation = useRef(0);
  /** An automatic try runs. The screen keeps the last reason meanwhile. */
  const retrying = useRef(false);
  const [retries, setRetries] = useState(0);
  const hasStarted = useRef(false);
  /**
   * Main allowed the microphone and the preview may start capture. A ref,
   * because the start below runs in the same commit as a stop that closes
   * the preview, and must not see the stale state.
   */
  const allowed = useRef(false);
  /** The device the running capture uses. */
  const recordingDevice = useRef<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  useStickyConsole(panelRef, headRef, stickyRef, phase !== 'idle');
  const ownSession = snapshot.session?.participantId === participant.id;
  const sessionActive =
    ownSession &&
    (snapshot.status === 'recording' || snapshot.status === 'paused');

  const closePreview = useCallback(() => {
    allowed.current = false;
    setPreview(false);
  }, []);

  useEffect(() => {
    const bridge = window.traceMate;
    // While the recorder is on screen it reports the loss itself, so the
    // meeting step does not repeat it.
    const unsubscribe = bridge?.onMicrophoneAuthorizationLost((message) => {
      generation.current += 1;
      closePreview();
      setEnabling(false);
      setSwitching(false);
      setAuthorizationError(message);
    });
    return () => {
      generation.current += 1;
      unsubscribe?.();
      void bridge?.disableMicrophone(scope).catch(() => undefined);
    };
  }, [scope, closePreview]);

  /**
   * Asks main to open the microphone lease. `again` is Record again, which
   * lifts the participant's own Privacy stop first. Main refuses a plain
   * enable while that stop holds. `quiet` is an automatic try, which changes
   * the screen only by its outcome.
   */
  const enable = useCallback(
    async (again = false, quiet = false) => {
      const request = ++generation.current;
      const bridge = window.traceMate;
      if (!quiet) {
        setEnabling(true);
        setAuthorizationError(null);
      }
      if (again) setHeld(false);
      // A throw, synchronous or not, counts as a refused check, so the
      // automatic start never leaves an unhandled rejection behind.
      let result: EnableResult = null;
      try {
        if (bridge) {
          result = await (again
            ? bridge.recordAgain(scope)
            : bridge.enableMicrophone(scope));
        }
      } catch {
        result = null;
      }
      if (request !== generation.current) return;
      setEnabling(false);
      if (result?.ok) {
        allowed.current = true;
        setAuthorizationError(null);
        setRetries(0);
        setPreview(true);
      } else if (result?.error.code === privacyHoldCode) {
        setHeld(true);
      } else {
        setAuthorizationError(
          result?.error.message ??
            'TraceMate could not verify recording authorization.',
        );
      }
    },
    [scope],
  );

  // The Host's start is the only press: opening the room while group
  // recording is on starts the microphone, for a late joiner too.
  useEffect(() => {
    void enable();
  }, [enable]);

  // A failed consent check tries again by itself, at most every five seconds,
  // and at once on a realtime signal such as the resync after a reconnect.
  // A signal alone is not enough: a short outage can leave the stream open.
  // Main clears the microphone lease until the last recording has closed.
  const closed = snapshot.status === 'idle';
  useEffect(() => {
    if (!authorizationError || held || preview || enabling || !closed)
      return undefined;
    const retry = () => {
      if (retrying.current) return;
      retrying.current = true;
      void enable(false, true).finally(() => {
        retrying.current = false;
        setRetries((count) => count + 1);
      });
    };
    const delay = retryDelaysMs[Math.min(retries, retryDelaysMs.length - 1)];
    const timer = window.setTimeout(retry, delay);
    const unsubscribe = window.traceMate?.onRealtimeSignal(retry);
    return () => {
      window.clearTimeout(timer);
      unsubscribe?.();
    };
  }, [authorizationError, held, preview, enabling, closed, retries, enable]);

  useEffect(() => {
    if (!hasStarted.current) return;
    const stopped =
      phase === 'idle' && (snapshot.stopReason !== null || error !== null);
    const interrupted =
      snapshot.status === 'stopping' && snapshot.stopReason !== 'user';
    if (!stopped && !interrupted) return;
    hasStarted.current = false;
    recordingDevice.current = null;
    closePreview();
    if (switching && stopped && error === null) {
      // A new microphone: the old recording is saved, a new one starts.
      setSwitching(false);
      void enable();
      return;
    }
    setSwitching(false);
    void window.traceMate?.disableMicrophone(scope).catch(() => undefined);
  }, [
    phase,
    snapshot.status,
    snapshot.stopReason,
    error,
    scope,
    switching,
    enable,
    closePreview,
  ]);

  const microphone = microphoneSetup({
    preview,
    enabling,
    authorizationError,
    picker: pickerStatus,
    selected: selected !== null,
  });
  const { start, stop } = recorder;
  useEffect(() => {
    if (
      preview &&
      allowed.current &&
      selected !== null &&
      phase === 'idle' &&
      !hasStarted.current
    ) {
      hasStarted.current = true;
      recordingDevice.current = selected;
      start(participant.id, selected);
    }
  }, [phase, preview, selected, start, participant.id]);

  // Choosing another microphone while recording ends this recording, which
  // keeps everything saved, and the effect above starts a new one with it.
  // A choice made while capture is still starting waits until it runs, so
  // the stop always has a session to end.
  useEffect(() => {
    if (
      switching ||
      selected === null ||
      recordingDevice.current === null ||
      selected === recordingDevice.current ||
      phase !== 'recording'
    )
      return;
    setSwitching(true);
    stop();
  }, [selected, phase, switching, stop]);

  const privacyStop = useCallback(() => {
    // Invalidates a consent check still running, so it cannot reopen.
    generation.current += 1;
    setHeld(true);
    setEnabling(false);
    setSwitching(false);
    closePreview();
    setAuthorizationError(null);
    void window.traceMate?.privacyStop(scope).catch(() => undefined);
    stop();
  }, [scope, stop, closePreview]);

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
      <div ref={headRef} className="recorder-panel-head">
        <h2>Local recording</h2>
      </div>

      <div ref={stickyRef} className="recorder-sticky">
        <RecorderControls
          view={recorder.state}
          participantId={participant.id}
          microphone={microphone}
          held={held}
          policy={policy}
          clocks={
            <RecorderClocks snapshot={snapshot} ownSession={ownSession} />
          }
          onStop={privacyStop}
          onRecordAgain={() => void enable(true)}
          onRetry={() => void enable()}
        />
      </div>

      {showPreview && (
        <MicrophonePreview
          key={snapshot.captureGeneration ?? 1}
          participantId={participant.id}
          locked={switching}
          recording={phase === 'recording'}
          onDeviceChange={setSelected}
          onStatusChange={setPickerStatus}
        />
      )}
      {released && <MicrophoneReleased stopping={phase === 'stopping'} />}

      <SmartMutePanel
        policy={policy}
        sessionActive={sessionActive}
        notice={sessionActive && <UnknownMuteNotice policy={policy} />}
      />

      <UploadStatusSection
        meetingId={participant.meetingId}
        participantId={participant.id}
      />

      {usesMeet && (
        <BrowserExtensionSection status={extension} onCopy={copyPairingCode} />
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
