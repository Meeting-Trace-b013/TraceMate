/**
 * Native FLAC encoder for mono 16-bit PCM (RFC 9639).
 *
 * Each call produces one complete, independent stream: the `fLaC` marker, a
 * STREAMINFO block and fixed-blocksize frames. Every frame uses a CONSTANT,
 * FIXED (orders 0–4) or VERBATIM subframe with partitioned Rice residuals, so
 * the output decodes to exactly the input samples.
 */

export const flacBitsPerSample = 16;
export const defaultFlacBlockSize = 4096;

export interface FlacEncodeOptions {
  sampleRate: number;
  /** Samples per frame. The last frame may be shorter. */
  blockSize?: number;
  /**
   * MD5 of the PCM as signed 16-bit little-endian samples. Without it the
   * STREAMINFO signature is zero, which FLAC defines as unknown.
   */
  md5?: (pcm: Uint8Array) => Uint8Array;
}

const maxSampleRate = 655_350;
const maxTotalSamples = 2 ** 36 - 1;
const maxFixedOrder = 4;
const maxPartitionOrder = 8;
const maxRiceParameter = 30;
const fourBitEscape = 15;

const crc8Table = new Uint8Array(256);
const crc16Table = new Uint16Array(256);
for (let index = 0; index < 256; index += 1) {
  let crc8 = index;
  let crc16 = index << 8;
  for (let bit = 0; bit < 8; bit += 1) {
    crc8 = crc8 & 0x80 ? ((crc8 << 1) ^ 0x07) & 0xff : (crc8 << 1) & 0xff;
    crc16 =
      crc16 & 0x8000 ? ((crc16 << 1) ^ 0x8005) & 0xffff : (crc16 << 1) & 0xffff;
  }
  crc8Table[index] = crc8;
  crc16Table[index] = crc16;
}

export function flacCrc8(bytes: Uint8Array, start = 0, end = bytes.length) {
  let crc = 0;
  for (let index = start; index < end; index += 1) {
    crc = crc8Table[crc ^ bytes[index]!]!;
  }
  return crc;
}

export function flacCrc16(bytes: Uint8Array, start = 0, end = bytes.length) {
  let crc = 0;
  for (let index = start; index < end; index += 1) {
    crc = ((crc << 8) & 0xffff) ^ crc16Table[(crc >> 8) ^ bytes[index]!]!;
  }
  return crc;
}

/** Big-endian bit writer that grows as needed. */
class BitWriter {
  private bytes: Uint8Array;
  private length = 0;
  private current = 0;
  private filled = 0;

  constructor(capacity: number) {
    this.bytes = new Uint8Array(Math.max(64, capacity));
  }

  /** Bytes completed so far. Valid as a frame offset when byte-aligned. */
  get byteLength(): number {
    return this.length;
  }

  private push(byte: number): void {
    if (this.length === this.bytes.length) {
      const grown = new Uint8Array(this.bytes.length * 2);
      grown.set(this.bytes);
      this.bytes = grown;
    }
    this.bytes[this.length] = byte;
    this.length += 1;
  }

  /** Write the low `count` bits of an unsigned value, most significant first. */
  bits(value: number, count: number): void {
    let remaining = count;
    while (remaining > 0) {
      const take = Math.min(8 - this.filled, remaining);
      remaining -= take;
      const chunk = (value >>> remaining) & ((1 << take) - 1);
      this.current = (this.current << take) | chunk;
      this.filled += take;
      if (this.filled === 8) {
        this.push(this.current);
        this.current = 0;
        this.filled = 0;
      }
    }
  }

  /** Two's complement of a signed value in `count` bits (count < 32). */
  signed(value: number, count: number): void {
    this.bits(value & ((1 << count) - 1), count);
  }

  zeros(count: number): void {
    let remaining = count;
    while (remaining > 0) {
      if (this.filled === 0 && remaining >= 8) {
        this.push(0);
        remaining -= 8;
        continue;
      }
      const take = Math.min(8 - this.filled, remaining);
      this.current <<= take;
      this.filled += take;
      remaining -= take;
      if (this.filled === 8) {
        this.push(this.current);
        this.current = 0;
        this.filled = 0;
      }
    }
  }

