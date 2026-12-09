import type { PauseReason } from '@tracemate/contracts';

/**
 * Recorder types and constants shared by main, preload and renderer. This
 * file holds types and constants only, so the renderer can import it without
 * pulling in main-process code. See ADR 022.
 */

/** The recording format the API accepts (ADR 018). */
export const recordingSampleRate = 16_000;
export const recordingChannelCount = 1;
export const recordingMediaType = 'audio/flac';
export const samplesPerMillisecond = recordingSampleRate / 1_000;

/** Default chunk length. Configure with TRACEMATE_RECORDER_CHUNK_MS. */
export const defaultChunkDurationMs = 10_000;
export const minChunkDurationMs = 1_000;
/** Well under the API's 30-second decoded-audio limit. */
export const maxChunkDurationMs = 25_000;
/** The API's per-chunk body limit. */
export const maxChunkBytes = 2 * 1024 * 1024;

/** Largest PCM batch the renderer may send at once: one second. */
export const maxAudioBatchSamples = recordingSampleRate;

/**
 * Where the recorder is. `starting` covers opening the session folder;
 * `stopping` covers sealing the final chunk.
 */
export type RecorderStatus =
  'idle' | 'starting' | 'recording' | 'paused' | 'stopping';

/** Why a recording session ended. */
export type RecorderStopReason =
  | 'user'
  | 'device-lost'
  | 'capture-failed'
  | 'storage-failed'
  | 'authorization-lost'
  | 'audio-delivery-failed'
  | 'audio-gap'
  | 'signed-out'
  | 'window-closed'
  | 'app-quit';

/** Reasons the renderer may give when it stops a session. */
export const rendererStopReasons = [
  'user',
  'device-lost',
  'capture-failed',
  'audio-delivery-failed',
] as const satisfies readonly RecorderStopReason[];
export type RendererStopReason = (typeof rendererStopReasons)[number];

export type RecorderErrorKind =
  'device-lost' | 'capture' | 'storage' | 'authorization';

export interface RecorderError {
  kind: RecorderErrorKind;
  message: string;
}

/** One saved chunk, with the metadata the intake PUT needs. */
export interface RecordingChunk {
  sessionId: string;
  /** Zero-based and contiguous within the session. */
  sequence: number;
  /** Monotonic offset of the chunk's first sample from the session's first. */
  startOffsetMs: number;
  /** Sample count over 16, rounded up to a whole millisecond (ADR 018). */
  durationMs: number;
  sampleCount: number;
  byteLength: number;
  /** Lowercase hex SHA-256 of the exact FLAC bytes on disk. */
  sha256: string;
}

/** The session details needed to open a server recording session. */
export interface RecordingSessionSummary {
  sessionId: string;
  participantId: string;
  /** Estimated UTC time of the first sample, once one has arrived. */
  startedAt: string | null;
  /** Bound on the local first-sample estimate, in milliseconds. */
  clockUncertaintyMs: number | null;
  chunkDurationMs: number;
}

export interface RecorderSnapshot {
  status: RecorderStatus;
  /** The open session, or the last one after it ended. */
  session: RecordingSessionSummary | null;
  chunksSaved: number;
  /** Captured audio in the session, from the sample count. */
  recordedMs: number;
  /** Monotonic time since the session opened, including pauses. */
  elapsedMs: number;
  /** Only the current capture generation can deliver audio. */
  captureGeneration: number | null;
  pauseReason: RecordingPauseReason | null;
  reconnecting: boolean;
  /** Why the session is stopping or ended. */
  stopReason: RecorderStopReason | null;
  error: RecorderError | null;
}

export type RecordingPauseReason = PauseReason | 'authorization_unavailable';

export interface StartRecordingInput {
  participantId: string;
  /** The device the renderer opened, as chosen in the picker. */
  deviceId: string;
}

export interface RecordingStarted {
  sessionId: string;
  sampleRate: typeof recordingSampleRate;
  chunkDurationMs: number;
  snapshot: RecorderSnapshot;
}

export interface StopRecordingInput {
  sessionId: string;
  reason: RendererStopReason;
  /** Capture failures only apply to the stream that reported them. */
  captureGeneration?: number;
}

export interface InterruptedRecording {
  sessionId: string;
  openedAt: string;
  interruptedAt: string;
  lastKnownElapsedMs: number | null;
  chunksSaved: number;
  recordedMs: number;
  unavailableChunks: number;
}

export const idleRecorderSnapshot: RecorderSnapshot = {
  status: 'idle',
  session: null,
  chunksSaved: 0,
  recordedMs: 0,
  elapsedMs: 0,
  captureGeneration: null,
  pauseReason: null,
  reconnecting: false,
  stopReason: null,
  error: null,
};
