import { useEffect, useRef } from 'react';

/**
 * FE-08: the line under the brand on the account screens. It is decoration
 * only. It never reads the microphone or any audio; it draws a few made-up
 * voices as one waveform. Typing in a text field makes it livelier and a
 * password field quiets it. With reduced motion it is drawn once and kept
 * still, and it changes only when a password field gains or loses focus.
 */

/** Seven speaking spots across the line, loudest in the middle. */
const spots = [-250, -170, -88, 0, 88, 170, 250];
const sizes = [0.22, 0.45, 0.75, 1, 0.75, 0.45, 0.22];

/** The widest the moving part of the line gets, in CSS pixels. */
const maxSpan = 720;
const firstTime = 1.4;

function smooth(value: number): number {
  const v = Math.max(0, Math.min(1, value));
  return v * v * (3 - 2 * v);
}

function fixed(value: number): string {
  return value.toFixed(1);
}

/** How long the moving part of the line is in a box `width` wide. */
export function lineSpan(width: number): number {
  return Math.max(0, Math.min(maxSpan, width - 64));
}

/**
 * One voice of the line as SVG path data: flat from the left edge, moving
 * across the middle and flat again to the right edge. `loudness` 0 is a flat
 * line.
 */
export function voicePath(
  voice: number,
  time: number,
  width: number,
  y: number,
  amplitude: number,
  loudness: number,
): string {
  const span = lineSpan(width);
  const middle = width / 2;
  const from = middle - span / 2;
  let path = `M0 ${fixed(y)}L${fixed(from)} ${fixed(y)}`;
  if (span > 0) {
    const scale = span / maxSpan;
    const say = sizes.map(
      (size, j) =>
        size *
        (0.3 +
          0.7 * Math.sin(time * (0.9 + 0.13 * ((j * 3) % 5)) + j * 1.9) ** 2),
    );
    for (let x = from; x <= from + span; x += 3) {
      const u = (x - middle) / scale;
      let level = 0;
      for (let j = 0; j < spots.length; j++) {
        const q = (u - (spots[j] ?? 0)) / 52;
        level += (say[j] ?? 0) * Math.exp(-q * q);
      }
      const wave =
        Math.sin(u * 0.118 + 0.6) * Math.cos(time * 3.1 + voice * 0.55) +
        0.75 *
          Math.sin(u * 0.081 + 2) *
          Math.cos(time * 2.3 + 1.9 + voice * 0.7) +
        0.45 * Math.sin(u * 0.163) * Math.cos(time * 4.2 + 0.8 + voice * 0.4);
      const edge = smooth((u + 360) / 90) * smooth((360 - u) / 90);
      const offset =
        42 * amplitude * loudness * level * edge * wave * (1 - voice * 0.13);
      path += `L${fixed(x)} ${fixed(y + offset)}`;
    }
  }
  return `${path}L${fixed(width)} ${fixed(y)}`;
}

/** How loud the voices are: a password field quiets them, typing lifts them. */
export function lineLoudness(hush: number, lively: number): number {
  return (1 - 0.72 * hush) * (1 + 0.45 * lively);
}

function isInput(target: EventTarget | null): target is HTMLInputElement {
  return target instanceof HTMLInputElement;
}

function isPassword(target: EventTarget | null): boolean {
  return (
    isInput(target) &&
    (target.getAttribute('autocomplete') ?? '').includes('password')
  );
}

function isTextEntry(target: EventTarget | null): boolean {
  return (
    isInput(target) &&
    (target.type === 'text' || target.type === 'email') &&
    !isPassword(target)
  );
}

