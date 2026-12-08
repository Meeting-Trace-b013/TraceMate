/** Deterministic synthetic audio for recorder tests. */

export function tone(
  length: number,
  frequency: number,
  amplitude = 10_000,
  sampleRate = 16_000,
): Int16Array {
  return Int16Array.from({ length }, (_, index) =>
    Math.round(
      amplitude * Math.sin((2 * Math.PI * frequency * index) / sampleRate),
    ),
  );
}

/** Full-range noise, the least compressible input. */
export function noise(length: number, seed = 1): Int16Array {
  let state = seed;
  return Int16Array.from({ length }, () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state & 0xffff) - 32768;
  });
}

/** A float sine at any sample rate, as Web Audio delivers it. */
export function floatTone(
  length: number,
  frequency: number,
  sampleRate: number,
  amplitude = 0.5,
): Float32Array {
  return Float32Array.from(
    { length },
    (_, index) =>
      amplitude * Math.sin((2 * Math.PI * frequency * index) / sampleRate),
  );
}
