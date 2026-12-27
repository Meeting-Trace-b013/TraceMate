import type { Reaction } from './poses';

/**
 * What BLIP does, as a pure state machine. The engine sends events and draws
 * the resulting mode. Nothing here reads the clock, the page or chance, so
 * the same events always give the same behavior.
 */

/** What the app is doing now. The app sets and clears these. */
export const conditions = [
  'in-meeting',
  'recording',
  'recording-paused',
  'processing',
  'review-pending',
] as const;
export type Condition = (typeof conditions)[number];

/** Something that happened once. */
export type Moment =
  | { type: 'meeting-ended' }
  | { type: 'results-ready' }
  | { type: 'processing-failed' }
  | { type: 'task-completed'; anchor?: string }
  | { type: 'page-opened'; page: string };

export type Activity =
  'none' | 'listening' | 'recording' | 'quiet' | 'thinking';

/** Where BLIP is going, and what it does on arrival. */
export type Errand =
  | { to: 'home' }
  | { to: 'stroll' }
  | { to: 'climb' }
  | { to: 'perch'; anchor: string; then: 'sit' | 'celebrate' };

export type Mode =
  | { name: 'resting' }
  | { name: 'moving'; errand: Errand }
  | { name: 'perched'; anchor: string; until: number }
  | { name: 'pointing'; anchor: string; until: number }
  | { name: 'reacting'; reaction: Reaction; until: number; perch?: string }
  | { name: 'held'; since: number }
  | { name: 'asleep' }
  | { name: 'playing'; until: number };

export interface CompanionState {
  active: ReadonlySet<Condition>;
  mode: Mode;
  /** BLIP stands somewhere other than its own spot. */
  away: boolean;
  /** A reaction that waits until BLIP is put down or the game ends. */
  waiting: Reaction | null;
  pokes: { count: number; last: number };
}

export type Whim =
  'stroll' | 'climb' | 'perch' | 'dance' | 'peek' | 'tease' | 'giggle';

export type CompanionEvent =
  | { type: 'tick' }
  | { type: 'condition'; condition: Condition; active: boolean }
  | { type: 'moment'; moment: Moment }
  | { type: 'poke' }
  | { type: 'grab' }
  | { type: 'drop'; shaken: boolean }
  /** Moved with the arrow keys. */
  | { type: 'nudge' }
  | { type: 'arrived' }
  /** The place is gone, hidden, or would cover a control. */
  | { type: 'unreachable' }
  /** A control is under BLIP, or its own spot changed. */
  | { type: 'displaced' }
  | { type: 'whim'; whim: Whim; anchor?: string }
  | { type: 'doze' }
  | { type: 'rouse' }
  | { type: 'play' }
  | { type: 'game-over'; won: boolean };

export const gameMs = 20_000;
export const perchMs = 14_000;
export const pointMs = 2_600;
/** Clicks closer together than this count as one burst. */
const pokeBurstMs = 1_300;

const reactionMs: Record<Reaction, number> = {
  greet: 1_900,
  giggle: 1_860,
  tease: 1_900,
  startle: 1_300,
  thrill: 2_000,
  relief: 1_100,
  dizzy: 1_800,
  celebrate: 3_000,
  complete: 2_800,
  comfort: 3_200,
  yawn: 1_700,
  wake: 1_100,
  ponder: 2_600,
  peek: 1_700,
  dance: 3_000,
  notice: 2_200,
};

/** What a page brings out in BLIP when it opens. */
const pageMood: Record<string, Reaction> = {
  projects: 'greet',
  'archived-projects': 'peek',
  privacy: 'peek',
  'app-settings': 'greet',
  'project-settings': 'ponder',
  meetings: 'peek',
  tasks: 'thrill',
  insights: 'ponder',
  members: 'greet',
  join: 'notice',
  finalize: 'ponder',
  results: 'peek',
};

/** The anchor on Insights in the sidebar, where review items wait. */
export const reviewAnchor = 'nav:insights';

export const initialCompanionState: CompanionState = {
  active: new Set(),
  mode: { name: 'resting' },
  away: false,
  waiting: null,
  pokes: { count: 0, last: Number.NEGATIVE_INFINITY },
};

/** Recording comes first, so BLIP never looks idle while it runs. */
export function activityOf(active: ReadonlySet<Condition>): Activity {
  if (active.has('recording')) return 'recording';
  if (active.has('recording-paused')) return 'quiet';
  if (active.has('in-meeting')) return 'listening';
  if (active.has('processing')) return 'thinking';
  return 'none';
}

