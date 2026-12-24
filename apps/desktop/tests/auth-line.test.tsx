// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BackendHealth,
  SessionState,
  SessionSummary,
} from '../src/bridge';
import { lineLoudness } from '../src/renderer/auth/AuthLine';
import { App } from '../src/renderer/pages/App';
import { lineSpan, voicePath } from '../src/renderer/ui/voice-path';
import { answeredAgreements, policySet, user } from './fakes/api';
import { deferred } from './fakes/deferred';

const session: SessionSummary = {
  user,
  expiresAt: '2090-01-01T00:00:00.000Z',
  remembered: true,
};
const connected: BackendHealth = { status: 'connected', version: '0.1.0' };

/** The points a path visits after its first one. */
function points(path: string): { x: number; y: number }[] {
  return [...path.matchAll(/L(-?[\d.]+) (-?[\d.]+)/g)].map((match) => ({
    x: Number(match[1]),
    y: Number(match[2]),
  }));
}

/** Types into a controlled field the way a person does. */
function type(field: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set?.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/** How far the path swings from its resting height. */
function swing(path: string, y: number): number {
  return Math.max(...points(path).map((point) => Math.abs(point.y - y)));
}

describe('line drawing (FE-08)', () => {
  it('runs flat from edge to edge and moves only across the middle', () => {
    const path = voicePath(0, 2, 900, 48, 0.7, 1);
    expect(path.startsWith('M0 48.0L')).toBe(true);
    expect(path.endsWith('L900.0 48.0')).toBe(true);
    const moving = points(path).filter((point) => point.y !== 48);
    expect(moving.length).toBeGreaterThan(0);
    const span = lineSpan(900);
    for (const point of moving) {
      expect(point.x).toBeGreaterThanOrEqual(450 - span / 2);
      expect(point.x).toBeLessThanOrEqual(450 + span / 2);
    }
  });

  it('is a flat line when silent and stays flat in a box too small to move', () => {
    expect(swing(voicePath(0, 2, 900, 48, 0.7, 0), 48)).toBe(0);
    expect(lineSpan(40)).toBe(0);
    expect(voicePath(0, 2, 40, 10, 1, 1)).toBe('M0 10.0L20.0 10.0L40.0 10.0');
    expect(lineSpan(5000)).toBe(720);
  });

  it('is quieter in a password field and livelier while typing', () => {
    expect(lineLoudness(0, 0)).toBe(1);
    expect(lineLoudness(1, 0)).toBeCloseTo(0.28);
    expect(lineLoudness(0, 1)).toBeCloseTo(1.45);
  });
});

describe('line on the account screens (FE-08)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let reduceMotion: boolean;
  let view: Window & typeof globalThis;
  const getUserMedia = vi.fn();

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.spyOn(Date, 'now').mockReturnValue(
      Date.parse(session.expiresAt) - 60_000,
    );
    view = document.defaultView as Window & typeof globalThis;
    reduceMotion = false;
    vi.spyOn(view, 'matchMedia').mockImplementation(
      (query: string) =>
        ({
          matches: query.includes('reduce') && reduceMotion,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }) as unknown as MediaQueryList,
    );
    vi.spyOn(view, 'requestAnimationFrame').mockImplementation(() => 7);
    vi.spyOn(view, 'cancelAnimationFrame').mockImplementation(() => {});
    // happy-dom lays nothing out: give the line the default window's band.
    vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 900,
      height: 96,
    } as DOMRect);
    getUserMedia.mockReset();
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    });
    vi.stubGlobal('traceMate', {
      getSession: async (): Promise<SessionState> => ({ status: 'signed-out' }),
      checkBackend: vi.fn(async () => connected),
      signIn: vi.fn(async () => ({ ok: true, value: session })),
      register: vi.fn(),
      getPolicies: vi.fn(async () => ({ ok: true, value: policySet })),
      getAgreements: vi.fn(async () => ({
        ok: true,
        value: answeredAgreements,
      })),
      listProjects: async () => ({
        ok: true,
        value: { items: [], nextCursor: null },
      }),
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  const line = () => container.querySelector<SVGSVGElement>('svg.auth-line');
  const loudest = () =>
    line()?.querySelector('path[data-voice="0"]')?.getAttribute('d') ?? '';
  const input = (name: string) => {
    const field = container.querySelector<HTMLInputElement>(
      `input[name="${name}"]`,
    );
    if (!field) throw new Error(`Missing field ${name}`);
    return field;
  };

  it('is hidden from assistive technology, takes no focus and has no text', async () => {
    await act(() => root.render(<App />));

    const svg = line();
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('focusable')).toBe('false');
    expect(svg?.textContent).toBe('');
    expect(svg?.querySelector('[tabindex], a, title')).toBeNull();
    // Under the brand and before the form.
    expect(svg?.previousElementSibling?.className).toBe('auth-brand');
    expect(svg?.nextElementSibling?.className).toBe('auth-column');
  });

  it('is drawn once and kept still with reduced motion, and only quiets for a password', async () => {
    reduceMotion = true;
    await act(() => root.render(<App />));

    expect(view.requestAnimationFrame).not.toHaveBeenCalled();
    const resting = swing(loudest(), 48);
    expect(resting).toBeGreaterThan(0);
    expect(line()?.getAttribute('viewBox')).toBe('0 0 900 96');

    await act(() => type(input('email'), 'mona@example.test'));
    expect(swing(loudest(), 48)).toBe(resting);

    const password = input('password');
    await act(() =>
      password.dispatchEvent(new FocusEvent('focusin', { bubbles: true })),
    );
    expect(swing(loudest(), 48)).toBeCloseTo(resting * 0.28, 0);
    expect(swing(loudest(), 48)).toBeLessThan(resting / 2);

    await act(() =>
      password.dispatchEvent(new FocusEvent('focusout', { bubbles: true })),
    );
    expect(swing(loudest(), 48)).toBe(resting);
    expect(view.requestAnimationFrame).not.toHaveBeenCalled();
  });

  it('animates while shown and stops when the workspace opens', async () => {
    await act(() => root.render(<App />));
    expect(view.requestAnimationFrame).toHaveBeenCalledTimes(1);

    await act(() => {
      type(input('email'), 'mona@example.test');
      type(input('password'), 'correct horse battery');
    });
    await act(() =>
      container
        .querySelector<HTMLButtonElement>('button[type="submit"]')
        ?.click(),
    );

    expect(container.querySelector('.workspace')).not.toBeNull();
    expect(line()).toBeNull();
    expect(view.cancelAnimationFrame).toHaveBeenCalledWith(7);
  });

  it('is shown while a saved session is checked', async () => {
    const restore = deferred<SessionState>();
    vi.stubGlobal('traceMate', {
      ...(globalThis as unknown as { traceMate: object }).traceMate,
      getSession: () => restore.promise,
    });
    await act(() => root.render(<App />));

    expect(line()).not.toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'Checking your session…',
    );
    await act(() => restore.resolve({ status: 'signed-out' }));
  });

  it('never asks for the microphone', async () => {
    await act(() => root.render(<App />));
    const password = input('password');
    await act(() => {
      password.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      password.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    expect(getUserMedia).not.toHaveBeenCalled();
  });
});
