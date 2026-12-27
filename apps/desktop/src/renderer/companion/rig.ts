import {
  restChannels,
  type Channel,
  type Channels,
  type Motion,
  type Pose,
  type Stance,
  stances,
} from './poses';
import {
  createSpring,
  isSettled,
  settleSpring,
  stepSpring,
  type Spring,
} from './spring';
import {
  faceSpots,
  joints,
  loosePixels,
  type EffectName,
  type EyeShape,
  type LoosePixel,
  type MouthShape,
} from './sprite';

/** Everything the drawing needs for one frame. */
export interface RigFrame {
  channels: Channels;
  /** The whole figure's height above its floor and its turn, in degrees. */
  lift: number;
  turn: number;
  pixels: Record<LoosePixel, { x: number; y: number; scale: number }>;
  eyes: EyeShape;
  mouth: MouthShape;
  effect: EffectName | null;
  /** Seconds since the effect began. */
  effectTime: number;
}

export type PartName =
  | 'figure'
  | 'body'
  | 'face'
  | 'eyeL'
  | 'eyeR'
  | 'pupilL'
  | 'pupilR'
  | 'browL'
  | 'browR'
  | 'mouth'
  | 'armL'
  | 'upperL'
  | 'lowerL'
  | 'forearmL'
  | 'handL'
  | 'armR'
  | 'upperR'
  | 'lowerR'
  | 'forearmR'
  | 'handR'
  | 'legL'
  | 'legR'
  | 'shadow'
  | 'pixelBig'
  | 'pixelSmall'
  | 'pixelSpark'
  | 'handOutline'
  | 'microphone'
  | 'effect';

export type PartState = { transform?: string; opacity?: number };

const n = (value: number) => String(Math.round(value * 100) / 100);
const move = (x: number, y: number) => `translate(${n(x)} ${n(y)})`;
const turnBy = (angle: number) => `rotate(${n(angle)})`;
const size = (x: number, y: number) => `scale(${n(x)} ${n(y)})`;

