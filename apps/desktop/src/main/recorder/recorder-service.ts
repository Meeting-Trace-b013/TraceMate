import { createHash, randomUUID } from 'node:crypto';
import { encodeFlac } from '@tracemate/shared';
import type { DesktopError, DesktopResult } from '../../bridge';
import type {
  ManualIntent,
  OverrideAction,
  RecordingPolicySnapshot,
} from '../../recording-policy';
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
  type IntentResult,
  type OverrideEvent,
  type RecordingPolicyController,
} from '../mute/policy-controller';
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
   * Upper bound on the delay between capturing a sample and its batch
   * reaching main (device buffer, worklet batch hand-off and IPC).
   */
  deliveryLatencyMs?: number;
}

export interface RecorderService {
  snapshot(accountId?: string | null): RecorderSnapshot;
  policySnapshot(): RecordingPolicySnapshot;
  applyIntent(sessionId: string, intent: ManualIntent): IntentResult | null;
  /** Strict unknown override (Task 2.14). Null when the session is not open. */
  applyOverride(sessionId: string, action: OverrideAction): IntentResult | null;
  suspendAuthorization(identity: RecordingIdentity): boolean;
  prepareAuthorizationRetry(identity: RecordingIdentity): () => void;
  forgetLastSession(): void;
  checkCaptureGap(): void;
  subscribe(listener: (snapshot: RecorderSnapshot) => void): () => void;
  onChunkSaved(listener: (chunk: SavedRecordingChunk) => void): () => void;
  /** Opens a session for a participant whose consent main has seen granted. */
  start(input: StartRecordingInput): Promise<DesktopResult<RecordingStarted>>;
  /**
   * Accepts a batch of 16 kHz mono samples for the open session. Returns false
   * and drops the batch for any other session or state.
   */
  append(
    sessionId: string,
    captureGeneration: number,
    samples: Int16Array,
  ): boolean;
  /**
   * Seals the partial chunk, waits for every write and closes the session.
   * With a session ID, only that session is stopped.
   */
  stop(
    reason: RecorderStopReason,
    sessionId?: string,
    captureGeneration?: number,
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

interface ActiveSession {
  id: string;
  identity: RecordingIdentity;
  writer: RecordingSessionWriter;
  policy: RecordingPolicyController;
  unsubscribePolicy: () => void;
  /** Kept until the policy has stopped, so the session-end edge is journaled. */
  unsubscribeOverrides: () => void;
  chunker: Chunker | null;
  chunkDurationMs: number;
  openedAt: number;
  openedWallTime: number;
  captureGeneration: number;
  captureEnabledAt: number;
  pauseReason: RecordingPauseReason | null;
  reconnecting: boolean;
  resumeRequest: symbol | null;
  firstBatchAt: number | null;
  lastBatchAt: number | null;
  firstSampleAt: number | null;
  capturedSamples: number;
  nextSequence: number;
  nextOffsetMs: number;
  stoppedElapsedMs: number | null;
  startedAt: string | null;
  clockUncertaintyMs: number | null;
  chunksSaved: number;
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
  createPolicy = () =>
    createRecordingPolicyController({ detectors: [], mode: 'default' }),
  onPolicyChanged,
  deliveryLatencyMs = 100,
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
      pauseReason:
        session.reconnecting && session.policy.snapshot().manual === 'paused'
          ? 'manual'
          : session.pauseReason,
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
            elapsedMs,
          },
          bytes,
        );
        active.chunksSaved += 1;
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

