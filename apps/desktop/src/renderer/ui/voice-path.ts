/**
 * The shape of the TraceMate line: a few made-up voices drawn as one
 * waveform. It is geometry only and never reads audio.
 */

/** Seven speaking spots across the line, loudest in the middle. */
const spots = [-250, -170, -88, 0, 88, 170, 250];
const sizes = [0.22, 0.45, 0.75, 1, 0.75, 0.45, 0.22];

/** The widest the moving part of the line gets, in CSS pixels. */
const maxSpan = 720;

function smooth(value: number): number {
  const v = Math.max(0, Math.min(1, value));
  return v * v * (3 - 2 * v);
}

export function fixed(value: number): string {
  return value.toFixed(1);
}

/** How long the moving part of the line is in a box `width` wide. */
export function lineSpan(width: number): number {
  return Math.max(0, Math.min(maxSpan, width - 64));
}

/**
 * One voice of the line as SVG path data: flat from the left edge, moving
 * across the middle and flat again to the right edge. `loudness` 0 is a flat
 * line.
 */
export function voicePath(
  voice: number,
  time: number,
  width: number,
  y: number,
  amplitude: number,
  loudness: number,
): string {
  const span = lineSpan(width);
  const middle = width / 2;
  const from = middle - span / 2;
  let path = `M0 ${fixed(y)}L${fixed(from)} ${fixed(y)}`;
  if (span > 0) {
    const scale = span / maxSpan;
    const say = sizes.map(
      (size, j) =>
        size *
        (0.3 +
          0.7 * Math.sin(time * (0.9 + 0.13 * ((j * 3) % 5)) + j * 1.9) ** 2),
    );
    for (let x = from; x <= from + span; x += 3) {
      const u = (x - middle) / scale;
      let level = 0;
      for (let j = 0; j < spots.length; j++) {
        const q = (u - (spots[j] ?? 0)) / 52;
        level += (say[j] ?? 0) * Math.exp(-q * q);
      }
      const wave =
        Math.sin(u * 0.118 + 0.6) * Math.cos(time * 3.1 + voice * 0.55) +
        0.75 *
          Math.sin(u * 0.081 + 2) *
          Math.cos(time * 2.3 + 1.9 + voice * 0.7) +
        0.45 * Math.sin(u * 0.163) * Math.cos(time * 4.2 + 0.8 + voice * 0.4);
      const edge = smooth((u + 360) / 90) * smooth((360 - u) / 90);
      const offset =
        42 * amplitude * loudness * level * edge * wave * (1 - voice * 0.13);
      path += `L${fixed(x)} ${fixed(y + offset)}`;
    }
  }
  return `${path}L${fixed(width)} ${fixed(y)}`;
}
