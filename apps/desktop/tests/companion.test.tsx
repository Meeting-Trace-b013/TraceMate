// @vitest-environment happy-dom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompanionProvider } from '../src/renderer/companion/CompanionProvider';
import { CompanionSettings } from '../src/renderer/companion/CompanionSettings';
import {
  useCompanionAnchor,
  useCompanionCondition,
  useCompanionMoments,
} from '../src/renderer/companion/link';
import type { Condition, Moment } from '../src/renderer/companion/machine';
import {
  createPreferenceStore,
  type CompanionPreferences,
  type CompanionPreferenceStore,
} from '../src/renderer/companion/preferences';

const viewport = { width: 900, height: 608 };

describe('BLIP on the page (FE-10)', () => {
  let container: HTMLDivElement;
  let root: Root;
  let preferences: CompanionPreferenceStore;
  let reducedMotion: boolean;
  let frames: number;
  let announce: (moment: Moment) => void;

  function store(change: Partial<CompanionPreferences> = {}) {
    const values = new Map<string, string>();
    const created = createPreferenceStore(() => ({
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    }));
    // Whims depend on chance, so a test asks for them when it wants them.
    created.set({ spontaneous: false, ...change });
    return created;
  }

  function Page({
    active,
    onPress,
  }: {
    active: Condition[];
    onPress: () => void;
  }) {
    announce = useCompanionMoments();
    useCompanionCondition('in-meeting', active.includes('in-meeting'));
    useCompanionCondition('recording', active.includes('recording'));
    useCompanionCondition('processing', active.includes('processing'));
    const card = useCompanionAnchor('card:task:1');
    return (
      <main>
        <button type="button" onClick={onPress}>
          Save
        </button>
        <article ref={card}>Task</article>
      </main>
    );
  }

  const onPress = vi.fn();
  const render = (active: Condition[] = []) =>
    act(async () =>
      root.render(
        <CompanionProvider preferences={preferences}>
          <Page active={active} onPress={onPress} />
        </CompanionProvider>,
      ),
    );

  const query = <T extends Element>(selector: string) =>
    container.querySelector<T>(selector);
  const layer = () => query<HTMLElement>('.companion');
  const mode = () => layer()?.dataset.mode;
  const body = () => query<HTMLElement>('.companion-body')!;
  const handle = () => query<HTMLButtonElement>('.companion-handle')!;
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const place = () => {
    const [, x, y] = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(
      body().style.transform,
    )!;
    return { x: Number(x), y: Number(y) };
  };
  const pointer = (type: string, x: number, y: number) =>
    act(async () => {
      handle().dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: x,
          clientY: y,
        }),
      );
    });
  const press = (key: string, shiftKey = false) =>
    act(async () => {
      handle().dispatchEvent(
        new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }),
      );
    });
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(
      (one) => one.textContent?.trim() === label,
    );
  /** happy-dom has no layout, so a test says where an element is. */
  const boxOf = (
    selector: string,
    x: number,
    y: number,
    w: number,
    h: number,
  ) =>
    vi
      .spyOn(query<HTMLElement>(selector)!, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(x, y, w, h));

  beforeEach(() => {
    vi.useFakeTimers();
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    reducedMotion = false;
    frames = 0;
    vi.stubGlobal('innerWidth', viewport.width);
    vi.stubGlobal('innerHeight', viewport.height);
    vi.stubGlobal('matchMedia', () => ({
      matches: reducedMotion,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const request = window.requestAnimationFrame.bind(window);
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
      frames += 1;
      return request(run);
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    onPress.mockReset();
    preferences = store();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  it('rests in the lower corner, inside the window, with a name', async () => {
    await render();
    await pass(100);
    expect(mode()).toBe('resting');
    const { x, y } = place();
    expect(x).toBeGreaterThan(viewport.width - 80);
    expect(x + 30).toBeLessThan(viewport.width);
    expect(y).toBeLessThanOrEqual(viewport.height);
    expect(handle().getAttribute('aria-label')).toBe('BLIP, your companion');
    expect(
      document.getElementById(handle().getAttribute('aria-describedby')!)
        ?.textContent,
    ).toContain('arrow keys');
    expect(query('.companion svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('puts nothing on the page and runs nothing when turned off', async () => {
    preferences = store({ enabled: false });
    await render(['recording']);
    frames = 0;
    await pass(5_000);
    expect(layer()).toBeNull();
    expect(frames).toBe(0);
    // Turned on later, it already knows that a recording runs.
    await act(async () => preferences.set({ enabled: true }));
    await pass(100);
    expect(layer()).not.toBeNull();
    await act(async () => preferences.set({ enabled: false }));
    frames = 0;
    await pass(5_000);
    expect(layer()).toBeNull();
    expect(frames).toBe(0);
  });

  it('is carried by the pointer and stays where it is put down', async () => {
    await render();
    await pass(100);
    const from = place();
    await pointer('pointerdown', from.x, from.y - 40);
    await pointer('pointermove', from.x - 3, from.y - 40);
    expect(mode()).toBe('resting');
    await pointer('pointermove', 400, 300);
    await pass(800);
    expect(mode()).toBe('held');
    await pointer('pointerup', 400, 300);
    await act(async () => handle().click());
    expect(mode()).toBe('reacting');
    // The click that ends a drag does not open the menu.
    expect(button('Play catch')).toBeUndefined();
    const dropped = place();
    expect(Math.abs(dropped.x - 400)).toBeLessThan(60);
    expect(preferences.get().spot).not.toBeNull();
    await pass(4_000);
    expect(mode()).toBe('resting');
    expect(place()).toEqual(dropped);
  });

  it('cannot be carried out of the window', async () => {
    await render();
    await pass(100);
    const from = place();
    await pointer('pointerdown', from.x, from.y - 40);
    await pointer('pointermove', -900, -900);
    await pass(1_500);
    expect(place().x).toBeGreaterThan(30);
    expect(place().y).toBeGreaterThan(80);
  });

  it('moves with the arrow keys, and leaves other keys alone', async () => {
    await render();
    await pass(100);
    const from = place();
    await press('ArrowLeft');
    await press('ArrowUp', true);
    await pass(100);
    expect(place().x).toBeCloseTo(from.x - 24, 0);
    expect(place().y).toBeCloseTo(from.y - 96, 0);
    const tab = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    handle().dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
  });

  it('never stays on a control, and never presses one', async () => {
    await render();
    boxOf('main button', 780, 520, 110, 80);
    await pass(5_000);
    const { x, y } = place();
    const clear = x + 27 <= 780 || y <= 523;
    expect(clear).toBe(true);
    await act(async () => handle().click());
    await act(async () => announce({ type: 'task-completed' }));
    await pass(20_000);
    expect(onPress).not.toHaveBeenCalled();
  });

  it('steps off text after scrolling, unless it was put there', async () => {
    await render();
    await pass(1_000);
    const corner = place();
    const words = new DOMRect(500, 560, 390, 40);
    boxOf('article', 500, 560, 390, 40);
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(words);
    // The page's text is a paragraph inside the card.
    const text = document.createElement('p');
    text.textContent = 'What recording does.';
    vi.spyOn(text, 'getBoundingClientRect').mockReturnValue(words);
    query('article')!.append(text);
    await act(async () => window.dispatchEvent(new Event('scroll')));
    await pass(900);
    expect(place()).toEqual(corner);
    await pass(6_000);
    expect(mode()).toBe('resting');
    expect(place().y).toBeLessThanOrEqual(563);

    await act(async () => preferences.set({ spot: { x: 1, y: 1 } }));
    await pass(6_000);
    expect(place()).toEqual(corner);
    text.remove();
  });

  it('lets clicks through while it has to cross a control', async () => {
    await render();
    // No clear place exists, so BLIP stays and gives way.
    boxOf('main button', 0, 0, 900, 608);
    await pass(3_000);
    expect(body().dataset.passing).toBe('');
  });

  it('celebrates on the card of a finished task, then goes home', async () => {
    await render();
    await pass(100);
    const home = place();
    boxOf('article', 300, 300, 300, 90);
    await act(async () =>
      announce({ type: 'task-completed', anchor: 'card:task:1' }),
    );
    await pass(300);
    expect(mode()).toBe('moving');
    let seat: { x: number; y: number } | null = null;
    for (let step = 0; step < 60 && !seat; step += 1) {
      await pass(100);
      if (mode() === 'reacting') seat = place();
    }
    expect(seat!.x).toBeGreaterThan(300);
    expect(seat!.x).toBeLessThan(600);
    expect(seat!.y).toBeCloseTo(309, 0);
    await pass(15_000);
    expect(mode()).toBe('resting');
    expect(place()).toEqual(home);
  });

  it('stays put when its trip has no length', async () => {
    await render();
    await pass(100);
    const home = place();
    // The second page interrupts the first reaction, which ends with a walk
    // home, although BLIP never left.
    await act(async () => announce({ type: 'page-opened', page: 'meetings' }));
    await pass(200);
    await act(async () => announce({ type: 'page-opened', page: 'tasks' }));
    for (let step = 0; step < 40; step += 1) {
      await pass(100);
      expect(place()).toEqual(home);
    }
  });

  it('plays catch, keeps score and hands the focus back', async () => {
    await render();
    await pass(100);
    await act(async () => handle().click());
    await act(async () => button('Play catch')!.click());
    await pass(50);
    expect(mode()).toBe('playing');
    const spark = query<HTMLButtonElement>('.companion-spark')!;
    expect(spark.hidden).toBe(false);
    expect(document.activeElement).toBe(spark);
    await act(async () => spark.click());
    expect(query('.companion-score')?.textContent).toContain('You 1');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(query('.companion-score')).toBeNull();
    expect(spark.hidden).toBe(true);
    expect(query('[role="status"]')?.textContent).toMatch(/^You 1, BLIP \d/);
  });

  it('ends the game by itself after its time', async () => {
    await render();
    await act(async () => handle().click());
    await act(async () => button('Play catch')!.click());
    await pass(20_200);
    expect(query('.companion-score')).toBeNull();
    expect(mode()).not.toBe('playing');
  });

  it('offers no game when games are off or a meeting is on', async () => {
    await render(['in-meeting']);
    await pass(100);
    await act(async () => handle().click());
    expect(button('Play catch')).toBeUndefined();
    await render([]);
    await act(async () => preferences.set({ games: false }));
    await act(async () => handle().click());
    await pass(50);
    expect(button('Play catch')).toBeUndefined();
  });

  it('starts something by itself only when that is allowed', async () => {
    await render();
    const seen = new Set<string | undefined>();
    const watch = async () => {
      seen.clear();
      for (let second = 0; second < 80; second += 1) {
        await pass(1_000);
        seen.add(mode());
      }
      return [...seen];
    };
    expect(await watch()).toEqual(['resting']);
    await act(async () => preferences.set({ spontaneous: true }));
    expect((await watch()).length).toBeGreaterThan(1);
    await render(['recording']);
    await pass(8_000);
    expect(await watch()).toEqual(['resting']);
  });

  it('stops drawing while the window is hidden', async () => {
    await render();
    await pass(1_000);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await act(async () =>
      document.dispatchEvent(new Event('visibilitychange')),
    );
    frames = 0;
    await pass(10_000);
    expect(frames).toBe(0);
    hidden.mockReturnValue(false);
    await act(async () =>
      document.dispatchEvent(new Event('visibilitychange')),
    );
    await pass(200);
    expect(frames).toBeGreaterThan(0);
  });

  it('holds still soon after the window loses the focus', async () => {
    await render();
    await act(async () => window.dispatchEvent(new Event('blur')));
    await pass(3_000);
    frames = 0;
    await pass(5_000);
    expect(frames).toBe(0);
    // It still shows what the app reports.
    await act(async () => announce({ type: 'results-ready' }));
    await pass(200);
    expect(mode()).toBe('reacting');
  });

  it('stands still with reduced motion, and still reacts', async () => {
    reducedMotion = true;
    preferences = store({ spontaneous: true });
    await render();
    await pass(1_000);
    const home = place();
    frames = 0;
    await pass(60_000);
    expect(frames).toBeLessThan(60);
    expect(mode()).toBe('resting');
    await act(async () => handle().click());
    expect(mode()).toBe('reacting');
    expect(button('Play catch')).toBeUndefined();
    await act(async () => announce({ type: 'page-opened', page: 'tasks' }));
    await pass(6_000);
    expect(mode()).toBe('resting');
    expect(place()).toEqual(home);
  });

  it('keeps inside a window that becomes smaller', async () => {
    await render();
    await pass(100);
    vi.stubGlobal('innerWidth', 360);
    vi.stubGlobal('innerHeight', 440);
    await act(async () => window.dispatchEvent(new Event('resize')));
    await pass(100);
    expect(place().x).toBeLessThan(360);
    expect(place().y).toBeLessThanOrEqual(440);
    expect(body().style.getPropertyValue('--blip-scale')).toBe('0.8');
  });

  it('takes only itself away when it fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.stubGlobal('matchMedia', () => {
      throw new Error('BLIP failed.');
    });
    await render();
    expect(layer()).toBeNull();
    await act(async () => button('Save')!.click());
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  describe('its settings', () => {
    const checkbox = (label: string) =>
      [...container.querySelectorAll('label')]
        .find((one) => one.textContent?.includes(label))!
        .querySelector('input')!;

    beforeEach(() =>
      act(async () =>
        root.render(
          <CompanionProvider preferences={preferences}>
            <CompanionSettings preferences={preferences} />
          </CompanionProvider>,
        ),
      ),
    );

    it('applies every choice at once', async () => {
      expect(container.textContent).toContain(
        'never listens to your microphone',
      );
      await act(async () => checkbox('Mini-games').click());
      expect(preferences.get().games).toBe(false);
      await act(async () => checkbox('Spontaneous').click());
      expect(preferences.get().spontaneous).toBe(true);
      await act(async () => checkbox('Show BLIP').click());
      expect(preferences.get().enabled).toBe(false);
      expect(layer()).toBeNull();
      expect(checkbox('Mini-games').disabled).toBe(true);
      expect(checkbox('Spontaneous').disabled).toBe(true);
      expect(button('Reset position')!.disabled).toBe(true);
      await act(async () => checkbox('Show BLIP').click());
      expect(layer()).not.toBeNull();
    });

    it('brings BLIP back to its corner', async () => {
      await pass(100);
      const home = place();
      await press('ArrowLeft', true);
      await press('ArrowLeft', true);
      await pass(100);
      expect(place().x).toBeLessThan(home.x - 150);
      await act(async () => button('Reset position')!.click());
      expect(preferences.get().spot).toBeNull();
      expect(container.textContent).toContain('BLIP is back in its corner.');
      await pass(8_000);
      expect(place()).toEqual(home);
    });
  });
});
