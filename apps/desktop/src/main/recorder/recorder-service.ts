import { createHash, randomUUID } from 'node:crypto';
import { encodeFlac, type ClockEstimate } from '@tracemate/shared';
import type { DesktopError, DesktopResult } from '../../bridge';
import type { RecordingPolicySnapshot } from '../../recording-policy';
import {
  idleRecorderSnapshot,
  maxAudioBatchSamples,
  maxChunkBytes,
  recordingSampleRate,
  samplesPerMillisecond,
  type RecorderError,
  type RecorderSnapshot,
  type RecorderStopReason,
  type RecordingChunk,
  type RecordingPauseReason,
  type RecordingSessionSummary,
  type RecordingStarted,
  type StartRecordingInput,
} from '../../recorder';
import {
  createRecordingPolicyController,
  type RecordingPolicyController,
} from '../mute/policy-controller';
import {
  firstSampleHeard,
  sessionStartOn,
  type CaptureFloor,
  type HeardAt,
} from '../clock/capture-start';
import type { SyncedClockSample } from '../clock/clock-sync';
import { errorCode } from './chunk-store';
import { createChunker, type Chunker, type PcmChunk } from './chunker';
import type { ChunkDurationSetting } from './config';
import type { createRecordingAuthorization } from './consent-gate';
import {
  SealedRecordingError,
  type RecordingIdentity,
  type RecordingSessionWriter,
  type RecordingStore,
} from './recording-store';

/** A saved chunk as main sees it. The path never reaches the renderer. */
export interface SavedRecordingChunk extends RecordingChunk {
  path: string;
}

export interface RecorderServiceOptions {
  store: RecordingStore;
  authorization: Pick<
    ReturnType<typeof createRecordingAuthorization>,
    'refresh' | 'currentIdentity'
  > &
    Partial<
      Pick<
        ReturnType<typeof createRecordingAuthorization>,
        'captureFloor' | 'consentId' | 'recordingWindow'
      >
    >;
  monotonicNow?: () => number;
  chunkDuration: ChunkDurationSetting;
  /** Wall clock in milliseconds since the epoch. */
  now?: () => number;
  newSessionId?: () => string;
  encode?: (samples: Int16Array) => Uint8Array;
  createPolicy?: (input?: StartRecordingInput) => RecordingPolicyController;
  onPolicyChanged?: (snapshot: RecordingPolicySnapshot) => void;
  /**
   * Upper bound on the delay between hearing a sample and the audio engine
   * processing it, or its batch reaching main when the page does not say when
   * the engine processed it.
   */
  deliveryLatencyMs?: number;
  /** Measured server clock (Task 3.7, ADR 010). Without it, the wall clock. */
  clock?: RecorderClock;
  /**
   * Clock uncertainty claimed for a start taken from the laptop's own clock
   * because no server sample was available (ADR 010).
   */
  assumedClockUncertaintyMs?: number;
  /**
   * How long the upload queue waits for a measured start before it opens the
   * API session with the assumed one.
   */
  measuredStartWaitMs?: number;
  /**
   * Keep each completed chunk in memory until `confirmCapture` reports an
   * authorization check that began after its last sample (FIX-03). A chunk
   * captured after the meeting ended can then still be cut at the end before
   * it is written. Off by default: chunks are written as soon as they fill.
   */
  confirmBeforeWrite?: boolean;
  /** Waits before a capture opens. Tests replace it. */
  wait?: (ms: number) => Promise<void>;
  /**
   * Settles this participant's audio still waiting from an earlier session,
   * before a new one opens: chunks upload in the order they were recorded.
   */
  restoreHeld?: (participantId: string) => Promise<void>;
  /** One line of safe metadata per closed session (FIX-03). */
  onCaptureEnded?: (report: CaptureEndReport) => void;
}

/**
 * What the server says about the meeting end, or the Host's earlier stop of
 * the group recording, for audio still waiting when capture stops (FIX-03).
 * `live` comes from a check that began after capture stopped, so everything
 * waiting was captured before any end.
 */
export type MeetingEndResolution =
  { kind: 'ended'; endedAt: string } | { kind: 'live' } | { kind: 'unknown' };

/** Resolves the meeting end when a stop needs it. Never throws to the caller. */
export type MeetingEndSource = () => Promise<MeetingEndResolution>;

/**
 * Safe metadata about how a session's capture ended: counts, sequence
 * numbers and timings. No audio, identifiers, paths or server text.
 */
export interface CaptureEndReport {
  stopReason: RecorderStopReason;
  meetingEnd: MeetingEndResolution['kind'] | 'not_checked';
  /** How the cut was placed: from a server clock sample, or the start bound. */
  cutBasis: 'measured' | 'nominal' | null;
  /** How far before the server end the cut lies, for clock uncertainty. */
  cutMarginMs: number | null;
  /** Chunks waiting for confirmation at the stop, the final partial included. */
  waitingChunks: number;
  trimmedChunks: number;
  droppedChunks: number;
  /** Captured audio left out because it may follow the meeting end. */
  removedMs: number;
  finalSequence: number | null;
  finalDurationMs: number | null;
  /** Time spent learning the meeting end. */
  resolveMs: number;
  /** From the stop request until the session was closed in the journal. */
  stopLatencyMs: number;
}

/** The part of the clock sync the recorder reads. Never awaits the network. */
export interface RecorderClock {
  estimate(
    monotonicMs: number,
  ): { serverTimeMs: number; uncertaintyMs: number } | null;
  samples(): readonly SyncedClockSample[];
  onSample(listener: (sample: SyncedClockSample) => void): () => void;
}

