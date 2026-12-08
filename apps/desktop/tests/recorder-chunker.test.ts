import { describe, expect, it } from 'vitest';
import {
  chunkDurationMs,
  createChunker,
  type PcmChunk,
} from '../src/main/recorder/chunker';
import { encodeRecordingChunk } from '../src/main/recorder/recorder-service';
import { maxChunkBytes, maxChunkDurationMs } from '../src/recorder';
import { noise, tone } from './fakes/audio';

/** Feeds a signal in uneven batches, as the renderer does. */
function feed(signal: Int16Array, chunkMs: number, seed = 5) {
  const chunker = createChunker(chunkMs * 16);
  const chunks: PcmChunk[] = [];
  let state = seed;
  for (let offset = 0; offset < signal.length;) {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    const size = 1 + (state % 3_000);
    chunks.push(...chunker.append(signal.subarray(offset, offset + size)));
    offset += size;
  }
  const final = chunker.flush();
  if (final) chunks.push(final);
  return { chunks, chunker };
}

describe('recorder chunker', () => {
  it('cuts contiguous chunks with no gap or overlap across uneven batches', () => {
    const signal = tone(25 * 16_000 + 123, 440);
    const { chunks, chunker } = feed(signal, 10_000);

    expect(chunks.map((chunk) => chunk.sequence)).toEqual([0, 1, 2]);
    expect(chunks.map((chunk) => chunk.samples.length)).toEqual([
      160_000, 160_000, 80_123,
    ]);
    expect(chunks.map((chunk) => chunk.startOffsetMs)).toEqual([
      0, 10_000, 20_000,
    ]);
    for (let index = 1; index < chunks.length; index += 1) {
      const previous = chunks[index - 1]!;
      expect(chunks[index]!.startSample).toBe(
        previous.startSample + previous.samples.length,
      );
      expect(chunks[index]!.startOffsetMs).toBe(
        previous.startOffsetMs + previous.durationMs,
      );
    }
    const joined = new Int16Array(signal.length);
    for (const chunk of chunks) joined.set(chunk.samples, chunk.startSample);
    expect(joined).toEqual(signal);
    expect(chunker.totalSamples).toBe(signal.length);
  });

  it('rounds each duration up to a whole millisecond like the API', () => {
    expect(
      [1, 15, 16, 17, 32, 33, 160_000, 160_001].map(chunkDurationMs),
    ).toEqual([1, 1, 1, 2, 2, 3, 10_000, 10_001]);
    const { chunks } = feed(tone(16_000 + 17, 300), 1_000);
    expect(chunks.at(-1)).toMatchObject({
      startOffsetMs: 1_000,
      durationMs: 2,
    });
    expect(chunks.at(-1)?.samples).toHaveLength(17);
  });

  it('seals the partial chunk on flush and then accepts nothing more', () => {
    const chunker = createChunker(16_000);
    expect(chunker.append(tone(500, 200))).toEqual([]);
    const final = chunker.flush();
    expect(final).toMatchObject({
      sequence: 0,
      startOffsetMs: 0,
      durationMs: 32,
    });
    expect(final?.samples).toHaveLength(500);
    expect(() => chunker.append(tone(1, 200))).toThrow(/flushed/u);
    expect(createChunker(16_000).flush()).toBeNull();
  });

  it('keeps the longest configurable chunk under 30 seconds and 2 MiB', () => {
    const { chunks } = feed(
      noise(2 * maxChunkDurationMs * 16),
      maxChunkDurationMs,
    );
    expect(chunks).toHaveLength(2);
    for (const chunk of chunks) {
      expect(chunk.durationMs).toBeLessThanOrEqual(30_000);
      expect(encodeRecordingChunk(chunk.samples).byteLength).toBeLessThan(
        maxChunkBytes,
      );
    }
  });

  it.each([0, 15, 17, 16_001, 1.5 * 16, Number.NaN])(
    'rejects %d samples per chunk, which is not a whole number of ms',
    (samples) => {
      expect(() => createChunker(samples)).toThrow(RangeError);
    },
  );
});
