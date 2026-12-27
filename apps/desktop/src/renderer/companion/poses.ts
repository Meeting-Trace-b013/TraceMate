import type { EffectName, EyeShape, MouthShape } from './sprite';

/**
 * One number per independently animated part. Angles are in degrees. An arm
 * or leg angle of 0 hangs straight down and grows outwards on both sides. A
 * positive brow angle raises the inner end, a negative one lowers it.
 */
export const restChannels = {
  tilt: 0,
  /** Lowers the body and bends the legs. */
  crouch: 0,
  /** Positive flattens the body, negative stretches it. */
  squash: 0,
  faceX: 0,
  faceY: 0,
  gazeX: 0,
  gazeY: 0,
  /** How far the eyes are open. Blinks close this. */
  lids: 1,
  mouthOpen: 1,
  browLAngle: 0,
  browLLift: 0,
  browLShow: 1,
  browRAngle: 0,
  browRLift: 0,
  armL: 14,
  elbowL: 0,
  reachL: 1,
  armR: 14,
  elbowR: 0,
  reachR: 1,
  /** Draws the hand's outline when an arm crosses the body. */
  handOutline: 0,
  legL: 0,
  legR: 0,
  stepL: 0,
  stepR: 0,
  /** Shows the pixel microphone in the right hand. */
  microphone: 0,
  /** How much of the floor shadow shows. Gone while BLIP sits on a card. */
  shadow: 1,
};

export type Channel = keyof typeof restChannels;
export type Channels = Record<Channel, number>;

/** The repeating movement laid over a pose. */
export type Motion =
  | 'breathe'
  | 'sway'
  | 'hop'
  | 'wave'
  | 'dance'
  | 'doze'
  | 'nod'
  | 'pulse'
  | 'ponder'
  | 'shiver'
  | 'dizzy'
  | 'dangle'
  | 'stretch';

export interface Pose {
  channels: Partial<Channels>;
  eyes: EyeShape;
  mouth: MouthShape;
  motion: Motion;
  effect?: EffectName;
  /** The eyes follow the pointer in this pose. */
  tracks?: boolean;
}

/** The expressions of the approved model sheet, plus excitement. */
export const expressions = {
  curious: {
    channels: {
      armL: 26,
      elbowL: 6,
      armR: 34,
      elbowR: 14,
      browLAngle: 22,
      browRAngle: 22,
    },
    eyes: 'open',
    mouth: 'smile',
    motion: 'breathe',
    tracks: true,
  },
  happy: {
    channels: {
      tilt: 4,
      armL: 108,
      elbowL: 22,
      reachL: 1.35,
      armR: 114,
      elbowR: 22,
      reachR: 1.35,
      browLAngle: -10,
      browRAngle: -10,
      browLLift: 1.5,
      browRLift: 1.5,
      legL: 14,
      legR: 14,
    },
    eyes: 'joyful',
    mouth: 'laugh',
    motion: 'hop',
    effect: 'ticks',
  },
  cheeky: {
    channels: {
      tilt: -4,
      armL: 58,
      elbowL: -112,
      armR: 58,
      elbowR: -112,
      browLShow: 0,
      browRAngle: -30,
      browRLift: 0.5,
      faceX: 1,
    },
    eyes: 'sly',
    mouth: 'smirk',
    motion: 'sway',
  },
  surprised: {
    channels: {
      squash: -0.07,
      armL: 116,
      elbowL: 22,
      reachL: 1.5,
      armR: 124,
      elbowR: 22,
      reachR: 1.5,
      browLAngle: 14,
      browRAngle: 14,
      browLLift: 2.5,
      browRLift: 2.5,
      legL: 26,
      legR: 26,
    },
    eyes: 'wide',
    mouth: 'gape',
    motion: 'shiver',
    effect: 'gasp',
    tracks: true,
  },
  sleepy: {
    channels: {
      tilt: -3,
      crouch: 1.5,
      squash: 0.04,
      armL: 6,
      armR: 6,
      faceY: 2,
      browLAngle: 14,
      browRAngle: 14,
      browLLift: -1.5,
      browRLift: -1.5,
    },
    eyes: 'drowsy',
    mouth: 'oh',
    motion: 'doze',
    effect: 'snooze',
  },
  thinking: {
    channels: {
      tilt: 3,
      armL: 10,
      armR: -34,
      elbowR: -74,
      reachR: 1.5,
      handOutline: 1,
      browLAngle: -20,
      browRAngle: -24,
      browLLift: 0.5,
      browRLift: 1,
      gazeX: 0.9,
      gazeY: -0.9,
    },
    eyes: 'open',
    mouth: 'wonder',
    motion: 'ponder',
    effect: 'question',
  },
  sad: {
    channels: {
      crouch: 2,
      squash: 0.06,
      armL: 4,
      armR: 4,
      faceY: 2.5,
      gazeY: 0.5,
      browLAngle: 26,
      browRAngle: 26,
      browLLift: -0.5,
      browRLift: -0.5,
    },
    eyes: 'gloomy',
    mouth: 'frown',
    motion: 'breathe',
  },
  excited: {
    channels: {
      armL: 126,
      elbowL: 24,
      reachL: 1.8,
      armR: 126,
      elbowR: 24,
      reachR: 1.8,
      browLAngle: 8,
      browRAngle: 8,
      browLLift: 3,
      browRLift: 3,
      legL: 10,
      legR: 10,
    },
    eyes: 'wide',
    mouth: 'grin',
    motion: 'dance',
    effect: 'ticks',
  },
  dragged: {
    channels: {
      squash: -0.12,
      armL: 88,
      elbowL: 0,
      armR: 88,
      elbowR: 0,
      reachR: 1.5,
      browLLift: 0.5,
      browRLift: 0.5,
      legL: 22,
      legR: -18,
    },
    eyes: 'squeezed',
    mouth: 'oh',
    motion: 'dangle',
    effect: 'ticks',
  },
} as const satisfies Record<string, Pose>;

