import {
  appendRecordingAudioChannel,
  getRecorderStateChannel,
  startRecordingChannel,
  stopRecordingChannel,
  type DesktopResult,
} from '../../bridge';
import {
  maxAudioBatchSamples,
  rendererStopReasons,
  type RecorderSnapshot,
  type RecordingChunk,
  type RendererStopReason,
  type StartRecordingInput,
  type StopRecordingInput,
} from '../../recorder';
import { isEntityId, type IpcHandler } from '../account-ipc';
import { isTrustedRendererUrl } from '../permissions';
import type {
  MeetingEndSource,
  RecorderService,
  SavedRecordingChunk,
} from './recorder-service';

/** Chromium device IDs are opaque printable strings such as `default`. */
const deviceId = /^[\x21-\x7e]{1,256}$/u;
const sessionId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

function exactFields(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const own = Object.keys(record);
  return own.length === keys.length && own.every((key) => keys.includes(key))
    ? record
    : undefined;
}

export function isRecordingSessionId(value: unknown): value is string {
  return typeof value === 'string' && sessionId.test(value);
}

export function readStartRecordingInput(
  value: unknown,
): StartRecordingInput | undefined {
  const input = exactFields(value, ['participantId', 'deviceId']);
  if (
    input &&
    isEntityId(input.participantId) &&
    typeof input.deviceId === 'string' &&
    deviceId.test(input.deviceId)
  ) {
    return { participantId: input.participantId, deviceId: input.deviceId };
  }
}

function isRendererStopReason(value: unknown): value is RendererStopReason {
  return (
    typeof value === 'string' &&
    (rendererStopReasons as readonly string[]).includes(value)
  );
}

export function readStopRecordingInput(
  value: unknown,
): StopRecordingInput | undefined {
  const input =
    exactFields(value, ['sessionId', 'reason']) ??
    exactFields(value, ['sessionId', 'reason', 'captureGeneration']);
  if (
    input &&
    isRecordingSessionId(input.sessionId) &&
    isRendererStopReason(input.reason) &&
    (input.reason === 'user'
      ? input.captureGeneration === undefined
      : isCaptureGeneration(input.captureGeneration))
  ) {
    return {
      sessionId: input.sessionId,
      reason: input.reason,
      ...(isCaptureGeneration(input.captureGeneration)
        ? { captureGeneration: input.captureGeneration }
        : {}),
    };
  }
}

function isCaptureGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** Milliseconds since the epoch. The recorder checks that it is plausible. */
function isWallTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/** One to `maxAudioBatchSamples` signed 16-bit samples, copied. */
export function readAudioBatch(value: unknown): Int16Array | undefined {
  if (
    !(value instanceof Int16Array) ||
    value.length === 0 ||
    value.length > maxAudioBatchSamples
  ) {
    return undefined;
  }
  return Int16Array.from(value);
}

function invalidInput(): DesktopResult<never> {
  return {
    ok: false,
    error: { kind: 'invalid-input', message: 'The request is invalid.' },
  };
}

/**
 * Renderer access to the recorder. Register with `registerTrustedHandlers`,
 * which refuses any sender other than the app's own renderer first.
 */
export function createRecorderHandlers(
  recorder: RecorderService,
  readSnapshot: () =>
    RecorderSnapshot | Promise<RecorderSnapshot> = recorder.snapshot,
  /** Where the server's recording ended, for a stop from the window. */
  userStopEnd: () => MeetingEndSource | undefined = () => undefined,
): Record<string, IpcHandler> {
  return {
    [getRecorderStateChannel]: async () => readSnapshot(),
    [startRecordingChannel]: async (value) => {
      const input = readStartRecordingInput(value);
      return input ? recorder.start(input) : invalidInput();
    },
    [appendRecordingAudioChannel]: async (
      id,
      generation,
      samples,
      processedAt,
    ) => {
      if (!isRecordingSessionId(id) || !isCaptureGeneration(generation))
        return false;
      const batch = readAudioBatch(samples);
      return (
        batch !== undefined &&
        recorder.append(
          id,
          generation,
          batch,
          isWallTime(processedAt) ? processedAt : undefined,
        )
      );
    },
    [stopRecordingChannel]: async (
      value,
    ): Promise<DesktopResult<RecorderSnapshot>> => {
      const input = readStopRecordingInput(value);
      if (!input) return invalidInput();
      const meetingEnd = input.reason === 'user' ? userStopEnd() : undefined;
      await recorder.stop(
        input.reason,
        input.sessionId,
        input.captureGeneration,
        ...(meetingEnd ? [meetingEnd] : []),
      );
      return { ok: true, value: await readSnapshot() };
    },
  };
}

/** The renderer's view of a saved chunk: metadata only, never the path. */
export function toRendererChunk(chunk: SavedRecordingChunk): RecordingChunk {
  return {
    sessionId: chunk.sessionId,
    sequence: chunk.sequence,
    startOffsetMs: chunk.startOffsetMs,
    durationMs: chunk.durationMs,
    sampleCount: chunk.sampleCount,
    byteLength: chunk.byteLength,
    sha256: chunk.sha256,
  };
}

export interface RendererTarget {
  isDestroyed(): boolean;
  getURL(): string;
  send(channel: string, payload: unknown): void;
}

/** Sends a payload only to windows showing the app's own renderer. */
export function createRendererBroadcaster(
  targets: () => readonly RendererTarget[],
  rendererUrl: string,
): (channel: string, payload: unknown) => void {
  return (channel, payload) => {
    for (const target of targets()) {
      if (
        !target.isDestroyed() &&
        isTrustedRendererUrl(target.getURL(), rendererUrl)
      ) {
        target.send(channel, payload);
      }
    }
  };
}
