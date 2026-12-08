import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encodeFlac, flacCrc16, flacCrc8 } from '../src/flac.js';
import { decodeFlac } from './flac-reader.js';

const sampleRate = 16_000;
const md5 = (bytes: Uint8Array) => createHash('md5').update(bytes).digest();

function tone(
  length: number,
  partials: [frequency: number, amplitude: number][],
): Int16Array {
  return Int16Array.from({ length }, (_, index) =>
    Math.round(
      partials.reduce(
        (sum, [frequency, amplitude]) =>
          sum +
          amplitude * Math.sin((2 * Math.PI * frequency * index) / sampleRate),
        0,
      ),
    ),
  );
}

/** Deterministic full-range noise, the least compressible input. */
function noise(length: number, seed = 1): Int16Array {
  let state = seed;
  return Int16Array.from({ length }, () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state & 0xffff) - 32768;
  });
}

function littleEndian(samples: Int16Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return bytes;
}

const signals: Record<string, Int16Array> = {
  '440 Hz tone': tone(16_000, [[440, 12_000]]),
  'two-tone mix': tone(20_000, [
    [180, 6_000],
    [3_100, 2_500],
  ]),
  'near-Nyquist tone': tone(9_000, [[7_900, 20_000]]),
  'digital silence': new Int16Array(10_000),
  'full-scale square': Int16Array.from({ length: 12_000 }, (_, index) =>
    Math.floor(index / 20) % 2 === 0 ? 32_767 : -32_768,
  ),
  'alternating extremes': Int16Array.from({ length: 5_000 }, (_, index) =>
    index % 2 === 0 ? 32_767 : -32_768,
  ),
  'white noise': noise(10_000),
};

describe('FLAC encoder', () => {
  it.each(Object.entries(signals))(
    'round-trips %s losslessly as 16 kHz mono 16-bit',
    (_name, samples) => {
      const bytes = encodeFlac(samples, { sampleRate, md5 });
      const decoded = decodeFlac(bytes);

      expect(decoded.samples).toEqual(samples);
      expect(decoded).toMatchObject({
        sampleRate,
        channels: 1,
        bitsPerSample: 16,
        totalSamples: samples.length,
        minBlockSize: 4096,
        maxBlockSize: 4096,
      });
      expect(Buffer.from(decoded.md5)).toEqual(md5(littleEndian(samples)));
      const frameSizes = decoded.frames.map((frame) => frame.byteLength);
      expect(decoded.minFrameSize).toBe(Math.min(...frameSizes));
      expect(decoded.maxFrameSize).toBe(Math.max(...frameSizes));
    },
  );

  it('chooses compact subframes for tones and silence and verbatim for noise', () => {
    const toneFrames = decodeFlac(
      encodeFlac(signals['440 Hz tone']!, { sampleRate }),
    ).frames;
    expect(
      toneFrames.every((frame) => frame.subframe.startsWith('fixed-')),
    ).toBe(true);
    expect(
      decodeFlac(encodeFlac(signals['digital silence']!, { sampleRate }))
        .frames,
    ).toSatisfy((frames: { subframe: string }[]) =>
      frames.every((frame) => frame.subframe === 'constant'),
    );
    expect(
      decodeFlac(
        encodeFlac(signals['white noise']!, { sampleRate }),
      ).frames.every((frame) => frame.subframe === 'verbatim'),
    ).toBe(true);

    const toneBytes = encodeFlac(tone(160_000, [[440, 8_000]]), { sampleRate });
    expect(toneBytes.length).toBeLessThan(160_000 * 2 * 0.5);
  });

  it.each([
    1, 2, 3, 4, 5, 15, 16, 17, 255, 256, 257, 4095, 4096, 4097, 8192, 8193,
  ])('encodes a %i-sample stream with a short final block', (length) => {
    const samples = tone(length, [[523, 9_000]]);
    const decoded = decodeFlac(encodeFlac(samples, { sampleRate, md5 }));
    expect(decoded.samples).toEqual(samples);
    expect(decoded.frames.map((frame) => frame.blockSize)).toEqual(
      Array.from({ length: Math.ceil(length / 4096) }, (_, index) =>
        Math.min(4096, length - index * 4096),
      ),
    );
  });

  it('numbers frames past the single-byte coded range', () => {
    const samples = tone(200 * 16, [[1_000, 5_000]]);
    const decoded = decodeFlac(
      encodeFlac(samples, { sampleRate, blockSize: 16 }),
    );
    expect(decoded.frames).toHaveLength(200);
    expect(decoded.frames.at(-1)?.frameNumber).toBe(199);
    expect(decoded.samples).toEqual(samples);
  });

  it('decodes each chunk of a split signal on its own', () => {
    const signal = tone(50_000, [
      [300, 7_000],
      [2_200, 3_000],
    ]);
    const cuts = [0, 16_000, 32_000, 48_000, 50_000];
    const chunks = cuts
      .slice(1)
      .map((end, index) =>
        encodeFlac(signal.subarray(cuts[index], end), { sampleRate, md5 }),
      );
    const decoded = chunks.map((bytes) => decodeFlac(bytes).samples);
    expect(decoded.map((samples) => samples.length)).toEqual([
      16_000, 16_000, 16_000, 2_000,
    ]);
    const joined = new Int16Array(signal.length);
    let offset = 0;
    for (const samples of decoded) {
      joined.set(samples, offset);
      offset += samples.length;
    }
    expect(joined).toEqual(signal);
  });

  it('keeps 30 seconds of incompressible audio under 2 MiB', () => {
    const bytes = encodeFlac(noise(30 * sampleRate, 9), { sampleRate });
    expect(bytes.length).toBeLessThan(2 * 1024 * 1024);
    expect(decodeFlac(bytes).totalSamples).toBe(480_000);
  });

  it('writes a zero MD5 signature when none is supplied', () => {
    const bytes = encodeFlac(signals['440 Hz tone']!, { sampleRate });
    expect([...decodeFlac(bytes).md5]).toEqual(new Array(16).fill(0));
  });

  it('rejects empty input and unsupported options', () => {
    expect(() => encodeFlac(new Int16Array(0), { sampleRate })).toThrow(
      RangeError,
    );
    expect(() => encodeFlac(new Int16Array(4), { sampleRate: 0 })).toThrow(
      RangeError,
    );
    expect(() =>
      encodeFlac(new Int16Array(4), { sampleRate: 16_000.5 }),
    ).toThrow(RangeError);
    expect(() =>
      encodeFlac(new Int16Array(4), { sampleRate, blockSize: 15 }),
    ).toThrow(RangeError);
    expect(() =>
      encodeFlac(new Int16Array(4), {
        sampleRate,
        md5: () => new Uint8Array(8),
      }),
    ).toThrow(RangeError);
  });

  it('computes the FLAC CRC-8 and CRC-16 check values', () => {
    const check = new TextEncoder().encode('123456789');
    expect(flacCrc8(check)).toBe(0xf4);
    expect(flacCrc16(check)).toBe(0xfee8);
  });
});
