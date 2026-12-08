/**
 * Strict FLAC reader for tests. It accepts the subset the encoder writes
 * (mono, 16-bit, CONSTANT, VERBATIM and FIXED subframes) and throws on any
 * structural, CRC or length error, so a passing round trip also checks the
 * framing. FFmpeg cross-checks the same streams independently.
 */
import { flacCrc16, flacCrc8 } from '../src/flac.js';

export interface FrameSummary {
  frameNumber: number;
  blockSize: number;
  byteLength: number;
  subframe: 'constant' | 'verbatim' | `fixed-${number}`;
}

export interface DecodedFlac {
  minBlockSize: number;
  maxBlockSize: number;
  minFrameSize: number;
  maxFrameSize: number;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  totalSamples: number;
  md5: Uint8Array;
  frames: FrameSummary[];
  samples: Int16Array;
}

class BitReader {
  private bit = 0;

  constructor(
    private readonly bytes: Uint8Array,
    public position: number,
  ) {}

  read(count: number): number {
    let value = 0;
    for (let index = 0; index < count; index += 1) {
      if (this.position >= this.bytes.length) {
        throw new Error('Unexpected end of FLAC data.');
      }
      const byte = this.bytes[this.position]!;
      value = value * 2 + ((byte >> (7 - this.bit)) & 1);
      this.bit += 1;
      if (this.bit === 8) {
        this.bit = 0;
        this.position += 1;
      }
    }
    return value;
  }

  signed(count: number): number {
    const value = this.read(count);
    return value >= 2 ** (count - 1) ? value - 2 ** count : value;
  }

  unary(): number {
    let zeros = 0;
    while (this.read(1) === 0) zeros += 1;
    return zeros;
  }

  align(): void {
    if (this.bit !== 0) {
      if (this.read(8 - this.bit) !== 0) throw new Error('Nonzero padding.');
    }
  }
}

function readCodedNumber(reader: BitReader): number {
  const lead = reader.read(8);
  if (lead < 0x80) return lead;
  let continuation = 0;
  while ((lead << continuation) & 0x80) continuation += 1;
  continuation -= 1;
  if (continuation < 1 || continuation > 6)
    throw new Error('Bad frame number.');
  let value = lead & (0x3f >> continuation);
  for (let index = 0; index < continuation; index += 1) {
    const byte = reader.read(8);
    if ((byte & 0xc0) !== 0x80) throw new Error('Bad frame number byte.');
    value = value * 64 + (byte & 0x3f);
  }
  return value;
}

function blockSizeFromCode(code: number, reader: BitReader): number {
  if (code === 1) return 192;
  if (code >= 2 && code <= 5) return 576 << (code - 2);
  if (code === 6) return reader.read(8) + 1;
  if (code === 7) return reader.read(16) + 1;
  if (code >= 8) return 256 << (code - 8);
  throw new Error('Reserved block size code.');
}

function readResidual(
  reader: BitReader,
  blockSize: number,
  order: number,
): number[] {
  const method = reader.read(2);
  if (method > 1) throw new Error('Reserved residual coding method.');
  const parameterBits = method === 0 ? 4 : 5;
  const escape = method === 0 ? 15 : 31;
  const partitionOrder = reader.read(4);
  const partitions = 1 << partitionOrder;
  const length = blockSize >> partitionOrder;
  if (length * partitions !== blockSize || length < order) {
    throw new Error('Invalid partition order.');
  }
  const residuals: number[] = [];
  for (let partition = 0; partition < partitions; partition += 1) {
    const count = partition === 0 ? length - order : length;
    const parameter = reader.read(parameterBits);
    if (parameter === escape) {
      const width = reader.read(5);
      for (let index = 0; index < count; index += 1) {
        residuals.push(width === 0 ? 0 : reader.signed(width));
      }
      continue;
    }
    for (let index = 0; index < count; index += 1) {
      const folded = reader.unary() * 2 ** parameter + reader.read(parameter);
      residuals.push(folded % 2 === 0 ? folded / 2 : -(folded + 1) / 2);
    }
  }
  return residuals;
}

