import { useImperativeHandle, useRef, type Ref } from 'react';
import { expressions, type Pose, type Stance } from './poses';
import {
  partStates,
  stillFrame,
  type PartName,
  type PartState,
  type RigFrame,
} from './rig';
import {
  blipBox,
  blipColors,
  bodyPaths,
  eyePaths,
  eyeShapes,
  limbPaths,
  loosePixels,
  mouthPaths,
  mouthShapes,
  type EffectName,
  type LoosePixel,
} from './sprite';

export interface BlipFigureHandle {
  /** Draws a frame straight into the SVG, without a React render. */
  draw(frame: RigFrame): void;
}

const { navy, cobalt, coral, cyan, face, mist } = blipColors;

/** A small bend on every corner, as in the model sheet. */
const soft = { strokeWidth: 0.7, strokeLinejoin: 'round' } as const;

/**
 * BLIP as a scalable SVG. On its own it shows a still pose, which makes it
 * usable anywhere. The companion passes a ref and draws each frame into the
 * same parts. It is decoration, so assistive technology skips it.
 */
export function BlipFigure({
  pose = expressions.curious,
  stance = 'stand',
  className,
  ref,
}: {
  pose?: Pose;
  stance?: Stance;
  className?: string;
  ref?: Ref<BlipFigureHandle>;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const first = stillFrame(pose, stance);
  const states = partStates(first);

  useImperativeHandle(ref, () => createPainter(() => svg.current), []);

  const part = (name: PartName) => ({ 'data-part': name, ...states[name] });
  const pixel = (name: LoosePixel, partName: PartName) => {
    const { size, color } = loosePixels[name];
    return (
      <rect
        {...part(partName)}
        x={-size / 2}
        y={-size / 2}
        width={size}
        height={size}
        rx={0.8}
        fill={color}
      />
    );
  };

  return (
    <svg
      ref={svg}
      className={className ? `blip-figure ${className}` : 'blip-figure'}
      viewBox={`${blipBox.x} ${blipBox.y} ${blipBox.width} ${blipBox.height}`}
      aria-hidden="true"
      focusable="false"
    >
      <ellipse {...part('shadow')} rx={25} ry={3.6} fill={mist} />
      <g {...part('figure')}>
        <g fill={navy} stroke={navy} {...soft}>
          <path {...part('legL')} d={limbPaths.leg} />
          <path {...part('legR')} d={limbPaths.leg} />
        </g>
        <g {...part('body')} {...soft}>
          <path d={bodyPaths.navy} fill={navy} stroke={navy} />
          <path d={bodyPaths.cobalt} fill={cobalt} stroke={cobalt} />
          <path d={bodyPaths.coral} fill={coral} stroke={coral} />
          <g {...part('face')}>
            <Brow {...part('browL')} />
            <Brow {...part('browR')} />
            <Eye
              part={part('eyeL')}
              pupil={part('pupilL')}
              shown={first.eyes}
            />
            <Eye
              part={part('eyeR')}
              pupil={part('pupilR')}
              shown={first.eyes}
            />
            <g {...part('mouth')}>
              {mouthShapes.map((shape) => {
                const { fill, stroke, tongue } = mouthPaths[shape];
                return (
                  <g
                    key={shape}
                    data-mouth={shape}
                    display={shape === first.mouth ? undefined : 'none'}
                  >
                    {fill && <path d={fill} fill={face} />}
                    {stroke && <Line d={stroke} />}
                    {tongue && <path d={tongue} fill={coral} />}
                  </g>
                );
              })}
            </g>
          </g>
        </g>
        {pixel('big', 'pixelBig')}
        {pixel('small', 'pixelSmall')}
        {pixel('spark', 'pixelSpark')}
        <g fill={navy} stroke={navy} {...soft}>
          <Arm side="L" part={part} />
          <Arm side="R" part={part} />
        </g>
      </g>
      <g {...part('effect')}>
        <Effects shown={first.effect} />
      </g>
    </svg>
  );
}

function Arm({
  side,
  part,
}: {
  side: 'L' | 'R';
  part: (name: PartName) => PartState & { 'data-part': PartName };
}) {
  return (
    <g {...part(`arm${side}`)}>
      <path {...part(`upper${side}`)} d={limbPaths.upperArm} />
      <g {...part(`forearm${side}`)}>
        <path {...part(`lower${side}`)} d={limbPaths.forearm} />
        <g {...part(`hand${side}`)}>
          {side === 'R' && (
            <>
              <g {...part('microphone')} stroke="none">
                <rect x={-1.7} y={7} width={3.4} height={5} fill={cobalt} />
                <rect x={-3} y={11.5} width={6} height={6} rx={1} fill={mist} />
                <rect x={-3} y={13.5} width={6} height={1} fill={cobalt} />
              </g>
              {/* The line that shows a hand in front of the body. */}
              <path
                {...part('handOutline')}
                d={limbPaths.hand}
                stroke={mist}
                strokeWidth={2.4}
              />
            </>
          )}
          <path d={limbPaths.hand} />
        </g>
      </g>
    </g>
  );
}

function Line({ d }: { d: string }) {
  return (
    <path
      d={d}
      fill="none"
      stroke={face}
      strokeWidth={2.1}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

function Brow(props: PartState & { 'data-part': PartName }) {
  return (
    <path
      {...props}
      d="M-3 0H3"
      fill="none"
      stroke={face}
      strokeWidth={1.9}
      strokeLinecap="round"
    />
  );
}

function Eye({
  part,
  pupil,
  shown,
}: {
  part: PartState & { 'data-part': PartName };
  pupil: PartState & { 'data-part': PartName };
  shown: (typeof eyeShapes)[number];
}) {
  return (
    <g {...part}>
      {eyeShapes.map((shape) => {
        const { fill, stroke } = eyePaths[shape];
        return (
          <g
            key={shape}
            data-eye={shape}
            display={shape === shown ? undefined : 'none'}
          >
            {fill && <path d={fill} fill={face} />}
            {stroke && <Line d={stroke} />}
          </g>
        );
      })}
      <g data-pupil="" display={eyePaths[shown].pupil ? undefined : 'none'}>
        <rect
          {...pupil}
          x={-1.3}
          y={-2.2}
          width={2.6}
          height={4.4}
          fill={navy}
        />
      </g>
    </g>
  );
}

/** Small marks around BLIP. Only one set shows at a time. */
function Effects({ shown }: { shown: EffectName | null }) {
  const show = (name: EffectName) => ({
    'data-effect': name,
    display: name === shown ? undefined : 'none',
  });
  const ticks = 'M-44 -62L-36 -59M-40 -72L-33 -66M-31 -79L-28 -71';
  return (
    <>
      <path
        {...show('ticks')}
        d={ticks}
        stroke={coral}
        strokeWidth={3}
        strokeLinecap="round"
      />
      <path
        {...show('gasp')}
        d={ticks}
        stroke={cyan}
        strokeWidth={3}
        strokeLinecap="round"
      />
      <g {...show('snooze')} fill={navy}>
        <path d="M-37 -56h5v1.6l-2.8 3h2.8v1.6h-5v-1.6l2.8 -3h-2.8z" />
        <path d="M-32 -66h6.4v2l-3.6 4h3.6v2h-6.4v-2l3.6 -4h-3.6z" />
        <path d="M-25 -78h8v2.6l-4.6 5h4.6v2.6h-8v-2.6l4.6 -5h-4.6z" />
      </g>
      <path
        {...show('question')}
        d="M-38 -84h2v-2h8v2h2v5h-2v2h-2v3h-3v-5h2v-2h2v-3h-6v3h-3zM-33 -72h3v3h-3z"
        fill={cobalt}
      />
      <g
        {...show('sound')}
        fill="none"
        stroke={cobalt}
        strokeWidth={2}
        strokeLinecap="round"
      >
        <path d="M-41 -46q-3 5 0 10" />
        <path d="M-46 -49q-5 8 0 16" />
        <path d="M-51 -52q-7 11 0 22" />
      </g>
      <g {...show('note')} fill={cobalt}>
        <path d="M-34 -80h8v3h-5v9h-5v-4h2z" />
        <path d="M39 -58h7v3h-4v8h-5v-4h2z" fill={coral} />
      </g>
      <g {...show('alert')} fill={coral}>
        <path d="M-33 -82h4.4v9h-4.4zM-33 -71h4.4v4h-4.4z" />
      </g>
      <g {...show('rush')} stroke={mist} strokeWidth={3} strokeLinecap="round">
        <path d="M-6 -4h14M-12 2h13" />
      </g>
      <g {...show('burst')}>
        {burstPixels.map(({ color, size }, index) => (
          <rect
            key={index}
            data-burst={index}
            x={-size / 2}
            y={-size / 2}
            width={size}
            height={size}
            fill={color}
            transform={burstTransform(index, 0.35)}
          />
        ))}
      </g>
    </>
  );
}

const burstPixels = [
  { angle: -165, reach: 44, size: 4, color: coral },
  { angle: -142, reach: 50, size: 5, color: cobalt },
  { angle: -118, reach: 46, size: 3.5, color: cyan },
  { angle: -92, reach: 52, size: 4.5, color: coral },
  { angle: -64, reach: 46, size: 3.5, color: cobalt },
  { angle: -40, reach: 50, size: 5, color: cyan },
  { angle: -16, reach: 44, size: 4, color: coral },
] as const;

/** Where a celebration pixel is, `time` seconds into its loop. */
function burstTransform(index: number, time: number): string {
  const { angle, reach } = burstPixels[index]!;
  const at = (time % 1.1) / 1.1;
  const out = reach * (1 - (1 - at) ** 3);
  const x = Math.cos((angle * Math.PI) / 180) * out;
  const y = -44 + Math.sin((angle * Math.PI) / 180) * out * 0.9 + at * at * 26;
  const scale = at < 0.7 ? 1 : (1 - at) / 0.3;
  return `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${(at * 180).toFixed(0)}) scale(${scale.toFixed(2)})`;
}

/** Writes frames into the drawn parts and skips what did not change. */
function createPainter(root: () => SVGSVGElement | null): BlipFigureHandle {
  let source: SVGSVGElement | null = null;
  let parts = new Map<string, Element>();
  const written = new Map<string, string>();

  function write(
    element: Element | undefined,
    key: string,
    name: string,
    value: string,
  ) {
    const id = `${key}:${name}`;
    if (!element || written.get(id) === value) return;
    written.set(id, value);
    element.setAttribute(name, value);
  }

  function show(selector: string, attribute: string, shown: string | null) {
    if (written.get(selector) === String(shown)) return;
    written.set(selector, String(shown));
    for (const element of source?.querySelectorAll(selector) ?? []) {
      if (element.getAttribute(attribute) === shown)
        element.removeAttribute('display');
      else element.setAttribute('display', 'none');
    }
  }

  return {
    draw(frame) {
      const svg = root();
      if (!svg) return;
      if (svg !== source) {
        source = svg;
        written.clear();
        parts = new Map(
          [...svg.querySelectorAll('[data-part]')].map((element) => [
            element.getAttribute('data-part') ?? '',
            element,
          ]),
        );
      }
      const states = partStates(frame);
      for (const [name, state] of Object.entries(states)) {
        const element = parts.get(name);
        if (state.transform !== undefined)
          write(element, name, 'transform', state.transform);
        if (state.opacity !== undefined)
          write(element, name, 'opacity', state.opacity.toFixed(2));
      }
      show('[data-eye]', 'data-eye', frame.eyes);
      show('[data-mouth]', 'data-mouth', frame.mouth);
      show('[data-effect]', 'data-effect', frame.effect);
      const pupils = eyePaths[frame.eyes].pupil ? '' : null;
      show('[data-pupil]', 'data-pupil', pupils);
      if (frame.effect) animateEffect(svg, frame.effect, frame.effectTime);
    },
  };
}

/** Each mark has its own small movement. */
function animateEffect(
  svg: SVGSVGElement,
  name: EffectName,
  time: number,
): void {
  const group = svg.querySelector(`[data-effect="${name}"]`);
  if (!group) return;
  const pop = Math.min(1, time / 0.16);
  switch (name) {
    case 'burst':
      group.querySelectorAll('[data-burst]').forEach((element, index) => {
        element.setAttribute('transform', burstTransform(index, time));
      });
      return;
    case 'snooze':
    case 'sound':
      [...group.children].forEach((element, index) => {
        const wave = Math.sin(
          time * (name === 'sound' ? 4.2 : 2) - index * 0.9,
        );
        element.setAttribute('opacity', (0.55 + 0.45 * wave).toFixed(2));
        if (name === 'snooze')
          element.setAttribute(
            'transform',
            `translate(${(wave * 1.2).toFixed(1)} ${(-wave * 1.6).toFixed(1)})`,
          );
      });
      return;
    case 'note':
    case 'question':
    case 'alert':
      group.setAttribute(
        'transform',
        `translate(0 ${(Math.sin(time * 4) * 1.6 + (1 - pop) * 8).toFixed(1)})`,
      );
      group.setAttribute('opacity', pop.toFixed(2));
      return;
    default:
      group.setAttribute(
        'opacity',
        (pop * (0.75 + 0.25 * Math.sin(time * 14))).toFixed(2),
      );
  }
}
