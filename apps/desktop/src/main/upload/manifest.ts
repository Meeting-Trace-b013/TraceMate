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
import {
  estimateServerTime,
  thinClockSamples,
  type ClockEstimate,
  type ClockSample,
} from '@tracemate/shared';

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
  /** The bound of `startedAt`. */
  clockUncertaintyMs?: number;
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

/** At most `max` samples: every edge, and an even spread of the others. */
function thinned<T extends ClockSample & { edge: boolean }>(
  samples: readonly T[],
  max: number,
): T[] {
  if (samples.length <= max) return [...samples];
  const edges = samples.filter((sample) => sample.edge);
  if (edges.length >= max) return thinClockSamples(samples, max);
  const others = samples.filter((sample) => !sample.edge);
  return [...edges, ...thinClockSamples(others, max - edges.length)].sort(
    (a, b) => a.at - b.at,
  );
}

/**
 * Places each local session's clock samples on the API session's timeline.
 * Every session with samples contributes the estimate where its audio begins
 * (its local offset 0) and each later sample. Pre-roll samples taken before
 * the first audio only inform that first estimate. Offsets strictly increase.
 *
 * Whoever reads the manifest interpolates between neighbouring samples (ADR
 * 010), and the two sides of a break can disagree: a session's start is an
 * estimate, and a correction moves it against its own samples. So each side
 * of a break ends with a sample of its own session. The change then falls in
 * the break, where there is no audio, and never into an earlier recording
 * window (REC-03). `audioEnds` holds each session's last media offset.
 */
export function manifestClockSamples(
  zero: number,
  sessions: readonly ManifestSession[],
  clockSamples: ReadonlyMap<string, readonly ManifestClockSample[]>,
  max = maxManifestClockSamples,
  audioEnds: ReadonlyMap<string, number> = new Map(),
): RecordingClockSample[] {
  interface Placed extends ClockSample {
    /** The first or last sample of a session, which thinning must keep. */
    edge: boolean;
  }
  const recorded = sessions
    .flatMap((session) =>
      session.startedAt
        ? [{ session, base: Date.parse(session.startedAt) - zero }]
        : [],
    )
    .sort((a, b) => a.base - b.base);
  if (!recorded.some(({ session }) => clockSamples.get(session.id)?.length))
    return [];

  const placed: Placed[] = [];
  for (const [index, { session, base }] of recorded.entries()) {
    const model: ClockSample[] = [...(clockSamples.get(session.id) ?? [])]
      .sort((a, b) => a.offsetMs - b.offsetMs)
      .map((sample) => ({
        at: sample.offsetMs,
        serverTimeMs: Date.parse(sample.serverTime),
        uncertaintyMs: sample.uncertaintyMs,
        rttMs: 0,
      }));
    const audioEnd = audioEnds.get(session.id);
    // Without samples of its own, a session is where its start says.
    if (!model.length) {
      if (audioEnd === undefined) continue;
      model.push({
        at: 0,
        serverTimeMs: zero + base,
        uncertaintyMs: session.clockUncertaintyMs ?? 0,
        rttMs: 0,
      });
    }
    const place = (at: number, estimate: ClockEstimate, edge: boolean) =>
      placed.push({
        at: base + at,
        serverTimeMs: estimate.serverTimeMs,
        uncertaintyMs: estimate.uncertaintyMs,
        rttMs: 0,
        edge,
      });
    const atStart = estimateServerTime(model, 0);
    if (atStart) place(0, atStart, true);
    // Sessions can touch: this one ends the moment before the next starts.
    const next = recorded[index + 1];
    const limit = next ? next.base - base - 1 : Number.POSITIVE_INFINITY;
    const own = model.filter((sample) => sample.at > 0 && sample.at <= limit);
    const audioLimit = Math.min(audioEnd ?? 0, limit);
    const lastAt = own.at(-1)?.at ?? 0;
    for (const sample of own)
      place(sample.at, sample, Boolean(next) && sample.at === lastAt);
    const atEnd = estimateServerTime(model, audioLimit);
    if (next && atEnd && lastAt < audioLimit) place(audioLimit, atEnd, true);
  }
  placed.sort((a, b) => a.at - b.at || a.uncertaintyMs - b.uncertaintyMs);
  const increasing: Placed[] = [];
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
  return thinned(increasing, max).map((sample) => ({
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
  const audioEnds = new Map<string, number>();
  for (const chunk of chunks) {
    audioEnds.set(
      chunk.sessionId,
      Math.max(
        audioEnds.get(chunk.sessionId) ?? 0,
        chunk.startOffsetMs + chunk.durationMs,
      ),
    );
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
        maxManifestClockSamples,
        audioEnds,
      ),
    },
  };
}
