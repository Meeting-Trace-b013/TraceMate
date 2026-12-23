import type {
  RecordingFinalize,
  RecordingSessionCreate,
} from '@tracemate/contracts';
import { fields, utcTimestamp } from '../meetings/inputs.js';
import { isUuid } from '../projects/authorization.js';

export const maxChunkBytes = 2 * 1024 * 1024;
export const maxChunkDurationMs = 30_000;
export const lateUploadWindowMs = 24 * 60 * 60 * 1000;

export interface ChunkInput {
  sequence: number;
  startOffsetMs: number;
  durationMs: number;
  sha256: string;
}

export function readRecordingSession(value: unknown) {
  const body = fields(value, [
    'consentId',
    'startedAt',
    'clockUncertaintyMs',
    'mediaType',
    'sampleRateHz',
    'channelCount',
    'muteMode',
  ]);
  if (!body || !isUuid(body.consentId)) return { kind: 'invalid' } as const;
  const startedAt = utcTimestamp(body.startedAt);
  const {
    clockUncertaintyMs,
    muteMode,
    mediaType,
    sampleRateHz,
    channelCount,
  } = body;
  if (
    !startedAt ||
    typeof clockUncertaintyMs !== 'number' ||
    !Number.isSafeInteger(clockUncertaintyMs) ||
    clockUncertaintyMs < 0 ||
    // `strict` stays accepted so a recording made before ADR 042 retired
    // Strict still uploads with the mode it was recorded in.
    (muteMode !== 'default' && muteMode !== 'strict')
  )
    return { kind: 'invalid' } as const;
  if (
    mediaType !== 'audio/flac' ||
    sampleRateHz !== 16_000 ||
    channelCount !== 1
  )
    return { kind: 'format' } as const;
  const input: RecordingSessionCreate = {
    consentId: body.consentId.toLowerCase(),
    startedAt,
    clockUncertaintyMs,
    mediaType,
    sampleRateHz,
    channelCount,
    muteMode,
  };
  return { kind: 'ok', input } as const;
}

function unsignedInteger(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,16}$/.test(value)) return;
  const number = Number(value);
  if (Number.isSafeInteger(number)) return number;
}

export function readChunk(
  sequenceParam: unknown,
  headers: Record<string, unknown>,
): ChunkInput | undefined {
  const sequence = unsignedInteger(sequenceParam);
  const startOffsetMs = unsignedInteger(headers['x-chunk-start-ms']);
  const durationMs = unsignedInteger(headers['x-chunk-duration-ms']);
  const sha256 = headers['x-chunk-sha256'];
  if (
    sequence === undefined ||
    startOffsetMs === undefined ||
    !durationMs ||
    !Number.isSafeInteger(startOffsetMs + durationMs) ||
    typeof sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(sha256)
  )
    return;
  return { sequence, startOffsetMs, durationMs, sha256 };
}

function isOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function readRecordingFinalize(
  value: unknown,
): RecordingFinalize | undefined {
  const body = fields(value, [
    'expectedChunkCount',
    'captureGaps',
    'clockSamples',
  ]);
  if (
    !body ||
    !isOffset(body.expectedChunkCount) ||
    !Array.isArray(body.captureGaps) ||
    !Array.isArray(body.clockSamples)
  )
    return;

  const captureGaps: RecordingFinalize['captureGaps'] = [];
  for (const value of body.captureGaps) {
    const gap = fields(value, ['startOffsetMs', 'endOffsetMs', 'kind']);
    if (
      !gap ||
      !isOffset(gap.startOffsetMs) ||
      !isOffset(gap.endOffsetMs) ||
      gap.startOffsetMs >= gap.endOffsetMs ||
      gap.startOffsetMs < (captureGaps.at(-1)?.endOffsetMs ?? 0) ||
      (gap.kind !== 'paused' && gap.kind !== 'interrupted')
    )
      return;
    captureGaps.push({
      startOffsetMs: gap.startOffsetMs,
      endOffsetMs: gap.endOffsetMs,
      kind: gap.kind,
    });
  }

  const clockSamples: RecordingFinalize['clockSamples'] = [];
  for (const value of body.clockSamples) {
    const sample = fields(value, [
      'offsetMs',
      'estimatedServerTime',
      'uncertaintyMs',
    ]);
    const estimatedServerTime = utcTimestamp(sample?.estimatedServerTime);
    if (
      !sample ||
      !estimatedServerTime ||
      !isOffset(sample.offsetMs) ||
      !isOffset(sample.uncertaintyMs) ||
      sample.offsetMs <= (clockSamples.at(-1)?.offsetMs ?? -1)
    )
      return;
    clockSamples.push({
      offsetMs: sample.offsetMs,
      estimatedServerTime,
      uncertaintyMs: sample.uncertaintyMs,
    });
  }

  return {
    expectedChunkCount: body.expectedChunkCount,
    captureGaps,
    clockSamples,
  };
}
