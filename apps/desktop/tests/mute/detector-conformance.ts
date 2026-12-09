import { describe, expect, it } from 'vitest';
import {
  isMuteDetectorKind,
  isValidDetectorId,
  normalizeDetectorEvent,
  type MuteDetector,
  type MuteDetectorEvent,
} from '../../src/main/mute/detector';

export interface DetectorHarness {
  detector: MuteDetector;
  /** Makes the source produce a reading, as the real platform would. */
  trigger(): void;
}

/**
 * The MuteDetector contract. Every detector (Tasks 2.13 and 2.15) runs this
 * suite with a harness that drives its platform fake, so it plugs into the
 * policy controller without changes.
 */
export function describeMuteDetectorConformance(
  name: string,
  createHarness: () => DetectorHarness,
): void {
  describe(`${name} conforms to MuteDetector`, () => {
    it('has a valid id, kind and label', () => {
      const { detector } = createHarness();
      expect(isValidDetectorId(detector.id)).toBe(true);
      expect(isMuteDetectorKind(detector.kind)).toBe(true);
      expect(detector.label.trim()).not.toBe('');
    });

    it('emits valid events while started', async () => {
      const { detector, trigger } = createHarness();
      const events: MuteDetectorEvent[] = [];
      detector.subscribe((event) => events.push(event));
      await detector.start();
      trigger();
      await detector.stop();

      expect(events.length).toBeGreaterThan(0);
      for (const event of events) {
        const observation = normalizeDetectorEvent(event, 0);
        expect(observation.basis).not.toBe('invalid');
      }
    });

    it('emits nothing after stop and nothing to removed listeners', async () => {
      const { detector, trigger } = createHarness();
      const kept: MuteDetectorEvent[] = [];
      const removed: MuteDetectorEvent[] = [];
      detector.subscribe((event) => kept.push(event));
      const unsubscribe = detector.subscribe((event) => removed.push(event));
      unsubscribe();
      await detector.start();
      const receivedWhileRunning = [...kept];
      await detector.stop();
      trigger();
      expect(kept).toEqual(receivedWhileRunning);
      expect(removed).toEqual([]);
    });

    it('can stop when never started and stop twice', async () => {
      const { detector } = createHarness();
      await expect(detector.stop()).resolves.toBeUndefined();
      await detector.start();
      await detector.stop();
      await expect(detector.stop()).resolves.toBeUndefined();
    });

    it('can start again after stop', async () => {
      const { detector, trigger } = createHarness();
      const events: MuteDetectorEvent[] = [];
      detector.subscribe((event) => events.push(event));
      await detector.start();
      await detector.stop();
      await detector.start();
      trigger();
      await detector.stop();
      expect(events.length).toBeGreaterThan(0);
    });
  });
}
