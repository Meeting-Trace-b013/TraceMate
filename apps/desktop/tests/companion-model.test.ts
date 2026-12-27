import { describe, expect, it, vi } from 'vitest';
import {
  createCompanionHub,
  type CompanionListener,
} from '../src/renderer/companion/link';
import {
  activityOf,
  canPlay,
  conditions,
  gameMs,
  initialCompanionState,
  perchMs,
  pointMs,
  reviewAnchor,
  transition,
  type CompanionEvent,
  type CompanionState,
} from '../src/renderer/companion/machine';
import {
  bodyBox,
  clampPoint,
  climbStretch,
  covers,
  nearestClear,
  perchPoint,
  pointFromSpot,
  safeArea,
  spotFromPoint,
  type Box,
} from '../src/renderer/companion/placement';
import {
  activityPoses,
  asleepPose,
  expressions,
  reactionPoses,
  restChannels,
  type Pose,
} from '../src/renderer/companion/poses';
import {
  companionPreferenceKey,
  createPreferenceStore,
  defaultCompanionPreferences,
  parseCompanionPreferences,
} from '../src/renderer/companion/preferences';
import {
  createRig,
  partStates,
  stillFrame,
  type RigInput,
} from '../src/renderer/companion/rig';
import {
  planClimb,
  planTrip,
  travelAt,
  type Leg,
} from '../src/renderer/companion/travel';

/** Runs events one after another at the same moment. */
function after(
  events: CompanionEvent[],
  from: CompanionState = initialCompanionState,
  now = 0,
): CompanionState {
  return events.reduce((state, event) => transition(state, event, now), from);
}

const on = (condition: (typeof conditions)[number]): CompanionEvent => ({
  type: 'condition',
  condition,
  active: true,
});
const off = (condition: (typeof conditions)[number]): CompanionEvent => ({
  type: 'condition',
  condition,
  active: false,
});

