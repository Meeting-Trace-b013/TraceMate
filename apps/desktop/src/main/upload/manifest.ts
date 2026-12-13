/**
 * Builds the sealed recording manifest for one API recording session (ADR 005,
 * ADR 030): how many chunks the session has and where it holds no audio. Pure
 * functions only, so the same journal rows always give the same bytes.
 *
 * Only offsets and the two gap kinds of the contract leave the laptop. Pause
 * reasons, mute observations, device details and overrides stay in the journal.
 */
import type { CaptureGap, RecordingFinalize } from '@tracemate/contracts';

/** One chunk with a place in the API session. */
export interface ManifestChunk {
  apiSequence: number;
  /** The local recording session that holds it. */
  sessionId: string;
  startOffsetMs: number;
  durationMs: number;
}

/** One local recording session of the participant in this meeting. */
export interface ManifestSession {
  id: string;
  /** First-sample estimate (ISO 8601), or null if it never captured audio. */
  startedAt: string | null;
  endedAt: string | null;
  /** Null for a session that did not close normally. */
  stopReason: string | null;
  interrupted: boolean;
}

export interface ManifestInput {
  /** `startedAt` of the API session, the zero point of its timeline. */
  apiStartedAt: string;
  sessions: readonly ManifestSession[];
  chunks: readonly ManifestChunk[];
  /** Journaled pauses that no Resume followed, by local session. */
  openPauses: ReadonlySet<string>;
}

export type ManifestResult =
  | { ok: true; manifest: RecordingFinalize }
  /** The API sequences are not 0..n-1. Nothing may be sealed from that. */
  | { ok: false };

/**
 * A participant's own Stop is a deliberate pause. Every other way a session
 * ended, and a crash, interrupted it.
 */
function endedBy(session: ManifestSession): CaptureGap['kind'] {
  return !session.interrupted && session.stopReason === 'user'
    ? 'paused'
    : 'interrupted';
}

export function buildManifest(input: ManifestInput): ManifestResult {
  const chunks = [...input.chunks].sort(
    (a, b) => a.apiSequence - b.apiSequence,
  );
  if (chunks.some((chunk, index) => chunk.apiSequence !== index))
    return { ok: false };

  const zero = Date.parse(input.apiStartedAt);
  const sessions = new Map(input.sessions.map((entry) => [entry.id, entry]));
  const spans: { start: number; end: number; sessionId: string }[] = [];
  for (const chunk of chunks) {
    const startedAt = sessions.get(chunk.sessionId)?.startedAt;
    if (!startedAt) continue;
    const start = Date.parse(startedAt) - zero + chunk.startOffsetMs;
    spans.push({
      start,
      end: start + chunk.durationMs,
      sessionId: chunk.sessionId,
    });
  }
  spans.sort((a, b) => a.start - b.start || a.end - b.end);

  const captureGaps: CaptureGap[] = [];
  const addGap = (start: number, end: number, kind: CaptureGap['kind']) => {
    // A clock set backwards between two sessions can put audio before zero.
    const from = Math.max(0, start);
    if (Number.isSafeInteger(from) && Number.isSafeInteger(end) && from < end) {
      captureGaps.push({ startOffsetMs: from, endOffsetMs: end, kind });
    }
  };

  // The API session starts with the first sample, so there is no leading gap.
  let coveredUntil = 0;
  let lastSessionId: string | null = null;
  for (const span of spans) {
    if (span.start > coveredUntil && lastSessionId !== null) {
      const before = sessions.get(lastSessionId)!;
      // Within one session, only a journaled pause leaves a hole.
      addGap(
        coveredUntil,
        span.start,
        span.sessionId === lastSessionId ? 'paused' : endedBy(before),
      );
    }
    if (span.end >= coveredUntil) {
      coveredUntil = span.end;
      lastSessionId = span.sessionId;
    }
  }

  // Stopped while paused: the pause lasted until the session closed. A session
  // that crashed has no measured end, so no time is invented for it.
  const last = lastSessionId === null ? null : sessions.get(lastSessionId);
  if (last?.endedAt && input.openPauses.has(last.id)) {
    addGap(coveredUntil, Date.parse(last.endedAt) - zero, 'paused');
  }

  return {
    ok: true,
    manifest: {
      expectedChunkCount: chunks.length,
      captureGaps,
      // The journal holds no clock samples yet. Clock sync will add them.
      clockSamples: [],
    },
  };
}