  alignToByte(): void {
    if (this.filled > 0) this.bits(0, 8 - this.filled);
  }

  view(start = 0, end = this.length): Uint8Array {
    return this.bytes.subarray(start, end);
  }
}

function blockSizeCode(size: number): { code: number; extra: number } {
  if (size === 192) return { code: 1, extra: 0 };
  for (let code = 2; code <= 5; code += 1) {
    if (size === 576 << (code - 2)) return { code, extra: 0 };
  }
  for (let code = 8; code <= 15; code += 1) {
    if (size === 256 << (code - 8)) return { code, extra: 0 };
  }
  return size <= 256 ? { code: 6, extra: 8 } : { code: 7, extra: 16 };
}

const sampleRateCodes = new Map<number, number>([
  [88_200, 1],
  [176_400, 2],
  [192_000, 3],
  [8_000, 4],
  [16_000, 5],
  [22_050, 6],
  [24_000, 7],
  [32_000, 8],
  [44_100, 9],
  [48_000, 10],
  [96_000, 11],
]);

/** FLAC's UTF-8-style coded frame number. */
function writeCodedNumber(writer: BitWriter, value: number): void {
  if (value < 0x80) {
    writer.bits(value, 8);
    return;
  }
  // n continuation bytes carry 6n bits and the lead byte 6 - n more.
  let continuation = 1;
  while (value >= 2 ** (5 * continuation + 6)) continuation += 1;
  const lead = (0xff << (7 - continuation)) & 0xff;
  writer.bits(lead | Math.floor(value / 2 ** (6 * continuation)), 8);
  for (let index = continuation - 1; index >= 0; index -= 1) {
    writer.bits(0x80 | (Math.floor(value / 2 ** (6 * index)) & 0x3f), 8);
  }
}

/**
 * Residuals of the fixed predictors. Order k is the k-th difference of the
 * signal, so each order is the difference of the previous one. Entry n of
 * order k is valid for n ≥ k.
 */
function fixedResiduals(block: Int16Array, maxOrder: number): Int32Array[] {
  const orders = [Int32Array.from(block)];
  for (let order = 1; order <= maxOrder; order += 1) {
    const previous = orders[order - 1]!;
    const next = new Int32Array(block.length);
    for (let index = order; index < block.length; index += 1) {
      next[index] = previous[index]! - previous[index - 1]!;
    }
    orders.push(next);
  }
  return orders;
}

interface ResidualPlan {
  order: number;
  partitionOrder: number;
  parameters: number[];
  /** 0 for 4-bit Rice parameters, 1 for 5-bit. */
  method: 0 | 1;
  bits: number;
  folded: Uint32Array;
}

/**
 * Best Rice parameter for a partition from its count and sum, using the usual
 * estimate of count × (k + 1) + sum / 2^k bits.
 */
function estimateParameter(count: number, sum: number) {
  // The estimate is convex in k with its minimum near log2(mean).
  const centre =
    sum > count
      ? Math.min(maxRiceParameter, Math.floor(Math.log2(sum / count)))
      : 0;
  let best = 0;
  let bestBits = Number.POSITIVE_INFINITY;
  const last = Math.min(maxRiceParameter, centre + 1);
  for (
    let parameter = Math.max(0, centre - 1);
    parameter <= last;
    parameter += 1
  ) {
    const bits = count * (parameter + 1) + Math.floor(sum / 2 ** parameter);
    if (bits < bestBits) {
      best = parameter;
      bestBits = bits;
    }
  }
  return { parameter: best, bits: bestBits };
}

function partitionBounds(
  partition: number,
  length: number,
  order: number,
): [number, number] {
  return [
    partition === 0 ? order : partition * length,
    (partition + 1) * length,
  ];
}

/**
 * Choose the partition order for one predictor order by estimate, then count
 * the exact size of that choice.
 */