describe('what BLIP does (FE-10)', () => {
  it('shows recording before every other state, and quiet while paused', () => {
    const activity = (...active: (typeof conditions)[number][]) =>
      activityOf(new Set(active));
    expect(activity()).toBe('none');
    expect(activity('review-pending')).toBe('none');
    expect(activity('processing')).toBe('thinking');
    expect(activity('in-meeting', 'processing')).toBe('listening');
    expect(activity('in-meeting', 'recording-paused')).toBe('quiet');
    expect(activity('in-meeting', 'recording', 'processing')).toBe('recording');
  });

  it.each([
    [{ type: 'meeting-ended' }, 'complete'],
    [{ type: 'results-ready' }, 'celebrate'],
    [{ type: 'processing-failed' }, 'comfort'],
    [{ type: 'task-completed' }, 'celebrate'],
    [{ type: 'page-opened', page: 'tasks' }, 'thrill'],
    [{ type: 'page-opened', page: 'a page added later' }, 'peek'],
  ] as const)('reacts to %o, then rests', (moment, reaction) => {
    const state = after([{ type: 'moment', moment }]);
    expect(state.mode).toMatchObject({ name: 'reacting', reaction });
    expect(transition(state, { type: 'tick' }, 10_000).mode.name).toBe(
      'resting',
    );
  });

  it('runs to a finished task, celebrates on its card and goes home', () => {
    const anchor = 'card:task:1';
    let state = after([
      { type: 'moment', moment: { type: 'task-completed', anchor } },
    ]);
    expect(state.mode).toEqual({
      name: 'moving',
      errand: { to: 'perch', anchor, then: 'celebrate' },
    });
    state = transition(state, { type: 'arrived' }, 1_000);
    expect(state.mode).toMatchObject({ reaction: 'celebrate', perch: anchor });
    state = transition(state, { type: 'tick' }, 9_000);
    expect(state.mode).toEqual({ name: 'moving', errand: { to: 'home' } });
    state = transition(state, { type: 'arrived' }, 10_000);
    expect(state).toMatchObject({ away: false, mode: { name: 'resting' } });
  });

  it('celebrates where it stands when the card cannot be reached', () => {
    const state = after([
      {
        type: 'moment',
        moment: { type: 'task-completed', anchor: 'card:task:1' },
      },
      { type: 'unreachable' },
    ]);
    expect(state.mode).toMatchObject({ reaction: 'celebrate' });
    expect(state.mode).not.toHaveProperty('perch');
  });

  it('starts nothing by itself in a meeting or while work is processed', () => {
    for (const condition of [
      'in-meeting',
      'recording',
      'recording-paused',
      'processing',
    ] as const) {
      const state = after([on(condition)]);
      for (const whim of ['stroll', 'climb', 'perch', 'dance'] as const)
        expect(transition(state, { type: 'whim', whim }, 0)).toBe(state);
      expect(transition(state, { type: 'doze' }, 0)).toBe(state);
    }
    // Good news in a meeting stays in place too.
    expect(
      after([
        on('recording'),
        {
          type: 'moment',
          moment: { type: 'task-completed', anchor: 'card:task:1' },
        },
      ]).mode.name,
    ).toBe('reacting');
  });

  it('ends a game and a nap when a meeting starts', () => {
    const playing = after([{ type: 'play' }]);
    expect(playing.mode).toEqual({ name: 'playing', until: gameMs });
    const joined = transition(playing, on('in-meeting'), 100);
    expect(joined.mode).toEqual({ name: 'moving', errand: { to: 'home' } });
    expect(canPlay(joined)).toBe(false);
    expect(transition(joined, { type: 'play' }, 100)).toBe(joined);

    const napping = after([{ type: 'doze' }, { type: 'tick' }], undefined, 0);
    const asleep = transition(napping, { type: 'tick' }, 5_000);
    expect(asleep.mode.name).toBe('asleep');
    expect(transition(asleep, on('recording'), 5_000).mode).toMatchObject({
      reaction: 'wake',
    });
  });

  it('points at waiting reviews once, and never in a meeting', () => {
    const pointing = after([on('review-pending')]);
    expect(pointing.mode).toEqual({
      name: 'pointing',
      anchor: reviewAnchor,
      until: pointMs,
    });
    const rested = transition(pointing, { type: 'tick' }, pointMs);
    expect(rested.mode.name).toBe('resting');
    expect(transition(rested, on('review-pending'), pointMs)).toBe(rested);
    expect(after([on('in-meeting'), on('review-pending')]).mode.name).toBe(
      'resting',
    );
  });

  it('keeps news for later while it is held, then shows it', () => {
    const held = after([
      { type: 'grab' },
      { type: 'moment', moment: { type: 'results-ready' } },
    ]);
    expect(held.mode.name).toBe('held');
    expect(after([{ type: 'drop', shaken: true }], held).mode).toMatchObject({
      reaction: 'celebrate',
    });
    // Without news, how it was carried decides.
    const drop = (shaken: boolean) =>
      after([{ type: 'grab' }, { type: 'drop', shaken }]).mode;
    expect(drop(true)).toMatchObject({ reaction: 'dizzy' });
    expect(drop(false)).toMatchObject({ reaction: 'relief' });
  });

  it('answers repeated clicks in different ways and wakes on a click', () => {
    let state = initialCompanionState;
    const seen: string[] = [];
    for (let click = 0; click < 4; click += 1) {
      state = transition(state, { type: 'poke' }, click * 500);
      if (state.mode.name === 'reacting') seen.push(state.mode.reaction);
    }
    expect(seen).toEqual(['giggle', 'tease', 'startle', 'thrill']);
    const asleep: CompanionState = {
      ...initialCompanionState,
      mode: { name: 'asleep' },
    };
    expect(transition(asleep, { type: 'poke' }, 0).mode).toMatchObject({
      reaction: 'wake',
    });
  });

  it('leaves a card that goes away, and after a while by itself', () => {
    const sitting = after([
      { type: 'whim', whim: 'perch', anchor: 'card:meeting:1' },
      { type: 'arrived' },
    ]);
    expect(sitting.mode).toMatchObject({ name: 'perched', until: perchMs });
    const home = { name: 'moving', errand: { to: 'home' } };
    expect(after([{ type: 'unreachable' }], sitting).mode).toEqual(home);
    expect(after([{ type: 'tick' }], sitting, perchMs).mode).toEqual(home);
  });

  it('ignores an unchanged condition, so nothing restarts', () => {
    const state = after([on('processing')]);
    expect(transition(state, on('processing'), 5)).toBe(state);
    expect(transition(state, off('recording'), 5)).toBe(state);
  });
});

