/**
 * Retry timing and response classification for the upload queue (Task 3.6,
 * ADR 027). Pure functions only: no timers, HTTP or files, so the numbers
 * are testable with fake timers and a seeded random source.
 */
import type { UploadReason } from '../../upload';

export interface BackoffSettings {
  /** First delay after one transient failure. */
  baseMs: number;
  /** Upper bound on any computed delay. */
  capMs: number;
  /** Growth per consecutive failure. */
  factor: number;
  /** Largest Retry-After the queue honours. Longer values are capped. */
  maxRetryAfterMs: number;
  /** Consecutive transient failures before a chunk is reported as stalled. */
  stalledAfterAttempts: number;
}

export const defaultBackoff: BackoffSettings = {
  baseMs: 1_000,
  capMs: 60_000,
  factor: 2,
  maxRetryAfterMs: 300_000,
  stalledAfterAttempts: 10,
};

/**
 * Delay before the next attempt. `consecutiveFailures` counts failures in a
 * row for the chunk at the head of the queue (1 after the first failure).
 *
 * Without Retry-After the delay is the exponential step with "equal jitter":
 * half fixed and half random, so it falls in [step / 2, step] and retries from
 * several laptops spread out. With Retry-After the server's hint wins, bounded
 * by `maxRetryAfterMs`, plus up to 500 ms of jitter.
 */
export function nextRetryDelayMs(
  consecutiveFailures: number,
  random: () => number,
  settings: BackoffSettings = defaultBackoff,
  retryAfterMs?: number | null,
): number {
  if (
    retryAfterMs !== null &&
    retryAfterMs !== undefined &&
    retryAfterMs >= 0
  ) {
    return Math.round(
      Math.min(retryAfterMs, settings.maxRetryAfterMs) + random() * 500,
    );
  }
  const steps = Math.max(0, Math.floor(consecutiveFailures) - 1);
  const step = Math.min(
    settings.capMs,
    settings.baseMs * settings.factor ** Math.min(steps, 30),
  );
  return Math.round(step / 2 + (random() * step) / 2);
}

export function isStalled(
  consecutiveFailures: number,
  settings: BackoffSettings = defaultBackoff,
): boolean {
  return consecutiveFailures >= settings.stalledAfterAttempts;
}

/**
 * Reads a Retry-After header: whole seconds or an HTTP date. Returns null for
 * a missing or unusable value.
 */
