import type { RecordingSessionCreate } from '@tracemate/contracts';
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
