import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeFlac } from '../src/flac.js';

/**
 * Independent check of the encoder with FFmpeg, using the decoder flags the
 * API's chunk intake uses. Skipped where FFmpeg is not installed; the
 * PostgreSQL CI job installs it and uploads encoded chunks through the API.
 */
const exec = promisify(execFile);
const hasFfmpeg =
  spawnSync('ffmpeg', ['-version']).status === 0 &&
  spawnSync('ffprobe', ['-version']).status === 0;
const md5 = (bytes: Uint8Array) => createHash('md5').update(bytes).digest();

function speechLike(length: number, offset: number): Int16Array {
  let state = 3 + offset;
  return Int16Array.from({ length }, (_, at) => {
    const index = at + offset;
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    const envelope = 0.5 + 0.5 * Math.sin((2 * Math.PI * 3 * index) / 16_000);
    return Math.round(
      envelope *
        (5_000 * Math.sin((2 * Math.PI * 170 * index) / 16_000) +
          2_000 * Math.sin((2 * Math.PI * 1_300 * index) / 16_000)) +
        ((state % 32) - 16),
    );
  });
}

describe.skipIf(!hasFfmpeg)('FLAC encoder against FFmpeg', () => {
  let folder: string;

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'tracemate-flac-ffmpeg-'));
  });

  afterAll(async () => {
    if (folder) await rm(folder, { recursive: true, force: true });
  });

  async function decodeWithFfmpeg(path: string) {
    const { stdout } = await exec(
      'ffmpeg',
      [
        '-hide_banner',
        '-nostdin',
        '-loglevel',
        'error',
        '-xerror',
        '-err_detect',
        'crccheck+explode',
        '-f',
        'flac',
        '-i',
        path,
        '-map',
        '0:a:0',
        '-f',
        's16le',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
    );
    return new Int16Array(
      stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length),
    );
  }

  it.each([
    ['a 10-second chunk', 160_000, 0],
    ['a short final chunk', 2_345, 160_000],
    ['a single sample', 1, 7],
  ])(
    'decodes %s to the same samples and format',
    async (name, length, offset) => {
      const samples = speechLike(length, offset);
      const path = join(folder, `${name.replaceAll(' ', '-')}.flac`);
      await writeFile(path, encodeFlac(samples, { sampleRate: 16_000, md5 }));

      expect(await decodeWithFfmpeg(path)).toEqual(samples);
      const { stdout } = await exec('ffprobe', [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,sample_rate,channels,bits_per_raw_sample,duration_ts',
        '-of',
        'json',
        path,
      ]);
      expect(JSON.parse(stdout).streams).toEqual([
        {
          codec_name: 'flac',
          sample_rate: '16000',
          channels: 1,
          bits_per_raw_sample: '16',
          duration_ts: length,
        },
      ]);
    },
  );
});