/** Turns channel values into what each part of the drawing shows. */
export function partStates(frame: RigFrame): Record<PartName, PartState> {
  const c = frame.channels;
  const legSpace = joints.legLength;
  const legFold = Math.max(0.25, (legSpace - c.crouch) / legSpace);
  const wide = 1 + c.squash * 0.8;
  const tall = 1 - c.squash;
  const bodyY = c.crouch;
  // Arms hang from the body, so they follow its squash.
  const shoulder = (side: 'L' | 'R') => {
    const joint = side === 'L' ? joints.shoulderL : joints.shoulderR;
    return { x: joint.x * wide, y: -9 + (joint.y + 9) * tall + bodyY };
  };
  const arm = (side: 'L' | 'R') => {
    const mirror = side === 'L' ? 1 : -1;
    const at = shoulder(side);
    const reach = side === 'L' ? c.reachL : c.reachR;
    const upper = side === 'L' ? c.armL : c.armR;
    const lower = side === 'L' ? c.elbowL : c.elbowR;
    return {
      arm: { transform: `${move(at.x, at.y)} ${turnBy(mirror * upper)}` },
      forearm: {
        transform: `${move(0, joints.upperArm * reach)} ${turnBy(mirror * lower)}`,
      },
      hand: { transform: move(0, joints.forearm * (reach - 1)) },
      // A pulled arm grows longer. The hand keeps its shape.
      length: { transform: size(1, reach) },
    };
  };
  const leg = (side: 'L' | 'R'): PartState => {
    const mirror = side === 'L' ? 1 : -1;
    const joint = side === 'L' ? joints.hipL : joints.hipR;
    const angle = side === 'L' ? c.legL : c.legR;
    const step = side === 'L' ? c.stepL : c.stepR;
    return {
      transform: `${move(joint.x, joint.y + bodyY - step)} ${turnBy(mirror * angle)} ${size(mirror, legFold)}`,
    };
  };
  const eye = (side: 'L' | 'R'): PartState => {
    const at = side === 'L' ? faceSpots.eyeL : faceSpots.eyeR;
    return {
      transform: `${move(at.x + c.gazeX * 0.8, at.y + c.gazeY * 0.6)} ${size(side === 'L' ? 1 : -1, Math.max(0.12, c.lids))}`,
    };
  };
  const pupil = (side: 'L' | 'R'): PartState => {
    const looking = Math.hypot(c.gazeX, c.gazeY);
    return {
      // The right eye is mirrored, so its pupil moves the other way.
      transform: move((side === 'L' ? 1 : -1) * c.gazeX * 1.9, c.gazeY * 4),
      opacity: Math.min(1, looking * 2),
    };
  };
  const brow = (side: 'L' | 'R'): PartState => {
    const at = side === 'L' ? faceSpots.browL : faceSpots.browR;
    const angle = side === 'L' ? -c.browLAngle : c.browRAngle;
    const lift = side === 'L' ? c.browLLift : c.browRLift;
    return {
      transform: `${move(at.x, at.y - lift)} ${turnBy(angle)}`,
      opacity: side === 'L' ? Math.min(1, Math.max(0, c.browLShow)) : 1,
    };
  };
  const left = arm('L');
  const right = arm('R');
  const pixel = (name: LoosePixel): PartState => {
    const at = loosePixels[name];
    const offset = frame.pixels[name];
    return {
      transform: `${move(at.x + offset.x, at.y + offset.y + bodyY)} ${size(offset.scale, offset.scale)}`,
    };
  };
  const grounded = Math.max(0.35, 1 - frame.lift / 160);

  return {
    figure: {
      transform: `${move(0, -frame.lift)} rotate(${n(c.tilt + frame.turn)} 0 ${Math.abs(frame.turn) > 0 ? 0 : -26})`,
    },
    body: {
      transform: `${move(0, bodyY - 9)} ${size(wide, tall)} ${move(0, 9)}`,
    },
    face: { transform: move(c.faceX, c.faceY) },
    eyeL: eye('L'),
    eyeR: eye('R'),
    pupilL: pupil('L'),
    pupilR: pupil('R'),
    browL: brow('L'),
    browR: brow('R'),
    mouth: {
      transform: `${move(faceSpots.mouth.x, faceSpots.mouth.y)} ${size(1, Math.max(0.15, c.mouthOpen))}`,
    },
    armL: left.arm,
    upperL: left.length,
    lowerL: left.length,
    forearmL: left.forearm,
    handL: left.hand,
    armR: right.arm,
    upperR: right.length,
    lowerR: right.length,
    forearmR: right.forearm,
    handR: right.hand,
    legL: leg('L'),
    legR: leg('R'),
    shadow: {
      transform: size(grounded * (1 + c.squash * 0.5), grounded),
      opacity: Math.abs(frame.turn) > 45 ? 0 : Math.max(0, grounded * c.shadow),
    },
    pixelBig: pixel('big'),
    pixelSmall: pixel('small'),
    pixelSpark: pixel('spark'),
    handOutline: { opacity: Math.min(1, Math.max(0, c.handOutline)) },
    microphone: { opacity: Math.min(1, Math.max(0, c.microphone)) },
    effect: {
      transform: move(0, bodyY),
      opacity: frame.effect ? 1 : 0,
    },
  };
}

/** How each channel follows its pose: quick face, looser limbs. */
const feel: Partial<Record<Channel, readonly [number, number]>> = {
  tilt: [120, 11],
  crouch: [320, 20],
  squash: [300, 13],
  gazeX: [260, 28],
  gazeY: [260, 28],
  lids: [900, 55],
  mouthOpen: [700, 36],
  stepL: [700, 40],
  stepR: [700, 40],
  handOutline: [300, 34],
  shadow: [300, 34],
  microphone: [300, 34],
  browLShow: [400, 40],
};
const limbFeel = [170, 14] as const;

const channelNames = Object.keys(restChannels) as Channel[];
const pixelNames = Object.keys(loosePixels) as LoosePixel[];

const wave = (time: number, period: number, phase = 0) =>
  Math.sin(((time + phase) / period) * Math.PI * 2);

