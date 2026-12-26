import {
  captureProcessorName,
  defaultBatchSamples,
  type CaptureCommand,
} from './capture-processor';

/**
 * Recording capture constraints (ADR 022). Only the chosen device, audio
 * only, with echo cancellation, noise suppression and automatic gain off:
 * TraceMate plays no audio for echo cancellation to remove, and the other two
 * reshape speech in ways that hurt transcription. Mono is preferred; the
 * worklet downmixes any extra channels.
 */
export function captureConstraints(deviceId: string): MediaStreamConstraints {
  return {
    audio: {
      deviceId: { exact: deviceId },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 1 },
    },
    video: false,
  };
}

/** The AudioWorkletNode surface capture uses. */
export interface CaptureNodeLike {
  readonly port: {
    postMessage(message: CaptureCommand): void;
    onmessage: ((event: MessageEvent<unknown>) => void) | null;
  };
  onprocessorerror: ((event: ErrorEvent) => void) | null;
  disconnect(): void;
}

export interface CaptureSourceLike<Node extends CaptureNodeLike> {
  connect(destination: Node): unknown;
  disconnect(): void;
}

/** The AudioContext surface capture uses. */
export interface CaptureContextLike<Node extends CaptureNodeLike> {
  readonly sampleRate: number;
  /** Seconds of audio processed so far. */
  readonly currentTime: number;
  readonly state: string;
  readonly audioWorklet: { addModule(url: string): Promise<void> };
  createMediaStreamSource(stream: MediaStream): CaptureSourceLike<Node>;
  resume(): Promise<void>;
  close(): Promise<void>;
}

/** Browser services capture uses, so tests can supply fakes. */
export interface CaptureEnvironment<
  Context extends CaptureContextLike<Node>,
  Node extends CaptureNodeLike,
> {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
  createContext(): Context;
  createNode(
    context: Context,
    name: string,
    options: AudioWorkletNodeOptions,
  ): Node;
  workletUrl: string;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export type CaptureEndReason = 'device-lost' | 'capture-failed';

export interface CaptureHandlers {
  /**
   * 16 kHz mono samples, in order. With the first batch comes how long ago, in
   * milliseconds, the audio engine processed its first sample.
   */
  onSamples(samples: Int16Array, firstSampleAgeMs?: number): void;
  /** Capture ended without being asked to stop. */
  onEnded(reason: CaptureEndReason): void;
}

export interface Capture {
  /** The device rate the worklet resamples from. */
  readonly inputRate: number;
  /**
   * Releases the microphone. With `flush`, the remaining samples are
   * delivered to `onSamples` before it resolves.
   */
  stop(options?: { flush: boolean }): Promise<void>;
}

/** Longest wait for the worklet to return its final samples. */
export const flushTimeoutMs = 1_000;

function isSamplesMessage(
  value: unknown,
): value is { type: 'samples'; samples: Int16Array; startTime?: unknown } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'samples' &&
    (value as { samples?: unknown }).samples instanceof Int16Array
  );
}

/**
 * The time since the first sample on the audio clock, which keeps running
 * while the page is too busy to read the message.
 */
function ageMs(startTime: unknown, currentTime: number): number | undefined {
  if (typeof startTime !== 'number') return undefined;
  const age = Math.round((currentTime - startTime) * 1_000);
  return Number.isFinite(age) && age >= 0 ? age : undefined;
}

function isFlushedMessage(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'flushed'
  );
}

/**
 * Opens the chosen microphone for recording and streams 16 kHz mono samples.
 * Throws the getUserMedia or Web Audio error when the device cannot open;
 * nothing stays open after a failure.
 */
export async function openCapture<
  Context extends CaptureContextLike<Node>,
  Node extends CaptureNodeLike,
>(
  deviceId: string,
  environment: CaptureEnvironment<Context, Node>,
  handlers: CaptureHandlers,
  signal?: AbortSignal,
): Promise<Capture> {
  signal?.throwIfAborted();
  const stream = await environment.getUserMedia(captureConstraints(deviceId));
  const tracks = stream.getAudioTracks();
  let context: Context | null = null;
  let source: CaptureSourceLike<Node> | null = null;
  let node: Node | null = null;
  let stopped = false;
  let released = false;
  let flushed: ((received: boolean) => void) | null = null;
  const removeListeners: (() => void)[] = [];

  async function release(): Promise<void> {
    if (released) return;
    released = true;
    flushed?.(true);
    stopped = true;
    for (const remove of removeListeners.splice(0)) remove();
    if (node) {
      node.port.onmessage = null;
      node.onprocessorerror = null;
      node.disconnect();
    }
    source?.disconnect();
    for (const track of stream.getTracks()) track.stop();
    if (context && context.state !== 'closed') {
      await context.close().catch(() => undefined);
    }
  }

  function end(reason: CaptureEndReason): void {
    if (stopped) return;
    handlers.onEnded(reason);
  }

  const abort = () => void release();
  signal?.addEventListener('abort', abort, { once: true });
  removeListeners.push(() => signal?.removeEventListener('abort', abort));

  try {
    signal?.throwIfAborted();
    if (tracks.length === 0) throw new Error('The stream has no audio track.');
    for (const track of tracks) {
      const onEnded = () => end('device-lost');
      track.addEventListener('ended', onEnded);
      removeListeners.push(() => track.removeEventListener('ended', onEnded));
    }
    context = environment.createContext();
    await context.audioWorklet.addModule(environment.workletUrl);
    signal?.throwIfAborted();
    source = context.createMediaStreamSource(stream);
    node = environment.createNode(context, captureProcessorName, {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: {
        inputRate: context.sampleRate,
        batchSamples: defaultBatchSamples,
      },
    });
    const clock = context;
    node.port.onmessage = (event) => {
      if (isSamplesMessage(event.data)) {
        if (stopped && !flushed) return;
        const { samples, startTime } = event.data;
        const age = ageMs(startTime, clock.currentTime);
        if (age === undefined) handlers.onSamples(samples);
        else handlers.onSamples(samples, age);
      } else if (isFlushedMessage(event.data)) {
        flushed?.(true);
      }
    };
    node.onprocessorerror = () => end('capture-failed');
    source.connect(node);
    if (context.state === 'suspended') await context.resume();
    signal?.throwIfAborted();
  } catch (error) {
    await release();
    throw error;
  }

  const inputRate = context.sampleRate;
  const activeNode = node;
  return {
    inputRate,
    async stop({ flush } = { flush: false }) {
      if (stopped) {
        if (!flush) await release();
        return;
      }
      let received = true;
      if (flush) {
        stopped = true;
        received = await new Promise<boolean>((resolve) => {
          const timer = environment.setTimeout(
            () => resolve(false),
            flushTimeoutMs,
          );
          flushed = (acknowledged) => {
            environment.clearTimeout(timer);
            resolve(acknowledged);
          };
          try {
            activeNode.port.postMessage({ type: 'flush' });
          } catch {
            flushed(false);
          }
        });
        flushed = null;
      }
      await release();
      if (!received)
        throw new Error('The audio worklet did not return the final samples.');
    },
  };
}