describe('where BLIP may be (FE-10)', () => {
  const viewport = { width: 900, height: 608 };
  const area = safeArea(viewport, 1);
  const button: Box = { left: 780, top: 540, right: 890, bottom: 600 };

  it.each([
    [900, 608, 1],
    [360, 440, 0.8],
    [2560, 1440, 1],
    [40, 30, 0.8],
  ])('stays inside a %i × %i window', (width, height, scale) => {
    const bounds = safeArea({ width, height }, scale);
    expect(bounds.right).toBeGreaterThanOrEqual(bounds.left);
    expect(bounds.bottom).toBeGreaterThanOrEqual(bounds.top);
    for (const point of [
      { x: -500, y: -500 },
      { x: 9_999, y: 9_999 },
    ]) {
      const inside = clampPoint(point, bounds);
      expect(clampPoint(inside, bounds)).toEqual(inside);
      if (width > 100) {
        const body = bodyBox(inside, scale);
        expect(body.left).toBeGreaterThanOrEqual(0);
        expect(body.top).toBeGreaterThanOrEqual(0);
        expect(body.right).toBeLessThanOrEqual(width);
        expect(body.bottom).toBeLessThanOrEqual(height);
      }
    }
  });

  it('keeps a saved place in proportion when the window changes', () => {
    const spot = spotFromPoint({ x: area.right, y: area.top }, area);
    const small = safeArea({ width: 360, height: 440 }, 0.8);
    expect(pointFromSpot(spot, small)).toEqual({
      x: small.right,
      y: small.top,
    });
  });

  it('moves to the nearest place that covers no control', () => {
    const wanted = pointFromSpot({ x: 1, y: 1 }, area);
    expect(covers(bodyBox(wanted, 1), [button])).toBe(true);
    const clear = nearestClear(wanted, [button], area, 1)!;
    expect(covers(bodyBox(clear, 1), [button])).toBe(false);
    expect(Math.hypot(clear.x - wanted.x, clear.y - wanted.y)).toBeLessThan(
      130,
    );
    const everything = [{ left: 0, top: 0, right: 900, bottom: 608 }];
    expect(nearestClear(wanted, everything, area, 1)).toBeNull();
  });

  it('sits on a card beside its button, not over a control', () => {
    const card: Box = { left: 300, top: 300, right: 860, bottom: 380 };
    const above: Box = { left: 740, top: 230, right: 860, bottom: 290 };
    const seat = perchPoint(card, [above], area, 1)!;
    expect(seat.x + 27).toBeLessThanOrEqual(above.left);
    expect(perchPoint({ ...card, top: 20 }, [], area, 1)).toBeNull();
  });

  it('climbs only the clear part of the sidebar', () => {
    const wall: Box = { left: 0, top: 10, right: 262, bottom: 598 };
    const beside: Box = { left: 270, top: 0, right: 500, bottom: 200 };
    const stretch = climbStretch(wall, [beside], area, 1)!;
    expect(stretch.x).toBe(262);
    expect(stretch.from).toBeGreaterThan(200);
    expect(
      climbStretch(wall, [{ ...beside, bottom: 520 }], area, 1),
    ).toBeNull();
  });
});