export function AuthLine() {
  const svg = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const box = svg.current;
    const view = box?.ownerDocument.defaultView;
    if (!box || !view) return;
    const element: SVGSVGElement = box;
    const win: Window = view;
    // The form's own events drive the line, so the form keeps no extra state.
    const scope: EventTarget =
      element.closest('.auth-screen') ?? element.ownerDocument;
    const voices = [
      ...element.querySelectorAll<SVGPathElement>('path[data-voice]'),
    ];
    const roses = [
      ...element.querySelectorAll<SVGPathElement>('path[data-rose]'),
    ];
    const voiceGradient = element.querySelector('#auth-line-voices');
    const roseGradient = element.querySelector('#auth-line-rose');
    const motion = win.matchMedia('(prefers-reduced-motion: reduce)');
    const still = () => motion.matches;

    let width = 0;
    let height = 0;
    let time = firstTime;
    let hush = 0;
    let hushTarget = 0;
    let lively = 0;
    let frame = 0;
    let last = 0;

    /** A size that cannot be measured counts as none: nothing is drawn. */
    function size(value: unknown): number {
      return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.round(value)
        : 0;
    }

    function measure(): void {
      const box = element.getBoundingClientRect();
      width = size(box.width);
      height = size(box.height);
      if (width === 0 || height === 0) return;
      element.setAttribute('viewBox', `0 0 ${width} ${height}`);
      voiceGradient?.setAttribute('x2', String(width));
      const middle = width / 2;
      const reach = lineSpan(width) * 0.54;
      roseGradient?.setAttribute('x1', fixed(middle - reach));
      roseGradient?.setAttribute('x2', fixed(middle + reach));
    }

    function draw(): void {
      if (width === 0 || height === 0) return;
      const loudness = lineLoudness(hush, lively);
      const amplitude = Math.min(1, height / 140);
      const y = height / 2;
      for (const path of voices) {
        const voice = Number(path.dataset.voice ?? 0);
        path.setAttribute(
          'd',
          voicePath(voice, time, width, y, amplitude, loudness),
        );
      }
      const rose = voicePath(
        0,
        time - 0.14,
        width,
        y + 10 * amplitude,
        amplitude,
        loudness,
      );
      for (const path of roses) path.setAttribute('d', rose);
    }

    function tick(now: number): void {
      const elapsed = now - last;
      // About 30 frames a second is enough for a slow line.
      if (elapsed > 30) {
        const step = last ? Math.min(0.1, elapsed / 1000) : 0;
        last = now;
        hush += (hushTarget - hush) * Math.min(1, step * 4);
        lively *= Math.exp(-step * 1.3);
        time += step;
        draw();
      }
      frame = win.requestAnimationFrame(tick);
    }

    function start(): void {
      if (frame || still() || width === 0) return;
      last = 0;
      frame = win.requestAnimationFrame(tick);
    }

    function stop(): void {
      if (frame) win.cancelAnimationFrame(frame);
      frame = 0;
    }

    /** Reduced motion jumps straight to the new state and draws it once. */
    function settle(): void {
      if (!still()) return;
      hush = hushTarget;
      lively = 0;
      draw();
    }

    function onInput(event: Event): void {
      if (!isTextEntry(event.target)) return;
      lively = Math.min(1, lively + 0.35);
      settle();
    }

    function onFocusIn(event: Event): void {
      if (!isPassword(event.target)) return;
      hushTarget = 1;
      settle();
    }

    function onFocusOut(event: Event): void {
      if (!isPassword(event.target)) return;
      hushTarget = 0;
      settle();
    }

    function onMotionChange(): void {
      if (still()) {
        stop();
        settle();
      } else {
        start();
      }
    }

    function onResize(): void {
      measure();
      draw();
      start();
    }

    onResize();
    const observer =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver(onResize)
        : null;
    if (observer) observer.observe(element);
    else win.addEventListener('resize', onResize);
    motion.addEventListener('change', onMotionChange);
    scope.addEventListener('input', onInput);
    scope.addEventListener('focusin', onFocusIn);
    scope.addEventListener('focusout', onFocusOut);

    return () => {
      stop();
      if (observer) observer.disconnect();
      else win.removeEventListener('resize', onResize);
      motion.removeEventListener('change', onMotionChange);
      scope.removeEventListener('input', onInput);
      scope.removeEventListener('focusin', onFocusIn);
      scope.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  return (
    <svg
      ref={svg}
      className="auth-line"
      aria-hidden="true"
      focusable="false"
      fill="none"
    >
      <defs>
        <linearGradient
          id="auth-line-voices"
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2="1280"
          y2="0"
        >
          <stop offset="0" stopColor="#d5dee8" />
          <stop offset=".3" stopColor="#6f93b8" />
          <stop offset=".5" stopColor="#2f5f95" />
          <stop offset=".7" stopColor="#6f93b8" />
          <stop offset="1" stopColor="#d5dee8" />
        </linearGradient>
        <linearGradient
          id="auth-line-rose"
          gradientUnits="userSpaceOnUse"
          x1="250"
          y1="0"
          x2="1030"
          y2="0"
        >
          <stop offset="0" stopColor="#e79a98" stopOpacity="0" />
          <stop offset=".22" stopColor="#e79a98" stopOpacity=".75" />
          <stop offset=".5" stopColor="#e58e8d" />
          <stop offset=".78" stopColor="#e79a98" stopOpacity=".75" />
          <stop offset="1" stopColor="#e79a98" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        data-rose=""
        className="auth-line-glow"
        stroke="url(#auth-line-rose)"
        strokeWidth={9}
        strokeOpacity={0.28}
        strokeLinejoin="round"
      />
      <path
        data-rose=""
        stroke="url(#auth-line-rose)"
        strokeWidth={3}
        strokeOpacity={0.62}
        strokeLinejoin="round"
      />
      <path
        data-voice="3"
        stroke="url(#auth-line-voices)"
        strokeWidth={1.5}
        strokeOpacity={0.22}
        strokeLinejoin="round"
      />
      <path
        data-voice="2"
        stroke="url(#auth-line-voices)"
        strokeWidth={1.5}
        strokeOpacity={0.38}
        strokeLinejoin="round"
      />
      <path
        data-voice="1"
        stroke="url(#auth-line-voices)"
        strokeWidth={2}
        strokeOpacity={0.6}
        strokeLinejoin="round"
      />
      <path
        data-voice="0"
        stroke="url(#auth-line-voices)"
        strokeWidth={3}
        strokeLinejoin="round"
      />
    </svg>
  );
}
