import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MuteDetectorEvent } from '../src/main/mute/detector';
import { createScriptedDetector } from '../src/main/mute/scripted-detector';
import { muteDetectorKinds } from '../src/recording-policy';
import { describeMuteDetectorConformance } from './mute/detector-conformance';

for (const kind of muteDetectorKinds) {
  describeMuteDetectorConformance(`scripted ${kind} detector`, () => {
    const detector = createScriptedDetector({
      id: `scripted-${kind}`,
      kind,
      label: `Scripted ${kind}`,
    });
    return { detector, trigger: () => detector.report('muted') };
  });
}

describe('scripted detector', () => {
  afterEach(() => vi.useRealTimers());

  it('plays timed steps and cancels the rest on stop', async () => {
    vi.useFakeTimers();
    let clock = 0;
    const detector = createScriptedDetector({
      id: 'zoom',
      kind: 'desktop-meeting-app',
      now: () => clock,
    });
    const events: MuteDetectorEvent[] = [];
    detector.subscribe((event) => events.push(event));
    await detector.start();
    detector.play([
      {
        afterMs: 100,
        event: { type: 'observation', state: 'muted', controlText: 'Unmute' },
      },
      { afterMs: 100, event: { type: 'unavailable' } },
      { afterMs: 100, event: { type: 'error' } },
    ]);

    clock = 100;
    await vi.advanceTimersByTimeAsync(100);
    clock = 200;
    await vi.advanceTimersByTimeAsync(100);
    await detector.stop();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(events).toEqual([
      {
        type: 'observation',
        state: 'muted',
        reason: 'The scripted check reports muted.',
        observedAt: 100,
        controlText: 'Unmute',
      },
      {
        type: 'unavailable',
        reason: 'The scripted source is unavailable.',
        observedAt: 200,
      },
    ]);
  });

  it('rejects start when asked to fail and counts calls', async () => {
    const detector = createScriptedDetector({
      id: 'os-mic',
      kind: 'system-microphone',
      failStart: true,
    });
    await expect(detector.start()).rejects.toThrow();
    expect(detector.running).toBe(false);
    await detector.stop();
    expect([detector.startCount, detector.stopCount]).toEqual([1, 1]);
  });
});
