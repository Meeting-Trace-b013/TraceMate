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
import type { ChunkStore, SessionFolder } from './chunk-store';
import { createChunker, type Chunker, type PcmChunk } from './chunker';
import type { ChunkDurationSetting } from './config';
import type { ConsentGate } from './consent-gate';

/** A saved chunk as main sees it. The path never reaches the renderer. */
export interface SavedRecordingChunk extends RecordingChunk {
  path: string;
}

export interface RecorderServiceOptions {
  store: ChunkStore;
  consent: ConsentGate;
  /** The signed-in account's user ID, or null when signed out. */
  currentUserId(): Promise<string | null>;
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

const stopErrors: Partial<Record<RecorderStopReason, RecorderError>> = {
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

interface ActiveSession {
  id: string;
  participantId: string;
  folder: SessionFolder;
  chunker: Chunker;
  chunkDurationMs: number;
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
 * encodes each as FLAC, writes it atomically to the account's private folder
 * and reports each saved chunk with its intake metadata. Saved chunks are
 * kept whatever ends the session.
 */
export function createRecorderService({
  store,
  consent,
  currentUserId,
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
  let starting: Promise<unknown> | null = null;
  let stopping: Promise<RecorderSnapshot> | null = null;
  let pendingStop: RecorderStopReason | null = null;

  function summary(active: ActiveSession): RecordingSessionSummary {
    return {
      sessionId: active.id,
      participantId: active.participantId,
      startedAt: active.startedAt,
      clockUncertaintyMs: active.clockUncertaintyMs,
      chunkDurationMs: active.chunkDurationMs,
    };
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
      stopReason: null,
      error: null,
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
        const saved = await active.folder.writeChunk(chunk.sequence, bytes);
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
      .catch(() => {
        // Later chunks are skipped; the chunks already saved stay valid.
        active.error = storageError;
        void stop('storage-failed', active.id);
      });
  }

  async function finish(
    active: ActiveSession,
    reason: RecorderStopReason,
  ): Promise<RecorderSnapshot> {
    status = 'stopping';
    emit();
    const final = active.chunker.flush();
    if (final) enqueue(active, final);
    await active.writes;
    last = {
      status: 'idle',
      session: summary(active),
      chunksSaved: active.chunksSaved,
      recordedMs: Math.floor(
        active.chunker.totalSamples / samplesPerMillisecond,
      ),
      stopReason: reason,
      error: active.error ?? stopErrors[reason] ?? null,
    };
    session = null;
    status = 'idle';
    emit();
    return snapshot();
  }

  async function open(
    input: StartRecordingInput,
    durationMs: number,
  ): Promise<DesktopResult<RecordingStarted>> {
    const userId = await currentUserId();
    if (!userId) return fail('signed-out', 'Sign in to record.');
    if (!consent.isGranted(input.participantId, userId)) {
      return fail(
        'forbidden',
        'TraceMate records only after you agree to recording for this meeting.',
      );
    }
    const id = newSessionId();
    let folder: SessionFolder;
    try {
      folder = await store.openSession(userId, id);
    } catch {
      return fail('storage', storageError.message);
    }
    session = {
      id,
      participantId: input.participantId.toLowerCase(),
      folder,
      chunker: createChunker(durationMs * samplesPerMillisecond),
      chunkDurationMs: durationMs,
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
        status = 'idle';
        emit();
        return result;
      }
      emit();
      if (pendingStop) {
        // Stopped while the folder was opening: close the empty session.
        const reason = pendingStop;
        pendingStop = null;
        await stop(reason, result.value.sessionId);
        return fail('conflict', 'Recording stopped before it began.');
      }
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
      if (active.startedAt === null) {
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
      return true;
    },
    stop,
  };
}