/** Samples taken this long before a session opened still describe it. */
const clockPreRollMs = 120_000;
/** Samples journaled per local session at most (about 16 hours at 30 s). */
export const maxJournaledClockSamples = 2_000;

export interface RecorderService {
  snapshot(accountId?: string | null): RecorderSnapshot;
  policySnapshot(): RecordingPolicySnapshot;
  /**
   * The server cannot be reached. Returns whether a recording is open for
   * this identity. It goes on, and its chunks wait for `confirmCapture`.
   */
  goOffline(identity: RecordingIdentity): boolean;
  /** The server can be reached again. */
  goOnline(identity: RecordingIdentity): void;
  forgetLastSession(): void;
  checkCaptureGap(): void;
  /**
   * Milliseconds the upload queue should wait before opening an API session
   * for this local session or sending its chunks, because its start is still
   * the laptop's own clock and a measured one may come soon. Null: go on.
   */
  clockPending(localSessionId: string): number | null;
  subscribe(listener: (snapshot: RecorderSnapshot) => void): () => void;
  onChunkSaved(listener: (chunk: SavedRecordingChunk) => void): () => void;
  /**
   * An authorization check that began at `checkBeganAt` (monotonic) found the
   * meeting live and consent granted. Writes the chunks completed before it.
   */
  confirmCapture(identity: RecordingIdentity, checkBeganAt: number): void;
  /** Opens a session for a participant whose consent main has seen granted. */
  start(input: StartRecordingInput): Promise<DesktopResult<RecordingStarted>>;
  /**
   * Accepts a batch of 16 kHz mono samples for the open session. Returns false
   * and drops the batch for any other session or state. `processedAt` is the
   * laptop's wall clock when the audio engine processed the first sample. Only
   * the first batch of a capture needs it.
   */
  append(
    sessionId: string,
    captureGeneration: number,
    samples: Int16Array,
    processedAt?: number,
  ): boolean;
  /**
   * Seals the partial chunk, waits for every write and closes the session.
   * With a session ID, only that session is stopped. With `meetingEnd`, audio
   * still waiting for confirmation is cut at the meeting end it resolves.
   */
  stop(
    reason: RecorderStopReason,
    sessionId?: string,
    captureGeneration?: number,
    meetingEnd?: MeetingEndSource,
  ): Promise<RecorderSnapshot>;
}

export function encodeRecordingChunk(samples: Int16Array): Uint8Array {
  return encodeFlac(samples, {
    sampleRate: recordingSampleRate,
    md5: (pcm) => createHash('md5').update(pcm).digest(),
  });
}

export const captureGapMs = 1_500;
const initialCaptureTimeoutMs = 4_000;

const stopErrors: Partial<Record<RecorderStopReason, RecorderError>> = {
  'authorization-lost': {
    kind: 'authorization',
    message:
      'Recording stopped because the meeting or recording consent could no longer be verified.',
  },
  'audio-delivery-failed': {
    kind: 'capture',
    message:
      'Audio could not be delivered to the recorder. Recording stopped and saved audio was kept.',
  },
  'audio-gap': {
    kind: 'capture',
    message:
      'A gap in audio capture was detected. Recording stopped and saved audio was kept.',
  },
  'device-lost': {
    kind: 'device-lost',
    message:
      'The microphone was disconnected, so recording stopped. Audio saved before then is kept.',
  },
  'capture-failed': {
    kind: 'capture',
    message:
      'The microphone stopped sending audio, so recording stopped. Audio saved before then is kept.',
  },
};

const storageError: RecorderError = {
  kind: 'storage',
  message:
    'TraceMate could not save audio on this computer, so recording stopped. Audio saved before then is kept.',
};

function describeStorageFailure(
  error: unknown,
  starting = false,
): RecorderError {
  const code = errorCode(error);
  const sqliteFull =
    error instanceof Error && 'errcode' in error && error.errcode === 13;
  return code === 'ENOSPC' || code === 'EDQUOT' || sqliteFull
    ? {
        kind: 'storage',
        message:
          'This computer is out of space for recordings. Free some space and try again.',
      }
    : starting
      ? {
          kind: 'storage',
          message:
            'TraceMate could not open recording storage on this computer.',
        }
      : storageError;
}

interface HeldChunk {
  chunk: PcmChunk;
  elapsedMs: number;
  /** Monotonic time by which every sample of the chunk had been accepted. */
  completedAt: number;
  /** An encrypted copy is on disk, so a crash does not lose it. */
  onDisk?: boolean;
}

