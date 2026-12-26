/**
 * Whether a recording the server refused because of its times may be sent
 * again, and with which start (REC-06, ADR 027 "Recovery"). Pure functions
 * only. The caller supplies what this computer journaled and what the server
 * recorded, and applies the plan.
 *
 * A start is only ever narrowed: the new one lies inside the range that the
 * recording's own measurement allows, without the part that the server's
 * records rule out. The microphone opens only after the server has recorded
 * the consent and the Host's press (ADR 024), so audio cannot be older than
 * either. If nothing of the range is left, or the evidence is missing, points
 * both ways or fits two of the Host's recordings, the recording stays blocked.
 *
 * Passing here grants nothing. The server judges the session and every chunk
 * again by the same rules as any other.
 */
import type { RecordingEvidence } from '@tracemate/contracts';
import { driftAllowanceMs, estimateServerTime } from '@tracemate/shared';
import type { UploadReason } from '../../upload';
import type { ManifestClockSample } from './manifest';
import type { UploadSessionRow } from './upload-journal';

/** A session start and how far from it the truth can be. */
export interface RecordingStart {
  startedAt: string;
  clockUncertaintyMs: number;
}

export interface RefusedChunk {
  sequence: number;
  startOffsetMs: number;
  durationMs: number;
}

/** One local recording session of the participant, as journaled. */
export interface RecoveryRecording extends RecordingStart {
  id: string;
  /** Null for a session recorded before the source was journaled. */
  clockSource: 'measured' | 'assumed' | null;
  /** The grant the capture began under. */
  consentId: string | null;
  /** The recorder still writes it, with the start it began with. */
  recording: boolean;
  /**
   * The server already holds its place on the timeline: some of its audio,
   * the session that starts with it, or the manifest. It can no longer move.
   */
  placed: boolean;
  /** An earlier recovery already moved its start. */
  corrected: boolean;
  /** Where its last saved audio ends, from its first sample. */
  audioEndMs: number;
  clockSamples: readonly ManifestClockSample[];
  /** Its chunks that were refused for their time or consent. */
  refused: readonly RefusedChunk[];
}

export interface RecoveryCase {
  session: UploadSessionRow;
  /** In the order they were recorded. */
  recordings: readonly RecoveryRecording[];
}

export interface RecoveryMove {
  id: string;
  start: RecordingStart;
  /**
   * How much later the first sample was than its clock samples were journaled
   * by. They are offsets from it, and whoever places the audio reads them, so
   * they have to move with it (ADR 010).
   */
  shiftMs: number;
}

export interface RecoveryPlan {
  /**
   * `release`: the queue goes on. `refuse`: it stays blocked, for `reason`.
   * `recording`: only possible once the open recording has stopped.
   */
  outcome: 'release' | 'refuse' | 'recording';
  reason: UploadReason | null;
  moves: RecoveryMove[];
  /** Chunks to queue again, and chunks that stay refused for good. */
  requeue: { id: string; sequence: number }[];
  settle: { id: string; sequence: number; reason: UploadReason }[];
}

/** Refusals that the recording's own times or consent caused. */
const aboutTimes: ReadonlySet<UploadReason> = new Set([
  'timing_rejected',
  'recording_window_mismatch',
  'consent_not_covered',
  // An older version did not keep why.
  'refused',
]);

/** Refusals that a check with the server can lift. */
export const recoverableReasons: ReadonlySet<UploadReason> = new Set([
  ...aboutTimes,
  'not_permitted',
  'project_archived',
  'left_meeting',
]);

/** A clock sample further from the first audio than this is not used. */
const nearbyMs = 120_000;
/**
 * A clock sample is journaled by its distance from the estimated first
 * sample, which can be this far from the true one (ADR 010): half the
 * recorder's 100 ms delivery bound, and 1 ms because offsets are rounded.
 */
const firstSampleBoundMs = 51;

interface Range {
  earliest: number;
  latest: number;
}

/**
 * When the first sample was heard, by everything measured against the server's
 * clock. Null without any such measurement: the laptop's own clock proves
 * nothing. An empty range means the measurements contradict each other.
 */
function measuredRange(recording: RecoveryRecording): Range | null {
  const ranges: Range[] = [];
  if (recording.clockSource === 'measured') {
    const start = Date.parse(recording.startedAt);
    ranges.push({
      earliest: start - recording.clockUncertaintyMs,
      latest: start + recording.clockUncertaintyMs,
    });
  }
  // A corrected start already took its samples into account.
  const samples = recording.corrected ? [] : recording.clockSamples;
  for (const sample of samples) {
    const distance = Math.abs(sample.offsetMs);
    if (distance > nearbyMs) continue;
    const start = Date.parse(sample.serverTime) - sample.offsetMs;
    const bound =
      sample.uncertaintyMs + driftAllowanceMs(distance) + firstSampleBoundMs;
    ranges.push({ earliest: start - bound, latest: start + bound });
  }
  if (!ranges.length) return null;
  return {
    earliest: Math.max(...ranges.map((range) => range.earliest)),
    latest: Math.min(...ranges.map((range) => range.latest)),
  };
}

