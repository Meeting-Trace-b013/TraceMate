import { describe, expect, it } from 'vitest';
import {
  amplitudeToDb,
  amplitudeToMeter,
  dbToMeter,
  holdPeak,
  isDigitalSilence,
  measureFrame,
  meterFloorDb,
  smoothMeter,
  trackSilenceStart,
} from '../src/renderer/audio/levels';

describe('measureFrame', () => {
  it('computes RMS and peak of a full-scale square wave', () => {
    const frame = Float32Array.from([1, -1, 1, -1]);
    expect(measureFrame(frame)).toEqual({
      rms: 1,
      peak: 1,
      digitalSilence: false,
    });
  });

  it('computes RMS and peak of a sine wave', () => {
    const frame = Float32Array.from({ length: 4800 }, (_, index) =>
      Math.sin((2 * Math.PI * 440 * index) / 48000),
    );
    const levels = measureFrame(frame);
    expect(levels.rms).toBeCloseTo(Math.SQRT1_2, 3);
    expect(levels.peak).toBeCloseTo(1, 3);
  });

  it('flags only exact zeros as digital silence', () => {
    expect(measureFrame(new Float32Array(512)).digitalSilence).toBe(true);
    const quiet = new Float32Array(512);
    quiet[100] = 1e-7;
    expect(measureFrame(quiet).digitalSilence).toBe(false);
    expect(measureFrame(quiet).rms).toBeGreaterThan(0);
  });

  it('ignores non-finite samples for level and treats them as signal', () => {
    const frame = [0, Number.NaN, 0.5, Number.POSITIVE_INFINITY];
    const levels = measureFrame(frame);
    expect(levels.peak).toBe(0.5);
    expect(levels.rms).toBeCloseTo(Math.sqrt(0.25 / 2));
    expect(levels.digitalSilence).toBe(false);
  });

  it('reports an empty frame as zero level without silence', () => {
    expect(measureFrame([])).toEqual({
      rms: 0,
      peak: 0,
      digitalSilence: false,
    });
  });
});

describe('isDigitalSilence', () => {
  it('is true for an all-zero frame, including negative zero', () => {
    expect(isDigitalSilence(Float32Array.from([0, -0, 0]))).toBe(true);
  });

  it('is false for any non-zero sample, a NaN or an empty frame', () => {
    expect(isDigitalSilence([0, 0, 1e-9])).toBe(false);
    expect(isDigitalSilence([0, Number.NaN])).toBe(false);
    expect(isDigitalSilence([])).toBe(false);
  });
});

describe('dB conversion', () => {
  it('maps full scale to 0 dB and halves to about -6 dB', () => {
    expect(amplitudeToDb(1)).toBe(0);
    expect(amplitudeToDb(0.5)).toBeCloseTo(-6.0206, 3);
    expect(amplitudeToDb(0.1)).toBeCloseTo(-20, 6);
  });

  it('clamps zero, negative, tiny and invalid amplitudes to the floor', () => {
    expect(amplitudeToDb(0)).toBe(meterFloorDb);
    expect(amplitudeToDb(-1)).toBe(meterFloorDb);
    expect(amplitudeToDb(1e-9)).toBe(meterFloorDb);
    expect(amplitudeToDb(Number.NaN)).toBe(meterFloorDb);
  });

  it('clamps over-range amplitudes to 0 dB', () => {
    expect(amplitudeToDb(4)).toBe(0);
  });

  it('maps the dB range linearly onto 0–1', () => {
    expect(dbToMeter(0)).toBe(1);
    expect(dbToMeter(meterFloorDb)).toBe(0);
    expect(dbToMeter(-30)).toBeCloseTo(0.5);
    expect(dbToMeter(-90)).toBe(0);
    expect(dbToMeter(6)).toBe(1);
    expect(dbToMeter(Number.NaN)).toBe(0);
    expect(dbToMeter(-20, -40)).toBeCloseTo(0.5);
  });

  it('combines both steps for display', () => {
    expect(amplitudeToMeter(1)).toBe(1);
    expect(amplitudeToMeter(0)).toBe(0);
    expect(amplitudeToMeter(0.001)).toBeCloseTo(0, 6);
    expect(amplitudeToMeter(0.1)).toBeCloseTo(2 / 3);
  });
});

describe('smoothMeter', () => {
  it('rises faster than it falls', () => {
    const rising = smoothMeter(0, 1, 30);
    const falling = smoothMeter(1, 0, 30);
    expect(rising).toBeCloseTo(1 - Math.exp(-1));
    expect(1 - falling).toBeLessThan(rising);
  });

  it('converges on the target and is frame-rate independent', () => {
    let fine = 0;
    for (let step = 0; step < 10; step += 1) fine = smoothMeter(fine, 0.8, 10);
    expect(fine).toBeCloseTo(smoothMeter(0, 0.8, 100), 10);
    expect(smoothMeter(0, 0.8, 10_000)).toBeCloseTo(0.8);
  });

  it('keeps the previous value when no time passed', () => {
    expect(smoothMeter(0.4, 1, 0)).toBe(0.4);
  });
});

describe('holdPeak', () => {
  const options = { holdMs: 1000, fallPerSecond: 0.5 };

  it('jumps to a new maximum immediately', () => {
    expect(holdPeak({ value: 0.2, heldAt: 0 }, 0.7, 50, options)).toEqual({
      value: 0.7,
      heldAt: 50,
    });
  });

  it('holds, then falls at the set rate, and never drops below the level', () => {
    const held = { value: 0.8, heldAt: 0 };
    expect(holdPeak(held, 0.1, 900, options)).toBe(held);
    expect(holdPeak(held, 0.1, 1400, options).value).toBeCloseTo(0.6);
    expect(holdPeak(held, 0.1, 3000, options)).toEqual({
      value: 0.1,
      heldAt: 3000,
    });
  });
});

describe('trackSilenceStart', () => {
  it('records when continuous silence began and clears on signal', () => {
    let since = trackSilenceStart(null, true, 100);
    expect(since).toBe(100);
    since = trackSilenceStart(since, true, 500);
    expect(since).toBe(100);
    expect(trackSilenceStart(since, false, 600)).toBeNull();
  });
});