describe('how BLIP travels (FE-10)', () => {
  const total = (legs: Leg[]) =>
    legs.reduce((sum, leg) => sum + leg.seconds, 0);

  it.each([
    [{ x: 100, y: 500 }],
    [{ x: 640, y: 500 }],
    [{ x: 600, y: 200 }],
    [{ x: 820, y: 560 }],
  ])('moves without a jump in its path to %o', (to) => {
    const from = { x: 500, y: 500 };
    const legs = planTrip(from, to);
    let last = travelAt(legs, 0);
    expect(last.point).toEqual(from);
    for (let at = 0; at <= total(legs) + 0.1; at += 1 / 60) {
      const step = travelAt(legs, at);
      expect(
        Math.hypot(step.point.x - last.point.x, step.point.y - last.point.y),
      ).toBeLessThan(18);
      expect(step.lift).toBeGreaterThanOrEqual(0);
      last = step;
    }
    expect(last).toMatchObject({ phase: 'done', point: to, lift: 0, turn: 0 });
  });

  it('gathers before a leap and lands after it', () => {
    const legs = planTrip({ x: 100, y: 500 }, { x: 150, y: 300 });
    const phases = new Set<string>();
    for (let at = 0; at <= total(legs) + 0.1; at += 1 / 120)
      phases.add(travelAt(legs, at).phase);
    expect([...phases]).toEqual(['gather', 'air', 'land', 'done']);
  });

  it('needs no trip to where it already is', () => {
    expect(planTrip({ x: 5, y: 5 }, { x: 6, y: 6 })).toEqual([]);
  });

  it('turns onto the sidebar and stays turned while it climbs', () => {
    const legs = planClimb({ x: 800, y: 598 }, { x: 262, from: 220, to: 560 });
    const end = travelAt(legs, Number.POSITIVE_INFINITY);
    expect(end).toMatchObject({ point: { x: 262, y: 220 }, turn: 90 });
  });
});

describe('BLIP’s body (FE-10)', () => {
  const poses: [string, Pose][] = [
    ...Object.entries(expressions),
    ...Object.entries(activityPoses),
    ...Object.entries(reactionPoses),
    ['asleep', asleepPose],
  ];
  const input = (pose: Pose, over: Partial<RigInput> = {}): RigInput => ({
    pose,
    stance: 'stand',
    overlay: {},
    velocity: { x: 0, y: 0 },
    lift: 0,
    turn: 0,
    still: false,
    ...over,
  });

  it('has a different face or body for each required expression', () => {
    const shown = Object.values(expressions).map(
      (pose) =>
        JSON.stringify(partStates(stillFrame(pose))) + pose.eyes + pose.mouth,
    );
    expect(Object.keys(expressions)).toEqual(
      expect.arrayContaining([
        'curious',
        'happy',
        'cheeky',
        'surprised',
        'sleepy',
        'thinking',
        'sad',
        'excited',
        'dragged',
      ]),
    );
    expect(new Set(shown).size).toBe(shown.length);
  });

  it.each(poses)(
    'draws %s with real numbers at every moment',
    (_name, pose) => {
      const rig = createRig(() => 0.5);
      for (let frame = 0; frame < 120; frame += 1) {
        const parts = partStates(rig.step(input(pose), 1 / 30));
        for (const { transform = '', opacity = 1 } of Object.values(parts)) {
          expect(transform).not.toMatch(/NaN|Infinity|undefined/);
          expect(opacity).toBeGreaterThanOrEqual(0);
          expect(opacity).toBeLessThanOrEqual(1);
        }
      }
    },
  );

  it('changes pose through frames in between, not at once', () => {
    const rig = createRig(() => 0.5);
    rig.step(input(expressions.curious), 1 / 60);
    const raised = expressions.happy.channels.armL!;
    const first = rig.step(input(expressions.happy), 1 / 60).channels.armL;
    expect(Math.abs(first - raised)).toBeGreaterThan(20);
    let armL = first;
    for (let frame = 0; frame < 90; frame += 1)
      armL = rig.step(input(expressions.happy), 1 / 60).channels.armL;
    expect(Math.abs(armL - raised)).toBeLessThan(30);
  });

  it('blinks by itself, and holds one still pose for reduced motion', () => {
    const rig = createRig(() => 0.5);
    let least = 1;
    for (let frame = 0; frame < 60 * 8; frame += 1)
      least = Math.min(
        least,
        rig.step(input(expressions.curious), 1 / 60).channels.lids,
      );
    expect(least).toBeLessThan(0.4);

    const still = () =>
      JSON.stringify(
        partStates(rig.step(input(expressions.happy, { still: true }), 1 / 60)),
      );
    const one = still();
    for (let frame = 0; frame < 60 * 8; frame += 1) expect(still()).toBe(one);
  });

  it('lets the loose pixels trail a moving body', () => {
    const rig = createRig(() => 0.5);
    let frame = rig.step(input(expressions.dragged), 1 / 60);
    for (let count = 0; count < 120; count += 1)
      frame = rig.step(
        input(expressions.dragged, { velocity: { x: 200, y: 0 } }),
        1 / 60,
      );
    expect(frame.pixels.spark.x).toBeLessThan(frame.pixels.big.x);
    expect(frame.pixels.big.x).toBeLessThan(0);
  });

  it('rests with its arms down', () => {
    expect(
      stillFrame({ ...expressions.curious, channels: {} }).channels,
    ).toEqual(restChannels);
  });
});

