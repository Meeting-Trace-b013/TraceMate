import { useEffect, useMemo, useRef, useState } from 'react';
import { browserMeterEnvironment, startLevelMeter } from '../audio/level-meter';
import {
  createMicrophonePicker,
  initialPickerState,
  type MicrophonePicker,
  type PickerState,
} from '../audio/microphone-picker';

/**
 * Own a microphone picker for the lifetime of the calling component. The
 * stream and AudioContext are released on unmount and when the page hides.
 */
export function useMicrophonePicker(participantId: string) {
  const [state, setState] = useState<PickerState>(initialPickerState);
  const pickerRef = useRef<MicrophonePicker | null>(null);

  useEffect(() => {
    const environment = browserMeterEnvironment();
    const picker = createMicrophonePicker({
      mediaDevices: navigator.mediaDevices ?? null,
      storage: window.localStorage,
      bridge: window.traceMate ?? null,
      startMeter: (stream, onReading) =>
        startLevelMeter(stream, onReading, environment),
    });
    pickerRef.current = picker;
    const unsubscribe = picker.subscribe(() => setState(picker.getState()));
    const release = () => void picker.dispose();
    // Release tracks on the main-process boundary even if React batches the
    // Paused and Recording updates before committing a render.
    const unsubscribeRecorder = window.traceMate?.onRecorderStateChanged(
      (snapshot) => {
        if (
          snapshot.session?.participantId === participantId &&
          (snapshot.status === 'paused' || snapshot.status === 'stopping')
        )
          release();
      },
    );
    window.addEventListener('pagehide', release);
    void picker.start();

    return () => {
      window.removeEventListener('pagehide', release);
      unsubscribe();
      unsubscribeRecorder?.();
      pickerRef.current = null;
      void picker.dispose();
    };
  }, [participantId]);

  const actions = useMemo(
    () => ({
      select: (deviceId: string) => void pickerRef.current?.select(deviceId),
      requestAccess: () => void pickerRef.current?.requestAccess(),
      checkAgain: () => void pickerRef.current?.start(),
      openSettings: () => void pickerRef.current?.openSettings(),
    }),
    [],
  );

  return { state, ...actions };
}
