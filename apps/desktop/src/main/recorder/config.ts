import {
  defaultChunkDurationMs,
  maxChunkDurationMs,
  minChunkDurationMs,
} from '../../recorder';

export type ChunkDurationSetting =
  { ok: true; value: number } | { ok: false; message: string };

/**
 * Reads TRACEMATE_RECORDER_CHUNK_MS: whole milliseconds from 1000 to 25000,
 * default 10000. A bad value disables recording with an explanation rather
 * than silently using another length.
 */
export function readChunkDurationMs(
  value: string | undefined,
): ChunkDurationSetting {
  if (value === undefined || value.trim() === '') {
    return { ok: true, value: defaultChunkDurationMs };
  }
  const trimmed = value.trim();
  const parsed = /^\d{1,6}$/u.test(trimmed) ? Number(trimmed) : Number.NaN;
  if (parsed >= minChunkDurationMs && parsed <= maxChunkDurationMs) {
    return { ok: true, value: parsed };
  }
  return {
    ok: false,
    message: `Recording is unavailable: TRACEMATE_RECORDER_CHUNK_MS must be a whole number of milliseconds from ${minChunkDurationMs} to ${maxChunkDurationMs}.`,
  };
}