const fixedCoefficients = [[], [1], [2, -1], [3, -3, 1], [4, -6, 4, -1]];

function readSubframe(
  reader: BitReader,
  blockSize: number,
  output: number[],
): FrameSummary['subframe'] {
  if (reader.read(1) !== 0) throw new Error('Subframe padding bit set.');
  const type = reader.read(6);
  if (reader.read(1) !== 0) throw new Error('Wasted bits are not expected.');

  if (type === 0) {
    const value = reader.signed(16);
    for (let index = 0; index < blockSize; index += 1) output.push(value);
    return 'constant';
  }
  if (type === 1) {
    for (let index = 0; index < blockSize; index += 1) {
      output.push(reader.signed(16));
    }
    return 'verbatim';
  }
  if (type >= 8 && type <= 12) {
    const order = type - 8;
    const start = output.length;
    for (let index = 0; index < order; index += 1) {
      output.push(reader.signed(16));
    }
    const coefficients = fixedCoefficients[order]!;
    for (const residual of readResidual(reader, blockSize, order)) {
      const at = output.length;
      let prediction = 0;
      coefficients.forEach((coefficient, lag) => {
        prediction += coefficient * output[at - lag - 1]!;
      });
      const value = prediction + residual;
      if (value < -32768 || value > 32767) throw new Error('Sample overflow.');
      output.push(value);
    }
    if (output.length - start !== blockSize) throw new Error('Short block.');
    return `fixed-${order}`;
  }
  throw new Error(`Unsupported subframe type ${type}.`);
}

export function decodeFlac(bytes: Uint8Array): DecodedFlac {
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'fLaC') {
    throw new Error('Missing fLaC marker.');
  }
  const header = new BitReader(bytes, 4);
  const last = header.read(1);
  const type = header.read(7);
  const length = header.read(24);
  if (last !== 1 || type !== 0 || length !== 34) {
    throw new Error('Expected a single STREAMINFO block.');
  }
  const info = {
    minBlockSize: header.read(16),
    maxBlockSize: header.read(16),
    minFrameSize: header.read(24),
    maxFrameSize: header.read(24),
    sampleRate: header.read(20),
    channels: header.read(3) + 1,
    bitsPerSample: header.read(5) + 1,
    totalSamples: header.read(36),
    md5: bytes.slice(26, 42),
  };

  const samples: number[] = [];
  const frames: FrameSummary[] = [];
  let position = 42;
  while (position < bytes.length) {
    const start = position;
    const reader = new BitReader(bytes, position);
    if (reader.read(15) !== 0b111111111111100) throw new Error('Lost sync.');
    if (reader.read(1) !== 0) throw new Error('Expected fixed block size.');
    const sizeCode = reader.read(4);
    const rateCode = reader.read(4);
    const channelCode = reader.read(4);
    const sizeBits = reader.read(3);
    if (reader.read(1) !== 0) throw new Error('Reserved header bit set.');
    if (channelCode !== 0) throw new Error('Expected mono.');
    if (sizeBits !== 0b100) throw new Error('Expected 16-bit samples.');
    if (rateCode !== 5 && rateCode !== 0) {
      throw new Error(`Unexpected sample rate code ${rateCode}.`);
    }
    const frameNumber = readCodedNumber(reader);
    const blockSize = blockSizeFromCode(sizeCode, reader);
    const crc8 = flacCrc8(bytes, start, reader.position);
    if (reader.read(8) !== crc8)
      throw new Error('Frame header CRC-8 mismatch.');
    if (frameNumber !== frames.length) throw new Error('Frame out of order.');

    const subframe = readSubframe(reader, blockSize, samples);
    reader.align();
    const crc16 = flacCrc16(bytes, start, reader.position);
    if (reader.read(16) !== crc16) throw new Error('Frame CRC-16 mismatch.');
    position = reader.position;
    frames.push({
      frameNumber,
      blockSize,
      byteLength: position - start,
      subframe,
    });
  }

  if (samples.length !== info.totalSamples) {
    throw new Error('Decoded length differs from STREAMINFO.');
  }
  return { ...info, frames, samples: Int16Array.from(samples) };
}
