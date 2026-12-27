import type { Point } from './placement';

/**
 * How BLIP gets from one place to another: it walks along its floor and leaps
 * to another height. A plan is worked out once and then only read by time.
 */
export type Leg =
  | { kind: 'walk'; from: Point; to: Point; seconds: number; wall: boolean }
  | {
      kind: 'leap';
      from: Point;
      to: Point;
      seconds: number;
      height: number;
      /** The figure's turn, in degrees, at each end. */
      turnFrom: number;
      turnTo: number;
    };

export interface TravelStep {
  point: Point;
  phase: 'walk' | 'gather' | 'air' | 'land' | 'done';
  /** Distance walked, for the legs. */
  walked: number;
  direction: number;
  lift: number;
  turn: number;
}

const walkSpeed = 92;
/** A leap covers at most this much ground. The rest is walked. */
const leapReach = 150;
/** Shorter ways than this need no trip. */
export const arrivedWithin = 3;

export const gatherSeconds = 0.2;
export const landSeconds = 0.16;

export function walkLeg(from: Point, to: Point, speed = 1, wall = false): Leg {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  return {
    kind: 'walk',
    from,
    to,
    seconds: distance / (walkSpeed * speed),
    wall,
  };
}

export function leapLeg(
  from: Point,
  to: Point,
  turnFrom = 0,
  turnTo = turnFrom,
): Leg {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  return {
    kind: 'leap',
    from,
    to,
    seconds: gatherSeconds + landSeconds + 0.34 + Math.min(0.5, distance / 700),
    height:
      26 + Math.min(60, distance * 0.16) + Math.max(0, from.y - to.y) * 0.12,
    turnFrom,
    turnTo,
  };
}

export function planTrip(from: Point, to: Point, speed = 1): Leg[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.hypot(dx, dy) < arrivedWithin) return [];
  if (Math.abs(dy) < 6) return [walkLeg(from, to, speed)];
  const legs: Leg[] = [];
  let start = from;
  if (Math.abs(dx) > leapReach) {
    start = { x: to.x - Math.sign(dx) * leapReach, y: from.y };
    legs.push(walkLeg(from, start, speed));
  }
  legs.push(leapLeg(start, to));
  return legs;
}

/** Onto a wall at the nearer end of a clear stretch, then along it. */
export function planClimb(
  from: Point,
  wall: { x: number; from: number; to: number },
): Leg[] {
  const startsLow = Math.abs(from.y - wall.to) <= Math.abs(from.y - wall.from);
  const start = { x: wall.x, y: startsLow ? wall.to : wall.from };
  const end = { x: wall.x, y: startsLow ? wall.from : wall.to };
  const legs: Leg[] = [];
  let ground = from;
  if (from.x - wall.x > leapReach) {
    ground = { x: wall.x + leapReach, y: from.y };
    legs.push(walkLeg(from, ground));
  }
  legs.push(leapLeg(ground, start, 0, 90), walkLeg(start, end, 0.8, true));
  return legs;
}

const mix = (a: number, b: number, at: number) => a + (b - a) * at;

/** Slow at both ends of a walk, so it starts and stops naturally. */
const ease = (at: number) => at * at * (3 - 2 * at);

export function travelAt(legs: readonly Leg[], seconds: number): TravelStep {
  let left = seconds;
  let walked = 0;
  for (const leg of legs) {
    const direction = Math.sign(leg.to.x - leg.from.x);
    if (left < leg.seconds) {
      if (leg.kind === 'walk') {
        const at = ease(left / leg.seconds);
        const length = Math.hypot(leg.to.x - leg.from.x, leg.to.y - leg.from.y);
        return {
          point: {
            x: mix(leg.from.x, leg.to.x, at),
            y: mix(leg.from.y, leg.to.y, at),
          },
          phase: 'walk',
          walked: walked + length * at,
          // On a wall, "forward" is up or down in BLIP's own view.
          direction: leg.wall ? Math.sign(leg.to.y - leg.from.y) : direction,
          lift: 0,
          turn: leg.wall ? 90 : 0,
        };
      }
      const air = leg.seconds - gatherSeconds - landSeconds;
      if (left < gatherSeconds)
        return {
          point: leg.from,
          phase: 'gather',
          walked,
          direction,
          lift: 0,
          turn: leg.turnFrom,
        };
      if (left < gatherSeconds + air) {
        const at = (left - gatherSeconds) / air;
        return {
          point: {
            x: mix(leg.from.x, leg.to.x, at),
            y: mix(leg.from.y, leg.to.y, at),
          },
          phase: 'air',
          walked,
          direction,
          lift: 4 * leg.height * at * (1 - at),
          turn: mix(leg.turnFrom, leg.turnTo, ease(at)),
        };
      }
      return {
        point: leg.to,
        phase: 'land',
        walked,
        direction,
        lift: 0,
        turn: leg.turnTo,
      };
    }
    left -= leg.seconds;
    if (leg.kind === 'walk')
      walked += Math.hypot(leg.to.x - leg.from.x, leg.to.y - leg.from.y);
  }
  const last = legs.at(-1);
  return {
    point: last?.to ?? { x: 0, y: 0 },
    phase: 'done',
    walked,
    direction: 0,
    lift: 0,
    turn: last?.kind === 'leap' ? last.turnTo : last?.wall ? 90 : 0,
  };
}