/** One hop: gather, leave the ground, land and flatten. */
export function hopAt(
  time: number,
  period: number,
  height: number,
): { lift: number; squash: number; crouch: number } {
  const at = (((time % period) + period) % period) / period;
  if (at < 0.22) {
    const gather = Math.sin((at / 0.22) * Math.PI);
    return { lift: 0, squash: 0.12 * gather, crouch: 4 * gather };
  }
  if (at < 0.74) {
    const air = (at - 0.22) / 0.52;
    return {
      lift: 4 * height * air * (1 - air),
      squash: -0.1 * Math.abs(1 - 2 * air),
      crouch: -1,
    };
  }
  const land = Math.sin(((at - 0.74) / 0.26) * Math.PI);
  return { lift: 0, squash: 0.14 * land, crouch: 3 * land };
}

/** The moving part of a pose, added to its channel targets. */
export function motionAt(
  motion: Motion,
  time: number,
): { channels: Partial<Channels>; lift: number; pixels: number } {
  switch (motion) {
    case 'breathe': {
      const breath = wave(time, 3.4);
      return {
        channels: {
          squash: breath * 0.012,
          armL: breath * 2,
          armR: breath * 2,
        },
        lift: 0,
        pixels: 1,
      };
    }
    case 'sway':
      return {
        channels: {
          tilt: wave(time, 1.8) * 3,
          squash: wave(time, 0.9) * 0.015,
          browRLift: Math.max(0, wave(time, 0.9)) * 1.6,
        },
        lift: 0,
        pixels: 1.4,
      };
    case 'hop': {
      const hop = hopAt(time, 0.62, 15);
      return {
        channels: {
          squash: hop.squash,
          crouch: hop.crouch,
          legL: hop.lift * 1.4,
          legR: hop.lift * 1.4,
          armL: wave(time, 0.31) * 12,
          armR: -wave(time, 0.31) * 12,
        },
        lift: hop.lift,
        pixels: 2,
      };
    }
    case 'wave':
      return {
        channels: {
          elbowR: wave(time, 0.42) * 34,
          tilt: wave(time, 0.84) * 2,
          squash: wave(time, 0.42) * 0.02,
        },
        lift: 0,
        pixels: 1.5,
      };
    case 'dance': {
      const hop = hopAt(time, 0.5, 11);
      const side = wave(time, 1);
      return {
        channels: {
          tilt: side * 9,
          squash: hop.squash,
          crouch: hop.crouch,
          armL: side * 26,
          armR: -side * 26,
          stepL: Math.max(0, side) * 3,
          stepR: Math.max(0, -side) * 3,
        },
        lift: hop.lift,
        pixels: 2.4,
      };
    }
    case 'doze': {
      const breath = wave(time, 4.4);
      return {
        channels: { squash: breath * 0.035, tilt: breath * 1.6, faceY: breath },
        lift: 0,
        pixels: 0.6,
      };
    }
    case 'nod':
      return {
        channels: {
          faceY: Math.max(0, wave(time, 2.4)) * 1.8,
          tilt: wave(time, 4.8) * 1.8,
          elbowL: wave(time, 2.4) * 4,
        },
        lift: 0,
        pixels: 1,
      };
    case 'pulse': {
      const beat = wave(time, 1.3);
      return {
        channels: { squash: beat * 0.018, tilt: wave(time, 2.6) * 1.6 },
        lift: 0,
        pixels: 1.6,
      };
    }
    case 'ponder':
      return {
        channels: {
          tilt: wave(time, 3.6) * 2.4,
          gazeX: wave(time, 7.2) * 0.35,
          stepL: Math.max(0, wave(time, 0.7)) * (wave(time, 5) > 0.3 ? 2.4 : 0),
          elbowR: wave(time, 1.4) * 4,
        },
        lift: 0,
        pixels: 1.3,
      };
    case 'shiver':
      return {
        channels: {
          tilt: wave(time, 0.12) * 1.4 * Math.exp(-time * 2.4),
          armL: wave(time, 0.16) * 7 * Math.exp(-time * 1.6),
          armR: -wave(time, 0.16) * 7 * Math.exp(-time * 1.6),
        },
        lift: 14 * Math.max(0, Math.sin(Math.min(1, time / 0.36) * Math.PI)),
        pixels: 2,
      };
    case 'dizzy':
      return {
        channels: {
          tilt: wave(time, 0.9) * 10,
          faceX: wave(time, 0.9, 0.2) * 2,
          armL: wave(time, 0.9) * 22,
          armR: -wave(time, 0.9) * 22,
        },
        lift: 0,
        pixels: 3,
      };
    case 'dangle':
      return {
        channels: {
          legL: wave(time, 0.36) * 22,
          legR: wave(time, 0.36, 0.18) * 22,
          armL: wave(time, 0.44) * 12,
        },
        lift: 0,
        pixels: 2,
      };
    case 'stretch':
      return {
        channels: {
          squash: -0.05 * Math.sin(Math.min(1, time / 1.6) * Math.PI),
        },
        lift: 0,
        pixels: 1,
      };
  }
}

