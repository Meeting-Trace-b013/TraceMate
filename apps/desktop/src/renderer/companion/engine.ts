import type { BlipFigureHandle } from './BlipFigure';
import type { CompanionHub } from './link';
import {
  activityOf,
  canPlay,
  initialCompanionState,
  inMeeting,
  perchOf,
  transition,
  type CompanionEvent,
  type CompanionState,
  type Mode,
  type Whim,
} from './machine';
import {
  bodyBox,
  clampPoint,
  climbStretch,
  controlBoxes,
  covers,
  defaultSpot,
  legDrop,
  nearestClear,
  perchPoint,
  pointFromSpot,
  safeArea,
  spotFromPoint,
  textBoxes,
  type Box,
  type Point,
  type Viewport,
} from './placement';
import {
  activityPoses,
  asleepPose,
  expressions,
  reactionPoses,
  type Channels,
  type Pose,
  type Stance,
} from './poses';
import type { CompanionPreferenceStore } from './preferences';
import { createRig, walkAt } from './rig';
import { joints } from './sprite';
import { createSpring, stepSpring } from './spring';
import {
  arrivedWithin,
  leapLeg,
  planClimb,
  planTrip,
  travelAt,
  type Leg,
  type TravelStep,
} from './travel';

/** What the React layer shows around the figure. */
export interface CompanionView {
  mode: Mode['name'];
  /** The side with more room for the small menu. */
  side: 'left' | 'right';
  canPlay: boolean;
  game: { player: number; blip: number; secondsLeft: number } | null;
  /** The last game's score, shown for a moment. */
  result: { player: number; blip: number } | null;
}

export interface CompanionElements {
  body: HTMLElement;
  handle: HTMLElement;
  figure: BlipFigureHandle;
  spark: HTMLElement;
}

export interface CompanionEngine {
  getView(): CompanionView;
  subscribe(listener: () => void): () => void;
  press(point: Point): void;
  dragTo(point: Point): void;
  /** Ends a press. True when BLIP was carried, so it was not a click. */
  release(): boolean;
  poke(): void;
  nudge(dx: number, dy: number): void;
  play(): void;
  stopGame(): void;
  catchSpark(): void;
  destroy(): void;
}

/** Frames a second while something moves, while calm, and in a nap. */
const fullFps = 60;
const calmFps = 24;
const napFps = 12;
/** In a window without focus BLIP finishes its movement, then holds still. */
const unfocusedMs = 1_600;
const checkMs = 600;
const napAfterMs = 150_000;
const firstWhimMs = 14_000;
const whimGapMs = [22_000, 48_000] as const;
/** Quiet time after a key press before BLIP starts anything by itself. */
const typingMs = 4_000;
/** After scrolling stops, BLIP steps off text that came to rest under it. */
const readingMs = 1_200;
/** Time to finish moving BLIP with the arrow keys. */
const nudgeMs = 1_500;
const dragThreshold = 5;
const pointerFreshMs = 4_000;
const wakeReach = 150;
const compactWidth = 720;
const resultMs = 4_500;
/** How much faster than a stroll BLIP goes home, and runs to good news. */
const homeSpeed = 1.5;
const cheerSpeed = 2.6;
/** A finished task's card first moves to its new column. */
const cardMoveMs = 250;

/** The held hand, from the feet, when nothing pulls. */
const grip = { x: 26, y: -46 };
const heldLift = 12;

const strollPose: Pose = { ...expressions.curious, tracks: false };
const cheerRunPose: Pose = { ...reactionPoses.relief, mouth: 'grin' };
const chasePose: Pose = {
  ...expressions.excited,
  channels: { browLAngle: -14, browRAngle: -14 },
  motion: 'breathe',
  effect: undefined,
};
const fastHeldPose: Pose = { ...expressions.dragged, effect: 'rush' };
const missedPose: Pose = { ...expressions.surprised, tracks: false };

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

const sparkReach = 46;
const sparkHalf = 22;
const dartSeconds = 0.32;

interface Game {
  player: number;
  blip: number;
  until: number;
  from: Point;
  to: Point;
  dartedAt: number;
  leavesAt: number;
  cheer: { pose: Pose; until: number } | null;
}

