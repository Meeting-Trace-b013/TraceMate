export type TimerState = 'idle' | 'running' | 'paused';

export interface RecordingTimer {
  readonly state: TimerState;
  /** Recorded milliseconds, excluding paused time. */
  elapsedMs(): number;
  start(): void;
  pause(): void;
  resume(): void;
  reset(): void;
}

/**
 * Recorded-time clock driven by a monotonic source such as
 * `performance.now()`, so wall-clock changes never alter the total. Calls that
 * do not fit the current state are ignored.
 */
export function createRecordingTimer(
  now: () => number = () => performance.now(),
): RecordingTimer {
  let state: TimerState = 'idle';
  let accumulated = 0;
  let runningSince = 0;

  function elapsedMs(): number {
    if (state !== 'running') return accumulated;
    return accumulated + Math.max(0, now() - runningSince);
  }

  return {
    get state() {
      return state;
    },
    elapsedMs,
    start() {
      if (state !== 'idle') return;
      accumulated = 0;
      runningSince = now();
      state = 'running';
    },
    pause() {
      if (state !== 'running') return;
      accumulated = elapsedMs();
      state = 'paused';
    },
    resume() {
      if (state !== 'paused') return;
      runningSince = now();
      state = 'running';
    },
    reset() {
      accumulated = 0;
      state = 'idle';
    },
  };
}

/** Format recorded time as hh:mm:ss. Hours grow past two digits. */
export function formatRecordedTime(milliseconds: number): string {
  const totalSeconds = Number.isFinite(milliseconds)
    ? Math.max(0, Math.floor(milliseconds / 1000))
    : 0;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
}

/**
 * Report the timer's elapsed time on an interval while it runs, for display.
 * Returns a function that stops the ticker.
 */
export function startTimerTicker(
  timer: Pick<RecordingTimer, 'elapsedMs' | 'state'>,
  onTick: (elapsedMs: number) => void,
  intervalMs = 250,
): () => void {
  const handle = setInterval(() => {
    if (timer.state === 'running') onTick(timer.elapsedMs());
  }, intervalMs);
  return () => clearInterval(handle);
}
