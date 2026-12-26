import { recordingSampleRate } from '../../recorder';
import { downmix, floatToInt16 } from './pcm';
import { createResampler, type Resampler } from './resampler';

/** Name the capture AudioWorklet registers. */
export const captureProcessorName = 'tracemate-capture';
/** Samples per message to the page: 100 ms at 16 kHz. */
export const defaultBatchSamples = 1_600;

export interface CaptureProcessorOptions {
  inputRate: number;
  batchSamples?: number;
}

/** Messages the worklet posts to the page. */
export type CaptureMessage =
  | {
      type: 'samples';
      samples: Int16Array;
      /**
       * The audio context's time, in seconds, when the first captured sample
       * was processed. Only on the first batch.
       */
      startTime?: number;
    }
  | { type: 'flushed' };

/** Messages the page posts to the worklet. */
export type CaptureCommand = { type: 'flush' };

export function isCaptureProcessorOptions(
  value: unknown,
): value is CaptureProcessorOptions {
  if (typeof value !== 'object' || value === null) return false;
  const { inputRate, batchSamples } = value as Record<string, unknown>;
  return (
    typeof inputRate === 'number' &&
    Number.isInteger(inputRate) &&
    inputRate >= 3_000 &&
    inputRate <= 768_000 &&
    (batchSamples === undefined ||
      (typeof batchSamples === 'number' &&
        Number.isInteger(batchSamples) &&
        batchSamples >= 16 &&
        batchSamples <= recordingSampleRate))
  );
}

/**
 * The capture pipeline inside the AudioWorklet: mono downmix, resampling to
 * 16 kHz, conversion to 16-bit and batching. Kept free of worklet globals so
 * tests can drive it with synthetic quanta.
 */
export class CaptureProcessorCore {
  private readonly resampler: Resampler;
  private readonly batchSamples: number;
  private batch: Int16Array;
  private filled = 0;
  private ended = false;
  private startTime: number | undefined;
  private posted = false;

  constructor(
    { inputRate, batchSamples = defaultBatchSamples }: CaptureProcessorOptions,
    private readonly post: (message: CaptureMessage) => void,
  ) {
    this.resampler = createResampler(inputRate, recordingSampleRate);
    this.batchSamples = batchSamples;
    this.batch = new Int16Array(batchSamples);
  }

  /** Passes through captured silence and ignores a quantum without input. */
  process(
    channels: readonly Float32Array[],
    frames: number,
    contextTime?: number,
  ): boolean {
    if (this.ended) return false;
    if (!channels[0]?.length) return true;
    this.startTime ??= contextTime;
    this.push(floatToInt16(this.resampler.process(downmix(channels, frames))));
    return true;
  }

  /** Emits the resampler tail and the partial batch, then `flushed`. */
  flush(): void {
    if (this.ended) return;
    this.ended = true;
    this.push(floatToInt16(this.resampler.flush()));
    if (this.filled > 0) {
      this.postBatch(this.batch.slice(0, this.filled));
      this.filled = 0;
    }
    this.post({ type: 'flushed' });
  }

  private postBatch(samples: Int16Array): void {
    const first = !this.posted && this.startTime !== undefined;
    this.posted = true;
    this.post({
      type: 'samples',
      samples,
      ...(first ? { startTime: this.startTime! } : {}),
    });
  }

  private push(samples: Int16Array): void {
    let read = 0;
    while (read < samples.length) {
      const take = Math.min(
        this.batchSamples - this.filled,
        samples.length - read,
      );
      this.batch.set(samples.subarray(read, read + take), this.filled);
      this.filled += take;
      read += take;
      if (this.filled === this.batchSamples) {
        this.postBatch(this.batch);
        this.batch = new Int16Array(this.batchSamples);
        this.filled = 0;
      }
    }
  }
}