type Verdict =
  | { kind: 'keep' }
  | { kind: 'move'; start: RecordingStart }
  | { kind: 'refuse'; reason: UploadReason };

const time = (value: string | null, missing: number) =>
  value === null ? missing : Date.parse(value);

/**
 * The start a recording may be sent with. `sessionBoundMs` is the uncertainty
 * of the API session it goes into, which the server subtracts from every
 * chunk before it looks for the consent. Null for the recording that opens
 * the session: it brings its own. `after` is where earlier audio ends.
 */
export function judgeStart(
  recording: RecoveryRecording,
  evidence: RecordingEvidence,
  sessionBoundMs: number | null = null,
  after = Number.NEGATIVE_INFINITY,
): Verdict {
  const unverified: Verdict = { kind: 'refuse', reason: 'timing_unverified' };
  const uncovered: Verdict = { kind: 'refuse', reason: 'consent_not_covered' };
  const consent = evidence.consentWindows.find(
    (window) => window.consentId === recording.consentId,
  );
  if (!consent) return uncovered;
  const range = measuredRange(recording);
  if (!range || range.earliest > range.latest) return unverified;
  const closedAt = time(consent.closedAt, Number.POSITIVE_INFINITY);
  if (range.earliest >= closedAt) return uncovered;

  // The consent and the meeting's start, then the Host's press.
  const allowedFrom = Math.max(
    Date.parse(consent.grantedAt),
    time(evidence.meetingStartedAt, Number.POSITIVE_INFINITY),
  );
  const windows = evidence.recordingWindows.filter(
    (window) =>
      Date.parse(window.startedAt) <= range.latest &&
      time(window.stoppedAt, Number.POSITIVE_INFINITY) >
        Math.max(range.earliest, allowedFrom),
  );
  const [window] = windows;
  if (!window || windows.length > 1) return unverified;
  const pressedAt = Date.parse(window.startedAt);
  const earliest = Math.max(range.earliest, allowedFrom, pressedAt);
  const latest = Math.floor(range.latest);
  const until = Math.min(
    time(window.stoppedAt, Number.POSITIVE_INFINITY),
    // A session starts before the meeting's end, not at it.
    time(evidence.meetingEndedAt, Number.POSITIVE_INFINITY) - 1,
  );

  const accepted = (start: number, boundMs: number) =>
    start - (sessionBoundMs ?? boundMs) >= allowedFrom &&
    start >= Math.max(pressedAt, after) &&
    start <= until;
  const recorded = Date.parse(recording.startedAt);
  if (
    recorded >= range.earliest &&
    recorded <= range.latest &&
    accepted(recorded, recording.clockUncertaintyMs)
  )
    return { kind: 'keep' };
  if (earliest > latest) return unverified;

  // The middle of what is left, and half of it as the bound (ADR 010).
  const middle = earliest + Math.ceil((latest - earliest) / 2);
  const start =
    sessionBoundMs === null
      ? middle
      : Math.max(middle, allowedFrom + sessionBoundMs, after);
  const bound = Math.max(start - earliest, latest - start);
  if (start > latest || !accepted(start, bound)) return unverified;
  return {
    kind: 'move',
    start: {
      startedAt: new Date(start).toISOString(),
      clockUncertaintyMs: bound,
    },
  };
}

/** Moves a recording, first sample and clock samples together. */
function moveTo(
  recording: RecoveryRecording,
  start: RecordingStart,
): RecoveryMove {
  const placed = estimateServerTime(
    recording.clockSamples
      .map((sample) => ({
        at: sample.offsetMs,
        serverTimeMs: Date.parse(sample.serverTime),
        uncertaintyMs: sample.uncertaintyMs,
        rttMs: 0,
      }))
      .sort((a, b) => a.at - b.at),
    0,
  );
  return {
    id: recording.id,
    start,
    shiftMs: placed
      ? Date.parse(start.startedAt) - Math.round(placed.serverTimeMs)
      : 0,
  };
}

/** Whether the server's records allow a chunk where the journal puts it. */
function chunkFits(
  chunk: RefusedChunk,
  recordingStart: number,
  session: RecordingStart,
  evidence: RecordingEvidence,
): boolean {
  const start = recordingStart + chunk.startOffsetMs;
  const end = start + chunk.durationMs;
  const earliest = start - session.clockUncertaintyMs;
  const consent = evidence.consentWindows.findLast(
    (window) => Date.parse(window.grantedAt) <= earliest,
  );
  return (
    start >= Date.parse(session.startedAt) &&
    consent !== undefined &&
    earliest >= time(evidence.meetingStartedAt, Number.POSITIVE_INFINITY) &&
    end <=
      time(consent.closedAt, Number.POSITIVE_INFINITY) +
        session.clockUncertaintyMs &&
    end <= time(evidence.meetingEndedAt, Number.POSITIVE_INFINITY) &&
    evidence.recordingWindows.some(
      (window) =>
        Date.parse(window.startedAt) <= start &&
        end <= time(window.stoppedAt, Number.POSITIVE_INFINITY),
    )
  );
}