interface ActiveSession {
  id: string;
  identity: RecordingIdentity;
  writer: RecordingSessionWriter;
  policy: RecordingPolicyController;
  unsubscribePolicy: () => void;
  chunker: Chunker | null;
  chunkDurationMs: number;
  openedAt: number;
  openedWallTime: number;
  captureGeneration: number;
  captureEnabledAt: number;
  pauseReason: RecordingPauseReason | null;
  /** Recording without the server (ADR 024, offline recording). */
  reconnecting: boolean;
  /** As `reconnecting`, but still set while the session closes. */
  offline: boolean;
  /** The start of the group recording window the session began under. */
  windowStartedAt: string | null;
  /** The server's clock had passed the consent and the Host's press by then. */
  floor: CaptureFloor | null;
  resumeRequest: symbol | null;
  firstBatchAt: number | null;
  lastBatchAt: number | null;
  /** The monotonic reading at the session's first sample. */
  firstSampleAt: number | null;
  /** How far `firstSampleAt` can be from the truth. */
  firstSampleBoundMs: number;
  /** The same for a sample of any stretch: the widest bound so far. */
  sampleBoundMs: number;
  capturedSamples: number;
  nextSequence: number;
  nextOffsetMs: number;
  stoppedElapsedMs: number | null;
  startedAt: string | null;
  clockUncertaintyMs: number | null;
  /** Whether `startedAt` comes from the server clock or the laptop's. */
  clockSource: 'measured' | 'assumed' | null;
  /** The upload queue may have sent audio dated with an assumed start. */
  startReleased: boolean;
  /** Server samples taken before the first audio sample, not yet journaled. */
  clockBuffer: SyncedClockSample[];
  clockSamplesJournaled: number;
  lastClockOffsetMs: number;
  unsubscribeClock: () => void;
  chunksSaved: number;
  /** Completed chunks waiting for an authorization check (FIX-03). */
  held: HeldChunk[];
  lastWritten: { sequence: number; durationMs: number } | null;
  writes: Promise<void>;
  error: RecorderError | null;
}

const sealedMessage =
  'Your recording for this meeting is already closed, so new audio could not be uploaded. Nothing was recorded.';

function fail(kind: DesktopError['kind'], message: string) {
  return { ok: false, error: { kind, message } } as const;
}

/**
 * Owns the recording session, capture generations and privacy boundaries.
 * The renderer can deliver PCM only for the generation currently enabled.
 */