export function parseRetryAfter(
  value: string | null | undefined,
  now: number,
): number | null {
  if (!value) return null;
  const text = value.trim();
  if (/^\d{1,9}$/u.test(text)) return Number(text) * 1_000;
  // Date.parse accepts bare numbers such as "-4". Only an HTTP date is valid.
  if (!/[a-z]/iu.test(text)) return null;
  const date = Date.parse(text);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

export type ResponseClass =
  | { kind: 'received' }
  /** Try the same bytes again later. */
  | { kind: 'transient'; reason: UploadReason }
  /** The sign-in no longer works. Pause every upload until sign-in. */
  | { kind: 'sign-in' }
  /** Stop this participant's session. Do not retry. */
  | { kind: 'session'; reason: UploadReason }
  /** This chunk will never be accepted. Others can still go. */
  | { kind: 'chunk'; reason: UploadReason };

/**
 * Sorts a chunk upload response by status and API error code. A code, never
 * server text, decides the reason. Unknown 4xx statuses are permanent for the
 * chunk, and unknown 5xx statuses are transient.
 */
export function classifyChunkResponse(
  status: number,
  code: string | undefined,
): ResponseClass {
  if (status === 200 || status === 201) return { kind: 'received' };
  if (status === 401) return { kind: 'sign-in' };
  if (status === 403) {
    // The server judges each chunk by the consent window it was captured in
    // (ADR 037, FEAT-03). One captured between two windows is refused alone:
    // the rest of the session, before and after it, still uploads.
    if (code === 'recording_consent_required')
      return { kind: 'chunk', reason: 'outside_consent_window' };
    // Only `forbidden` is about the project role. Any other refusal must not
    // blame it (REC-05).
    if (code === 'forbidden')
      return { kind: 'session', reason: 'not_permitted' };
    return {
      kind: 'session',
      reason: code === 'project_archived' ? 'project_archived' : 'refused',
    };
  }
  if (status === 404) return { kind: 'session', reason: 'session_unknown' };
  if (status === 408)
    return { kind: 'transient', reason: 'server_unavailable' };
  if (status === 429) return { kind: 'transient', reason: 'server_busy' };
  if (status === 409) {
    if (code === 'upload_window_closed')
      return { kind: 'session', reason: 'window_closed' };
    if (code === 'chunk_conflict')
      return { kind: 'chunk', reason: 'chunk_conflict' };
    // The sealed count does not cover this chunk, so it can never be accepted.
    // Chunks below the count still can, so the session is not blocked.
    if (code === 'outside_recording_manifest')
      return { kind: 'chunk', reason: 'outside_recording_manifest' };
    if (code === 'project_archived')
      return { kind: 'session', reason: 'project_archived' };
    return { kind: 'session', reason: 'session_conflict' };
  }
  if (status === 413) return { kind: 'chunk', reason: 'invalid_audio' };
  if (status === 422) {
    return {
      kind: 'chunk',
      reason:
        code === 'invalid_recording_timing'
          ? 'timing_rejected'
          : 'invalid_audio',
    };
  }
  if (status >= 500) return { kind: 'transient', reason: 'server_unavailable' };
  return { kind: 'chunk', reason: 'rejected' };
}

/**
 * A refused manifest. `session` would refuse the chunks too, so it ends the
 * upload session. `manifest` ends only the seal and uploading goes on.
 */
export type SealResponseClass =
  | Exclude<ResponseClass, { kind: 'chunk' }>
  | { kind: 'manifest'; reason: UploadReason };

/**
 * Sorts a sealing (`finalization`) response. Only a sign-in problem or a
 * temporary failure is tried again. Every other refusal ends the seal.
 */
export function classifySealResponse(
  status: number,
  code: string | undefined,
): SealResponseClass {
  if (status === 409) {
    return {
      kind: 'manifest',
      reason:
        code === 'recording_manifest_conflict'
          ? 'manifest_conflict'
          : 'rejected',
    };
  }
  // 401, 403, 404, 408, 429 and 5xx mean what they mean for a chunk.
  const result = classifyChunkResponse(status, code);
  return result.kind === 'chunk'
    ? { kind: 'manifest', reason: 'rejected' }
    : result;
}

/** Sorts a recording-session open response the same way. */
export function classifyOpenResponse(
  status: number,
  code: string | undefined,
): ResponseClass {
  if (status === 200 || status === 201) return { kind: 'received' };
  // An open request is refused for the whole recording, whose start is outside
  // the Host's recording or whose consent does not cover it. Neither is about
  // the project role (REC-05).
  if (status === 403 && code === 'group_recording_inactive')
    return { kind: 'session', reason: 'recording_window_mismatch' };
  if (status === 403 && code === 'recording_consent_required')
    return { kind: 'session', reason: 'consent_not_covered' };
  if (status === 409) {
    if (code === 'meeting_not_live')
      return { kind: 'session', reason: 'meeting_not_live' };
    // The meeting ended more than 24 hours ago.
    if (code === 'upload_window_closed')
      return { kind: 'session', reason: 'window_closed' };
    if (code === 'participant_left')
      return { kind: 'session', reason: 'left_meeting' };
    if (code === 'project_archived')
      return { kind: 'session', reason: 'project_archived' };
    // recording_already_open and any other conflict: the desktop has no
    // contract to look up or replace the open session (ADR 027).
    return { kind: 'session', reason: 'session_conflict' };
  }
  if (status === 422) {
    return {
      kind: 'session',
      reason:
        code === 'unsupported_recording_format'
          ? 'invalid_audio'
          : 'timing_rejected',
    };
  }
  if (status === 400 || status === 415)
    return { kind: 'session', reason: 'rejected' };
  return classifyChunkResponse(status, code);
}
