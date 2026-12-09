import { samplesPerMillisecond } from '../../recorder';

/** A cut of contiguous PCM ready to encode. */
export interface PcmChunk {
  sequence: number;
  /** Index of the chunk's first sample since the session's first sample. */
  startSample: number;
  startOffsetMs: number;
  durationMs: number;
  samples: Int16Array;
}

export interface Chunker {
  /** Buffers samples and returns every chunk they complete, in order. */
  append(samples: Int16Array): PcmChunk[];
  /**
   * Seals the partial chunk and closes the chunker. Returns null when nothing
   * is buffered.
   */
  flush(): PcmChunk | null;
  /** Samples accepted since the session's first sample. */
  readonly totalSamples: number;
}

/** The API's duration rule: samples over 16, rounded up to a whole ms. */
export function chunkDurationMs(sampleCount: number): number {
  return Math.ceil(sampleCount / samplesPerMillisecond);
}

/**
 * Cuts a sample stream into chunks of exactly `chunkSamples`, except the last.
 * Offsets come from the sample clock, so consecutive chunks have no gap or
 * overlap. `chunkSamples` must be a whole number of milliseconds so each full
 * chunk's offset is an exact integer.
 */
export function createChunker(
  chunkSamples: number,
  firstSequence = 0,
  segmentOffsetMs = 0,
): Chunker {
  if (
    !Number.isSafeInteger(chunkSamples) ||
    chunkSamples < samplesPerMillisecond ||
    chunkSamples % samplesPerMillisecond !== 0
  ) {
    throw new RangeError('A chunk must be a whole number of milliseconds.');
  }

  let buffer = new Int16Array(chunkSamples);
  let filled = 0;
  let sequence = firstSequence;
  let sealedSamples = 0;
  let closed = false;

  function seal(length: number): PcmChunk {
    const chunk: PcmChunk = {
      sequence,
      startSample: segmentOffsetMs * samplesPerMillisecond + sealedSamples,
      startOffsetMs: segmentOffsetMs + sealedSamples / samplesPerMillisecond,
      durationMs: chunkDurationMs(length),
      samples: length === buffer.length ? buffer : buffer.slice(0, length),
    };
    sequence += 1;
    sealedSamples += length;
    buffer = new Int16Array(chunkSamples);
    filled = 0;
    return chunk;
  }

  return {
    append(samples) {
      // A partial final chunk would leave the next offset off the ms grid.
      if (closed) throw new Error('The chunker was flushed.');
      const completed: PcmChunk[] = [];
      let read = 0;
      while (read < samples.length) {
        const take = Math.min(buffer.length - filled, samples.length - read);
        buffer.set(samples.subarray(read, read + take), filled);
        filled += take;
        read += take;
        if (filled === buffer.length) completed.push(seal(filled));
      }
      return completed;
    },
    flush() {
      closed = true;
      return filled === 0 ? null : seal(filled);
    },
    get totalSamples() {
      return sealedSamples + filled;
    },
  };
}
