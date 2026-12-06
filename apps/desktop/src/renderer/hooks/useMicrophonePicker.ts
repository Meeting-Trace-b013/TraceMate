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
export function useMicrophonePicker() {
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
    window.addEventListener('pagehide', release);
    void picker.start();

    return () => {
      window.removeEventListener('pagehide', release);
      unsubscribe();
      pickerRef.current = null;
      void picker.dispose();
    };
  }, []);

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