/** Legs and arms while walking. `stride` grows with the distance covered. */
export function walkAt(stride: number, direction: number): Partial<Channels> {
  const swing = Math.sin(stride);
  return {
    stepL: Math.max(0, swing) * 4.5,
    stepR: Math.max(0, -swing) * 4.5,
    // Both legs lean the way BLIP goes, then swing back.
    legL: -direction * swing * 16,
    legR: -direction * swing * 16,
    armL: swing * 26,
    armR: -swing * 26,
    tilt: direction * 5 + Math.sin(stride) * 2.5,
    crouch: Math.abs(Math.cos(stride)) * 1.4,
    faceX: direction * 3,
    gazeX: direction * 0.9,
  };
}

/** The targets of a pose, with a stance laid over its limbs. */
export function poseTargets(pose: Pose, stance: Stance = 'stand'): Channels {
  return { ...restChannels, ...pose.channels, ...stances[stance] };
}

/** A still frame of a pose, with nothing in motion. */
export function stillFrame(pose: Pose, stance: Stance = 'stand'): RigFrame {
  return {
    channels: poseTargets(pose, stance),
    lift: 0,
    turn: 0,
    pixels: {
      big: { x: 0, y: 0, scale: 1 },
      small: { x: 0, y: 0, scale: 1 },
      spark: { x: 0, y: 0, scale: 1 },
    },
    eyes: pose.eyes,
    mouth: pose.mouth,
    effect: pose.effect ?? null,
    effectTime: 0.4,
  };
}

export interface RigInput {
  pose: Pose;
  stance: Stance;
  /** Extra targets from walking, holding or looking. */
  overlay: Partial<Channels>;
  /** Exact values that no spring softens, such as a hand held by the pointer. */
  pinned?: Partial<Channels>;
  /** Speed of the whole figure in pixels a second. The loose pixels trail it. */
  velocity: { x: number; y: number };
  lift: number;
  turn: number;
  /** No springs and no motion: the pose is shown as a still. */
  still: boolean;
}

export interface Rig {
  step(input: RigInput, seconds: number): RigFrame;
  /** A push on one part, such as the flattening of a landing. */
  kick(channel: Channel, velocity: number): void;
  settled(): boolean;
}

const looseness: Record<LoosePixel, readonly [number, number, number]> = {
  big: [90, 7, 0.026],
  small: [60, 5, 0.036],
  spark: [42, 4, 0.05],
};

/** Blinks: close, then open again. */
const blinkSeconds = 0.13;

