import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  createRecordingTimer,
  startTimerTicker,
  type TimerState,
} from '../audio/recording-timer';

/**
 * Recorded-time display state. The recorder (Task 2.9) calls start, pause,
 * resume and reset. The display refreshes only while the timer runs.
 */
export function useRecordingTimer() {
  const [timer] = useState(() => createRecordingTimer());
  const [elapsedMs, setElapsedMs] = useState(0);
  const [state, setState] = useState<TimerState>('idle');

  useEffect(() => {
    if (state !== 'running') return undefined;
    return startTimerTicker(timer, setElapsedMs);
  }, [state, timer]);

  const sync = useCallback(() => {
    setState(timer.state);
    setElapsedMs(timer.elapsedMs());
  }, [timer]);

  const controls = useMemo(
    () => ({
      start: () => {
        timer.start();
        sync();
      },
      pause: () => {
        timer.pause();
        sync();
      },
      resume: () => {
        timer.resume();
        sync();
      },
      reset: () => {
        timer.reset();
        sync();
      },
    }),
    [timer, sync],
  );

  return { elapsedMs, state, ...controls };
}