function planFixed(residuals: Int32Array, order: number): ResidualPlan {
  const size = residuals.length;
  const folded = new Uint32Array(size);
  for (let index = order; index < size; index += 1) {
    const residual = residuals[index]!;
    folded[index] = residual >= 0 ? residual * 2 : -residual * 2 - 1;
  }

  let deepest = 0;
  while (
    deepest < maxPartitionOrder &&
    (size >> (deepest + 1)) << (deepest + 1) === size &&
    size >> (deepest + 1) > order
  ) {
    deepest += 1;
  }

  // Sums at the deepest order, merged pairwise for each shallower order.
  let sums = new Float64Array(1 << deepest);
  const deepestLength = size >> deepest;
  for (let partition = 0; partition < sums.length; partition += 1) {
    const [start, end] = partitionBounds(partition, deepestLength, order);
    let sum = 0;
    for (let index = start; index < end; index += 1) sum += folded[index]!;
    sums[partition] = sum;
  }

  let choice: { partitionOrder: number; parameters: number[]; bits: number } = {
    partitionOrder: 0,
    parameters: [],
    bits: Number.POSITIVE_INFINITY,
  };
  for (let partitionOrder = deepest; partitionOrder >= 0; partitionOrder -= 1) {
    if (partitionOrder < deepest) {
      const merged = new Float64Array(1 << partitionOrder);
      for (let index = 0; index < merged.length; index += 1) {
        merged[index] = sums[2 * index]! + sums[2 * index + 1]!;
      }
      sums = merged;
    }
    const length = size >> partitionOrder;
    const parameters: number[] = [];
    let bits = 0;
    for (let partition = 0; partition < sums.length; partition += 1) {
      const [start, end] = partitionBounds(partition, length, order);
      const estimate = estimateParameter(end - start, sums[partition]!);
      parameters.push(estimate.parameter);
      bits += estimate.bits;
    }
    bits += sums.length * (parameters.some((k) => k >= fourBitEscape) ? 5 : 4);
    if (bits < choice.bits) choice = { partitionOrder, parameters, bits };
  }

  const length = size >> choice.partitionOrder;
  const method: 0 | 1 = choice.parameters.some((k) => k >= fourBitEscape)
    ? 1
    : 0;
  let bits = 2 + 4 + choice.parameters.length * (method === 0 ? 4 : 5);
  choice.parameters.forEach((parameter, partition) => {
    const [start, end] = partitionBounds(partition, length, order);
    for (let index = start; index < end; index += 1) {
      bits += (folded[index]! >>> parameter) + 1 + parameter;
    }
  });
  return {
    order,
    partitionOrder: choice.partitionOrder,
    parameters: choice.parameters,
    method,
    bits,
    folded,
  };
}

function writeResidual(writer: BitWriter, plan: ResidualPlan, size: number) {
  writer.bits(plan.method, 2);
  writer.bits(plan.partitionOrder, 4);
  const length = size >> plan.partitionOrder;
  const parameterBits = plan.method === 0 ? 4 : 5;
  plan.parameters.forEach((parameter, partition) => {
    writer.bits(parameter, parameterBits);
    const start = partition === 0 ? plan.order : partition * length;
    const end = (partition + 1) * length;
    const low = 2 ** parameter - 1;
    for (let index = start; index < end; index += 1) {
      const value = plan.folded[index]!;
      const quotient = value >>> parameter;
      if (quotient + 1 + parameter <= 31) {
        // Unary quotient, stop bit and remainder in one write.
        writer.bits((1 << parameter) | (value & low), quotient + 1 + parameter);
      } else {
        writer.zeros(quotient);
        writer.bits(1, 1);
        if (parameter > 0) writer.bits(value & low, parameter);
      }
    }
  });
}

function writeSubframe(writer: BitWriter, block: Int16Array): void {
  const size = block.length;
  const first = block[0]!;
  if (block.every((sample) => sample === first)) {
    writer.bits(0b0_000000_0, 8);
    writer.signed(first, flacBitsPerSample);
    return;
  }

  const highestOrder = Math.min(maxFixedOrder, size - 1);
  const residuals = fixedResiduals(block, highestOrder);
  let best: ResidualPlan | null = null;
  for (let order = 0; order <= highestOrder; order += 1) {
    const plan = planFixed(residuals[order]!, order);
    const total = plan.bits + order * flacBitsPerSample;
    if (!best || total < best.bits + best.order * flacBitsPerSample) {
      best = plan;
    }
  }

  const verbatimBits = size * flacBitsPerSample;
  if (!best || best.bits + best.order * flacBitsPerSample >= verbatimBits) {
    writer.bits(0b0_000001_0, 8);
    for (const sample of block) writer.signed(sample, flacBitsPerSample);
    return;
  }

  writer.bits(0b0_001000_0 | (best.order << 1), 8);
  for (let index = 0; index < best.order; index += 1) {
    writer.signed(block[index]!, flacBitsPerSample);
  }
  writeResidual(writer, best, size);
}

