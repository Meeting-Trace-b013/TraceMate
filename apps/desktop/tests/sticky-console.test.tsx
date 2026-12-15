// @vitest-environment happy-dom
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  nextCompact,
  useStickyConsole,
} from '../src/renderer/components/sticky-console';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

// Sizes measured in the Electron renderer at 900 by 640 (FIX-02 profile).
const expanded = 267;
const compactSize = 146;

/**
 * A page whose sticky console starts sticking at `threshold`. Compacting
 * shrinks the console, and scroll anchoring moves the page by the change, as
 * Chromium does for content below it. Returns the compact state per frame.
 */
function simulate(
  rule: (compact: boolean, scrolledPast: number) => boolean,
  start: number,
  frames = 20,
) {
  const threshold = 613;
  let scrollTop = start;
  let compact = false;
  const states: boolean[] = [];
  for (let frame = 0; frame < frames; frame += 1) {
    const next = rule(compact, scrollTop - threshold);
    if (next !== compact) {
      scrollTop += next ? compactSize - expanded : expanded - compactSize;
      compact = next;
    }
    states.push(compact);
  }
  return { states, scrollTop };
}

const flips = (states: boolean[]) =>
  states.slice(1).filter((state, index) => state !== states[index]).length;

describe('sticky recorder console (FIX-02)', () => {
  it('reproduces the old per-frame loop when compact follows the stuck state', () => {
    const stuckRule = (_compact: boolean, past: number) => past > 0;
    const looping = simulate(stuckRule, 613 + 5);
    expect(flips(looping.states)).toBeGreaterThan(10);
  });

  it('never flips from its own size change at any scroll position', () => {
    const rule = (compact: boolean, past: number) =>
      nextCompact(compact, past, expanded);
    for (let start = 500; start <= 1_200; start += 1) {
      const { states } = simulate(rule, start);
      expect(flips(states), `scrollTop ${start}`).toBeLessThanOrEqual(1);
      expect(flips(states.slice(2)), `scrollTop ${start}`).toBe(0);
    }
  });

  it('compacts a whole console height past the stick point and expands once unstuck', () => {
    expect(nextCompact(false, 0, expanded)).toBe(false);
    expect(nextCompact(false, expanded - 1, expanded)).toBe(false);
    expect(nextCompact(false, expanded, expanded)).toBe(true);
    // The anchoring shift after compacting keeps it compact.
    expect(
      nextCompact(true, expanded - (expanded - compactSize), expanded),
    ).toBe(true);
    expect(nextCompact(true, 1, expanded)).toBe(true);
    expect(nextCompact(true, 0, expanded)).toBe(false);
    expect(nextCompact(true, -40, expanded)).toBe(false);
    // An unmeasured console stays expanded.
    expect(nextCompact(false, 10_000, 0)).toBe(false);
  });

  describe('useStickyConsole', () => {
    let container: HTMLDivElement;
    let root: Root;
    let frames: FrameRequestCallback[];
    let resize: ResizeObserverCallback | undefined;
    const geometry = { stickyTop: 0, headBottom: 0, height: expanded };

    beforeEach(() => {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      frames = [];
      resize = undefined;
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
        frames.push(callback),
      );
      vi.stubGlobal('cancelAnimationFrame', () => undefined);
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: ResizeObserverCallback) {
            resize = callback;
          }
          observe() {}
          disconnect() {}
        },
      );
      container = document.createElement('div');
      document.body.append(container);
      root = createRoot(container);
    });
    afterEach(() => {
      act(() => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    });

    function Panel({ active }: { active: boolean }) {
      const panel = useRef<HTMLElement>(null);
      const head = useRef<HTMLDivElement>(null);
      const sticky = useRef<HTMLDivElement>(null);
      useStickyConsole(panel, head, sticky, active);
      return (
        <section ref={panel} style={{ rowGap: '16px' }}>
          <div ref={head} />
          <div ref={sticky} style={{ position: 'sticky' }} />
        </section>
      );
    }

    function render(active: boolean) {
      act(() => root.render(<Panel active={active} />));
      const [head, sticky] = container.querySelectorAll('section > div');
      const rect = (top: number, height: number) =>
        ({ top, bottom: top + height, height }) as DOMRect;
      head!.getBoundingClientRect = () => rect(0, geometry.headBottom);
      sticky!.getBoundingClientRect = () =>
        rect(geometry.stickyTop, geometry.height);
      return container.querySelector('section')!;
    }

    function step() {
      const pending = frames.splice(0);
      for (const callback of pending) callback(0);
    }

    /** A stuck console sits at the top, its normal position above it. */
    function scrollTo(scrolledPast: number) {
      const stuck = scrolledPast > 0;
      geometry.headBottom = stuck ? -scrolledPast - 16 : 100;
      geometry.stickyTop = stuck ? 0 : 116;
      act(() => {
        document.dispatchEvent(new Event('scroll'));
        step();
      });
    }

    it('sets the compact state with hysteresis and measures the console', () => {
      const panel = render(true);
      act(() => {
        resize?.([], {} as ResizeObserver);
        step();
      });
      expect(panel.style.getPropertyValue('--recorder-sticky-size')).toBe(
        `${expanded}px`,
      );
      expect(panel.dataset.console).toBeUndefined();

      scrollTo(20);
      expect(panel.dataset.console).toBeUndefined();
      scrollTo(expanded + 5);
      expect(panel.dataset.console).toBe('compact');

      // Compacting resizes the console; anchoring moves the page back by the
      // difference. It stays compact.
      geometry.height = compactSize;
      act(() => {
        resize?.([], {} as ResizeObserver);
        step();
      });
      scrollTo(expanded + 5 - (expanded - compactSize));
      expect(panel.dataset.console).toBe('compact');
      expect(panel.style.getPropertyValue('--recorder-sticky-size')).toBe(
        `${compactSize}px`,
      );

      scrollTo(0);
      expect(panel.dataset.console).toBeUndefined();
    });

    it('clears the compact state when capture closes', () => {
      render(true);
      act(() => {
        resize?.([], {} as ResizeObserver);
        step();
      });
      scrollTo(expanded + 50);
      expect(container.querySelector('section')!.dataset.console).toBe(
        'compact',
      );
      const panel = render(false);
      act(() => step());
      expect(panel.dataset.console).toBeUndefined();
    });
  });
});
