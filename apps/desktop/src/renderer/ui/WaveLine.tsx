import { useEffect, useId, useRef } from 'react';
import { fixed, voicePath } from './voice-path';

/** The ripple under a page title fades in about a second. */
const rippleFade = 2.6;
/** How quickly the line follows the microphone level. */
const follow = 9;
/** Below this the line is flat, so it is drawn once and kept still. */
const flat = 0.01;

/**
 * The TraceMate line inside the workspace (FE-09). It is decoration only and
 * hidden from assistive technology. Without `level` it ripples once when it
 * appears and then rests as a flat line. With `level`, 0 to 1, it moves only
 * as much as that reading: silence is a flat line, so its movement is never
 * invented. With reduced motion it stays flat.
 */
export function WaveLine({
  level,
  className,
}: {
  level?: number;
  className: string;
}) {
  const id = useId();
  const svg = useRef<SVGSVGElement>(null);
  const target = useRef(0);
  const wake = useRef<() => void>(() => undefined);
  const live = level !== undefined;

  useEffect(() => {
    target.current = level ?? 0;
    wake.current();
  }, [level]);

  useEffect(() => {
    const element = svg.current;
    const view = element?.ownerDocument.defaultView;
    if (!element || !view) return;
    const box: SVGSVGElement = element;
    const win: Window = view;
    const voices = [...box.querySelectorAll<SVGPathElement>('path')];
    const gradient = box.querySelector('linearGradient');
    const motion = win.matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0;
    let height = 0;
    let time = 1.4;
    let loudness = live ? 0 : 1;
    let frame = 0;
    let last = 0;

    function draw(): void {
      if (width === 0 || height === 0) return;
      const loud = loudness < flat || motion.matches ? 0 : loudness;
      for (const path of voices) {
        const voice = Number(path.dataset.voice ?? 0);
        const rose = path.dataset.voice === undefined;
        path.setAttribute(
          'd',
          voicePath(
            voice,
            rose ? time - 0.14 : time,
            width,
            height / 2 + (rose ? Math.min(4, 6 * loud) : 0),
            height / 75,
            loud,
          ),
        );
        // At rest the shadow voices would only thicken the flat line.
        if (path.dataset.voice !== '0')
          path.setAttribute('opacity', fixed(Math.min(1, loud * 4)));
      }
    }

    function tick(now: number): void {
      frame = 0;
      const elapsed = now - last;
      // About 30 frames a second is enough for a slow line.
      if (elapsed > 30) {
        const step = last ? Math.min(0.1, elapsed / 1000) : 0;
        last = now;
        time += step;
        loudness = live
          ? loudness + (target.current - loudness) * Math.min(1, step * follow)
          : loudness * Math.exp(-step * rippleFade);
        draw();
      }
      if (loudness >= flat || (live && target.current >= flat))
        frame = win.requestAnimationFrame(tick);
      else draw();
    }

    function start(): void {
      if (frame || motion.matches || width === 0) return;
      last = 0;
      frame = win.requestAnimationFrame(tick);
    }

    function resize(): void {
      const rect = box.getBoundingClientRect();
      width = Math.max(0, Math.round(rect.width || 0));
      height = Math.max(0, Math.round(rect.height || 0));
      if (width === 0 || height === 0) return;
      box.setAttribute('viewBox', `0 0 ${width} ${height}`);
      gradient?.setAttribute('x2', String(width));
      draw();
      start();
    }

    function stop(): void {
      if (frame) win.cancelAnimationFrame(frame);
      frame = 0;
    }

    function motionChanged(): void {
      if (motion.matches) {
        stop();
        draw();
      } else start();
    }

    wake.current = start;
    resize();
    const observer =
      typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    observer?.observe(box);
    motion.addEventListener('change', motionChanged);
    return () => {
      stop();
      wake.current = () => undefined;
      observer?.disconnect();
      motion.removeEventListener('change', motionChanged);
    };
  }, [live]);

  return (
    <svg
      ref={svg}
      className={`tm-wave ${className}`}
      aria-hidden="true"
      focusable="false"
      fill="none"
    >
      <defs>
        <linearGradient
          id={id}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2="900"
          y2="0"
        >
          <stop data-wave="rest" offset="0" />
          <stop data-wave="side" offset=".3" />
          <stop data-wave="core" offset=".5" />
          <stop data-wave="side" offset=".7" />
          <stop data-wave="rest" offset="1" />
        </linearGradient>
      </defs>
      <path className="tm-wave-rose" strokeWidth={2.5} />
      <path data-voice="2" stroke={`url(#${id})`} strokeWidth={1.5} />
      <path data-voice="0" stroke={`url(#${id})`} strokeWidth={2.5} />
    </svg>
  );
}
