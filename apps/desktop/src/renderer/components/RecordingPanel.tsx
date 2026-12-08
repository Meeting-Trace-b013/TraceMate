import type { MeetingParticipant } from '@tracemate/contracts';
import { useEffect } from 'react';
import { useMicrophonePicker } from '../hooks/useMicrophonePicker';
import { useRecorder } from '../hooks/useRecorder';
import { useRecordingTimer } from '../hooks/useRecordingTimer';
import { MicrophonePanel } from './MicrophonePanel';
import { RecorderControls } from './RecorderControls';

/**
 * The microphone picker, level meter, recorded time and Start/Stop for a
 * participant who has agreed to recording. Mount it only after consent is
 * granted: mounting opens the microphone for the level meter.
 */
export function RecordingPanel({ participantId }: { participantId: string }) {
  const picker = useMicrophonePicker();
  const recorder = useRecorder();
  const { elapsedMs, start, pause, reset } = useRecordingTimer();
  const { phase } = recorder.state;
  const { status, selectedId } = picker.state;

  // The displayed time covers the current session and holds after Stop.
  useEffect(() => {
    if (phase === 'recording') {
      reset();
      start();
    } else if (phase === 'stopping' || phase === 'idle') {
      pause();
    }
  }, [phase, start, pause, reset]);

  const canStart = phase === 'idle' && status === 'live' && selectedId !== null;

  return (
    <MicrophonePanel
      picker={picker}
      recordedMs={elapsedMs}
      locked={phase !== 'idle'}
    >
      <RecorderControls
        view={recorder.state}
        participantId={participantId}
        canStart={canStart}
        onStart={() => {
          if (selectedId !== null) recorder.start(participantId, selectedId);
        }}
        onStop={recorder.stop}
      />
    </MicrophonePanel>
  );
}

/**
 * The recorder for a joined participant. Only a granted decision mounts it,
 * so a pending, declined or withdrawn participant's microphone is never
 * opened on this screen.
 */
export function ParticipantRecorder({
  participant,
}: {
  participant: MeetingParticipant;
}) {
  return participant.consentState === 'granted' ? (
    <RecordingPanel participantId={participant.id} />
  ) : null;
}