function writeFrame(
  writer: BitWriter,
  block: Int16Array,
  frameNumber: number,
  sampleRateCode: number,
): void {
  const start = writer.byteLength;
  const size = blockSizeCode(block.length);
  writer.bits(0b1111_1111_1111_1000, 16);
  writer.bits(size.code, 4);
  writer.bits(sampleRateCode, 4);
  // Channel assignment 0000 (mono), sample size 100 (16 bits), reserved 0.
  writer.bits(0b0000_100_0, 8);
  writeCodedNumber(writer, frameNumber);
  if (size.extra) writer.bits(block.length - 1, size.extra);
  writer.bits(flacCrc8(writer.view(start)), 8);

  writeSubframe(writer, block);
  writer.alignToByte();
  writer.bits(flacCrc16(writer.view(start)), 16);
}

function littleEndianPcm(samples: Int16Array): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  return bytes;
}

/**
 * Encode mono signed 16-bit samples as one native FLAC stream. Throws a
 * RangeError for empty input or unsupported options.
 */
export function encodeFlac(
  samples: Int16Array,
  { sampleRate, blockSize = defaultFlacBlockSize, md5 }: FlacEncodeOptions,
): Uint8Array {
  if (!Number.isInteger(sampleRate) || sampleRate < 1) {
    throw new RangeError('The sample rate must be a positive integer.');
  }
  if (sampleRate > maxSampleRate) {
    throw new RangeError('The sample rate exceeds the FLAC frame limit.');
  }
  if (!Number.isInteger(blockSize) || blockSize < 16 || blockSize > 65_535) {
    throw new RangeError('The block size must be 16 to 65535 samples.');
  }
  if (samples.length === 0 || samples.length > maxTotalSamples) {
    throw new RangeError('A FLAC chunk needs at least one sample.');
  }

  const sampleRateCode = sampleRateCodes.get(sampleRate) ?? 0;
  const frames = new BitWriter(samples.length * 2 + 64);
  let minFrame = Number.POSITIVE_INFINITY;
  let maxFrame = 0;
  for (
    let offset = 0, frameNumber = 0;
    offset < samples.length;
    offset += blockSize, frameNumber += 1
  ) {
    const before = frames.byteLength;
    writeFrame(
      frames,
      samples.subarray(offset, Math.min(offset + blockSize, samples.length)),
      frameNumber,
      sampleRateCode,
    );
    const frameBytes = frames.byteLength - before;
    minFrame = Math.min(minFrame, frameBytes);
    maxFrame = Math.max(maxFrame, frameBytes);
  }

  const signature = md5 ? md5(littleEndianPcm(samples)) : new Uint8Array(16);
  if (signature.length !== 16) {
    throw new RangeError('The MD5 signature must be 16 bytes.');
  }

  const header = new BitWriter(42);
  header.bits(0x664c6143, 32); // "fLaC"
  header.bits(1, 1); // last metadata block
  header.bits(0, 7); // STREAMINFO
  header.bits(34, 24);
  header.bits(blockSize, 16);
  header.bits(blockSize, 16);
  header.bits(minFrame > 0xffffff ? 0 : minFrame, 24);
  header.bits(maxFrame > 0xffffff ? 0 : maxFrame, 24);
  header.bits(sampleRate, 20);
  header.bits(0, 3); // one channel
  header.bits(flacBitsPerSample - 1, 5);
  header.bits(Math.floor(samples.length / 2 ** 32), 4);
  header.bits(samples.length >>> 0, 32);
  for (const byte of signature) header.bits(byte, 8);

  const output = new Uint8Array(header.byteLength + frames.byteLength);
  output.set(header.view(), 0);
  output.set(frames.view(), header.byteLength);
  return output;
}