describe('BLIP’s settings (FE-10)', () => {
  function storage(initial: Record<string, string> = {}) {
    const values = new Map(Object.entries(initial));
    return {
      values,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    };
  }

  it('remembers every choice for the next start', () => {
    const local = storage();
    const store = createPreferenceStore(() => local);
    expect(store.get()).toEqual(defaultCompanionPreferences);
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    store.set({ games: false, spot: { x: 0.25, y: 0.5 } });
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    store.set({ enabled: false });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(createPreferenceStore(() => local).get()).toEqual({
      enabled: false,
      spontaneous: true,
      games: false,
      spot: { x: 0.25, y: 0.5 },
    });
    expect([...local.values.keys()]).toEqual([companionPreferenceKey]);
  });

  it.each([
    null,
    '',
    '{',
    '[]',
    '7',
    'null',
    '{"enabled":"no","spot":{"x":4,"y":0}}',
    '{"spot":{"x":null,"y":0.5},"games":0}',
  ])('falls back for the stored text %s', (text) => {
    expect(parseCompanionPreferences(text)).toEqual(
      defaultCompanionPreferences,
    );
  });

  it('keeps the valid choices beside a damaged one', () => {
    expect(
      parseCompanionPreferences('{"enabled":false,"games":3,"spot":7}'),
    ).toEqual({ ...defaultCompanionPreferences, enabled: false });
  });

  it('still works when storage is not available', () => {
    const store = createPreferenceStore(() => {
      throw new Error('Storage is blocked.');
    });
    store.set({ spontaneous: false });
    expect(store.get().spontaneous).toBe(false);
  });
});

describe('the link from the app (FE-10)', () => {
  function listener() {
    return {
      condition: vi.fn<CompanionListener['condition']>(),
      moment: vi.fn<CompanionListener['moment']>(),
    };
  }

  it('holds a condition until its last holder lets go', () => {
    const hub = createCompanionHub();
    const heard = listener();
    const first = hub.hold('processing');
    hub.listen(heard);
    // A companion turned on later hears what already holds.
    expect(heard.condition.mock.calls).toEqual([['processing', true]]);
    const second = hub.hold('processing');
    first();
    first();
    expect(heard.condition).toHaveBeenCalledTimes(1);
    second();
    expect(heard.condition).toHaveBeenLastCalledWith('processing', false);
  });

  it('says nothing after the listener stops', () => {
    const hub = createCompanionHub();
    const heard = listener();
    hub.listen(heard)();
    hub.announce({ type: 'results-ready' });
    hub.hold('recording');
    expect(heard.moment).not.toHaveBeenCalled();
    expect(heard.condition).not.toHaveBeenCalled();
  });

  it('finds the newest element under a name while two are mounted', () => {
    const hub = createCompanionHub();
    const [old, moved] = [{}, {}] as [HTMLElement, HTMLElement];
    const removeOld = hub.register('card:task:1', old);
    const removeMoved = hub.register('card:task:1', moved);
    expect(hub.anchor('card:task:1')).toBe(moved);
    removeOld();
    expect(hub.anchor('card:task:1')).toBe(moved);
    removeMoved();
    expect(hub.anchor('card:task:1')).toBeNull();
    expect(hub.anchorNames()).toEqual([]);
  });
});
