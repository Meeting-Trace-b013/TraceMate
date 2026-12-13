import {
  amplitudeToDb,
  amplitudeToMeter,
  dbToMeter,
  holdPeak,
  measureFrame,
  meterFloorDb,
  smoothMeter,
  trackSilenceStart,
  type PeakHold,
} from './levels';

export interface LevelReading {
  /** Smoothed 0–1 meter position from RMS. */
  level: number;
  /** Held 0–1 peak marker position. */
  peak: number;
  rmsDb: number;
  peakDb: number;
  /** The latest frame is exactly zero, as a muted or blocked device produces. */
  digitalSilence: boolean;
  /** Monotonic time continuous digital silence began, or null. */
  silentSince: number | null;
  /** Monotonic time of the frame this reading describes. */
  measuredAt: number;
}

export const silentReading: LevelReading = {
  level: 0,
  peak: 0,
  rmsDb: meterFloorDb,
  peakDb: meterFloorDb,
  digitalSilence: false,
  silentSince: null,
  measuredAt: 0,
};

/**
 * What the level says about the input (FE-07). A single silent frame is
 * normal between words or tones, so No signal needs continuous exact zeros.
 */
export type LevelStatus = 'silent' | 'loud' | 'signal';

/** Continuous digital silence this long reads as No signal. */
export const noSignalAfterMs = 1_500;
/** A held peak at or above −1 dBFS reads as too loud. */
export const loudPeakPosition = dbToMeter(-1);

export function levelStatus(reading: LevelReading): LevelStatus {
  if (
    reading.digitalSilence &&
    reading.silentSince !== null &&
    reading.measuredAt - reading.silentSince >= noSignalAfterMs
  )
    return 'silent';
  if (reading.peak >= loudPeakPosition) return 'loud';
  return 'signal';
}

/** The Web Audio surface the meter uses, so tests can supply fakes. */
export interface AnalyserLike {
  fftSize: number;
  getFloatTimeDomainData(array: Float32Array<ArrayBuffer>): void;
  disconnect(): void;
}

export interface SourceLike<Node extends AnalyserLike> {
  connect(destination: Node): unknown;
  disconnect(): void;
}

export interface AudioContextLike<Node extends AnalyserLike = AnalyserLike> {
  readonly state: string;
  createMediaStreamSource(stream: MediaStream): SourceLike<Node>;
  createAnalyser(): Node;
  close(): Promise<void>;
}

export interface MeterEnvironment<Node extends AnalyserLike = AnalyserLike> {
  createAudioContext(): AudioContextLike<Node>;
  /** Monotonic milliseconds. */
  now(): number;
  requestFrame(callback: () => void): number;
  cancelFrame(handle: number): void;
}

export interface MeterOptions {
  /** Minimum gap between reported readings. */
  reportIntervalMs?: number;
  fftSize?: number;
}

export interface LevelMeter {
  stop(): Promise<void>;
}

export function browserMeterEnvironment(): MeterEnvironment<AnalyserNode> {
  return {
    createAudioContext: () => new AudioContext(),
    now: () => performance.now(),
    requestFrame: (callback) => requestAnimationFrame(() => callback()),
    cancelFrame: (handle) => cancelAnimationFrame(handle),
  };
}

/**
 * Analyse a stream's input level. The analyser is never connected to the
 * output, so the microphone is not played back.
 */
export function startLevelMeter<Node extends AnalyserLike>(
  stream: MediaStream,
  onReading: (reading: LevelReading) => void,
  environment: MeterEnvironment<Node>,
  { reportIntervalMs = 50, fftSize = 2048 }: MeterOptions = {},
): LevelMeter {
  const context = environment.createAudioContext();
  let source: SourceLike<Node>;
  let analyser: Node;
  try {
    source = context.createMediaStreamSource(stream);
    analyser = context.createAnalyser();
    analyser.fftSize = fftSize;
    source.connect(analyser);
  } catch (error) {
    void context.close().catch(() => undefined);
    throw error;
  }

  const samples = new Float32Array(fftSize);
  let level = 0;
  let peak: PeakHold = { value: 0, heldAt: environment.now() };
  let silentSince: number | null = null;
  let lastFrameAt = environment.now();
  let lastReportAt = Number.NEGATIVE_INFINITY;
  let frame: number | null = null;
  let stopped = false;

  function tick(): void {
    if (stopped) return;
    const now = environment.now();
    analyser.getFloatTimeDomainData(samples);
    const measured = measureFrame(samples);

    level = smoothMeter(
      level,
      amplitudeToMeter(measured.rms),
      now - lastFrameAt,
    );
    peak = holdPeak(peak, amplitudeToMeter(measured.peak), now);
    silentSince = trackSilenceStart(silentSince, measured.digitalSilence, now);
    lastFrameAt = now;

    if (now - lastReportAt >= reportIntervalMs) {
      lastReportAt = now;
      onReading({
        level,
        peak: Math.max(peak.value, level),
        rmsDb: amplitudeToDb(measured.rms),
        peakDb: amplitudeToDb(measured.peak),
        digitalSilence: measured.digitalSilence,
        silentSince,
        measuredAt: now,
      });
    }

    frame = environment.requestFrame(tick);
  }

  frame = environment.requestFrame(tick);

  return {
    async stop() {
      if (stopped) return;
      stopped = true;
      if (frame !== null) environment.cancelFrame(frame);
      source.disconnect();
      analyser.disconnect();
      if (context.state !== 'closed') await context.close();
    },
  };
}
