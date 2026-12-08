/** Average the channels of one render quantum into mono. */
export function downmix(
  channels: readonly Float32Array[],
  frames: number,
): Float32Array {
  const mono = new Float32Array(frames);
  if (channels.length === 0) return mono;
  for (const channel of channels) {
    for (let index = 0; index < frames; index += 1) {
      mono[index]! += channel[index] ?? 0;
    }
  }
  if (channels.length > 1) {
    for (let index = 0; index < frames; index += 1) {
      mono[index]! /= channels.length;
    }
  }
  return mono;
}

/**
 * Float samples in [-1, 1] to signed 16-bit, clamping out-of-range and
 * non-finite values. Negative full scale maps to -32768 and positive to 32767.
 */
export function floatToInt16(samples: Float32Array): Int16Array {
  const output = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index]!;
    const clamped = Number.isFinite(sample)
      ? Math.max(-1, Math.min(1, sample))
      : 0;
    output[index] = Math.round(clamped < 0 ? clamped * 32768 : clamped * 32767);
  }
  return output;
}