  /**
   * Journals one override edge. The record keeps detector IDs and observation
   * bases only: no control text, reasons or audio (FR-025, NFR-003). A failed
   * write stops the session like a failed pause or resume record.
   */
  function journalOverride(active: ActiveSession, event: OverrideEvent): void {
    try {
      active.writer.recordOverride({
        event: event.type,
        mode: event.mode,
        checks: event.checks,
        coversMissingMeetingApp: event.coversMissingMeetingApp,
        endReason: event.reason,
        elapsedMs: elapsed(active),
        occurredAt: new Date(now()).toISOString(),
      });
    } catch (error) {
      active.error ??= describeStorageFailure(error);
      void stop('storage-failed', active.id);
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
    if (active.reconnecting) {
      if (decision.state === 'paused') active.resumeRequest = null;
      emit();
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
  ): Promise<RecorderSnapshot> {
    status = 'stopping';
    stoppingReason = reason;
    active.stoppedElapsedMs = elapsed(active);
    active.pauseReason = null;
    active.reconnecting = false;
    active.resumeRequest = null;
    active.unsubscribePolicy();
    const policyStopped = active.policy.stop();
    // Stopping the policy ends any override synchronously and journals it.
    active.unsubscribeOverrides();
    policySnapshot = active.policy.snapshot();
    onPolicyChanged?.(policySnapshot);
    emit();
    sealSegment(active);
    await Promise.all([active.writes, policyStopped]);
    let finalReason = active.error ? ('storage-failed' as const) : reason;
    try {
      active.writer.finish(
        wallTime(active, active.openedAt + active.stoppedElapsedMs),
        finalReason,
        active.stoppedElapsedMs,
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
        muteMode: policy.snapshot().mode,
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
      unsubscribeOverrides: policy.subscribeOverrides((event) =>
        journalOverride(active, event),
      ),
      chunker: null,
      chunkDurationMs: durationMs,
      openedAt,
      openedWallTime,
      captureGeneration: 1,
      captureEnabledAt: openedAt,
      pauseReason: null,
      reconnecting: false,
      resumeRequest: null,
      firstBatchAt: null,
      lastBatchAt: null,
      firstSampleAt: null,
      capturedSamples: 0,
      nextSequence: 0,
      nextOffsetMs: 0,
      stoppedElapsedMs: null,
      startedAt: null,
      clockUncertaintyMs: null,
      chunksSaved: 0,
      writes: Promise.resolve(),
      error: null,
    };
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
    stopping = finish(active, reason).finally(() => {
      stopping = null;
    });
    return stopping;
  }

  return {
    snapshot,
    policySnapshot: () => policySnapshot,
    applyIntent(sessionId, intent) {
      if (
        session?.id !== sessionId ||
        (status !== 'recording' && status !== 'paused')
      )
        return null;
      if (session.reconnecting && intent === 'resume')
        return { accepted: false, snapshot: session.policy.snapshot() };
      return session.policy.applyIntent(intent);
    },
    applyOverride(sessionId, action) {
      if (
        session?.id !== sessionId ||
        (status !== 'recording' && status !== 'paused')
      )
        return null;
      return action === 'start'
        ? session.policy.startOverride()
        : session.policy.endOverride();
    },
    suspendAuthorization(identity) {
      const active = session;
      if (
        active?.identity !== identity ||
        (status !== 'recording' && status !== 'paused')
      )
        return false;
      const entering = status === 'recording';
      status = 'paused';
      active.reconnecting = true;
      active.resumeRequest = null;
      if (entering) {
        active.pauseReason = 'authorization_unavailable';
        sealSegment(active);
        if (!boundary(active, 'pause', active.pauseReason, monotonicNow()))
          return false;
      }
      emit();
      return true;
    },
    prepareAuthorizationRetry(identity) {
      const active = session;
      const policyAllowsCapture =
        active?.policy.snapshot().decision.state === 'recording';
      const request = policyAllowsCapture ? Symbol() : null;
      if (active?.identity === identity) active.resumeRequest = request;
      return () => {
        if (
          session !== active ||
          active?.identity !== identity ||
          !active.reconnecting
        )
          return;
        const ready = request !== null && active.resumeRequest === request;
        active.resumeRequest = null;
        active.reconnecting = false;
        if (ready && active.pauseReason) {
          resumeCapture(active, active.pauseReason);
          return;
        }
        // If policy began allowing capture during this request, require a
        // check started after that decision, as on any other Resume.
        const policy = active.policy.snapshot();
        applyPolicy(active, policy);
        if (policy.decision.state === 'recording') emit();
      };
    },
    forgetLastSession() {
      last = idleRecorderSnapshot;
      lastAccountId = null;
      if (!session) emit();
    },
    checkCaptureGap() {
      const active = session;
      if (!active || (status !== 'recording' && status !== 'paused')) return;
      if (active.reconnecting) {
        emit();
        return;
      }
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
    append(sessionId, captureGeneration, samples) {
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
        // The batch ended when it arrived; its first sample came a batch
        // earlier, plus up to the delivery latency.
        const batchMs = samples.length / samplesPerMillisecond;
        const half = deliveryLatencyMs / 2;
        const estimate = time - batchMs - half;
        let offsetMs = 0;
        if (active.firstSampleAt === null) {
          active.firstSampleAt = estimate;
          active.startedAt = wallTime(active, estimate);
          active.clockUncertaintyMs = Math.ceil(half);
        } else {
          offsetMs = Math.max(
            active.nextOffsetMs,
            Math.round(
              Math.max(estimate, active.captureEnabledAt) -
                active.firstSampleAt,
            ),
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