export type Expression = keyof typeof expressions;

/** Poses that show what the app is doing. */
export const activityPoses = {
  listening: {
    channels: {
      tilt: -6,
      armL: 120,
      elbowL: 34,
      reachL: 1.35,
      armR: 16,
      browLAngle: 12,
      browRAngle: 12,
      browLLift: 1.5,
      browRLift: 1.5,
      gazeX: -0.7,
    },
    eyes: 'open',
    mouth: 'smile',
    motion: 'nod',
    effect: 'sound',
  },
  recording: {
    channels: {
      armL: 54,
      elbowL: -108,
      armR: 8,
      elbowR: -144,
      handOutline: 1,
      faceX: -2,
      browLAngle: -8,
      browRAngle: -8,
      browLLift: 1,
      browRLift: 1,
      microphone: 1,
    },
    eyes: 'open',
    mouth: 'smile',
    motion: 'pulse',
    tracks: true,
  },
  quiet: {
    channels: {
      crouch: 1,
      armL: 8,
      armR: -28,
      elbowR: -104,
      reachR: 1.55,
      handOutline: 1,
      browLAngle: 6,
      browRAngle: 6,
      browLLift: -1,
      browRLift: -1,
    },
    eyes: 'drowsy',
    mouth: 'flat',
    motion: 'breathe',
  },
  thinking: expressions.thinking,
} as const satisfies Record<string, Pose>;

/** One-off performances. Each has its own expression, movement and effect. */
export const reactionPoses = {
  greet: {
    ...expressions.happy,
    channels: {
      armL: 12,
      armR: 122,
      elbowR: 26,
      reachR: 1.8,
      tilt: -5,
      browLLift: 1.5,
      browRLift: 1.5,
      browLAngle: -8,
      browRAngle: -8,
    },
    eyes: 'joyful',
    motion: 'wave',
    effect: undefined,
  },
  giggle: expressions.happy,
  tease: expressions.cheeky,
  startle: expressions.surprised,
  thrill: expressions.excited,
  relief: {
    ...expressions.curious,
    channels: {
      armL: 60,
      elbowL: 10,
      armR: 60,
      elbowR: 10,
      browLLift: 2,
      browRLift: 2,
    },
    eyes: 'joyful',
    mouth: 'smile',
    motion: 'breathe',
  },
  dizzy: {
    ...expressions.dragged,
    channels: { armL: 40, armR: 40, browLAngle: 20, browRAngle: 20, crouch: 2 },
    mouth: 'wonder',
    motion: 'dizzy',
    effect: undefined,
  },
  celebrate: { ...expressions.excited, eyes: 'joyful', effect: 'burst' },
  complete: { ...expressions.happy, mouth: 'grin', effect: 'burst' },
  comfort: expressions.sad,
  yawn: {
    ...expressions.sleepy,
    channels: {
      ...expressions.sleepy.channels,
      armR: -20,
      elbowR: -100,
      reachR: 1.5,
      handOutline: 1,
      squash: -0.05,
    },
    eyes: 'shut',
    mouth: 'gape',
    motion: 'stretch',
    effect: undefined,
  },
  wake: {
    ...expressions.surprised,
    channels: {
      armL: 126,
      reachL: 1.7,
      armR: 126,
      reachR: 1.7,
      squash: -0.1,
      browLLift: 2,
      browRLift: 2,
    },
    mouth: 'smile',
    motion: 'stretch',
    effect: undefined,
  },
  ponder: expressions.thinking,
  peek: {
    ...expressions.curious,
    channels: {
      ...expressions.curious.channels,
      tilt: 9,
      faceX: 2,
      gazeX: 0.9,
    },
    motion: 'sway',
    tracks: false,
  },
  dance: {
    ...expressions.excited,
    eyes: 'joyful',
    mouth: 'smile',
    effect: 'note',
  },
  notice: {
    ...expressions.curious,
    channels: {
      ...expressions.curious.channels,
      browLLift: 2.5,
      browRLift: 2.5,
    },
    effect: 'alert',
  },
} as const satisfies Record<string, Pose>;

export type Reaction = keyof typeof reactionPoses;

export const asleepPose: Pose = {
  ...expressions.sleepy,
  channels: { ...expressions.sleepy.channels, crouch: 5, squash: 0.08 },
  eyes: 'shut',
};

/** What the limbs do, over whatever the face shows. */
export const stances = {
  stand: {},
  /** The legs hang over the edge that BLIP sits on. */
  sit: { crouch: 0, armL: 30, elbowL: -12, armR: 30, elbowR: -12, shadow: 0 },
  run: { armL: 40, elbowL: -20, armR: 40, elbowR: -20 },
  leap: {
    armL: 120,
    elbowL: 24,
    reachL: 1.6,
    armR: 120,
    elbowR: 24,
    reachR: 1.6,
    legL: 34,
    legR: 34,
  },
  /** The gathering before a leap. */
  gather: { crouch: 6, squash: 0.12, armL: -8, armR: -8 },
} as const satisfies Record<string, Partial<Channels>>;

export type Stance = keyof typeof stances;
