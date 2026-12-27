/**
 * BLIP's artwork, traced from the approved character model sheet.
 *
 * One unit is one CSS pixel at scale 1. The origin is on the floor between the
 * feet, x grows to the right and y grows downwards, so the body sits at
 * negative y. Every part is its own shape, so the rig can move each one.
 */

export const blipColors = {
  navy: '#173352',
  cobalt: '#2f5f95',
  coral: '#ff5a5f',
  cyan: '#00d2ff',
  face: '#ffffff',
  mist: '#c2cbdd',
} as const;

/** The drawing area. The figure keeps room for raised arms and effects. */
export const blipBox = { x: -56, y: -104, width: 112, height: 112 } as const;

/** What counts as BLIP's body for clicks and for covering controls. */
export const blipBody = { halfWidth: 30, height: 78 } as const;

/** [left, top, right, bottom] in units. */
type Block = readonly [number, number, number, number];

function blocks(...list: readonly Block[]): string {
  return list
    .map(
      ([left, top, right, bottom]) =>
        `M${left} ${top}H${right}V${bottom}H${left}Z`,
    )
    .join('');
}

export const bodyPaths = {
  navy: blocks(
    [2, -57, 13, -50],
    [-13, -52, 14, -44],
    [-13, -46, 25, -41],
    [-22, -43, 25, -30],
    [-28, -31, 22, -24],
    [-21, -25, 18, -14],
    [-14, -15, 15, -9],
  ),
  cobalt: blocks(
    [-11, -66, 2, -51],
    [-20, -59, -10, -51],
    [-28, -51, -12, -42],
    [-28, -43, -21, -30],
    [-34, -38, -21, -30],
  ),
  coral: blocks([2, -66, 13, -56], [13, -56, 25, -45]),
} as const;

/** The loose pixels that drift off BLIP's head. */
export const loosePixels = {
  big: { x: 18, y: -72, size: 10, color: blipColors.coral },
  small: { x: 30.5, y: -63.5, size: 7, color: blipColors.coral },
  spark: { x: 28, y: -79.5, size: 6, color: blipColors.cyan },
} as const;

export type LoosePixel = keyof typeof loosePixels;

/** Where each limb turns. */
export const joints = {
  shoulderL: { x: -19, y: -21 },
  shoulderR: { x: 18, y: -21 },
  hipL: { x: -8.5, y: -10 },
  hipR: { x: 8.5, y: -10 },
  /** From the shoulder to the elbow, and from the elbow to the hand. */
  upperArm: 6,
  forearm: 6,
  legLength: 10,
} as const;

/** Limbs hang straight down from their joint. The right side is mirrored. */
export const limbPaths = {
  upperArm: blocks([-2.5, -2, 2.5, 7.5]),
  forearm: blocks([-2.5, -1.5, 2.5, 5]),
  hand: blocks([-4, 3, 4, 9], [-3, 2, 3, 10]),
  leg: blocks([-3.5, -3, 3.5, 10], [-6.5, 5, 3.5, 10]),
} as const;

export const faceSpots = {
  eyeL: { x: -5, y: -35.5 },
  eyeR: { x: 10, y: -35.5 },
  browL: { x: -5, y: -45.5 },
  browR: { x: 10, y: -45.5 },
  mouth: { x: 2.5, y: -24 },
} as const;

export const eyeShapes = [
  'open',
  'wide',
  'joyful',
  'sly',
  'drowsy',
  'gloomy',
  'squeezed',
  'shut',
] as const;
export type EyeShape = (typeof eyeShapes)[number];

/** Drawn for the left eye. The right eye mirrors it. */
export const eyePaths: Record<
  EyeShape,
  { fill?: string; stroke?: string; pupil: boolean }
> = {
  open: {
    fill: 'M-3 -5.5L-2.5 -6H2.5L3 -5.5V5.5L2.5 6H-2.5L-3 5.5Z',
    pupil: true,
  },
  wide: { fill: 'M-3.5 -6L-3 -6.5H3L3.5 -6V6L3 6.5H-3L-3.5 6Z', pupil: true },
  joyful: { stroke: 'M-6 2.5L-4 -0.5L-1.5 -2H1.5L4 -0.5L6 2.5', pupil: false },
  sly: { fill: blocks([-6, -4, 5, -2], [-2, -3, 3.5, 4]), pupil: false },
  drowsy: { fill: 'M-5 -2H5V1L3.5 3H-3.5L-5 1Z', pupil: false },
  gloomy: { fill: 'M-4 -3.5H4V3.5L3.5 4H-3.5L-4 3.5Z', pupil: true },
  squeezed: { stroke: 'M-4.5 -4.5L4 0L-4.5 4', pupil: false },
  shut: { stroke: 'M-5 0L-3 1.5H3L5 0', pupil: false },
};

export const mouthShapes = [
  'smile',
  'laugh',
  'grin',
  'smirk',
  'gape',
  'oh',
  'wonder',
  'frown',
  'flat',
] as const;
export type MouthShape = (typeof mouthShapes)[number];

export const mouthPaths: Record<
  MouthShape,
  { fill?: string; stroke?: string; tongue?: string }
> = {
  smile: {
    fill: blocks([-4.7, -2, -2.7, 0.5], [2.7, -2, 4.7, 0.5], [-3, 0, 3, 2]),
  },
  laugh: { fill: 'M-6 -3H6V2.5H4V5H-4V2.5H-6Z' },
  grin: {
    fill: 'M-7 -2.5H7V3.5H5V6.5H-5V3.5H-7Z',
    tongue: blocks([-3, 3.7, 3, 6.5]),
  },
  smirk: {
    fill: blocks([-5, 0.5, 2.5, 2.5], [2, -0.8, 4.2, 1.6], [3.6, -2.4, 5.6, 0]),
  },
  gape: { fill: 'M-3.5 -2.5H3.5L4 -2V7L3.5 7.5H-3.5L-4 7V-2Z' },
  oh: { fill: 'M-2.2 -2.6H2.2L2.7 -2.1V2.1L2.2 2.6H-2.2L-2.7 2.1V-2.1Z' },
  wonder: { stroke: 'M-3.4 1.4V0.2L-1.4 -1H1.4L3.4 0.2' },
  frown: { stroke: 'M-4 2V0.5L-2 -1.2H2L4 0.5V2' },
  flat: { fill: blocks([-3, -1, 3, 1]) },
};

export const effectNames = [
  'ticks',
  'gasp',
  'snooze',
  'question',
  'sound',
  'note',
  'alert',
  'rush',
  'burst',
] as const;
export type EffectName = (typeof effectNames)[number];
