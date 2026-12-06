/** Lowest level the meter shows. Quieter input reads as an empty bar. */
export const meterFloorDb = -60;

export interface FrameLevels {
  /** Root mean square amplitude, 0–1 for full-scale float samples. */
  rms: number;
  /** Largest absolute sample amplitude. */
  peak: number;
  /** Every sample in the frame is exactly zero. */
  digitalSilence: boolean;
}

/**
 * Measure one analysis frame of float PCM samples. Non-finite samples are
 * ignored for RMS and peak and do not count as silence.
 */
export function measureFrame(samples: ArrayLike<number>): FrameLevels {
  let sumOfSquares = 0;
  let peak = 0;
  let counted = 0;
  let digitalSilence = samples.length > 0;

  for (let index = 0; index < samples.length; index += 1) {
    const sample = samples[index] ?? 0;
    if (sample !== 0) digitalSilence = false;
    if (!Number.isFinite(sample)) continue;

    const magnitude = Math.abs(sample);
    sumOfSquares += sample * sample;
    if (magnitude > peak) peak = magnitude;
    counted += 1;
  }

  return {
    rms: counted === 0 ? 0 : Math.sqrt(sumOfSquares / counted),
    peak,
    digitalSilence,
  };
}

/** True only when the frame is non-empty and every sample is exactly zero. */
export function isDigitalSilence(samples: ArrayLike<number>): boolean {
  if (samples.length === 0) return false;
  for (let index = 0; index < samples.length; index += 1) {
    if (samples[index] !== 0) return false;
  }
  return true;
}

/** Amplitude to dBFS, clamped to [floorDb, 0]. Zero maps to the floor. */
export function amplitudeToDb(
  amplitude: number,
  floorDb = meterFloorDb,
): number {
  if (!Number.isFinite(amplitude) || amplitude <= 0) return floorDb;
  const db = 20 * Math.log10(amplitude);
  return Math.min(0, Math.max(floorDb, db));
}

/** dBFS to a linear 0–1 meter position across [floorDb, 0]. */
export function dbToMeter(db: number, floorDb = meterFloorDb): number {
  if (Number.isNaN(db)) return 0;
  const position = (db - floorDb) / -floorDb;
  return Math.min(1, Math.max(0, position));
}

export function amplitudeToMeter(
  amplitude: number,
  floorDb = meterFloorDb,
): number {
  return dbToMeter(amplitudeToDb(amplitude, floorDb), floorDb);
}

export interface Ballistics {
  /** Time constant for a rising level. */
  attackMs: number;
  /** Time constant for a falling level. */
  releaseMs: number;
}

export const defaultBallistics: Ballistics = { attackMs: 30, releaseMs: 300 };

/**
 * Exponential smoothing that rises quickly and falls slowly, independent of
 * the frame rate.
 */
export function smoothMeter(
  previous: number,
  target: number,
  elapsedMs: number,
  ballistics: Ballistics = defaultBallistics,
): number {
  if (elapsedMs <= 0) return previous;
  const tau = target > previous ? ballistics.attackMs : ballistics.releaseMs;
  const weight = 1 - Math.exp(-elapsedMs / tau);
  return previous + (target - previous) * weight;
}

export interface PeakHold {
  value: number;
  /** Monotonic time when the held value was set. */
  heldAt: number;
}

export interface PeakHoldOptions {
  holdMs: number;
  /** Meter units per second the marker falls after the hold. */
  fallPerSecond: number;
}

export const defaultPeakHold: PeakHoldOptions = {
  holdMs: 1200,
  fallPerSecond: 0.5,
};

/** Hold the highest recent level, then let the marker fall steadily. */
export function holdPeak(
  previous: PeakHold,
  value: number,
  now: number,
  options: PeakHoldOptions = defaultPeakHold,
): PeakHold {
  if (value >= previous.value) return { value, heldAt: now };

  const fallingFor = now - previous.heldAt - options.holdMs;
  if (fallingFor <= 0) return previous;

  const fallen = previous.value - (fallingFor / 1000) * options.fallPerSecond;
  if (fallen <= value) return { value, heldAt: now };
  return { value: fallen, heldAt: previous.heldAt };
}

/**
 * Track when continuous digital silence began. Returns null while signal is
 * present.
 */
export function trackSilenceStart(
  silentSince: number | null,
  digitalSilence: boolean,
  now: number,
): number | null {
  if (!digitalSilence) return null;
  return silentSince ?? now;
}
