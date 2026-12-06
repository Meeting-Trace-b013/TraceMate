import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createRecordingTimer,
  formatRecordedTime,
  startTimerTicker,
} from '../src/renderer/audio/recording-timer';

afterEach(() => {
  vi.useRealTimers();
});

function fakeClock(start = 1000) {
  let now = start;
  return {
    now: () => now,
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
  };
}

describe('formatRecordedTime', () => {
  it('formats hh:mm:ss and truncates partial seconds', () => {
    expect(formatRecordedTime(0)).toBe('00:00:00');
    expect(formatRecordedTime(999)).toBe('00:00:00');
    expect(formatRecordedTime(61_500)).toBe('00:01:01');
    expect(formatRecordedTime(3_600_000 + 2 * 60_000 + 3_000)).toBe('01:02:03');
    expect(formatRecordedTime(100 * 3_600_000)).toBe('100:00:00');
  });

  it('shows zero for negative or invalid input', () => {
    expect(formatRecordedTime(-5000)).toBe('00:00:00');
    expect(formatRecordedTime(Number.NaN)).toBe('00:00:00');
  });
});

describe('createRecordingTimer', () => {
  it('stays at zero until started', () => {
    const clock = fakeClock();
    const timer = createRecordingTimer(clock.now);
    clock.advance(5000);
    expect(timer.state).toBe('idle');
    expect(timer.elapsedMs()).toBe(0);
  });

  it('counts running time and excludes paused time', () => {
    const clock = fakeClock();
    const timer = createRecordingTimer(clock.now);
    timer.start();
    clock.advance(3000);
    timer.pause();
    expect(timer.state).toBe('paused');
    clock.advance(10_000);
    expect(timer.elapsedMs()).toBe(3000);
    timer.resume();
    clock.advance(2000);
    expect(timer.state).toBe('running');
    expect(timer.elapsedMs()).toBe(5000);
  });

  it('ignores calls that do not fit the current state', () => {
    const clock = fakeClock();
    const timer = createRecordingTimer(clock.now);
    timer.pause();
    timer.resume();
    expect(timer.state).toBe('idle');
    timer.start();
    clock.advance(1000);
    timer.start();
    timer.resume();
    clock.advance(1000);
    expect(timer.elapsedMs()).toBe(2000);
    timer.pause();
    timer.pause();
    clock.advance(1000);
    expect(timer.elapsedMs()).toBe(2000);
  });

  it('resets to idle and zero from any state', () => {
    const clock = fakeClock();
    const timer = createRecordingTimer(clock.now);
    timer.start();
    clock.advance(4000);
    timer.reset();
    expect(timer.state).toBe('idle');
    expect(timer.elapsedMs()).toBe(0);
    timer.start();
    clock.advance(1000);
    expect(timer.elapsedMs()).toBe(1000);
  });

  it('never counts backwards if the clock source steps back', () => {
    const clock = fakeClock();
    const timer = createRecordingTimer(clock.now);
    timer.start();
    clock.advance(-500);
    expect(timer.elapsedMs()).toBe(0);
  });

  it('uses the monotonic performance clock by default, not wall time', () => {
    vi.useFakeTimers({ toFake: ['performance', 'Date'] });
    const timer = createRecordingTimer();
    timer.start();
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    expect(timer.elapsedMs()).toBe(0);
    vi.advanceTimersByTime(1500);
    expect(timer.elapsedMs()).toBe(1500);
  });
});

describe('startTimerTicker', () => {
  it('reports elapsed time only while running and stops cleanly', () => {
    vi.useFakeTimers({
      toFake: ['setInterval', 'clearInterval', 'performance'],
    });
    const timer = createRecordingTimer();
    const onTick = vi.fn();
    const stop = startTimerTicker(timer, onTick, 250);

    vi.advanceTimersByTime(1000);
    expect(onTick).not.toHaveBeenCalled();

    timer.start();
    vi.advanceTimersByTime(1000);
    expect(onTick).toHaveBeenCalledTimes(4);
    expect(onTick).toHaveBeenLastCalledWith(1000);

    timer.pause();
    vi.advanceTimersByTime(1000);
    expect(onTick).toHaveBeenCalledTimes(4);

    timer.resume();
    vi.advanceTimersByTime(500);
    expect(onTick).toHaveBeenLastCalledWith(1500);

    stop();
    vi.advanceTimersByTime(1000);
    expect(onTick).toHaveBeenCalledTimes(6);
  });
});
