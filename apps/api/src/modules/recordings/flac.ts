import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { maxChunkDurationMs } from './inputs.js';

const sampleRate = 16_000;
const maxSamples = maxChunkDurationMs * (sampleRate / 1_000);
const maxDecoders = 4;
const maxDiagnostics = 4 * 1024 * 1024;

function readStreamInfo(bytes: Buffer) {
  if (
    bytes.length < 42 ||
    bytes.toString('ascii', 0, 4) !== 'fLaC' ||
    (bytes[4]! & 127) !== 0 ||
    bytes.readUIntBE(5, 3) !== 34
  )
    return;
  const packed = bytes.readBigUInt64BE(18);
  if (Number(packed >> 44n) !== sampleRate || ((packed >> 41n) & 7n) !== 0n)
    return;
  const bits = Number((packed >> 36n) & 31n) + 1;
  const samples = Number(packed & 0xfffffffffn);
  if (bits < 4 || samples > maxSamples) return;
  return { bits, samples, md5: bytes.subarray(26, 42) };
}

function validFrames(diagnostics: string, samples: number) {
  let decodedSamples = 0;
  for (const line of diagnostics.split('\n')) {
    if (!line.startsWith('[Parsed_ashowinfo_')) continue;
    const frame = /\bchannels:(\d+)\b.*\brate:(\d+) nb_samples:(\d+)\b/.exec(
      line,
    );
    if (!frame || Number(frame[1]) !== 1 || Number(frame[2]) !== sampleRate)
      return false;
    decodedSamples += Number(frame[3]);
  }
  return decodedSamples === samples;
}

function validDigest(pcm: Buffer, bits: number, md5: Buffer) {
  // FLAC hashes native-width signed little-endian samples; FFmpeg left-aligns them in s32.
  if (md5.every((byte) => byte === 0)) return true;
  const width = Math.ceil(bits / 8);
  const native = Buffer.allocUnsafe((pcm.length / 4) * width);
  for (
    let source = 0, dest = 0;
    source < pcm.length;
    source += 4, dest += width
  ) {
    native.writeIntLE(pcm.readInt32LE(source) >> (32 - bits), dest, width);
  }
  return createHash('md5').update(native).digest().equals(md5);
}

type DecodeResult =
  | { kind: 'decoded'; pcm: Buffer; diagnostics: string }
  | { kind: 'invalid' | 'unavailable' };

async function decode(bytes: Buffer): Promise<DecodeResult> {
  return new Promise((resolve) => {
    const child = spawn(
      'ffmpeg',
      [
        '-hide_banner',
        '-nostdin',
        '-nostats',
        '-loglevel',
        'info',
        '-xerror',
        '-max_alloc',
        '16777216',
        '-filter_threads',
        '1',
        '-err_detect',
        'crccheck+explode',
        '-threads',
        '1',
        '-protocol_whitelist',
        'pipe',
        '-f',
        'flac',
        '-i',
        'pipe:0',
        '-map',
        '0:a:0',
        '-af',
        'ashowinfo',
        '-f',
        's32le',
        'pipe:1',
      ],
      {
        env: {
          PATH: process.env.PATH,
          ...(process.platform === 'win32'
            ? { SystemRoot: process.env.SystemRoot }
            : {}),
          LC_ALL: 'C',
        },
      },
    );
    const pcm: Buffer[] = [];
    const diagnostics: Buffer[] = [];
    let pcmLength = 0;
    let diagnosticLength = 0;
    let exceeded = false;
    let unavailable = false;
    function stop() {
      child.kill('SIGKILL');
    }
    const timeout = setTimeout(stop, 5_000);
    child.on('error', () => {
      unavailable = true;
    });
    child.stdin.on('error', () => {
      // A decoder that rejects the stream may close stdin before consuming it.
    });
    child.stdout.on('data', (data: Buffer) => {
      if (exceeded) return;
      pcmLength += data.length;
      if (pcmLength > maxSamples * 4) {
        exceeded = true;
        stop();
        return;
      }
      pcm.push(data);
    });
    child.stderr.on('data', (data: Buffer) => {
      if (exceeded) return;
      diagnosticLength += data.length;
      if (diagnosticLength > maxDiagnostics) {
        exceeded = true;
        stop();
        return;
      }
      diagnostics.push(data);
    });
    child.on('close', (code) => {
      clearTimeout(timeout);
      if (unavailable) return resolve({ kind: 'unavailable' });
      if (exceeded || code !== 0) return resolve({ kind: 'invalid' });
      resolve({
        kind: 'decoded',
        pcm: Buffer.concat(pcm, pcmLength),
        diagnostics: Buffer.concat(diagnostics, diagnosticLength).toString(
          'utf8',
        ),
      });
    });
    child.stdin.end(bytes);
  });
}

export function createFlacValidator() {
  let active = 0;
  return async (bytes: Buffer) => {
    const info = readStreamInfo(bytes);
    if (!info) return { kind: 'invalid' } as const;
    if (active >= maxDecoders) return { kind: 'busy' } as const;
    active += 1;
    try {
      const result = await decode(bytes);
      if (result.kind !== 'decoded') return result;
      const { pcm, diagnostics } = result;
      const samples = pcm.length / 4;
      if (
        !Number.isInteger(samples) ||
        !samples ||
        (info.samples !== 0 && samples !== info.samples) ||
        !validFrames(diagnostics, samples) ||
        !validDigest(pcm, info.bits, info.md5)
      )
        return { kind: 'invalid' } as const;
      return {
        kind: 'valid',
        durationMs: Math.ceil(samples / (sampleRate / 1_000)),
        exactDurationMs: samples / (sampleRate / 1_000),
      } as const;
    } finally {
      active -= 1;
    }
  };
}