/** In a meeting BLIP stays in its place and starts nothing by itself. */
export function inMeeting(state: CompanionState): boolean {
  return (
    state.active.has('in-meeting') ||
    state.active.has('recording') ||
    state.active.has('recording-paused')
  );
}

export function canPlay(state: CompanionState): boolean {
  return (
    !inMeeting(state) &&
    state.mode.name !== 'held' &&
    state.mode.name !== 'playing'
  );
}

function react(
  state: CompanionState,
  reaction: Reaction,
  now: number,
  perch?: string,
): CompanionState {
  return {
    ...state,
    waiting: null,
    mode: {
      name: 'reacting',
      reaction,
      until: now + reactionMs[reaction],
      ...(perch ? { perch } : {}),
    },
  };
}

function go(state: CompanionState, errand: Errand): CompanionState {
  // Until it is home again, so an interrupted trip still ends there.
  return { ...state, away: true, mode: { name: 'moving', errand } };
}

/** After anything ends: do what waited, walk back, or rest. */
function settle(state: CompanionState, now: number): CompanionState {
  if (state.waiting) return react(state, state.waiting, now);
  if (state.away) return go(state, { to: 'home' });
  return { ...state, mode: { name: 'resting' } };
}

/** BLIP is busy with the person: what the app reports has to wait. */
function occupied(mode: Mode): boolean {
  return mode.name === 'held' || mode.name === 'playing';
}

function appReaction(
  state: CompanionState,
  reaction: Reaction,
  now: number,
): CompanionState {
  if (occupied(state.mode)) return { ...state, waiting: reaction };
  if (state.mode.name === 'reacting' && state.mode.reaction === reaction)
    return state;
  return react(state, reaction, now);
}

function onMoment(
  state: CompanionState,
  moment: Moment,
  now: number,
): CompanionState {
  switch (moment.type) {
    case 'meeting-ended':
      return appReaction(state, 'complete', now);
    case 'results-ready':
      return appReaction(state, 'celebrate', now);
    case 'processing-failed':
      return appReaction(state, 'comfort', now);
    case 'task-completed':
      return moment.anchor && !occupied(state.mode) && !inMeeting(state)
        ? go(state, { to: 'perch', anchor: moment.anchor, then: 'celebrate' })
        : appReaction(state, 'celebrate', now);
    case 'page-opened': {
      if (state.mode.name === 'held') return state;
      const { mode } = state;
      // The news that made someone open a page outlasts the page's own mood.
      if (
        mode.name === 'reacting' &&
        (mode.reaction === 'celebrate' ||
          mode.reaction === 'complete' ||
          mode.reaction === 'comfort') &&
        !mode.perch
      )
        return state;
      // The page behind an errand or a perch is gone.
      const away = state.away || mode.name !== 'resting';
      if (moment.page === 'insights' && state.active.has('review-pending'))
        return { ...pointAt({ ...state, away }, reviewAnchor, now) };
      return react({ ...state, away }, pageMood[moment.page] ?? 'peek', now);
    }
  }
}

function pointAt(
  state: CompanionState,
  anchor: string,
  now: number,
): CompanionState {
  return { ...state, mode: { name: 'pointing', anchor, until: now + pointMs } };
}

function onCondition(
  state: CompanionState,
  condition: Condition,
  on: boolean,
  now: number,
): CompanionState {
  if (state.active.has(condition) === on) return state;
  const active = new Set(state.active);
  if (on) active.add(condition);
  else active.delete(condition);
  const next = { ...state, active };
  if (!on) return next;
  const { mode } = next;
  if (condition === 'review-pending') {
    // One quiet pointer when work appears. Never in a meeting.
    return mode.name === 'resting' && !inMeeting(next)
      ? pointAt(next, reviewAnchor, now)
      : next;
  }
  // Something began, so play and naps end and the new pose shows at once.
  if (mode.name === 'held') return next;
  if (mode.name === 'asleep') return react(next, 'wake', now);
  if (condition === 'processing')
    return mode.name === 'perched' ? settle(next, now) : next;
  return settle(next, now);
}

const pokeCycle: readonly Reaction[] = ['giggle', 'tease', 'startle'];

