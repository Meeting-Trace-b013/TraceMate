/**
 * Streaming sample-rate converter using a Kaiser-windowed sinc low-pass
 * filter. Output sample n sits at input time n × inputRate / outputRate,
 * tracked with integers so long sessions never drift. Used inside the
 * capture AudioWorklet to turn the device rate into 16 kHz.
 */

export interface Resampler {
  readonly inputRate: number;
  readonly outputRate: number;
  /** Converts the next input samples and returns every output now complete. */
  process(input: Float32Array): Float32Array;
  /**
   * Ends the stream: returns the remaining outputs, for a total of
   * ceil(inputs × outputRate / inputRate). The resampler then accepts nothing.
   */
  flush(): Float32Array;
}

export interface ResamplerOptions {
  /** Passband edge as a fraction of the lower Nyquist frequency. */
  cutoffRatio?: number;
  /** Sinc zero crossings on each side of the centre. */
  zeroCrossings?: number;
  /** Kaiser β; about 8 gives roughly 80 dB of stopband attenuation. */
  kaiserBeta?: number;
  /** Table entries per input sample for interpolating the kernel. */
  phases?: number;
}

/** Zeroth-order modified Bessel function of the first kind. */
function besselI0(value: number): number {
  let sum = 1;
  let term = 1;
  const quarter = (value * value) / 4;
  for (let index = 1; index < 50; index += 1) {
    term *= quarter / (index * index);
    sum += term;
    if (term < sum * 1e-12) break;
  }
  return sum;
}

function gcd(left: number, right: number): number {
  let a = left;
  let b = right;
  while (b !== 0) [a, b] = [b, a % b];
  return a;
}

export function createResampler(
  inputRate: number,
  outputRate: number,
  {
    cutoffRatio = 0.9,
    zeroCrossings = 24,
    kaiserBeta = 8,
    phases = 256,
  }: ResamplerOptions = {},
): Resampler {
  for (const rate of [inputRate, outputRate]) {
    if (!Number.isInteger(rate) || rate < 1 || rate > 768_000) {
      throw new RangeError(
        'Sample rates must be integers from 1 to 768000 Hz.',
      );
    }
  }

  if (inputRate === outputRate) {
    let ended = false;
    return {
      inputRate,
      outputRate,
      process(input) {
        if (ended) throw new Error('The resampler was flushed.');
        return input.slice();
      },
      flush() {
        ended = true;
        return new Float32Array(0);
      },
    };
  }

  // Reduce the ratio so position arithmetic stays small and exact.
  const divisor = gcd(inputRate, outputRate);
  const step = inputRate / divisor;
  const denominator = outputRate / divisor;

  // Kernel h(τ) in input-sample units, cut off below the lower Nyquist.
  const cutoff = (Math.min(inputRate, outputRate) / 2) * cutoffRatio;
  const fc = cutoff / inputRate;
  const half = Math.ceil(zeroCrossings / (2 * fc));
  const table = new Float64Array(half * phases + 2);
  const normal = besselI0(kaiserBeta);
  for (let index = 0; index < table.length; index += 1) {
    const tau = index / phases;
    if (tau >= half) break;
    const x = 2 * fc * tau;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const ratio = tau / half;
    const window = besselI0(kaiserBeta * Math.sqrt(1 - ratio * ratio)) / normal;
    table[index] = 2 * fc * sinc * window;
  }

  function kernel(distance: number): number {
    const position = distance * phases;
    const index = Math.floor(position);
    if (index >= half * phases) return 0;
    const fraction = position - index;
    return table[index]! + (table[index + 1]! - table[index]!) * fraction;
  }

  // `buffer` holds input from absolute index `base`, preceded by `half` zeros
  // of history so the first output sees silence before the stream.
  let buffer = new Float32Array(Math.max(1024, 4 * half));
  let length = half;
  let base = -half;
  // Position of the next output in input samples is position / denominator.
  let position = 0;
  let inputs = 0;
  let outputs = 0;
  let ended = false;

  function append(input: Float32Array): void {
    if (length + input.length > buffer.length) {
      const grown = new Float32Array(
        Math.max(buffer.length * 2, length + input.length),
      );
      grown.set(buffer.subarray(0, length));
      buffer = grown;
    }
    buffer.set(input, length);
    length += input.length;
  }

  function render(limit: number): Float32Array {
    const produced: number[] = [];
    while (outputs < limit) {
      const centre = Math.floor(position / denominator);
      // The window needs input up to centre + half.
      if (centre + half - base >= length) break;
      const fraction = (position - centre * denominator) / denominator;
      const at = centre - base;
      let sum = 0;
      for (let tap = 0; tap < half; tap += 1) {
        sum += buffer[at - tap]! * kernel(fraction + tap);
        sum += buffer[at + 1 + tap]! * kernel(1 - fraction + tap);
      }
      produced.push(sum);
      position += step;
      outputs += 1;
    }

    // Drop input no future output can reach.
    const keepFrom = Math.floor(position / denominator) - half + 1;
    const drop = Math.min(length, Math.max(0, keepFrom - base));
    if (drop > 0) {
      buffer.copyWithin(0, drop, length);
      length -= drop;
      base += drop;
    }
    return Float32Array.from(produced);
  }

  return {
    inputRate,
    outputRate,
    process(input) {
      if (ended) throw new Error('The resampler was flushed.');
      inputs += input.length;
      append(input);
      return render(Number.POSITIVE_INFINITY);
    },
    flush() {
      if (ended) return new Float32Array(0);
      ended = true;
      append(new Float32Array(half + 1));
      const total = Math.ceil((inputs * outputRate) / inputRate);
      return render(total);
    },
  };
}