/** What to do with a participant's refused audio, given the server's records. */
export function planRecovery(
  { session, recordings }: RecoveryCase,
  evidence: RecordingEvidence,
): RecoveryPlan {
  const plan: RecoveryPlan = {
    outcome: 'release',
    reason: null,
    moves: [],
    requeue: [],
    settle: [],
  };
  const stop = (
    outcome: 'refuse' | 'recording',
    reason: UploadReason | null = null,
  ): RecoveryPlan => ({ ...plan, outcome, reason, moves: [], requeue: [] });

  if (!evidence.uploadsOpen) {
    for (const { id, refused } of recordings)
      for (const { sequence } of refused)
        plan.settle.push({ id, sequence, reason: 'window_closed' });
    return stop('refuse', 'window_closed');
  }

  let start: RecordingStart = session;
  const opening = session.apiSessionId === null;
  if (
    opening &&
    session.blockedReason &&
    aboutTimes.has(session.blockedReason)
  ) {
    const anchor = recordings.find(({ id }) => id === session.anchorSessionId);
    const verdict: Verdict = anchor
      ? judgeStart(anchor, evidence)
      : { kind: 'refuse', reason: 'timing_unverified' };
    // More clock samples may still come, and the recorder needs its start.
    if (verdict.kind !== 'keep' && anchor?.recording) return stop('recording');
    if (verdict.kind === 'refuse') return stop('refuse', verdict.reason);
    if (verdict.kind === 'move' && anchor) {
      start = verdict.start;
      plan.moves.push(moveTo(anchor, start));
    }
  }

  let audioEnd = Number.NEGATIVE_INFINITY;
  let recordedEnd = Number.NEGATIVE_INFINITY;
  let waiting = false;
  for (const recording of recordings) {
    const recordedAt = Date.parse(recording.startedAt);
    const isAnchor = recording.id === session.anchorSessionId;
    let at = isAnchor ? Date.parse(start.startedAt) : recordedAt;
    let refusal: UploadReason | null = null;
    let moved = isAnchor && plan.moves.length > 0;
    // Before anything is uploaded every recording can still be put right.
    // Later its first chunk would be refused and the rest taken.
    if (
      !isAnchor &&
      !recording.placed &&
      (opening || recording.refused.length > 0)
    ) {
      const verdict = judgeStart(
        recording,
        evidence,
        start.clockUncertaintyMs,
        audioEnd,
      );
      if (verdict.kind === 'move' && recording.recording) waiting = true;
      else if (verdict.kind === 'move') {
        plan.moves.push(moveTo(recording, verdict.start));
        at = Date.parse(verdict.start.startedAt);
        moved = true;
      } else if (verdict.kind === 'refuse') refusal = verdict.reason;
    }
    // A move never lays one recording over the next.
    if (at < audioEnd && recordedAt >= recordedEnd)
      return stop('refuse', 'timing_unverified');
    audioEnd = Math.max(audioEnd, at + recording.audioEndMs);
    recordedEnd = Math.max(recordedEnd, recordedAt + recording.audioEndMs);
    for (const chunk of recording.refused) {
      const ref = { id: recording.id, sequence: chunk.sequence };
      if (moved || (!refusal && chunkFits(chunk, at, start, evidence)))
        plan.requeue.push(ref);
      else if (!waiting || !recording.recording)
        plan.settle.push({ ...ref, reason: refusal ?? 'timing_unverified' });
    }
  }
  if (waiting && !plan.requeue.length && !session.blockedReason)
    return { ...plan, outcome: 'recording' };
  return plan;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u;
const isTime = (value: unknown): value is string =>
  typeof value === 'string' &&
  utc.test(value) &&
  Number.isFinite(Date.parse(value));
const isTimeOrNull = (value: unknown) => value === null || isTime(value);

/** The server's answer, for this participant and meeting only. */
export function isRecordingEvidence(
  value: unknown,
  scope: { participantId: string; meetingId: string },
): value is RecordingEvidence {
  return (
    isObject(value) &&
    value.participantId === scope.participantId &&
    value.meetingId === scope.meetingId &&
    isTimeOrNull(value.meetingStartedAt) &&
    isTimeOrNull(value.meetingEndedAt) &&
    typeof value.uploadsOpen === 'boolean' &&
    Array.isArray(value.consentWindows) &&
    value.consentWindows.every(
      (window) =>
        isObject(window) &&
        typeof window.consentId === 'string' &&
        isTime(window.grantedAt) &&
        isTimeOrNull(window.closedAt),
    ) &&
    Array.isArray(value.recordingWindows) &&
    value.recordingWindows.every(
      (window) =>
        isObject(window) &&
        isTime(window.startedAt) &&
        isTimeOrNull(window.stoppedAt),
    )
  );
}
