import { useEffect, type RefObject } from 'react';

/**
 * Whether the stuck recorder console shows its compact form (FIX-02).
 *
 * Compacting shrinks the console, which moves the content below it, and
 * Chromium's scroll anchoring then moves the page by the same amount. When
 * the compact form followed the stuck state directly (a `scroll-state`
 * container query), that shift unstuck the console, which grew back and stuck
 * again on every frame: a layout loop that froze scrolling and threw the
 * page back and forth by the size difference.
 *
 * The rule has hysteresis wider than any size change: compact only once the
 * page has scrolled a whole expanded console past the point where it sticks,
 * and expand only when it no longer sticks. The size change is always
 * smaller than the expanded console, so its anchoring shift can never cross
 * the other threshold.
 *
 * @param scrolledPast CSS px the console's normal position is above where it
 *   is stuck. Zero or less when it is not stuck.
 * @param expandedSize The console's last measured expanded height. Zero when
 *   unknown, which keeps it expanded.
 */
export function nextCompact(
  compact: boolean,
  scrolledPast: number,
  expandedSize: number,
): boolean {
  if (compact) return scrolledPast >= 1;
  return expandedSize > 0 && scrolledPast >= expandedSize;
}

/**
 * Keeps the sticky console's measured height in `--recorder-sticky-size`, so
 * controls that receive focus below it scroll clear of it, and sets
 * `data-console="compact"` on the panel by {@link nextCompact}. It writes to
 * the DOM directly and only when something changes, so neither scrolling nor
 * the recorder's frequent updates re-render React or relayout the page.
 */
export function useStickyConsole(
  panel: RefObject<HTMLElement | null>,
  head: RefObject<HTMLElement | null>,
  sticky: RefObject<HTMLElement | null>,
  active: boolean,
) {
  useEffect(() => {
    const host = panel.current;
    const above = head.current;
    const target = sticky.current;
    if (!host || !above || !target) return undefined;
    let compact = false;
    let expanded = 0;
    let frame: number | null = null;

    const setCompact = (next: boolean) => {
      if (next === compact) return;
      compact = next;
      if (next) host.dataset.console = 'compact';
      else delete host.dataset.console;
    };

    const evaluate = () => {
      frame = null;
      // Small windows, and windows without capture, never stick the console.
      if (!active || getComputedStyle(target).position !== 'sticky') {
        setCompact(false);
        return;
      }
      const gap = Number.parseFloat(getComputedStyle(host).rowGap) || 0;
      const scrolledPast =
        target.getBoundingClientRect().top -
        above.getBoundingClientRect().bottom -
        gap;
      setCompact(nextCompact(compact, scrolledPast, expanded));
    };

    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(evaluate);
    };

    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            const size = Math.ceil(target.getBoundingClientRect().height);
            host.style.setProperty('--recorder-sticky-size', `${size}px`);
            if (!compact) expanded = size;
            schedule();
          });
    observer?.observe(target);
    // Scroll events do not bubble; capture sees the page's scroller.
    document.addEventListener('scroll', schedule, {
      capture: true,
      passive: true,
    });
    schedule();

    return () => {
      observer?.disconnect();
      document.removeEventListener('scroll', schedule, { capture: true });
      if (frame !== null) cancelAnimationFrame(frame);
      delete host.dataset.console;
    };
  }, [panel, head, sticky, active]);
}
