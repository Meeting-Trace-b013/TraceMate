import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyChunkResponse,
  classifySealResponse,
  classifyOpenResponse,
  defaultBackoff,
  isStalled,
  nextRetryDelayMs,
  parseRetryAfter,
} from '../src/main/upload/retry-policy';

describe('retry delay', () => {
  afterEach(() => vi.useRealTimers());

  it('grows exponentially and stays inside the jitter band', () => {
    const lows = [1, 2, 3, 4, 5, 6, 7].map((failures) =>
      nextRetryDelayMs(failures, () => 0),
    );
    const highs = [1, 2, 3, 4, 5, 6, 7].map((failures) =>
      nextRetryDelayMs(failures, () => 0.999999),
    );
    // Steps are 1, 2, 4, 8, 16, 32 and 60 seconds (capped). Jitter covers the
    // upper half of each step.
    expect(lows).toEqual([500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000]);
    expect(highs).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000]);
  });

  it('never exceeds the cap however many attempts fail', () => {
    for (const failures of [8, 20, 1_000, 1e9]) {
      const delay = nextRetryDelayMs(failures, () => 0.999999);
      expect(delay).toBeLessThanOrEqual(defaultBackoff.capMs);
      expect(delay).toBeGreaterThanOrEqual(defaultBackoff.capMs / 2);
    }
  });

  it('spreads retries across the band for different random draws', () => {
    const delays = [0, 0.25, 0.5, 0.75].map((draw) =>
      nextRetryDelayMs(4, () => draw),
    );
    expect(delays).toEqual([4_000, 5_000, 6_000, 7_000]);
  });

  it('honours Retry-After, bounded, plus a little jitter', () => {
    expect(nextRetryDelayMs(1, () => 0, defaultBackoff, 1_000)).toBe(1_000);
    expect(nextRetryDelayMs(1, () => 0.5, defaultBackoff, 1_000)).toBe(1_250);
    expect(nextRetryDelayMs(9, () => 0, defaultBackoff, 5_000)).toBe(5_000);
    expect(nextRetryDelayMs(1, () => 0, defaultBackoff, 3_600_000)).toBe(
      defaultBackoff.maxRetryAfterMs,
    );
  });

  it('is a pure function of its inputs, so a reset after success is just a count of one', () => {
    expect(nextRetryDelayMs(1, () => 0)).toBe(nextRetryDelayMs(1, () => 0));
    expect(nextRetryDelayMs(1, () => 0)).toBeLessThan(
      nextRetryDelayMs(5, () => 0),
    );
  });

  it('reports a stall after ten consecutive failures and never before', () => {
    expect(isStalled(0)).toBe(false);
    expect(isStalled(9)).toBe(false);
    expect(isStalled(10)).toBe(true);
    expect(isStalled(500)).toBe(true);
    // Worst case (no jitter shortening): 1+2+4+8+16+32 s, then 4 x 60 s cap.
    let total = 0;
    for (let failures = 1; failures <= 10; failures += 1)
      total += nextRetryDelayMs(failures, () => 0.999999);
    expect(total).toBe(303_000);
  });

  it('works on fake timers: a scheduled retry fires after exactly its delay', async () => {
    vi.useFakeTimers();
    const fired = vi.fn();
    const delay = nextRetryDelayMs(3, () => 0.5);
    setTimeout(fired, delay);
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(fired).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fired).toHaveBeenCalledTimes(1);
  });
});

describe('Retry-After parsing', () => {
  it('reads seconds, dates and rejects anything else', () => {
    expect(parseRetryAfter('3', 0)).toBe(3_000);
    expect(parseRetryAfter(' 0 ', 0)).toBe(0);
    expect(
      parseRetryAfter(
        'Wed, 10 Dec 2026 10:00:10 GMT',
        Date.parse('2026-12-10T10:00:00Z'),
      ),
    ).toBe(10_000);
    expect(
      parseRetryAfter(
        'Wed, 10 Dec 2026 09:00:00 GMT',
        Date.parse('2026-12-10T10:00:00Z'),
      ),
    ).toBe(0);
    expect(parseRetryAfter('soon', 0)).toBeNull();
    expect(parseRetryAfter('-4', 0)).toBeNull();
    expect(parseRetryAfter('', 0)).toBeNull();
    expect(parseRetryAfter(null, 0)).toBeNull();
    expect(parseRetryAfter(undefined, 0)).toBeNull();
  });
});

