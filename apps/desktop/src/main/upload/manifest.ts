/**
 * Builds the sealed recording manifest for one API recording session (ADR 005,
 * ADR 030): how many chunks the session has and where it holds no audio. Pure
 * functions only, so the same journal rows always give the same bytes.
 *
 * Only offsets and the two gap kinds of the contract leave the laptop. Pause
 * reasons, mute observations, device details and overrides stay in the journal.
 */
import type {
  CaptureGap,
  RecordingClockSample,
  RecordingFinalize,
} from '@tracemate/contracts';
import { estimateServerTime, thinClockSamples } from '@tracemate/shared';

/**
 * Clock samples in one manifest at most. One every 30 seconds fills this in
 * two hours; longer recordings keep an even spread of the tightest ones. At
 * about 90 bytes each this stays far below the server's 256 KiB body limit.
 */
export const maxManifestClockSamples = 240;

/** A journaled server clock sample of one local session (ADR 010). */
export interface ManifestClockSample {
  /** Media offset from the local session's first audio sample. */
  offsetMs: number;
  serverTime: string;
  uncertaintyMs: number;
}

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
  /** Journaled clock samples by local session, any order. */
  clockSamples?: ReadonlyMap<string, readonly ManifestClockSample[]>;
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

/**
 * Places each local session's clock samples on the API session's timeline.
 * Every session with samples contributes the estimate where its audio begins
 * (its local offset 0) and each later sample. Pre-roll samples taken before
 * the first audio only inform that first estimate. Offsets strictly increase.
 */
export function manifestClockSamples(
  zero: number,
  sessions: readonly ManifestSession[],
  clockSamples: ReadonlyMap<string, readonly ManifestClockSample[]>,
  max = maxManifestClockSamples,
): RecordingClockSample[] {
  const placed: { at: number; serverTimeMs: number; uncertaintyMs: number }[] =
    [];
  for (const session of sessions) {
    const samples = clockSamples.get(session.id);
    if (!session.startedAt || !samples?.length) continue;
    const base = Date.parse(session.startedAt) - zero;
    const model = [...samples]
      .sort((a, b) => a.offsetMs - b.offsetMs)
      .map((sample) => ({
        at: sample.offsetMs,
        serverTimeMs: Date.parse(sample.serverTime),
        uncertaintyMs: sample.uncertaintyMs,
        rttMs: 0,
      }));
    const atStart = estimateServerTime(model, 0);
    if (atStart) placed.push({ at: base, ...atStart });
    for (const sample of model)
      if (sample.at > 0)
        placed.push({
          at: base + sample.at,
          serverTimeMs: sample.serverTimeMs,
          uncertaintyMs: sample.uncertaintyMs,
        });
  }
  placed.sort((a, b) => a.at - b.at || a.uncertaintyMs - b.uncertaintyMs);
  const increasing: typeof placed = [];
  for (const sample of placed) {
    if (
      !Number.isSafeInteger(sample.at) ||
      sample.at < 0 ||
      !Number.isFinite(sample.serverTimeMs) ||
      sample.at <= (increasing.at(-1)?.at ?? -1)
    )
      continue;
    increasing.push(sample);
  }
  return thinClockSamples(increasing, max).map((sample) => ({
    offsetMs: sample.at,
    estimatedServerTime: new Date(
      Math.round(sample.serverTimeMs),
    ).toISOString(),
    uncertaintyMs: Math.ceil(sample.uncertaintyMs),
  }));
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
      clockSamples: manifestClockSamples(
        zero,
        input.sessions,
        input.clockSamples ?? new Map(),
      ),
    },
  };
}