export function createCompanionEngine({
  window,
  hub,
  preferences,
  elements,
  random = Math.random,
}: {
  window: Window;
  hub: CompanionHub;
  preferences: CompanionPreferenceStore;
  elements: CompanionElements;
  random?: () => number;
}): CompanionEngine {
  const { document } = window;
  const listeners = new Set<() => void>();
  const rig = createRig(random);
  const reducedQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const now = () => window.performance.now();

  let state: CompanionState = initialCompanionState;
  let reduced = reducedQuery?.matches ?? false;
  let hidden = document.hidden;
  let focused = document.hasFocus();
  let destroyed = false;

  let viewport: Viewport = {
    width: window.innerWidth,
    height: window.innerHeight,
  };
  let scale = 1;
  let area: Box = safeArea(viewport, scale);
  let obstacles: Box[] = [];

  let position: Point = { x: 0, y: 0 };
  let turn = 0;
  let trip: {
    legs: Leg[];
    startedAt: number;
    phase: TravelStep['phase'];
  } | null = null;
  /** Where on its card BLIP sits, from the card's right edge. */
  let seat: number | null = null;
  let previous: { point: Point; lift: number } | null = null;
  const velocity = { x: 0, y: 0 };

  /** BLIP is falling the last bit after it was put down. */
  let fall = { lift: 0, speed: 0 };
  let pressed: { start: Point; point: Point } | null = null;
  const carried = {
    x: createSpring(0, 190, 15),
    y: createSpring(0, 190, 15),
  };
  let shakes: number[] = [];
  let lastPull = 0;

  let pointer: { point: Point; at: number } | null = null;
  let lastInput = now();
  let lastKey = Number.NEGATIVE_INFINITY;
  let lastScroll = Number.NEGATIVE_INFINITY;
  let glance = { x: 0, y: 0, until: 0 };
  let nextWhim = now() + firstWhimMs;
  let lastCheck = Number.NEGATIVE_INFINITY;
  let changedAt = now();
  let game: Game | null = null;
  let result: CompanionView['result'] = null;
  let resultUntil = 0;

  let lastFrame: number | null = null;
  let frame = 0;
  let timer = 0;
  let cardTimer = 0;

  let view: CompanionView = {
    mode: 'resting',
    side: 'left',
    canPlay: false,
    game: null,
    result: null,
  };

  // Layout ------------------------------------------------------------------

  function measure(): void {
    viewport = { width: window.innerWidth, height: window.innerHeight };
    scale = viewport.width < compactWidth ? 0.8 : 1;
    area = safeArea(viewport, scale);
    elements.body.style.setProperty('--blip-scale', String(scale));
  }

  function look(): void {
    obstacles = controlBoxes(document, viewport);
  }

  function ownPoint(): Point {
    return pointFromSpot(preferences.get().spot ?? defaultSpot, area);
  }

  /**
   * The words on screen, when BLIP has to keep off them: nobody chose its
   * place. Someone who put it on a text wanted it there.
   */
  function wordsToAvoid(): Box[] {
    return preferences.get().spot ? [] : textBoxes(document, viewport);
  }

  /** BLIP's own spot, or the nearest place that is not in the way. */
  function homePoint(): Point {
    const own = clampPoint(ownPoint(), area);
    const body = bodyBox(own, scale);
    const onControl = covers(body, obstacles);
    if (!onControl && !covers(body, wordsToAvoid())) return own;
    // It has to pick another place, so it keeps off the words as well.
    const busy = [...obstacles, ...textBoxes(document, viewport)];
    const clear = nearestClear(own, busy, area, scale);
    if (!onControl) return clear ?? own;
    return clear ?? nearestClear(own, obstacles, area, scale) ?? own;
  }

  function anchorBox(name: string): Box | null {
    const element = hub.anchor(name);
    if (!element?.isConnected) return null;
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 ? box : null;
  }

  // State -------------------------------------------------------------------

  function publish(): void {
    const next: CompanionView = {
      mode: state.mode.name,
      side: position.x > viewport.width / 2 ? 'left' : 'right',
      canPlay: !reduced && preferences.get().games && canPlay(state),
      game: game && {
        player: game.player,
        blip: game.blip,
        secondsLeft: Math.max(0, Math.ceil((game.until - now()) / 1_000)),
      },
      result,
    };
    if (JSON.stringify(next) === JSON.stringify(view)) return;
    view = next;
    for (const listener of listeners) listener();
  }

  function dispatch(event: CompanionEvent): void {
    if (destroyed) return;
    const before = state;
    state = transition(state, event, now());
    if (state === before) return;
    // The next pose needs a moment to arrive, even in an unfocused window.
    if (state.active !== before.active) changedAt = now();
    if (state.mode !== before.mode) enter(before.mode);
    publish();
    wake();
  }

  function enter(before: Mode): void {
    const { mode } = state;
    changedAt = now();
    trip = null;
    if (before.name === 'playing') game = null;
    if (!perchOf(mode)) seat = null;
    if (mode.name === 'playing') startGame(mode.until);
    // The next whim keeps its distance from whatever just happened.
    nextWhim = Math.max(nextWhim, now() + whimGapMs[0] / 2);
    if (mode.name !== 'moving') return;

    look();
    const legs = plan(mode.errand);
    if (!legs) {
      dispatch({ type: 'unreachable' });
      return;
    }
    // No legs means BLIP is already there.
    if (reduced || hidden || !legs.length) {
      const end = travelAt(legs, Number.POSITIVE_INFINITY);
      if (legs.length) {
        position = end.point;
        turn = end.turn;
      }
      dispatch({ type: 'arrived' });
      return;
    }
    trip = { legs, startedAt: now(), phase: 'walk' };
  }

  function plan(
    errand: Extract<Mode, { name: 'moving' }>['errand'],
  ): Leg[] | null {
    const goTo = (to: Point, speed = 1) =>
      turn === 0
        ? planTrip(position, to, speed)
        : [leapLeg(position, to, turn, 0)];
    switch (errand.to) {
      case 'home':
        return goTo(homePoint(), homeSpeed);
      case 'stroll': {
        const way = random() < 0.5 ? -1 : 1;
        for (const direction of [way, -way]) {
          const to = clampPoint(
            {
              x: position.x + direction * (70 + random() * 130),
              y: position.y,
            },
            area,
          );
          if (
            Math.abs(to.x - position.x) > 40 &&
            !covers(bodyBox(to, scale), obstacles)
          )
            return goTo(to);
        }
        return null;
      }
      case 'climb': {
        const wall = sidebarStretch();
        return wall && planClimb(position, wall);
      }
      case 'perch': {
        const card = anchorBox(errand.anchor);
        const to = card && perchPoint(card, obstacles, area, scale);
        if (!to) return null;
        seat = card.right - to.x;
        return goTo(to, errand.then === 'celebrate' ? cheerSpeed : 1);
      }
    }
  }

  function sidebarStretch() {
    const wall = anchorBox('wall:sidebar');
    // In a narrow window the sidebar is a bar across the top.
    return wall && wall.right < viewport.width / 2
      ? climbStretch(wall, obstacles, area, scale)
      : null;
  }

  // Game --------------------------------------------------------------------

  function sparkGoal(away: Point): Point {
    // Beside the sidebar, where BLIP's dark body would be hard to see.
    const wall = anchorBox('wall:sidebar');
    const left =
      wall && wall.right < viewport.width / 2
        ? Math.max(area.left, wall.right + sparkHalf)
        : area.left;
    let best = away;
    let bestDistance = -1;
    for (let attempt = 0; attempt < 14; attempt += 1) {
      const point = {
        x: left + random() * (area.right - left),
        y: area.top + random() * (area.bottom - area.top - 30),
      };
      const box = {
        left: point.x - sparkHalf,
        right: point.x + sparkHalf,
        top: point.y - sparkHalf,
        bottom: point.y + sparkHalf,
      };
      if (covers(box, obstacles)) continue;
      const room = Math.min(distance(point, away), distance(point, position));
      if (room > bestDistance) {
        best = point;
        bestDistance = room;
      }
      if (room > 220) break;
    }
    return best;
  }

  function startGame(until: number): void {
    look();
    const from = { x: position.x, y: position.y - 60 };
    game = {
      player: 0,
      blip: 0,
      until,
      from,
      to: sparkGoal(from),
      dartedAt: now(),
      leavesAt: now() + 2_000,
      cheer: null,
    };
    result = null;
  }

  function moveSpark(current: Game): void {
    current.from = sparkAt(current);
    current.to = sparkGoal(current.from);
    current.dartedAt = now();
    current.leavesAt = now() + 1_250 + random() * 900;
  }

  function sparkAt(current: Game): Point {
    const at = Math.min(1, (now() - current.dartedAt) / 1_000 / dartSeconds);
    const eased = 1 - (1 - at) ** 3;
    return {
      x: current.from.x + (current.to.x - current.from.x) * eased,
      y: current.from.y + (current.to.y - current.from.y) * eased,
    };
  }

  function score(by: 'player' | 'blip'): void {
    if (!game) return;
    game[by] += 1;
    game.cheer = {
      pose: by === 'blip' ? reactionPoses.celebrate : missedPose,
      until: now() + (by === 'blip' ? 800 : 620),
    };
    trip = null;
    moveSpark(game);
    publish();
    wake();
  }

  function finishGame(showScore: boolean): void {
    if (!game) return;
    const { player, blip } = game;
    if (showScore) {
      result = { player, blip };
      resultUntil = now() + resultMs;
    }
    dispatch({ type: 'game-over', won: blip > player });
  }

  function runGame(current: Game, time: number): void {
    if (time >= current.until) {
      finishGame(true);
      return;
    }
    if (time >= current.leavesAt) moveSpark(current);
    const spark = sparkAt(current);
    const hover = Math.sin(time / 160) * 4;
    elements.spark.style.transform = `translate(${spark.x.toFixed(1)}px, ${(spark.y + hover).toFixed(1)}px)`;
    if (current.cheer && time < current.cheer.until) return;
    current.cheer = null;
    if (trip) return;
    // BLIP jumps to where the spark is now, and the spark may leave first.
    const near = Math.hypot(
      position.x - spark.x,
      position.y - 44 * scale - spark.y,
    );
    if (near < sparkReach) {
      score('blip');
      return;
    }
    const to = clampPoint({ x: spark.x, y: spark.y + 44 * scale }, area);
    const legs = planTrip(position, to, 1.9);
    if (legs.length) trip = { legs, startedAt: time, phase: 'walk' };
  }

  // Frames ------------------------------------------------------------------

  /** Moves BLIP along its trip and says how its body should look. */
  function travel(time: number): TravelStep | null {
    if (!trip) return null;
    const step = travelAt(trip.legs, (time - trip.startedAt) / 1_000);
    if (step.phase === 'land' && trip.phase !== 'land') rig.kick('squash', 3.6);
    if (step.phase === 'air' && trip.phase !== 'air') rig.kick('squash', -2.6);
    trip.phase = step.phase;
    position = step.point;
    turn = step.turn;
    if (step.phase !== 'done') return step;
    trip = null;
    if (state.mode.name === 'moving') dispatch({ type: 'arrived' });
    return null;
  }

  function carry(seconds: number): { lift: number; pinned: Partial<Channels> } {
    const target = pressed!.point;
    carried.x.target = target.x - grip.x * scale;
    carried.y.target = target.y - (grip.y - heldLift) * scale;
    if (reduced) {
      carried.x.value = carried.x.target;
      carried.y.value = carried.y.target;
    } else {
      stepSpring(carried.x, seconds);
      stepSpring(carried.y, seconds);
    }
    position = clampPoint({ x: carried.x.value, y: carried.y.value }, area);
    const pull = Math.sign(velocity.x);
    if (Math.abs(velocity.x) > 420 && pull !== lastPull) {
      if (lastPull !== 0) shakes.push(now());
      lastPull = pull;
    }
    // The arm reaches from the shoulder to the pointer that holds its hand.
    const lean = Math.max(-32, Math.min(32, velocity.x * 0.045));
    const dx = (target.x - position.x) / scale - joints.shoulderR.x;
    const dy = (target.y - position.y) / scale + heldLift - joints.shoulderR.y;
    const length = joints.upperArm + joints.forearm;
    return {
      lift: heldLift,
      pinned: {
        armR: (Math.atan2(dx, dy) * 180) / Math.PI + lean,
        elbowR: 0,
        reachR: Math.max(0.8, Math.min(3.6, Math.hypot(dx, dy) / length)),
        tilt: lean,
      },
    };
  }

  function poseNow(step: TravelStep | null): { pose: Pose; stance: Stance } {
    const { mode } = state;
    const stance: Stance =
      step?.phase === 'gather'
        ? 'gather'
        : step?.phase === 'air'
          ? 'leap'
          : step
            ? 'run'
            : perchOf(mode)
              ? 'sit'
              : 'stand';
    switch (mode.name) {
      case 'held':
        return {
          pose:
            Math.hypot(velocity.x, velocity.y) > 620
              ? fastHeldPose
              : expressions.dragged,
          stance: 'stand',
        };
      case 'asleep':
        return { pose: asleepPose, stance: 'stand' };
      case 'reacting':
        // Sitting keeps the legs down. The arms still act the reaction.
        return { pose: reactionPoses[mode.reaction], stance: 'stand' };
      case 'pointing':
        return { pose: reactionPoses.notice, stance: 'stand' };
      case 'playing':
        return { pose: game?.cheer?.pose ?? chasePose, stance };
      case 'moving':
        return {
          pose:
            mode.errand.to === 'perch' && mode.errand.then === 'celebrate'
              ? cheerRunPose
              : strollPose,
          stance,
        };
      case 'perched':
        return { pose: expressions.curious, stance };
      case 'resting': {
        const activity = activityOf(state.active);
        return {
          pose:
            activity === 'none' ? expressions.curious : activityPoses[activity],
          stance,
        };
      }
    }
  }

  function towards(point: Point): { x: number; y: number } {
    const dx = point.x - (position.x + 2 * scale);
    const dy = point.y - (position.y - 36 * scale);
    const length = Math.hypot(dx, dy);
    const strength = Math.min(1, length / 70);
    return length < 1
      ? { x: 0, y: 0 }
      : { x: (dx / length) * strength, y: (dy / length) * strength };
  }

  function gaze(pose: Pose, time: number): Partial<Channels> {
    if (!pose.tracks) return {};
    let look: { x: number; y: number };
    if (pointer && time - pointer.at < pointerFreshMs)
      look = towards(pointer.point);
    else {
      // With nothing to watch, a short look around now and then.
      if (time > glance.until) {
        const looks = random() < 0.35;
        glance = {
          x: looks ? random() * 2 - 1 : 0,
          y: looks ? random() - 0.6 : 0,
          until: time + (looks ? 900 : 2_600) + random() * 1_800,
        };
      }
      look = glance;
    }
    return {
      gazeX: look.x,
      gazeY: look.y,
      faceX: look.x * 2,
      faceY: look.y * 1.2,
    };
  }

  function pointArm(anchor: string): Partial<Channels> {
    const box = anchorBox(anchor);
    if (!box) return {};
    const target = {
      x: (box.left + box.right) / 2,
      y: (box.top + box.bottom) / 2,
    };
    const left = target.x < position.x;
    const joint = left ? joints.shoulderL : joints.shoulderR;
    const dx = target.x - (position.x + joint.x * scale);
    const dy = target.y - (position.y + joint.y * scale);
    const angle = (Math.atan2(left ? -dx : dx, dy) * 180) / Math.PI;
    const look = towards(target);
    // The notice pose already holds both arms a little out.
    const rest = reactionPoses.notice.channels;
    return {
      ...(left
        ? { armL: angle - rest.armL, elbowL: -rest.elbowL, reachL: 0.9 }
        : { armR: angle - rest.armR, elbowR: -rest.elbowR, reachR: 0.9 }),
      gazeX: look.x,
      gazeY: look.y,
      faceX: look.x * 3,
      tilt: look.x * 4,
    };
  }

  function sit(anchor: string): void {
    const card = anchorBox(anchor);
    if (!card || seat === null) {
      dispatch({ type: 'unreachable' });
      return;
    }
    // The card carries BLIP along when the page scrolls or the list changes.
    const point = { x: card.right - seat, y: card.top + legDrop * scale };
    if (
      point.y < area.top ||
      point.y > area.bottom ||
      point.x < area.left ||
      point.x > area.right
    ) {
      dispatch({ type: 'unreachable' });
      return;
    }
    position = point;
  }

  function draw(time: number): void {
    const seconds =
      lastFrame === null ? 0 : Math.min(0.12, (time - lastFrame) / 1_000);
    lastFrame = time;
    dispatch({ type: 'tick' });
    if (time - lastCheck >= checkMs) {
      lastCheck = time;
      check(time);
    }
    if (game) runGame(game, time);
    const step = travel(time);
    const perch = perchOf(state.mode);
    if (perch) sit(perch);

    let lift = step?.lift ?? 0;
    let pinned: Partial<Channels> | undefined;
    if (state.mode.name === 'held' && pressed) {
      ({ lift, pinned } = carry(seconds));
    } else if (fall.lift > 0) {
      fall.speed += 900 * seconds;
      fall.lift = reduced ? 0 : Math.max(0, fall.lift - fall.speed * seconds);
      if (fall.lift === 0) rig.kick('squash', 4.2);
      lift = fall.lift;
    }

    if (previous && seconds > 0) {
      velocity.x = (position.x - previous.point.x) / seconds;
      velocity.y =
        (position.y - lift - (previous.point.y - previous.lift)) / seconds;
    } else velocity.x = velocity.y = 0;
    previous = { point: position, lift };

    const { pose, stance } = poseNow(step);
    const { mode } = state;
    const swing = perch && !reduced ? Math.sin(time / 320) * 13 : 0;
    const overlay: Partial<Channels> = {
      ...gaze(pose, time),
      ...(mode.name === 'pointing' ? pointArm(mode.anchor) : {}),
      ...(step?.phase === 'walk'
        ? walkAt(step.walked / 7, step.direction)
        : {}),
      ...(perch
        ? { legL: swing, legR: swing, shadow: stance === 'sit' ? 0 : -1 }
        : {}),
    };
    elements.figure.draw(
      rig.step(
        { pose, stance, overlay, pinned, velocity, lift, turn, still: reduced },
        seconds,
      ),
    );
    place();
    if (result && time > resultUntil) result = null;
    publish();
  }

  function place(): void {
    const { body, handle } = elements;
    body.style.transform = `translate(${position.x.toFixed(1)}px, ${position.y.toFixed(1)}px)`;
    body.style.visibility = 'visible';
    handle.style.rotate = turn === 0 ? '' : `${turn.toFixed(0)}deg`;
    // BLIP may cross a control on its way. The click goes to the control.
    const passing =
      state.mode.name === 'playing' ||
      (state.mode.name !== 'held' && !pressed && covers(torso(), obstacles));
    if (passing) body.dataset.passing = '';
    else delete body.dataset.passing;
  }

  /** The body without the legs, which may hang over a card's edge. */
  function torso(): Box {
    const box = bodyBox(position, scale);
    return { ...box, bottom: box.bottom - legDrop * scale };
  }

  /** The slower look at the page: controls, whims and naps. */
  function check(time: number): void {
    const { mode } = state;
    if (mode.name === 'held') return;
    const dialog = document.querySelector('dialog[open]') !== null;
    if (mode.name === 'playing') {
      if (dialog) finishGame(false);
      else look();
      return;
    }
    if (mode.name === 'moving') return;
    look();
    if (turn === 0 && time - lastKey > nudgeMs) {
      const covered = covers(torso(), obstacles);
      if (perchOf(mode)) {
        if (covered) dispatch({ type: 'unreachable' });
      } else {
        // Text that only scrolls past does not make BLIP move.
        const words = time - lastScroll > readingMs ? wordsToAvoid() : null;
        const own = clampPoint(ownPoint(), area);
        const freed =
          !state.away &&
          words !== null &&
          distance(own, position) > 24 &&
          !covers(bodyBox(own, scale), [...obstacles, ...words]);
        // With no clear place at all BLIP stays, and clicks pass through it.
        if (
          freed ||
          ((covered || covers(torso(), words ?? [])) &&
            distance(homePoint(), position) > arrivedWithin)
        )
          dispatch({ type: 'displaced' });
      }
    }
    if (state.mode.name !== 'resting' || !focused || reduced) return;
    if (time - lastInput > napAfterMs) {
      dispatch({ type: 'doze' });
      return;
    }
    if (
      preferences.get().spontaneous &&
      time >= nextWhim &&
      time - lastKey > typingMs &&
      !dialog &&
      !inMeeting(state) &&
      activityOf(state.active) === 'none'
    ) {
      nextWhim = time + whimGapMs[0] + random() * (whimGapMs[1] - whimGapMs[0]);
      dispatch({ type: 'whim', ...chooseWhim() });
    }
  }

  function chooseWhim(): { whim: Whim; anchor?: string } {
    const cards = hub.anchorNames().filter((name) => {
      const box = name.startsWith('card:') ? anchorBox(name) : null;
      return box !== null && perchPoint(box, obstacles, area, scale) !== null;
    });
    const options: { whim: Whim; anchor?: string }[] = [
      { whim: 'stroll' },
      { whim: 'stroll' },
      { whim: 'dance' },
      { whim: 'peek' },
      { whim: 'tease' },
    ];
    const card = cards[Math.floor(random() * cards.length)];
    if (card)
      options.push(
        { whim: 'perch', anchor: card },
        { whim: 'perch', anchor: card },
      );
    if (sidebarStretch()) options.push({ whim: 'climb' }, { whim: 'climb' });
    return options[Math.floor(random() * options.length)] ?? { whim: 'peek' };
  }

  // The loop ----------------------------------------------------------------

  /** Frames a second BLIP needs now. 0 means none until something happens. */
  function tempo(time: number): number {
    if (hidden) return 0;
    const { name } = state.mode;
    if (reduced) return name === 'held' ? fullFps : 0;
    const busy =
      name === 'held' ||
      name === 'moving' ||
      name === 'reacting' ||
      name === 'pointing' ||
      name === 'playing' ||
      fall.lift > 0;
    if (busy) return fullFps;
    const sinceChange = time - changedAt;
    if (!focused) return sinceChange < unfocusedMs ? fullFps : 0;
    if (sinceChange < 900) return fullFps;
    if (name === 'asleep') return napFps;
    return pointer && time - pointer.at < 500 ? fullFps : calmFps;
  }

  function cancelNext(): void {
    window.cancelAnimationFrame(frame);
    window.clearTimeout(timer);
    frame = 0;
    timer = 0;
  }

  function schedule(): void {
    cancelNext();
    if (destroyed || hidden) return;
    const time = now();
    const fps = tempo(time);
    if (fps >= fullFps) {
      frame = window.requestAnimationFrame(run);
    } else if (fps > 0) {
      timer = window.setTimeout(
        () => {
          frame = window.requestAnimationFrame(run);
        },
        1_000 / fps - 8,
      );
    } else {
      // Nothing moves. Only a pending end or a covered control needs a look.
      const { mode } = state;
      const until =
        'until' in mode ? mode.until - time : Number.POSITIVE_INFINITY;
      if (reduced)
        timer = window.setTimeout(
          run,
          Math.max(30, Math.min(until + 10, 1_500)),
        );
      lastFrame = null;
    }
  }

  function run(): void {
    if (destroyed || hidden) return;
    draw(now());
    schedule();
  }

  /** Something changed, so the next frame comes at once. */
  function wake(): void {
    if (destroyed || hidden || frame) return;
    cancelNext();
    frame = window.requestAnimationFrame(run);
  }

  // Window events -----------------------------------------------------------

  function onPointerMove(event: PointerEvent): void {
    const time = now();
    lastInput = time;
    pointer = { point: { x: event.clientX, y: event.clientY }, at: time };
    if (
      state.mode.name === 'asleep' &&
      Math.hypot(event.clientX - position.x, event.clientY - position.y + 40) <
        wakeReach
    )
      dispatch({ type: 'rouse' });
  }

  function onKeyDown(event: KeyboardEvent): void {
    lastInput = lastKey = now();
    if (event.key === 'Escape') finishGame(true);
  }

  function onScroll(): void {
    lastInput = lastScroll = now();
    // Controls that scrolled under BLIP are found at the next look.
    if (perchOf(state.mode)) wake();
  }

  function onResize(): void {
    measure();
    look();
    if (state.mode.name === 'resting' || state.mode.name === 'asleep')
      position = homePoint();
    else position = clampPoint(position, area);
    if (state.mode.name === 'moving') dispatch({ type: 'unreachable' });
    previous = null;
    wake();
  }

  function onVisibility(): void {
    hidden = document.hidden;
    if (hidden) {
      finishGame(false);
      cancelNext();
      lastFrame = null;
      previous = null;
      return;
    }
    changedAt = lastInput = now();
    wake();
  }

  function onFocus(): void {
    focused = true;
    changedAt = lastInput = now();
    wake();
  }

  function onBlur(): void {
    focused = false;
    changedAt = now();
    finishGame(false);
    wake();
  }

  function onReduced(): void {
    reduced = reducedQuery?.matches ?? false;
    if (reduced) finishGame(false);
    if (state.mode.name === 'moving') dispatch({ type: 'unreachable' });
    turn = 0;
    changedAt = now();
    publish();
    wake();
  }

  let spot = preferences.get().spot;
  function onPreferences(): void {
    const next = preferences.get();
    if (!next.games) finishGame(false);
    if (next.spot !== spot) {
      spot = next.spot;
      // Reset in Settings. A spot saved by a drop is where BLIP already is.
      if (spot === null) dispatch({ type: 'displaced' });
    }
    publish();
    wake();
  }

  function saveSpot(): void {
    look();
    const clear = nearestClear(position, obstacles, area, scale) ?? position;
    spot = spotFromPoint(clear, area);
    preferences.set({ spot });
  }

  const passive = { passive: true } as const;
  window.addEventListener('pointermove', onPointerMove, passive);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('scroll', onScroll, { passive: true, capture: true });
  window.addEventListener('resize', onResize);
  window.addEventListener('focus', onFocus);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisibility);
  reducedQuery?.addEventListener('change', onReduced);
  const stopPreferences = preferences.subscribe(onPreferences);

  measure();
  look();
  position = homePoint();
  const stopListening = hub.listen({
    condition: (condition, active) =>
      dispatch({ type: 'condition', condition, active }),
    moment(moment) {
      const tell = () => dispatch({ type: 'moment', moment });
      if (moment.type !== 'task-completed') return tell();
      window.clearTimeout(cardTimer);
      cardTimer = window.setTimeout(tell, cardMoveMs);
    },
  });
  publish();
  wake();

  return {
    getView: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    press(point) {
      if (state.mode.name === 'playing') return;
      pressed = { start: point, point };
      shakes = [];
      lastPull = 0;
      // A small give under the finger, before it is a click or a drag.
      rig.kick('squash', 2.4);
      changedAt = now();
      wake();
    },
    dragTo(point) {
      if (!pressed) return;
      pressed.point = point;
      if (state.mode.name === 'held') return;
      const moved = Math.hypot(
        point.x - pressed.start.x,
        point.y - pressed.start.y,
      );
      if (moved < dragThreshold) return;
      carried.x.value = position.x;
      carried.y.value = position.y;
      carried.x.velocity = carried.y.velocity = 0;
      turn = 0;
      dispatch({ type: 'grab' });
    },
    release() {
      pressed = null;
      if (state.mode.name !== 'held') return false;
      const recent = shakes.filter((at) => now() - at < 1_400).length;
      fall = { lift: heldLift, speed: 0 };
      saveSpot();
      dispatch({ type: 'drop', shaken: recent >= 4 });
      return true;
    },
    poke() {
      lastInput = now();
      dispatch({ type: 'poke' });
    },
    nudge(dx, dy) {
      if (state.mode.name === 'playing' || state.mode.name === 'held') return;
      dispatch({ type: 'nudge' });
      position = clampPoint({ x: position.x + dx, y: position.y + dy }, area);
      turn = 0;
      spot = spotFromPoint(position, area);
      preferences.set({ spot });
      if (dx !== 0) rig.kick('tilt', Math.sign(dx) * 60);
      changedAt = now();
      wake();
    },
    play() {
      if (!reduced && preferences.get().games) dispatch({ type: 'play' });
    },
    stopGame: () => finishGame(true),
    catchSpark: () => score('player'),
    destroy() {
      destroyed = true;
      cancelNext();
      window.clearTimeout(cardTimer);
      stopListening();
      stopPreferences();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onResize);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      reducedQuery?.removeEventListener('change', onReduced);
      listeners.clear();
    },
  };
}
