import { createHash, randomUUID } from 'node:crypto';
import { encodeFlac } from '@tracemate/shared';
import type { DesktopError, DesktopResult } from '../../bridge';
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
  type RecordingSessionSummary,
  type RecordingStarted,
  type StartRecordingInput,
} from '../../recorder';
import { errorCode } from './chunk-store';
import { createChunker, type Chunker, type PcmChunk } from './chunker';
import type { ChunkDurationSetting } from './config';
import type { createRecordingAuthorization } from './consent-gate';
import type {
  RecordingIdentity,
  RecordingSessionWriter,
  RecordingStore,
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
  /**
   * Upper bound on the delay between capturing a sample and its batch
   * reaching main (device buffer, worklet batch hand-off and IPC).
   */
  deliveryLatencyMs?: number;
}

export interface RecorderService {
  snapshot(): RecorderSnapshot;
  checkCaptureGap(): void;
  subscribe(listener: (snapshot: RecorderSnapshot) => void): () => void;
  onChunkSaved(listener: (chunk: SavedRecordingChunk) => void): () => void;
  /** Opens a session for a participant whose consent main has seen granted. */
  start(input: StartRecordingInput): Promise<DesktopResult<RecordingStarted>>;
  /**
   * Accepts a batch of 16 kHz mono samples for the open session. Returns false
   * and drops the batch for any other session or state.
   */
  append(sessionId: string, samples: Int16Array): boolean;
  /**
   * Seals the partial chunk, waits for every write and closes the session.
   * With a session ID, only that session is stopped.
   */
  stop(
    reason: RecorderStopReason,
    sessionId?: string,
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
  chunker: Chunker;
  chunkDurationMs: number;
  openedAt: number;
  firstBatchAt: number | null;
  lastBatchAt: number | null;
  startedAt: string | null;
  clockUncertaintyMs: number | null;
  chunksSaved: number;
  writes: Promise<void>;
  error: RecorderError | null;
}

function fail(kind: DesktopError['kind'], message: string) {
  return { ok: false, error: { kind, message } } as const;
}

/**
 * The recorder core in main (Task 2.9). The renderer captures and resamples
 * the microphone and sends 16 kHz PCM here. This service cuts it into chunks,
 * encodes each as FLAC and reports each chunk after its file and journal row
 * have been committed.
 */
export function createRecorderService({
  store,
  authorization,
  monotonicNow = () => performance.now(),
  chunkDuration,
  now = () => Date.now(),
  newSessionId = () => randomUUID(),
  encode = encodeRecordingChunk,
  deliveryLatencyMs = 100,
}: RecorderServiceOptions): RecorderService {
  const listeners = new Set<(snapshot: RecorderSnapshot) => void>();
  const chunkListeners = new Set<(chunk: SavedRecordingChunk) => void>();
  let status: RecorderSnapshot['status'] = 'idle';
  let session: ActiveSession | null = null;
  let last: RecorderSnapshot = idleRecorderSnapshot;
  let starting: Promise<DesktopResult<RecordingStarted>> | null = null;
  let stopping: Promise<RecorderSnapshot> | null = null;
  let pendingStop: RecorderStopReason | null = null;
  let stoppingReason: RecorderStopReason | null = null;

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

  function snapshot(): RecorderSnapshot {
    if (!session) return { ...last, status };
    return {
      status,
      session: summary(session),
      chunksSaved: session.chunksSaved,
      recordedMs: Math.floor(
        session.chunker.totalSamples / samplesPerMillisecond,
      ),
      stopReason: stoppingReason,
      error: activeError(session),
    };
  }

  function emit(): void {
    const current = snapshot();
    for (const listener of listeners) listener(current);
  }

  function enqueue(active: ActiveSession, chunk: PcmChunk): void {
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

  async function finish(
    active: ActiveSession,
    reason: RecorderStopReason,
  ): Promise<RecorderSnapshot> {
    status = 'stopping';
    stoppingReason = reason;
    emit();
    const final = active.chunker.flush();
    if (final) enqueue(active, final);
    await active.writes;
    let finalReason = active.error ? ('storage-failed' as const) : reason;
    try {
      active.writer.finish(new Date(now()).toISOString(), finalReason);
    } catch (error) {
      active.error ??= describeStorageFailure(error);
      finalReason = 'storage-failed';
    }
    last = {
      status: 'idle',
      session: summary(active),
      chunksSaved: active.chunksSaved,
      recordedMs: Math.floor(
        active.chunker.totalSamples / samplesPerMillisecond,
      ),
      stopReason: finalReason,
      error: active.error ?? stopErrors[reason] ?? null,
    };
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
    const verified = await authorization.refresh(input.participantId);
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
    const id = newSessionId();
    let writer: RecordingSessionWriter;
    try {
      writer = store.openSession({
        ...identity,
        id,
        openedAt: new Date(now()).toISOString(),
        chunkDurationMs: durationMs,
      });
    } catch (error) {
      return fail('storage', describeStorageFailure(error, true).message);
    }
    session = {
      id,
      identity,
      writer,
      chunker: createChunker(durationMs * samplesPerMillisecond),
      chunkDurationMs: durationMs,
      openedAt: monotonicNow(),
      firstBatchAt: null,
      lastBatchAt: null,
      startedAt: null,
      clockUncertaintyMs: null,
      chunksSaved: 0,
      writes: Promise.resolve(),
      error: null,
    };
    status = 'recording';
    return {
      ok: true,
      value: {
        sessionId: id,
        sampleRate: recordingSampleRate,
        chunkDurationMs: durationMs,
      },
    };
  }

  async function stop(
    reason: RecorderStopReason,
    sessionId?: string,
  ): Promise<RecorderSnapshot> {
    if (status === 'starting') {
      pendingStop ??= reason;
      await starting;
    }
    if (stopping) return stopping;
    const active = session;
    if (!active || (sessionId !== undefined && sessionId !== active.id)) {
      return snapshot();
    }
    stopping = finish(active, reason).finally(() => {
      stopping = null;
    });
    return stopping;
  }

  return {
    snapshot,
    checkCaptureGap() {
      const active = session;
      if (status !== 'recording' || !active) return;
      if (authorization.currentIdentity() !== active.identity) {
        void stop('authorization-lost', active.id);
        return;
      }
      const time = monotonicNow();
      const threshold =
        active.lastBatchAt === null ? initialCaptureTimeoutMs : captureGapMs;
      if (time - (active.lastBatchAt ?? active.openedAt) >= threshold)
        void stop('audio-gap', active.id);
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
    append(sessionId, samples) {
      const active = session;
      if (status !== 'recording' || !active || active.id !== sessionId) {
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
      const acceptedMs = active.chunker.totalSamples / samplesPerMillisecond;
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
      if (active.startedAt === null) {
        active.firstBatchAt = time;
        // The batch ended when it arrived; its first sample came a batch
        // earlier, plus up to the delivery latency.
        const batchMs = samples.length / samplesPerMillisecond;
        const half = deliveryLatencyMs / 2;
        active.startedAt = new Date(
          Math.round(now() - batchMs - half),
        ).toISOString();
        active.clockUncertaintyMs = Math.ceil(half);
      }
      for (const chunk of active.chunker.append(samples)) {
        enqueue(active, chunk);
      }
      emit();
      return true;
    },
    stop,
  };
}
