import { describe, expect, it, vi } from 'vitest';
import {
  levelStatus,
  loudPeakPosition,
  noSignalAfterMs,
  silentReading,
  startLevelMeter,
  type LevelReading,
} from '../src/renderer/audio/level-meter';
import {
  FakeAudioContext,
  FakeTrack,
  fakeMeterEnvironment,
  fakeStream,
} from './fakes/media';

const fftSize = 256;
const loud = () => new Float32Array(fftSize).fill(0.5);
const silent = () => new Float32Array(fftSize);

function setup() {
  const context = new FakeAudioContext();
  const clock = fakeMeterEnvironment(context);
  const readings: LevelReading[] = [];
  const meter = startLevelMeter(
    fakeStream(new FakeTrack('mic')),
    (reading) => readings.push(reading),
    clock.environment,
    { fftSize, reportIntervalMs: 50 },
  );
  return { context, clock, readings, meter };
}

describe('startLevelMeter', () => {
  it('analyses the stream without routing it to the speakers', () => {
    const { context } = setup();
    expect(context.analyser.fftSize).toBe(fftSize);
    expect(context.source.connect).toHaveBeenCalledExactlyOnceWith(
      context.analyser,
    );
  });

  it('reports a rising level, a held peak and dB values', () => {
    const { context, clock, readings } = setup();
    context.frames.push(loud(), loud(), loud(), loud());
    for (let index = 0; index < 4; index += 1) clock.frame(50);

    const last = readings.at(-1)!;
    expect(readings).toHaveLength(4);
    expect(last.rmsDb).toBeCloseTo(-6.02, 1);
    expect(last.peakDb).toBeCloseTo(-6.02, 1);
    expect(last.level).toBeGreaterThan(readings[0]!.level);
    expect(last.level).toBeLessThanOrEqual(0.9);
    expect(last.peak).toBeCloseTo(0.9, 2);
    expect(last.digitalSilence).toBe(false);
    expect(last.silentSince).toBeNull();
  });

  it('throttles readings to the report interval', () => {
    const { clock, readings } = setup();
    for (let index = 0; index < 10; index += 1) clock.frame(10);
    expect(readings).toHaveLength(2);
  });

  it('exposes exact digital silence with its start time', () => {
    const { context, clock, readings } = setup();
    context.frames.push(loud(), silent(), silent());
    clock.frame(50);
    clock.frame(50);
    clock.frame(50);
    expect(readings[0]!.digitalSilence).toBe(false);
    expect(readings[1]).toMatchObject({
      digitalSilence: true,
      silentSince: 100,
    });
    expect(readings[2]).toMatchObject({
      digitalSilence: true,
      silentSince: 100,
    });
    // FE-07: each reading carries its own time, so silence has a length.
    expect(readings.map((reading) => reading.measuredAt)).toEqual([
      50, 100, 150,
    ]);
  });

  it('stops the frame loop, disconnects and closes the AudioContext', async () => {
    const { context, clock, readings, meter } = setup();
    await meter.stop();
    await meter.stop();
    expect(clock.pendingFrames()).toBe(0);
    expect(context.source.disconnect).toHaveBeenCalledOnce();
    expect(context.analyser.disconnect).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
    clock.frame(50);
    expect(readings).toHaveLength(0);
  });

  it('closes the AudioContext if the graph cannot be built', () => {
    const context = new FakeAudioContext();
    vi.spyOn(context, 'createMediaStreamSource').mockImplementation(() => {
      throw new DOMException('No audio track', 'InvalidStateError');
    });
    const { environment } = fakeMeterEnvironment(context);
    expect(() =>
      startLevelMeter(fakeStream(new FakeTrack('m')), () => {}, environment),
    ).toThrow('No audio track');
    expect(context.close).toHaveBeenCalledOnce();
  });
});

describe('levelStatus (FE-07)', () => {
  const reading = (over: Partial<LevelReading>): LevelReading => ({
    ...silentReading,
    measuredAt: 10_000,
    ...over,
  });

  it('calls a short silence between words or tones a signal', () => {
    // Regression: Chromium's test tone has exact zeros between beeps, and the
    // hint said No signal while the bar moved.
    expect(
      levelStatus(
        reading({
          digitalSilence: true,
          silentSince: 10_000 - noSignalAfterMs + 1,
          level: 0.6,
          peak: 0.7,
        }),
      ),
    ).toBe('signal');
  });

  it('reports No signal after continuous exact silence', () => {
    expect(
      levelStatus(
        reading({
          digitalSilence: true,
          silentSince: 10_000 - noSignalAfterMs,
        }),
      ),
    ).toBe('silent');
  });

  it('warns about a peak near full scale', () => {
    expect(loudPeakPosition).toBeGreaterThan(0.95);
    expect(levelStatus(reading({ peak: loudPeakPosition }))).toBe('loud');
    expect(levelStatus(reading({ peak: loudPeakPosition - 0.01 }))).toBe(
      'signal',
    );
  });

  it('is a signal before the first reading', () => {
    expect(levelStatus(silentReading)).toBe('signal');
  });
});
