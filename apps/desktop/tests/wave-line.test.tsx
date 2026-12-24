// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WaveLine } from '../src/renderer/ui';

describe('workspace line (FE-09)', () => {
  let container: HTMLElement;
  let root: Root;
  let frames: FrameRequestCallback[];
  let reduced = false;
  let clock = 0;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    frames = [];
    clock = 0;
    reduced = false;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((frame) =>
      frames.push(frame),
    );
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {
      frames = [];
    });
    vi.spyOn(window, 'matchMedia').mockImplementation(
      () =>
        Object.assign(new EventTarget(), {
          matches: reduced,
        }) as unknown as MediaQueryList,
    );
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 800, 72),
    );
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  const show = (level?: number) =>
    act(async () => root.render(<WaveLine className="line" level={level} />));

  /** Runs up to `count` frames 40 ms apart and says how many ran. */
  function run(count: number): number {
    for (let done = 0; done < count; done++) {
      const next = frames.shift();
      if (!next) return done;
      clock += 40;
      next(clock);
    }
    return count;
  }

  /** How far the main voice moves from the middle of its box. */
  function swing(): number {
    const path = container
      .querySelector('path[data-voice="0"]')!
      .getAttribute('d')!;
    return Math.max(
      ...[...path.matchAll(/L[\d.]+ (-?[\d.]+)/g)].map((match) =>
        Math.abs(Number(match[1]) - 36),
      ),
    );
  }

  it('ripples once when it appears, then rests flat with no more frames', async () => {
    await show();
    run(3);
    expect(swing()).toBeGreaterThan(2);
    expect(run(500)).toBeLessThan(200);
    expect(swing()).toBe(0);
    expect(frames).toHaveLength(0);
  });

  it('is flat in silence and moves only with the microphone level', async () => {
    await show(0);
    run(20);
    expect(swing()).toBe(0);
    await show(0.9);
    run(20);
    expect(swing()).toBeGreaterThan(5);
    await show(0);
    run(200);
    expect(swing()).toBe(0);
    expect(frames).toHaveLength(0);
  });

  it('stays flat with reduced motion and is hidden from assistive technology', async () => {
    reduced = true;
    await show(0.9);
    expect(frames).toHaveLength(0);
    expect(swing()).toBe(0);
    expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe(
      'true',
    );
  });
});
