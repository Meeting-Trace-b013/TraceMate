import { useEffect, useMemo, useRef, useState } from 'react';
import { browserCaptureEnvironment } from '../audio/browser-capture';
import { openCapture } from '../audio/capture';
import {
  createRecorderController,
  initialRecorderViewState,
  type RecorderController,
  type RecorderViewState,
} from '../audio/recorder-controller';

/**
 * Own a recorder controller for the lifetime of the calling component.
 * Unmounting or hiding the page stops any recording, which seals the open
 * chunk in main and releases the microphone.
 */
export function useRecorder() {
  const [state, setState] = useState<RecorderViewState>(
    initialRecorderViewState,
  );
  const controllerRef = useRef<RecorderController | null>(null);

  useEffect(() => {
    const bridge = window.traceMate;
    if (!bridge) return undefined;
    const environment = browserCaptureEnvironment();
    const controller = createRecorderController({
      bridge,
      openCapture: (deviceId, handlers, signal) =>
        openCapture(deviceId, environment, handlers, signal),
    });
    controllerRef.current = controller;
    const unsubscribe = controller.subscribe(() =>
      setState(controller.getState()),
    );
    const unsubscribeAuthorization = bridge.onMicrophoneAuthorizationLost(() =>
      controller.interrupt(),
    );
    const release = () => void controller.dispose();
    window.addEventListener('pagehide', release);

    return () => {
      window.removeEventListener('pagehide', release);
      unsubscribe();
      unsubscribeAuthorization();
      controllerRef.current = null;
      void controller.dispose();
    };
  }, []);

  const actions = useMemo(
    () => ({
      start: (participantId: string, deviceId: string) =>
        void controllerRef.current?.start(participantId, deviceId),
      pause: () => void controllerRef.current?.pause(),
      resume: () => void controllerRef.current?.resume(),
      stop: () => void controllerRef.current?.stop(),
    }),
    [],
  );

  return { state, ...actions };
}