function onPoke(state: CompanionState, now: number): CompanionState {
  if (occupied(state.mode)) return state;
  if (state.mode.name === 'asleep') return react(state, 'wake', now);
  const burst = now - state.pokes.last < pokeBurstMs;
  const count = state.pokes.count + 1;
  const pokes = { count, last: now };
  const reaction =
    burst && count % 4 === 0
      ? 'thrill'
      : pokeCycle[(count - 1) % pokeCycle.length]!;
  const perch = perchOf(state.mode);
  return react({ ...state, pokes }, reaction, now, perch);
}

/** The card BLIP sits on, which a reaction keeps. */
export function perchOf(mode: Mode): string | undefined {
  if (mode.name === 'perched') return mode.anchor;
  if (mode.name === 'reacting') return mode.perch;
  return undefined;
}

function onWhim(
  state: CompanionState,
  whim: Whim,
  anchor: string | undefined,
  now: number,
): CompanionState {
  if (state.mode.name !== 'resting' || activityOf(state.active) !== 'none')
    return state;
  switch (whim) {
    case 'stroll':
    case 'climb':
      return go(state, { to: whim });
    case 'perch':
      return anchor
        ? go(state, { to: 'perch', anchor, then: 'sit' })
        : go(state, { to: 'stroll' });
    default:
      return react(state, whim, now);
  }
}

export function transition(
  state: CompanionState,
  event: CompanionEvent,
  now: number,
): CompanionState {
  const { mode } = state;
  switch (event.type) {
    case 'tick': {
      // The engine ends a game itself, because only it knows the score.
      if (mode.name === 'playing') return state;
      if (!('until' in mode) || now < mode.until) return state;
      if (mode.name === 'reacting' && mode.reaction === 'yawn')
        return { ...state, mode: { name: 'asleep' } };
      return settle(state, now);
    }
    case 'condition':
      return onCondition(state, event.condition, event.active, now);
    case 'moment':
      return onMoment(state, event.moment, now);
    case 'poke':
      return onPoke(state, now);
    case 'grab':
      if (occupied(mode)) return state;
      return { ...state, mode: { name: 'held', since: now } };
    case 'drop':
      if (mode.name !== 'held') return state;
      // Where BLIP is put down becomes its own spot.
      return react(
        { ...state, away: false },
        state.waiting ?? (event.shaken ? 'dizzy' : 'relief'),
        now,
      );
    case 'nudge':
      return occupied(mode)
        ? state
        : { ...state, away: false, mode: { name: 'resting' } };
    case 'arrived': {
      if (mode.name !== 'moving') return state;
      const { errand } = mode;
      switch (errand.to) {
        case 'home':
          return settle({ ...state, away: false }, now);
        case 'stroll':
          return react({ ...state, away: true }, 'peek', now);
        case 'climb':
          return react({ ...state, away: true }, 'giggle', now);
        case 'perch':
          return errand.then === 'celebrate'
            ? react({ ...state, away: true }, 'celebrate', now, errand.anchor)
            : {
                ...state,
                away: true,
                mode: {
                  name: 'perched',
                  anchor: errand.anchor,
                  until: now + perchMs,
                },
              };
      }
      break;
    }
    case 'unreachable':
      if (mode.name === 'moving') {
        // Good news is still celebrated, right where BLIP stands.
        if (mode.errand.to === 'perch' && mode.errand.then === 'celebrate')
          return react(state, 'celebrate', now);
        return mode.errand.to === 'home'
          ? { ...state, away: false, mode: { name: 'resting' } }
          : settle(state, now);
      }
      return perchOf(mode) ? go(state, { to: 'home' }) : state;
    case 'displaced':
      return mode.name === 'resting' ||
        mode.name === 'asleep' ||
        mode.name === 'perched'
        ? go(state, { to: 'home' })
        : state;
    case 'whim':
      return onWhim(state, event.whim, event.anchor, now);
    case 'doze':
      return mode.name === 'resting' && activityOf(state.active) === 'none'
        ? react(state, 'yawn', now)
        : state;
    case 'rouse':
      return mode.name === 'asleep' ? react(state, 'wake', now) : state;
    case 'play':
      return canPlay(state)
        ? {
            ...state,
            away: true,
            mode: { name: 'playing', until: now + gameMs },
          }
        : state;
    case 'game-over':
      return mode.name === 'playing'
        ? react(state, state.waiting ?? (event.won ? 'tease' : 'thrill'), now)
        : state;
  }
  return state;
}
