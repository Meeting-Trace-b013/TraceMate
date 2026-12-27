import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(
  new URL('../src/renderer/styles/tokens.css', import.meta.url),
  'utf-8',
);
const palette = new Map(
  [...css.matchAll(/--([a-z-]+):\s*#([\da-f]{6});/gi)].map((match) => [
    match[1],
    match[2],
  ]),
);

function luminance(token: string): number {
  const color = palette.get(token);
  if (!color) throw new Error(`Missing color token ${token}`);
  const channels = [0, 2, 4].map(
    (index) => Number.parseInt(color.slice(index, index + 2), 16) / 255,
  );
  const linear = channels.map((c) =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

describe('semantic token contrast', () => {
  it.each([
    ['text-primary', 'surface-panel', 4.5],
    ['text-secondary', 'surface-canvas', 4.5],
    ['text-muted', 'surface-inset', 4.5],
    ['text-muted', 'surface-raised', 4.5],
    ['text-on-action', 'action-primary', 4.5],
    ['text-on-action', 'action-hover', 4.5],
    ['text-on-action', 'action-pressed', 4.5],
    ['status-recording', 'surface-panel', 4.5],
    ['status-success', 'surface-panel', 4.5],
    ['status-warning', 'surface-panel', 4.5],
    ['status-danger', 'surface-panel', 4.5],
    // The In this meeting panel's group dot (FR-039). Its words carry it.
    ['status-no-signal', 'surface-panel', 3],
    ['status-no-signal', 'surface-raised', 3],
    ['text-secondary', 'surface-raised', 4.5],
    ['border-control', 'surface-canvas', 3],
    ['border-control', 'surface-inset', 3],
    ['border-control', 'surface-raised', 3],
    ['focus-ring', 'surface-canvas', 3],
    ['focus-ring', 'surface-raised', 3],
    // FE-09: notices, chosen controls and the dark sidebar.
    ['text-secondary', 'tint-warning', 4.5],
    ['text-secondary', 'tint-danger', 4.5],
    ['text-secondary', 'tint-success', 4.5],
    ['status-warning', 'tint-warning', 4.5],
    ['status-danger', 'tint-danger', 4.5],
    ['status-success', 'tint-success', 4.5],
    ['text-secondary', 'surface-selected', 4.5],
    ['action-primary', 'surface-raised', 4.5],
    ['sidebar-text', 'sidebar-surface', 4.5],
    ['sidebar-text', 'sidebar-hover', 4.5],
    ['sidebar-muted', 'sidebar-surface', 4.5],
    ['text-primary', 'sidebar-count', 4.5],
    ['text-on-action', 'sidebar-surface', 3],
  ])('%s on %s is at least %s:1', (foreground, background, minimum) => {
    const a = luminance(foreground);
    const b = luminance(background);
    expect(
      (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
    ).toBeGreaterThanOrEqual(minimum);
  });
});
