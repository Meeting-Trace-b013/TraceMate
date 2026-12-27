import { blipBody } from './sprite';

export interface Point {
  x: number;
  y: number;
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Viewport {
  width: number;
  height: number;
}

/** Where BLIP's own spot is, as shares of the safe area. */
export interface Spot {
  x: number;
  y: number;
}

/** The lower end corner, out of the way of the page's text. */
export const defaultSpot: Spot = { x: 1, y: 1 };

const edge = 10;
/** The page scrolls under BLIP, so its scrollbar stays free. */
const scrollbar = 14;
/** The loose pixels float above the head. */
const headroom = 90;

/** BLIP's points are the middle of its feet, in window coordinates. */
export function safeArea(viewport: Viewport, scale: number): Box {
  const half = (blipBody.halfWidth + 6) * scale;
  const left = half + edge;
  const top = headroom * scale + edge / 2;
  return {
    left,
    top,
    // A window smaller than BLIP leaves one point, not a negative area.
    right: Math.max(left, viewport.width - half - edge - scrollbar),
    bottom: Math.max(top, viewport.height - edge),
  };
}

export function clampPoint(point: Point, area: Box): Point {
  return {
    x: Math.min(area.right, Math.max(area.left, point.x)),
    y: Math.min(area.bottom, Math.max(area.top, point.y)),
  };
}

export function pointFromSpot(spot: Spot, area: Box): Point {
  return {
    x: area.left + spot.x * (area.right - area.left),
    y: area.top + spot.y * (area.bottom - area.top),
  };
}

export function spotFromPoint(point: Point, area: Box): Spot {
  const share = (value: number, low: number, high: number) =>
    high > low ? Math.min(1, Math.max(0, (value - low) / (high - low))) : 1;
  return {
    x: share(point.x, area.left, area.right),
    y: share(point.y, area.top, area.bottom),
  };
}

export function bodyBox(point: Point, scale: number): Box {
  return {
    left: point.x - blipBody.halfWidth * scale,
    right: point.x + blipBody.halfWidth * scale,
    top: point.y - blipBody.height * scale,
    bottom: point.y,
  };
}

/** Touching edges by a hair does not count as covering. */
const slack = 3;

export function covers(box: Box, obstacles: readonly Box[]): boolean {
  return obstacles.some(
    (obstacle) =>
      box.right - slack > obstacle.left &&
      box.left + slack < obstacle.right &&
      box.bottom - slack > obstacle.top &&
      box.top + slack < obstacle.bottom,
  );
}

const searchStep = 14;

/** The nearest place to `wanted` where BLIP covers no control. */
export function nearestClear(
  wanted: Point,
  obstacles: readonly Box[],
  area: Box,
  scale: number,
): Point | null {
  const start = clampPoint(wanted, area);
  if (!covers(bodyBox(start, scale), obstacles)) return start;
  let best: Point | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  const across = Math.ceil((area.right - area.left) / searchStep);
  const down = Math.ceil((area.bottom - area.top) / searchStep);
  for (let row = 0; row <= down; row += 1) {
    const y = Math.max(area.top, area.bottom - row * searchStep);
    for (let column = 0; column <= across; column += 1) {
      const x = Math.max(area.left, area.right - column * searchStep);
      const distance = Math.hypot(x - start.x, y - start.y);
      if (distance >= bestDistance) continue;
      if (covers(bodyBox({ x, y }, scale), obstacles)) continue;
      best = { x, y };
      bestDistance = distance;
    }
  }
  return best;
}

/** How far the legs hang below the edge BLIP sits on. */
export const legDrop = 9;

/** A place on a card's top edge that covers no control, from its end inwards. */
export function perchPoint(
  card: Box,
  obstacles: readonly Box[],
  area: Box,
  scale: number,
): Point | null {
  const y = card.top + legDrop * scale;
  if (y < area.top || y > area.bottom) return null;
  const half = blipBody.halfWidth * scale;
  for (let x = card.right - half - 8; x >= card.left + half; x -= searchStep) {
    if (x > area.right || x < area.left) continue;
    const seat = bodyBox({ x, y: card.top }, scale);
    if (!covers(seat, obstacles)) return { x, y };
  }
  return null;
}

/** The longest clear stretch along a vertical edge, or null if none is long. */
export function climbStretch(
  wall: Box,
  obstacles: readonly Box[],
  area: Box,
  scale: number,
): { x: number; from: number; to: number } | null {
  const x = wall.right;
  const reach = blipBody.height * scale;
  const half = blipBody.halfWidth * scale;
  const shortest = 120;
  let best: { from: number; to: number } | null = null;
  let start: number | null = null;
  const last = Math.min(wall.bottom, area.bottom) - half;
  for (
    let y = Math.max(wall.top, 0) + half;
    y <= last + searchStep;
    y += searchStep
  ) {
    const clear =
      y <= last &&
      !covers(
        { left: x, right: x + reach, top: y - half, bottom: y + half },
        obstacles,
      );
    if (clear) start ??= y;
    else if (start !== null) {
      const to = y - searchStep;
      if (!best || to - start > best.to - best.from) best = { from: start, to };
      start = null;
    }
  }
  return best && best.to - best.from >= shortest ? { x, ...best } : null;
}

const controls = [
  'button',
  'a[href]',
  'input',
  'select',
  'textarea',
  'summary',
  'progress',
  'audio',
  'video',
  '[role="tab"]',
  '[role="alert"]',
  '[contenteditable="true"]',
  '[draggable="true"]',
  '.tm-checkbox',
].join(',');

const words = 'h1, h2, h3, p, li, dt, dd, time, strong, .tm-status-indicator';

function onScreen(box: Box, viewport: Viewport): boolean {
  return (
    box.right > box.left &&
    box.bottom > box.top &&
    box.right > 0 &&
    box.bottom > 0 &&
    box.left < viewport.width &&
    box.top < viewport.height
  );
}

function isShown(element: Element): boolean {
  return (
    typeof element.checkVisibility !== 'function' ||
    element.checkVisibility({ visibilityProperty: true })
  );
}

/** The window boxes of the controls a person may need, without BLIP's own. */
export function controlBoxes(document: Document, viewport: Viewport): Box[] {
  const boxes: Box[] = [];
  for (const element of document.querySelectorAll(controls)) {
    if (element.closest('[data-companion]')) continue;
    const box = element.getBoundingClientRect();
    if (onScreen(box, viewport) && isShown(element)) boxes.push(box);
  }
  return boxes;
}

/**
 * The boxes of the words on screen. BLIP avoids them when it has to choose a
 * place by itself, but may stand on them where the person put it.
 */
export function textBoxes(document: Document, viewport: Viewport): Box[] {
  const boxes: Box[] = [];
  for (const element of document.querySelectorAll(words)) {
    if (element.closest('[data-companion]')) continue;
    if (!onScreen(element.getBoundingClientRect(), viewport)) continue;
    if (!isShown(element)) continue;
    for (const node of element.childNodes) {
      if (node.nodeType !== 3 || !node.textContent?.trim()) continue;
      // The words themselves, not the full width of their paragraph.
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (onScreen(box, viewport)) boxes.push(box);
    }
  }
  return boxes;
}
