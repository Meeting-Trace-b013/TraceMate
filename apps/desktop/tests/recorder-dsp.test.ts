import { describe, expect, it } from 'vitest';
import {
  CaptureProcessorCore,
  isCaptureProcessorOptions,
  type CaptureMessage,
} from '../src/renderer/audio/capture-processor';
import { downmix, floatToInt16 } from '../src/renderer/audio/pcm';
import { createResampler } from '../src/renderer/audio/resampler';
import { floatTone } from './fakes/audio';

/** Feeds a signal through in render quanta of 128 frames. */
function resampleAll(signal: Float32Array, inputRate: number, quantum = 128) {
  const resampler = createResampler(inputRate, 16_000);
  const parts: Float32Array[] = [];
  for (let offset = 0; offset < signal.length; offset += quantum) {
    parts.push(resampler.process(signal.subarray(offset, offset + quantum)));
  }
  parts.push(resampler.flush());
  const output = new Float32Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

/** Amplitude of one frequency by correlation, ignoring filter edges. */
function amplitudeAt(signal: Float32Array, frequency: number, rate: number) {
  const start = 2_000;
  const end = signal.length - 2_000;
  let sine = 0;
  let cosine = 0;
  for (let index = start; index < end; index += 1) {
    const phase = (2 * Math.PI * frequency * index) / rate;
    sine += signal[index]! * Math.sin(phase);
    cosine += signal[index]! * Math.cos(phase);
  }
  return (2 * Math.hypot(sine, cosine)) / (end - start);
}

describe('16 kHz resampler', () => {
  it.each([48_000, 44_100, 32_000, 96_000, 22_050])(
    'produces exactly ceil(n × 16000 / %i) samples with no drift',
    (rate) => {
      const length = rate * 3 + 77;
      const output = resampleAll(floatTone(length, 440, rate), rate);
      expect(output.length).toBe(Math.ceil((length * 16_000) / rate));
    },
  );

  it.each([48_000, 44_100])(
    'passes speech-band tones from %i Hz at unit gain and in phase',
    (rate) => {
      const input = floatTone(rate * 2, 1_000, rate, 0.5);
      const output = resampleAll(input, rate);
      expect(amplitudeAt(output, 1_000, 16_000)).toBeCloseTo(0.5, 2);
      // Output n sits at input time n × rate / 16000, so the phase matches.
      const expected = floatTone(output.length, 1_000, 16_000, 0.5);
      let worst = 0;
      for (let index = 2_000; index < output.length - 2_000; index += 1) {
        worst = Math.max(worst, Math.abs(output[index]! - expected[index]!));
      }
      expect(worst).toBeLessThan(0.002);
      expect(
        amplitudeAt(
          resampleAll(floatTone(rate * 2, 6_000, rate, 0.5), rate),
          6_000,
          16_000,
        ),
      ).toBeGreaterThan(0.49);
    },
  );

  it.each([48_000, 44_100])(
    'removes content above 8 kHz from %i Hz instead of aliasing it',
    (rate) => {
      // 12 kHz would alias to 4 kHz and 10 kHz to 6 kHz at 16 kHz.
      for (const [frequency, alias] of [
        [12_000, 4_000],
        [10_000, 6_000],
      ] as const) {
        const output = resampleAll(
          floatTone(rate * 2, frequency, rate, 0.5),
          rate,
        );
        const residual = amplitudeAt(output, alias, 16_000);
        expect(20 * Math.log10(residual / 0.5)).toBeLessThan(-60);
      }
    },
  );

  it('keeps the same output whatever the input chunking', () => {
    const input = floatTone(48_000, 700, 48_000);
    const quanta = resampleAll(input, 48_000, 128);
    const odd = resampleAll(input, 48_000, 997);
    expect(odd).toEqual(quanta);
  });

  it('copies samples when the rates match and refuses input after flush', () => {
    const resampler = createResampler(16_000, 16_000);
    const input = Float32Array.from([0.1, -0.2, 0.3]);
    expect(resampler.process(input)).toEqual(input);
    expect(resampler.flush()).toHaveLength(0);
    expect(() => resampler.process(input)).toThrow(/flushed/u);
    const converting = createResampler(48_000, 16_000);
    converting.flush();
    expect(() => converting.process(input)).toThrow(/flushed/u);
    expect(() => createResampler(0, 16_000)).toThrow(RangeError);
    expect(() => createResampler(44_100.5, 16_000)).toThrow(RangeError);
  });
});

describe('PCM conversion', () => {
  it('averages channels into mono and treats no channels as silence', () => {
    expect(
      downmix([Float32Array.from([1, 0.5]), Float32Array.from([0, -0.5])], 2),
    ).toEqual(Float32Array.from([0.5, 0]));
    expect(downmix([Float32Array.from([0.25, 0.75])], 2)).toEqual(
      Float32Array.from([0.25, 0.75]),
    );
    expect(downmix([], 3)).toEqual(new Float32Array(3));
  });

  it('maps full scale to the 16-bit limits and clamps the rest', () => {
    expect(
      floatToInt16(
        Float32Array.from([0, 1, -1, 0.5, -0.5, 1.5, -2, Number.NaN, Infinity]),
      ),
    ).toEqual(
      Int16Array.from([0, 32767, -32768, 16384, -16384, 32767, -32768, 0, 0]),
    );
  });
});

describe('capture processor core', () => {
  function run(inputRate: number, quanta: number, channels = 1) {
    const messages: CaptureMessage[] = [];
    const core = new CaptureProcessorCore({ inputRate }, (message) =>
      messages.push(message),
    );
    const signal = floatTone(quanta * 128, 440, inputRate);
    for (let index = 0; index < quanta; index += 1) {
      const quantum = signal.subarray(index * 128, (index + 1) * 128);
      expect(
        core.process(
          Array.from({ length: channels }, () => quantum),
          128,
        ),
      ).toBe(true);
    }
    return { core, messages, signal };
  }

  it('posts 100 ms batches of 16 kHz samples, then the remainder on flush', () => {
    const { core, messages } = run(48_000, 1_000);
    const before = messages.length;
    expect(
      messages.every(
        (message) =>
          message.type === 'samples' && message.samples.length === 1_600,
      ),
    ).toBe(true);
    core.flush();
    const total = messages
      .filter((message) => message.type === 'samples')
      .reduce((sum, message) => sum + message.samples.length, 0);
    expect(total).toBe(Math.ceil((1_000 * 128 * 16_000) / 48_000));
    expect(messages.length).toBeGreaterThan(before);
    expect(messages.at(-1)).toEqual({ type: 'flushed' });
    expect(core.process([new Float32Array(128)], 128)).toBe(false);
  });

  it('says when its first captured sample was processed, once, and not for quanta without input (REC-01)', () => {
    const messages: CaptureMessage[] = [];
    const core = new CaptureProcessorCore({ inputRate: 48_000 }, (message) =>
      messages.push(message),
    );
    const quantum = new Float32Array(128);
    // The device delivers nothing for the first two quanta.
    for (let index = 0; index < 90; index += 1)
      core.process(index < 2 ? [] : [quantum], 128, 5 + (index * 128) / 48_000);
    const batches = messages.filter((message) => message.type === 'samples');
    expect(batches.length).toBeGreaterThan(1);
    expect(batches[0]).toMatchObject({ startTime: 5 + 256 / 48_000 });
    for (const batch of batches.slice(1))
      expect(batch).not.toHaveProperty('startTime');
  });

  it('downmixes stereo and never converts missing quanta into captured samples', () => {
    const stereo = run(48_000, 300, 2);
    const mono = run(48_000, 300, 1);
    expect(stereo.messages).toEqual(mono.messages);

    const messages: CaptureMessage[] = [];
    const core = new CaptureProcessorCore({ inputRate: 48_000 }, (message) =>
      messages.push(message),
    );
    for (let index = 0; index < 375; index += 1) core.process([], 128);
    core.flush();
    const samples = messages.flatMap((message) =>
      message.type === 'samples' ? [...message.samples] : [],
    );
    expect(samples).toHaveLength(0);
    expect(messages).toEqual([{ type: 'flushed' }]);
  });

  it.each([
    [{ inputRate: 48_000 }, true],
    [{ inputRate: 44_100, batchSamples: 800 }, true],
    [{ inputRate: 2_000 }, false],
    [{ inputRate: 48_000.5 }, false],
    [{ inputRate: 48_000, batchSamples: 16_001 }, false],
    [{ inputRate: '48000' }, false],
    [null, false],
  ])('validates worklet options %j', (value, valid) => {
    expect(isCaptureProcessorOptions(value)).toBe(valid);
  });
});