export function createRecorderService({
  store,
  authorization,
  monotonicNow = () => performance.now(),
  chunkDuration,
  now = () => Date.now(),
  newSessionId = () => randomUUID(),
  encode = encodeRecordingChunk,
  createPolicy = () => createRecordingPolicyController({ detectors: [] }),
  onPolicyChanged,
  deliveryLatencyMs = 100,
  clock,
  assumedClockUncertaintyMs = 1_000,
  measuredStartWaitMs = 60_000,
  confirmBeforeWrite = false,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  restoreHeld,
  onCaptureEnded,
}: RecorderServiceOptions): RecorderService {
  const listeners = new Set<(snapshot: RecorderSnapshot) => void>();
  const chunkListeners = new Set<(chunk: SavedRecordingChunk) => void>();
  let status: RecorderSnapshot['status'] = 'idle';
  let session: ActiveSession | null = null;
  let last: RecorderSnapshot = idleRecorderSnapshot;
  let lastAccountId: string | null = null;
  let starting: Promise<DesktopResult<RecordingStarted>> | null = null;
  let stopping: Promise<RecorderSnapshot> | null = null;
  let pendingStop: RecorderStopReason | null = null;
  let stoppingReason: RecorderStopReason | null = null;
  let policySnapshot = createPolicy().snapshot();

  const elapsed = (active: ActiveSession, time = monotonicNow()) =>
    Math.max(0, Math.floor(time - active.openedAt));
  const wallTime = (active: ActiveSession, monotonicTime: number) =>
    new Date(
      Math.round(active.openedWallTime + monotonicTime - active.openedAt),
    ).toISOString();

  function summary(active: ActiveSession): RecordingSessionSummary {
    return {
      sessionId: active.id,
      participantId: active.identity.participantId,
      startedAt: active.startedAt,
      clockUncertaintyMs: active.clockUncertaintyMs,
      chunkDurationMs: active.chunkDurationMs,
    };
  }

  function activeError(active: ActiveSession): RecorderError | null {
    return (
      active.error ??
      (stoppingReason ? (stopErrors[stoppingReason] ?? null) : null)
    );
  }

  function snapshot(accountId?: string | null): RecorderSnapshot {
    if (status === 'starting') return { ...idleRecorderSnapshot, status };
    if (
      accountId !== undefined &&
      (!accountId ||
        accountId !== (session?.identity.accountId ?? lastAccountId))
    )
      return idleRecorderSnapshot;
    if (!session) return { ...last, status };
    return {
      status,
      session: summary(session),
      chunksSaved: session.chunksSaved,
      recordedMs: Math.floor(session.capturedSamples / samplesPerMillisecond),
      elapsedMs: session.stoppedElapsedMs ?? elapsed(session),
      captureGeneration:
        status === 'recording' ? session.captureGeneration : null,
      pauseReason: session.pauseReason,
      reconnecting: session.reconnecting,
      stopReason: stoppingReason,
      error: activeError(session),
    };
  }

  function emit(): void {
    const current = snapshot();
    for (const listener of listeners) listener(current);
  }

  function enqueue(active: ActiveSession, chunk: PcmChunk): void {
    const elapsedMs = active.stoppedElapsedMs ?? elapsed(active);
    active.nextSequence = chunk.sequence + 1;
    active.nextOffsetMs = chunk.startOffsetMs + chunk.durationMs;
    if (confirmBeforeWrite) {
      const held = { chunk, elapsedMs, completedAt: monotonicNow() };
      active.held.push(held);
      if (active.offline) hold(active, held);
      return;
    }
    write(active, chunk, elapsedMs);
  }

  /**
   * Keeps an encrypted copy of a waiting chunk on disk while the server cannot
   * be reached, so a crash does not lose it. A failure leaves it in memory.
   */
  function hold(active: ActiveSession, held: HeldChunk): void {
    active.writes = active.writes.then(() => {
      const { startedAt, clockUncertaintyMs, clockSource } = active;
      if (active.error || startedAt === null || clockUncertaintyMs === null)
        return;
      const { samples, ...chunk } = held.chunk;
      try {
        held.onDisk =
          active.writer.holdChunk?.(
            {
              ...chunk,
              elapsedMs: held.elapsedMs,
              startedAt,
              clockUncertaintyMs,
              clockSource: clockSource ?? 'assumed',
              windowStartedAt: active.windowStartedAt,
            },
            samples,
          ) ?? false;
      } catch {
        held.onDisk = false;
      }
    });
  }

  /** Writes the waiting chunks completed by `through`, in sequence order. */
  function release(active: ActiveSession, through: number): void {
    while (active.held.length && active.held[0]!.completedAt <= through) {
      const { chunk, elapsedMs } = active.held.shift()!;
      write(active, chunk, elapsedMs);
    }
  }

  /**
   * The last media offset (ms) that is verifiably before the server's meeting
   * end, on the timeline the API checks: the session start plus the offset.
   * With a server clock sample the end is also mapped onto the monotonic
   * timeline and the current bound is subtracted. Without one, the start's
   * own bound is subtracted (ADR 010). Null when the session has no audio.
   */
  function endCut(active: ActiveSession, endedAtMs: number) {
    const { startedAt, clockUncertaintyMs, firstSampleAt } = active;
    if (
      startedAt === null ||
      clockUncertaintyMs === null ||
      firstSampleAt === null ||
      !Number.isFinite(endedAtMs)
    )
      return null;
    // The API refuses a chunk whose nominal end passes the meeting end.
    const nominal = endedAtMs - Date.parse(startedAt);
    if (!Number.isFinite(nominal)) return null;
    const time = monotonicNow();
    const estimate = clock?.estimate(time);
    const cutMs = estimate
      ? Math.min(
          nominal,
          time -
            (estimate.serverTimeMs - endedAtMs) -
            firstSampleAt -
            (estimate.uncertaintyMs + active.sampleBoundMs),
        )
      : nominal - clockUncertaintyMs;
    const offsetMs = Math.floor(cutMs);
    return {
      offsetMs,
      basis: estimate ? ('measured' as const) : ('nominal' as const),
      marginMs: Math.max(0, Math.ceil(nominal - offsetMs)),
    };
  }

  /**
   * Cuts the waiting chunks at `cutMs`. A chunk that starts at or after it is
   * dropped; one that crosses it keeps only its earlier samples, on the
   * millisecond grid the API's duration rule needs. Chunks are in sequence
   * order, so only trailing sequences are dropped and none is skipped.
   */
  function cutHeld(active: ActiveSession, cutMs: number) {
    let trimmed = 0;
    let dropped = 0;
    let removedSamples = 0;
    const kept: HeldChunk[] = [];
    for (const held of active.held) {
      const { chunk } = held;
      if (chunk.startOffsetMs + chunk.durationMs <= cutMs) {
        kept.push(held);
        continue;
      }
      const keepMs = Math.max(0, cutMs - chunk.startOffsetMs);
      const keepSamples = Math.min(
        chunk.samples.length,
        keepMs * samplesPerMillisecond,
      );
      removedSamples += chunk.samples.length - keepSamples;
      if (keepSamples === 0) {
        dropped += 1;
        continue;
      }
      trimmed += 1;
      kept.push({
        ...held,
        chunk: {
          ...chunk,
          durationMs: keepMs,
          samples: chunk.samples.slice(0, keepSamples),
        },
      });
    }
    active.held = kept;
    active.capturedSamples = Math.max(
      0,
      active.capturedSamples - removedSamples,
    );
    return {
      trimmed,
      dropped,
      removedMs: Math.ceil(removedSamples / samplesPerMillisecond),
    };
  }

  function write(
    active: ActiveSession,
    chunk: PcmChunk,
    elapsedMs: number,
  ): void {
    active.writes = active.writes
      .then(async () => {
        if (active.error) return;
        const bytes = encode(chunk.samples);
        if (bytes.byteLength > maxChunkBytes) {
          throw new Error('An encoded chunk exceeds the upload limit.');
        }
        const { startedAt, clockUncertaintyMs } = active;
        if (startedAt === null || clockUncertaintyMs === null) {
          throw new Error('Recording start time is missing.');
        }
        const saved = await active.writer.writeChunk(
          {
            sequence: chunk.sequence,
            startOffsetMs: chunk.startOffsetMs,
            durationMs: chunk.durationMs,
            sampleCount: chunk.samples.length,
            startedAt,
            clockUncertaintyMs,
            clockSource: active.clockSource ?? 'assumed',
            elapsedMs,
          },
          bytes,
        );
        active.chunksSaved += 1;
        active.lastWritten = {
          sequence: chunk.sequence,
          durationMs: chunk.durationMs,
        };
        const event: SavedRecordingChunk = {
          sessionId: active.id,
          sequence: chunk.sequence,
          startOffsetMs: chunk.startOffsetMs,
          durationMs: chunk.durationMs,
          sampleCount: chunk.samples.length,
          byteLength: saved.byteLength,
          sha256: saved.sha256,
          path: saved.path,
        };
        for (const listener of chunkListeners) listener(event);
        emit();
      })
      .catch((error: unknown) => {
        // Later chunks are skipped; the chunks already saved stay valid.
        active.error = describeStorageFailure(error);
        void stop('storage-failed', active.id);
      });
  }

  function sealSegment(active: ActiveSession): void {
    const final = active.chunker?.flush();
    active.chunker = null;
    if (final) enqueue(active, final);
  }

  /** The first sample's place on the server's clock, as the session reports it. */
  function startOn(
    active: ActiveSession,
    firstSampleAt: number,
    estimate: ClockEstimate,
  ) {
    const heard: HeardAt = {
      at: firstSampleAt,
      boundMs: active.firstSampleBoundMs,
    };
    const { startedAtMs, uncertaintyMs } = sessionStartOn(
      heard,
      estimate,
      active.floor,
    );
    return {
      startedAt: new Date(startedAtMs).toISOString(),
      clockUncertaintyMs: uncertaintyMs,
    };
  }

  /** The session's start from the server clock, if a sample allows one. */
  function measuredStart(active: ActiveSession, firstSampleAt: number) {
    const estimate = clock?.estimate(firstSampleAt);
    return estimate ? startOn(active, firstSampleAt, estimate) : null;
  }

  /**
   * The participant's recordings in a meeting are one API session, and the
   * server subtracts that session's uncertainty from every chunk before it
   * looks for the consent the chunk was captured under (ADR 037). After a new
   * consent, audio captured sooner than that uncertainty after it would be
   * refused, so the microphone opens only once that time has passed. Starting
   * usually takes longer anyway.
   */
  async function consentClearance(identity: RecordingIdentity) {
    const floor = authorization.captureFloor?.();
    const consentId = authorization.consentId?.(identity.participantId);
    if (!floor || !consentId) return;
    const first = store.firstSession?.(identity);
    if (!first?.consentId || first.consentId === consentId.toLowerCase())
      return;
    // One more millisecond each for rounding and clock drift.
    const remaining = floor.at + first.clockUncertaintyMs + 2 - monotonicNow();
    if (remaining > 0) await wait(Math.ceil(remaining));
  }

  /**
   * Journals server samples by their media offset from the first audio
   * sample. Offsets only increase; a sample that rounds onto the previous
   * offset is skipped. A journal failure loses the sample, not the recording.
   */
  function journalClockSamples(
    active: ActiveSession,
    samples: readonly SyncedClockSample[],
  ) {
    const firstSampleAt = active.firstSampleAt;
    if (firstSampleAt === null) return;
    const rows = [];
    for (const sample of samples) {
      const offsetMs = Math.round(sample.at - firstSampleAt);
      if (
        offsetMs <= active.lastClockOffsetMs ||
        active.clockSamplesJournaled + rows.length >= maxJournaledClockSamples
      )
        continue;
      active.lastClockOffsetMs = offsetMs;
      rows.push({
        offsetMs,
        serverTime: new Date(Math.round(sample.serverTimeMs)).toISOString(),
        uncertaintyMs: sample.uncertaintyMs,
        rttMs: Math.round(sample.rttMs),
      });
    }
    if (!rows.length) return;
    try {
      active.writer.recordClockSamples(rows);
      active.clockSamplesJournaled += rows.length;
    } catch {
      // The manifest then has fewer samples. Capture goes on.
    }
  }

  /**
   * A start taken from the laptop's clock is replaced by a measured one while
   * nothing has been sent with it. The change runs in the write queue, so a
   * chunk is never written with one start and journaled with another.
   */
  function upgradeStart(active: ActiveSession) {
    if (active.clockSource !== 'assumed' || active.firstSampleAt === null)
      return;
    const firstSampleAt = active.firstSampleAt;
    active.writes = active.writes.then(() => {
      if (
        active.clockSource !== 'assumed' ||
        active.startReleased ||
        active.error
      )
        return;
      const measured = measuredStart(active, firstSampleAt);
      if (!measured) return;
      try {
        if (!active.writer.upgradeStart(measured)) return;
      } catch {
        return;
      }
      active.startedAt = measured.startedAt;
      active.clockUncertaintyMs = measured.clockUncertaintyMs;
      active.clockSource = 'measured';
      emit();
    });
  }

  function onClockSample(active: ActiveSession, sample: SyncedClockSample) {
    if (session !== active || status === 'stopping') return;
    if (active.firstSampleAt === null) {
      active.clockBuffer.push(sample);
      if (active.clockBuffer.length > 64) active.clockBuffer.shift();
      return;
    }
    journalClockSamples(active, [sample]);
    upgradeStart(active);
  }

  function boundary(
    active: ActiveSession,
    event: 'pause' | 'resume',
    reason: RecordingPauseReason,
    time: number,
  ): boolean {
    try {
      active.writer.recordBoundary({
        event,
        reason,
        elapsedMs: elapsed(active, time),
        capturedSamples: active.capturedSamples,
        occurredAt: wallTime(active, time),
      });
      return true;
    } catch (error) {
      active.error = describeStorageFailure(error);
      void stop('storage-failed', active.id);
      return false;
    }
  }

  function resumeCapture(
    active: ActiveSession,
    reason: RecordingPauseReason,
  ): void {
    if (authorization.currentIdentity() !== active.identity) {
      void stop('authorization-lost', active.id);
      return;
    }
    const time = monotonicNow();
    if (!boundary(active, 'resume', reason, time)) return;
    active.captureEnabledAt = time;
    active.captureGeneration += 1;
    active.firstBatchAt = null;
    active.lastBatchAt = null;
    active.pauseReason = null;
    status = 'recording';
    emit();
  }

  function applyPolicy(
    active: ActiveSession,
    policy: RecordingPolicySnapshot,
  ): void {
    if (session !== active || (status !== 'recording' && status !== 'paused'))
      return;
    const { decision } = policy;
    if (decision.state === 'idle') {
      void stop(
        policy.manual === 'stopped' ? 'user' : 'authorization-lost',
        active.id,
      );
      return;
    }
    if (decision.state === 'paused' && decision.pauseReason) {
      const entering = status === 'recording';
      status = 'paused';
      active.resumeRequest = null;
      active.pauseReason = decision.pauseReason;
      if (entering) {
        sealSegment(active);
        if (!boundary(active, 'pause', decision.pauseReason, monotonicNow()))
          return;
      }
      emit();
      return;
    }
    if (status !== 'paused' || active.resumeRequest) return;

    const reason = active.pauseReason;
    if (!reason) return;
    const request = Symbol();
    active.resumeRequest = request;
    void authorization
      .refresh(active.identity.participantId, 'resume')
      .then((result) => {
        if (
          session !== active ||
          status !== 'paused' ||
          active.resumeRequest !== request
        )
          return;
        active.resumeRequest = null;
        if (!result.ok || result.value !== active.identity) {
          void stop('authorization-lost', active.id);
          return;
        }
        resumeCapture(active, reason);
      })
      .catch(() => {
        if (session === active && active.resumeRequest === request)
          void stop('authorization-lost', active.id);
      });
  }

  async function finish(
    active: ActiveSession,
    reason: RecorderStopReason,
    meetingEnd?: MeetingEndSource,
  ): Promise<RecorderSnapshot> {
    const stopRequestedAt = monotonicNow();
    status = 'stopping';
    stoppingReason = reason;
    active.stoppedElapsedMs = elapsed(active);
    active.pauseReason = null;
    active.reconnecting = false;
    active.resumeRequest = null;
    active.unsubscribePolicy();
    active.unsubscribeClock();
    const policyStopped = active.policy.stop();
    policySnapshot = active.policy.snapshot();
    onPolicyChanged?.(policySnapshot);
    emit();
    sealSegment(active);
    const waitingChunks = active.held.length;
    // Capture has stopped. Audio still waiting for confirmation is kept only
    // up to the meeting end, when the server has one (FIX-03).
    let resolution: CaptureEndReport['meetingEnd'] = 'not_checked';
    let cut: ReturnType<typeof endCut> = null;
    let cutResult = { trimmed: 0, dropped: 0, removedMs: 0 };
    const resolveStarted = monotonicNow();
    if (meetingEnd && active.firstSampleAt !== null) {
      const resolved = await meetingEnd().catch((): MeetingEndResolution => ({
        kind: 'unknown',
      }));
      resolution = resolved.kind;
      if (resolved.kind === 'ended') {
        cut = endCut(active, Date.parse(resolved.endedAt));
        if (cut) cutResult = cutHeld(active, cut.offsetMs);
        else resolution = 'unknown';
      }
    }
    const resolveMs = Math.round(monotonicNow() - resolveStarted);
    // Offline, nobody can say yet where recording stopped. What is safely on
    // disk waits there until the server can (`createHeldRecovery`).
    await active.writes;
    const keepHeld =
      active.offline &&
      (resolution === 'unknown' || resolution === 'not_checked') &&
      active.held.length > 0 &&
      active.held.every((held) => held.onDisk);
    // Anything else is written as captured. When the end is unknown the API
    // still refuses audio after it, and coverage stays incomplete.
    if (!keepHeld) release(active, Number.POSITIVE_INFINITY);
    await Promise.all([active.writes, policyStopped]);
    let finalReason = active.error ? ('storage-failed' as const) : reason;
    // The end is on the same clock as the start, so the manifest can measure
    // a trailing pause from it even when the laptop's clock is wrong. After a
    // cut at the meeting end, the session ends there too.
    const endTime = active.openedAt + active.stoppedElapsedMs;
    const endedAt =
      active.startedAt !== null && active.firstSampleAt !== null
        ? new Date(
            Date.parse(active.startedAt) +
              Math.min(
                Math.round(endTime - active.firstSampleAt),
                cut ? Math.max(0, cut.offsetMs) : Number.POSITIVE_INFINITY,
              ),
          ).toISOString()
        : wallTime(active, endTime);
    try {
      active.writer.finish(
        endedAt,
        finalReason,
        active.stoppedElapsedMs,
        keepHeld || active.error !== null,
      );
    } catch (error) {
      active.error ??= describeStorageFailure(error);
      finalReason = 'storage-failed';
    }
    last = {
      status: 'idle',
      session: summary(active),
      chunksSaved: active.chunksSaved,
      recordedMs: Math.floor(active.capturedSamples / samplesPerMillisecond),
      elapsedMs: active.stoppedElapsedMs,
      captureGeneration: null,
      pauseReason: null,
      reconnecting: false,
      stopReason: finalReason,
      error: active.error ?? stopErrors[reason] ?? null,
    };
    lastAccountId = active.identity.accountId;
    session = null;
    stoppingReason = null;
    status = 'idle';
    try {
      onCaptureEnded?.({
        stopReason: finalReason,
        meetingEnd: resolution,
        cutBasis: cut?.basis ?? null,
        cutMarginMs: cut?.marginMs ?? null,
        waitingChunks,
        trimmedChunks: cutResult.trimmed,
        droppedChunks: cutResult.dropped,
        removedMs: cutResult.removedMs,
        finalSequence: active.lastWritten?.sequence ?? null,
        finalDurationMs: active.lastWritten?.durationMs ?? null,
        resolveMs,
        stopLatencyMs: Math.round(monotonicNow() - stopRequestedAt),
      });
    } catch {
      // A failed log write must not affect the stop.
    }
    emit();
    return snapshot();
  }

  async function open(
    input: StartRecordingInput,
    durationMs: number,
  ): Promise<DesktopResult<RecordingStarted>> {
    const verified = await authorization.refresh(input.participantId, 'start');
    if (!verified.ok) return verified;
    try {
      await store.initialize();
    } catch (error) {
      return fail('storage', describeStorageFailure(error, true).message);
    }
    await restoreHeld?.(verified.value.participantId);
    await consentClearance(verified.value);
    if (pendingStop)
      return fail('conflict', 'Recording stopped before it began.');
    const identity = verified.value;
    if (authorization.currentIdentity(input.participantId) !== identity) {
      return fail(
        'forbidden',
        'TraceMate could not verify recording authorization.',
      );
    }
    const policy = createPolicy(input);
    // A first reading can already block capture. Do not issue a generation
    // before the detectors finish their initial checks.
    let writer: RecordingSessionWriter;
    let openedAt: number;
    let openedWallTime: number;
    const id = newSessionId();
    try {
      await policy.start();
      if (pendingStop) {
        await policy.stop();
        return fail('conflict', 'Recording stopped before it began.');
      }
      if (authorization.currentIdentity(input.participantId) !== identity) {
        await policy.stop();
        return fail(
          'forbidden',
          'TraceMate could not verify recording authorization.',
        );
      }
      openedAt = monotonicNow();
      openedWallTime = now();
      writer = store.openSession({
        ...identity,
        id,
        openedAt: new Date(openedWallTime).toISOString(),
        chunkDurationMs: durationMs,
        // Default is the only Smart Mute mode (ADR 042).
        muteMode: 'default',
        consentId: authorization.consentId?.(input.participantId) ?? null,
      });
    } catch (error) {
      await policy.stop();
      if (error instanceof SealedRecordingError)
        return fail('conflict', sealedMessage);
      return fail('storage', describeStorageFailure(error, true).message);
    }
    policy.setConsent('granted');
    const active: ActiveSession = {
      id,
      identity,
      writer,
      policy,
      unsubscribePolicy: policy.subscribe((next) => {
        policySnapshot = next;
        applyPolicy(active, next);
        onPolicyChanged?.(policySnapshot);
      }),
      chunker: null,
      chunkDurationMs: durationMs,
      openedAt,
      openedWallTime,
      captureGeneration: 1,
      captureEnabledAt: openedAt,
      pauseReason: null,
      reconnecting: false,
      offline: false,
      windowStartedAt: authorization.recordingWindow?.()?.startedAt ?? null,
      floor: authorization.captureFloor?.() ?? null,
      resumeRequest: null,
      firstBatchAt: null,
      lastBatchAt: null,
      firstSampleAt: null,
      firstSampleBoundMs: 0,
      sampleBoundMs: 0,
      capturedSamples: 0,
      nextSequence: 0,
      nextOffsetMs: 0,
      stoppedElapsedMs: null,
      startedAt: null,
      clockUncertaintyMs: null,
      clockSource: null,
      startReleased: false,
      clockBuffer: [],
      clockSamplesJournaled: 0,
      lastClockOffsetMs: Number.NEGATIVE_INFINITY,
      unsubscribeClock: () => undefined,
      chunksSaved: 0,
      held: [],
      lastWritten: null,
      writes: Promise.resolve(),
      error: null,
    };
    if (clock) {
      // Samples from just before the session describe its first seconds too.
      const recent = clock.samples();
      const segment = recent.at(-1)?.segment;
      active.clockBuffer = recent
        .filter(
          (sample) =>
            sample.segment === segment &&
            sample.at >= openedAt - clockPreRollMs,
        )
        .slice(-16);
      active.unsubscribeClock = clock.onSample((sample) =>
        onClockSample(active, sample),
      );
    }
    session = active;
    status = 'recording';
    policySnapshot = policy.snapshot();
    applyPolicy(active, policySnapshot);
    onPolicyChanged?.(policySnapshot);
    if (snapshot().status === 'stopping')
      return fail('storage', storageError.message);
    return {
      ok: true,
      value: {
        sessionId: id,
        sampleRate: recordingSampleRate,
        chunkDurationMs: durationMs,
        snapshot: snapshot(),
      },
    };
  }

  async function stop(
    reason: RecorderStopReason,
    sessionId?: string,
    captureGeneration?: number,
    meetingEnd?: MeetingEndSource,
  ): Promise<RecorderSnapshot> {
    if (status === 'starting') {
      if (sessionId !== undefined) return snapshot();
      pendingStop ??= reason;
      await starting;
    }
    const active = session;
    if (!active || (sessionId !== undefined && sessionId !== active.id)) {
      return snapshot();
    }
    if (
      captureGeneration !== undefined &&
      (status !== 'recording' || captureGeneration !== active.captureGeneration)
    )
      return snapshot();
    if (stopping || status === 'stopping') return stopping ?? snapshot();
    stopping = finish(active, reason, meetingEnd).finally(() => {
      stopping = null;
    });
    return stopping;
  }

  return {
    snapshot,
    policySnapshot: () => policySnapshot,
    goOffline(identity) {
      const active = session;
      if (
        active?.identity !== identity ||
        (status !== 'recording' && status !== 'paused')
      )
        return false;
      active.reconnecting = true;
      active.offline = true;
      for (const held of active.held) hold(active, held);
      emit();
      return true;
    },
    goOnline(identity) {
      const active = session;
      if (active?.identity !== identity || !active.reconnecting) return;
      active.reconnecting = false;
      active.offline = false;
      emit();
    },
    confirmCapture(identity, checkBeganAt) {
      const active = session;
      if (
        !active ||
        active.identity !== identity ||
        status === 'stopping' ||
        status === 'starting'
      )
        return;
      release(active, checkBeganAt);
    },
    clockPending(localSessionId) {
      const active = session;
      if (
        !active ||
        active.id !== localSessionId ||
        active.clockSource !== 'assumed' ||
        active.firstSampleAt === null
      )
        return null;
      const remaining =
        status === 'stopping' || active.startReleased
          ? 0
          : active.firstSampleAt + measuredStartWaitMs - monotonicNow();
      if (remaining > 0) return Math.min(Math.ceil(remaining), 1_000);
      // The queue goes on with this start, so it stays (REC-04).
      active.startReleased = true;
      return null;
    },
    forgetLastSession() {
      last = idleRecorderSnapshot;
      lastAccountId = null;
      if (!session) emit();
    },
    checkCaptureGap() {
      const active = session;
      if (!active || (status !== 'recording' && status !== 'paused')) return;
      if (authorization.currentIdentity() !== active.identity) {
        void stop('authorization-lost', active.id);
        return;
      }
      if (status === 'paused') {
        emit();
        return;
      }
      const time = monotonicNow();
      const threshold =
        active.lastBatchAt === null ? initialCaptureTimeoutMs : captureGapMs;
      if (time - (active.lastBatchAt ?? active.captureEnabledAt) >= threshold)
        void stop('audio-gap', active.id);
      else emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onChunkSaved(listener) {
      chunkListeners.add(listener);
      return () => chunkListeners.delete(listener);
    },
    async start(input) {
      if (status !== 'idle') {
        return fail('conflict', 'A recording is already in progress.');
      }
      if (!chunkDuration.ok) {
        return fail('configuration', chunkDuration.message);
      }
      status = 'starting';
      pendingStop = null;
      emit();
      const opening = open(input, chunkDuration.value).catch(() =>
        fail('storage', storageError.message),
      );
      starting = opening;
      const result = await opening;
      starting = null;
      if (!result.ok) {
        if (session) return result;
        if (pendingStop) {
          last = { ...idleRecorderSnapshot, stopReason: pendingStop };
          pendingStop = null;
        }
        status = 'idle';
        emit();
        return result;
      }
      emit();
      return result;
    },
    append(sessionId, captureGeneration, samples, processedAt) {
      const active = session;
      if (
        status !== 'recording' ||
        !active ||
        active.id !== sessionId ||
        active.captureGeneration !== captureGeneration
      ) {
        return false;
      }
      if (samples.length === 0 || samples.length > maxAudioBatchSamples) {
        return false;
      }
      if (authorization.currentIdentity() !== active.identity) {
        void stop('authorization-lost', active.id);
        return false;
      }
      const time = monotonicNow();
      const acceptedMs =
        (active.chunker?.totalSamples ?? 0) / samplesPerMillisecond;
      if (
        active.lastBatchAt !== null &&
        active.firstBatchAt !== null &&
        (time - active.lastBatchAt >= captureGapMs ||
          time - active.firstBatchAt - acceptedMs >= captureGapMs)
      ) {
        void stop('audio-gap', active.id);
        return false;
      }
      active.lastBatchAt = time;
      if (!active.chunker) {
        active.firstBatchAt = time;
        const heard = firstSampleHeard({
          arrivedAt: time,
          batchMs: samples.length / samplesPerMillisecond,
          // Both processes read this computer's wall clock, so its error
          // cancels out and only the time since then is used.
          processedAt:
            processedAt === undefined ? null : time - (now() - processedAt),
          enabledAt: active.captureEnabledAt,
          deliveryLatencyMs,
        });
        active.sampleBoundMs = Math.max(active.sampleBoundMs, heard.boundMs);
        let offsetMs = 0;
        if (active.firstSampleAt === null) {
          active.firstSampleAt = heard.at;
          active.firstSampleBoundMs = heard.boundMs;
          const measured = measuredStart(active, heard.at);
          // Without a server sample yet: the laptop's clock, with a wider
          // bound, until a measured start replaces it (ADR 010).
          const start =
            measured ??
            startOn(active, heard.at, {
              serverTimeMs: active.openedWallTime + heard.at - active.openedAt,
              uncertaintyMs: assumedClockUncertaintyMs,
            });
          active.startedAt = start.startedAt;
          active.clockUncertaintyMs = start.clockUncertaintyMs;
          active.clockSource = measured ? 'measured' : 'assumed';
          journalClockSamples(active, active.clockBuffer);
          active.clockBuffer = [];
        } else {
          offsetMs = Math.max(
            active.nextOffsetMs,
            Math.round(heard.at - active.firstSampleAt),
          );
        }
        active.chunker = createChunker(
          active.chunkDurationMs * samplesPerMillisecond,
          active.nextSequence,
          offsetMs,
        );
      }
      for (const chunk of active.chunker.append(samples)) {
        enqueue(active, chunk);
      }
      active.capturedSamples += samples.length;
      emit();
      return true;
    },
    stop,
  };
}