export function createRig(random: () => number = Math.random): Rig {
  const springs = Object.fromEntries(
    channelNames.map((name) => {
      const [stiffness, damping] = feel[name] ?? limbFeel;
      return [name, createSpring(restChannels[name], stiffness, damping)];
    }),
  ) as Record<Channel, Spring>;
  const loose = Object.fromEntries(
    pixelNames.map((name) => {
      const [stiffness, damping] = looseness[name];
      return [
        name,
        {
          x: createSpring(0, stiffness, damping),
          y: createSpring(0, stiffness, damping),
        },
      ];
    }),
  ) as Record<LoosePixel, { x: Spring; y: Spring }>;

  let pose: Pose | null = null;
  let poseTime = 0;
  let clock = 0;
  let eyes: EyeShape = 'open';
  let mouth: MouthShape = 'smile';
  let blinkLeft = 0;
  let nextBlink = 2;

  function step(input: RigInput, seconds: number): RigFrame {
    clock += seconds;
    if (input.pose !== pose) {
      const first = pose === null;
      // A new face arrives behind a blink, so no feature jumps.
      if (!first && input.pose.eyes !== pose?.eyes) blinkLeft = blinkSeconds;
      if (!first && input.pose.mouth !== pose?.mouth)
        springs.mouthOpen.value = 0.2;
      pose = input.pose;
      poseTime = 0;
      mouth = pose.mouth;
      if (first || input.still) eyes = pose.eyes;
    } else poseTime += seconds;

    const moving = input.still
      ? { channels: {}, lift: 0, pixels: 0 }
      : motionAt(pose.motion, poseTime);
    const targets = poseTargets(pose, input.stance);
    for (const name of channelNames) {
      springs[name].target =
        targets[name] +
        (moving.channels[name] ?? 0) +
        (input.overlay[name] ?? 0);
    }

    for (const [name, value] of Object.entries(input.pinned ?? {})) {
      springs[name as Channel].target = value;
      settleSpring(springs[name as Channel]);
    }

    if (input.still) {
      eyes = pose.eyes;
      blinkLeft = 0;
      for (const name of channelNames) settleSpring(springs[name]);
      for (const name of pixelNames) {
        loose[name].x.target = 0;
        loose[name].y.target = 0;
        settleSpring(loose[name].x);
        settleSpring(loose[name].y);
      }
    } else {
      nextBlink -= seconds;
      if (nextBlink <= 0) {
        blinkLeft = blinkSeconds;
        // Now and then two blinks in a row.
        nextBlink = random() < 0.18 ? 0.3 : 2.2 + random() * 3.6;
      }
      if (blinkLeft > 0) {
        springs.lids.target = 0;
        blinkLeft -= seconds;
        if (blinkLeft <= blinkSeconds / 2) eyes = pose.eyes;
      } else eyes = pose.eyes;
      for (const name of channelNames) stepSpring(springs[name], seconds);
      for (const name of pixelNames) {
        const { x, y } = loose[name];
        const drag = looseness[name][2];
        x.target = Math.max(-12, Math.min(12, -input.velocity.x * drag));
        y.target = Math.max(-10, Math.min(14, -input.velocity.y * drag));
        stepSpring(x, seconds);
        stepSpring(y, seconds);
      }
    }

    const pixels = Object.fromEntries(
      pixelNames.map((name, index) => {
        const float = input.still
          ? 0
          : wave(clock, 2.6 + index * 0.7, index * 0.9);
        // While recording, the coral pixels beat like a recording light. This
        // is a fixed rhythm: BLIP never reads the microphone.
        const beat =
          pose?.motion === 'pulse' && name !== 'spark' && !input.still
            ? 1 + 0.16 * wave(clock, 1.3, index * 0.2)
            : 1;
        return [
          name,
          {
            x:
              loose[name].x.value +
              (input.still ? 0 : wave(clock, 3.8, index) * 0.6),
            y: loose[name].y.value + float * moving.pixels * 1.2,
            scale: beat,
          },
        ];
      }),
    ) as RigFrame['pixels'];

    const channels = Object.fromEntries(
      channelNames.map((name) => [name, springs[name].value]),
    ) as Channels;
    return {
      channels,
      lift: input.lift + moving.lift,
      turn: input.turn,
      pixels,
      eyes,
      mouth,
      effect: pose.effect ?? null,
      effectTime: input.still ? 0.4 : poseTime,
    };
  }

  return {
    step,
    kick(channel, velocity) {
      springs[channel].velocity += velocity;
    },
    settled: () =>
      blinkLeft <= 0 &&
      channelNames.every((name) =>
        isSettled(springs[name], name === 'lids' ? 0.05 : 0.6),
      ) &&
      pixelNames.every(
        (name) =>
          isSettled(loose[name].x, 0.5) && isSettled(loose[name].y, 0.5),
      ),
  };
}