describe('chunk response classes', () => {
  it.each([
    [200, undefined, { kind: 'received' }],
    [201, undefined, { kind: 'received' }],
    [401, 'unauthenticated', { kind: 'sign-in' }],
    [
      403,
      'recording_consent_required',
      // Outside every consent window: this chunk only (ADR 037, FEAT-03).
      { kind: 'chunk', reason: 'outside_consent_window' },
    ],
    [403, 'forbidden', { kind: 'session', reason: 'not_permitted' }],
    // Only `forbidden` is about the project role (REC-05).
    [403, 'project_archived', { kind: 'session', reason: 'project_archived' }],
    [409, 'project_archived', { kind: 'session', reason: 'project_archived' }],
    [403, 'something_else', { kind: 'session', reason: 'refused' }],
    [403, undefined, { kind: 'session', reason: 'refused' }],
    [
      404,
      'recording_not_found',
      { kind: 'session', reason: 'session_unknown' },
    ],
    [
      408,
      'audio_body_timeout',
      { kind: 'transient', reason: 'server_unavailable' },
    ],
    [429, 'audio_upload_busy', { kind: 'transient', reason: 'server_busy' }],
    [
      503,
      'audio_storage_unavailable',
      { kind: 'transient', reason: 'server_unavailable' },
    ],
    [500, undefined, { kind: 'transient', reason: 'server_unavailable' }],
    [502, undefined, { kind: 'transient', reason: 'server_unavailable' }],
    [504, undefined, { kind: 'transient', reason: 'server_unavailable' }],
    [409, 'upload_window_closed', { kind: 'session', reason: 'window_closed' }],
    [409, 'chunk_conflict', { kind: 'chunk', reason: 'chunk_conflict' }],
    [409, 'something_else', { kind: 'session', reason: 'session_conflict' }],
    [
      409,
      'outside_recording_manifest',
      { kind: 'chunk', reason: 'outside_recording_manifest' },
    ],
    [413, 'body_too_large', { kind: 'chunk', reason: 'invalid_audio' }],
    [422, 'invalid_flac', { kind: 'chunk', reason: 'invalid_audio' }],
    [422, 'invalid_checksum', { kind: 'chunk', reason: 'invalid_audio' }],
    [
      422,
      'invalid_recording_timing',
      { kind: 'chunk', reason: 'timing_rejected' },
    ],
    [400, 'invalid_input', { kind: 'chunk', reason: 'rejected' }],
    [415, 'unsupported_media_type', { kind: 'chunk', reason: 'rejected' }],
  ])('%i %s', (status, code, expected) => {
    expect(classifyChunkResponse(status, code)).toEqual(expected);
  });
});

describe('recording session open response classes', () => {
  it.each([
    [201, undefined, { kind: 'received' }],
    [200, undefined, { kind: 'received' }],
    [409, 'meeting_not_live', { kind: 'session', reason: 'meeting_not_live' }],
    [409, 'upload_window_closed', { kind: 'session', reason: 'window_closed' }],
    [
      409,
      'recording_already_open',
      { kind: 'session', reason: 'session_conflict' },
    ],
    [
      422,
      'invalid_recording_timing',
      { kind: 'session', reason: 'timing_rejected' },
    ],
    [
      422,
      'unsupported_recording_format',
      { kind: 'session', reason: 'invalid_audio' },
    ],
    // The whole recording is refused, so the reason speaks of all of it.
    [
      403,
      'recording_consent_required',
      { kind: 'session', reason: 'consent_not_covered' },
    ],
    // A start outside the Host's recording is a timing problem, not a role.
    [
      403,
      'group_recording_inactive',
      { kind: 'session', reason: 'recording_window_mismatch' },
    ],
    [403, 'forbidden', { kind: 'session', reason: 'not_permitted' }],
    [403, 'project_archived', { kind: 'session', reason: 'project_archived' }],
    [409, 'participant_left', { kind: 'session', reason: 'left_meeting' }],
    [401, undefined, { kind: 'sign-in' }],
    [429, undefined, { kind: 'transient', reason: 'server_busy' }],
    [503, undefined, { kind: 'transient', reason: 'server_unavailable' }],
  ])('%i %s', (status, code, expected) => {
    expect(classifyOpenResponse(status, code)).toEqual(expected);
  });
});

describe('sealing response classes', () => {
  it.each([
    [200, undefined, { kind: 'received' }],
    [401, 'unauthorized', { kind: 'sign-in' }],
    [
      403,
      'recording_consent_required',
      // The server no longer refuses a seal for consent: a plain refusal.
      { kind: 'manifest', reason: 'rejected' },
    ],
    [403, 'forbidden', { kind: 'session', reason: 'not_permitted' }],
    [
      404,
      'recording_not_found',
      { kind: 'session', reason: 'session_unknown' },
    ],
    [408, undefined, { kind: 'transient', reason: 'server_unavailable' }],
    [429, undefined, { kind: 'transient', reason: 'server_busy' }],
    [500, undefined, { kind: 'transient', reason: 'server_unavailable' }],
    [
      503,
      'audio_storage_unavailable',
      { kind: 'transient', reason: 'server_unavailable' },
    ],
    [
      409,
      'recording_manifest_conflict',
      { kind: 'manifest', reason: 'manifest_conflict' },
    ],
    [409, 'something_else', { kind: 'manifest', reason: 'rejected' }],
    [400, 'invalid_input', { kind: 'manifest', reason: 'rejected' }],
    [413, 'body_too_large', { kind: 'manifest', reason: 'rejected' }],
    [415, 'unsupported_media_type', { kind: 'manifest', reason: 'rejected' }],
    [422, 'anything', { kind: 'manifest', reason: 'rejected' }],
    [418, undefined, { kind: 'manifest', reason: 'rejected' }],
  ] as const)('%s %s', (status, code, expected) => {
    expect(classifySealResponse(status, code)).toEqual(expected);
  });
});
