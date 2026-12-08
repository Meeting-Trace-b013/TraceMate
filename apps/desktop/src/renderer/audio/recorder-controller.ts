import type { RecorderBridge } from '../../bridge';
import {
  idleRecorderSnapshot,
  type RecorderSnapshot,
  type RendererStopReason,
} from '../../recorder';
import type { Capture, CaptureHandlers } from './capture';
import { describeMicrophoneError } from './errors';

export type RecorderPhase = 'idle' | 'starting' | 'recording' | 'stopping';

export interface RecorderViewState {
  phase: RecorderPhase;
  /** Main's latest view of the recorder, including saved chunk counts. */
  snapshot: RecorderSnapshot;
  /** Why the last Start failed, in words the participant can act on. */
  error: string | null;
}

export type RecorderControllerBridge = Pick<
  RecorderBridge,
  | 'getRecorderState'
  | 'startRecording'
  | 'appendRecordingAudio'
  | 'stopRecording'
  | 'onRecorderStateChanged'
>;

export interface RecorderControllerDependencies {
  bridge: RecorderControllerBridge;
  openCapture(deviceId: string, handlers: CaptureHandlers): Promise<Capture>;
}

export interface RecorderController {
  getState(): RecorderViewState;
  subscribe(listener: () => void): () => void;
  /**
   * Asks main to open a session, then opens the microphone. Main refuses
   * unless it has seen this participant's consent granted.
   */
  start(participantId: string, deviceId: string): Promise<void>;
  /** Delivers the remaining samples, then seals the session. */
  stop(): Promise<void>;
  /** Stops any recording and releases the microphone. */
  dispose(): Promise<void>;
  interrupt(): void;
}

export const initialRecorderViewState: RecorderViewState = {
  phase: 'idle',
  snapshot: idleRecorderSnapshot,
  error: null,
};

/**
 * Renderer half of the recorder. It owns the capture stream for one session
 * and forwards its samples to main in order. Main owns chunking, encoding,
 * files and the saved state, and can end a session on its own (storage
 * failure, sign-out); the controller then releases the microphone.
 */
export function createRecorderController({
  bridge,
  openCapture,
}: RecorderControllerDependencies): RecorderController {
  const listeners = new Set<() => void>();
  let state: RecorderViewState = initialRecorderViewState;
  let capture: Capture | null = null;
  let sessionId: string | null = null;
  let sending: Promise<unknown> = Promise.resolve();
  let ending: Promise<void> | null = null;
  let disposed = false;
  let deliveryFailed = false;
  let queuedBatches = 0;
  let attempt = 0;
  const deliveryError =
    'Audio could not be delivered to the recorder. Recording stopped and saved audio was kept.';

  function update(patch: Partial<RecorderViewState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  /** Releases the microphone without telling main (main already stopped). */
  async function release(): Promise<void> {
    const current = capture;
    capture = null;
    sessionId = null;
    await current?.stop({ flush: false });
    if (state.phase !== 'idle') update({ phase: 'idle' });
  }

  const unsubscribe = bridge.onRecorderStateChanged((snapshot) => {
    update({ snapshot });
    if (
      (snapshot.status === 'idle' ||
        (snapshot.status === 'stopping' && snapshot.stopReason !== 'user')) &&
      sessionId !== null &&
      snapshot.session?.sessionId === sessionId &&
      ending === null
    ) {
      void release().catch(() => undefined);
    }
  });
  void bridge.getRecorderState().then(
    (snapshot) => {
      if (!disposed && state.phase === 'idle') update({ snapshot });
    },
    () => undefined,
  );

  function failDelivery(id: string): void {
    if (sessionId !== id || deliveryFailed) return;
    deliveryFailed = true;
    update({ error: deliveryError });
    void end('audio-delivery-failed', false);
  }

  function send(id: string, samples: Int16Array): void {
    if (sessionId !== id || deliveryFailed) return;
    if (queuedBatches >= 15) {
      failDelivery(id);
      return;
    }
    queuedBatches += 1;
    sending = sending
      .then(async () => {
        if (sessionId !== id || deliveryFailed) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeout = new Promise<false>((resolve) => {
            timer = setTimeout(() => resolve(false), 1_500);
          });
          const accepted = await Promise.race([
            bridge.appendRecordingAudio(id, samples),
            timeout,
          ]);
          if (!accepted) failDelivery(id);
        } catch {
          failDelivery(id);
        } finally {
          clearTimeout(timer);
        }
      })
      .finally(() => {
        queuedBatches -= 1;
      });
  }

  function end(reason: RendererStopReason, flush = true): Promise<void> {
    if (ending) return ending;
    const id = sessionId;
    const current = capture;
    if (!id || !current) return Promise.resolve();
    update({ phase: 'stopping' });
    ending = (async () => {
      await current.stop({ flush }).catch(() => {
        deliveryFailed = true;
        update({ error: deliveryError });
      });
      await sending;
      if (sessionId !== id) return;
      const result = await bridge
        .stopRecording({
          sessionId: id,
          reason: deliveryFailed ? 'audio-delivery-failed' : reason,
        })
        .catch(() => null);
      if (result?.ok) update({ snapshot: result.value });
      else
        update({
          error:
            'TraceMate could not confirm that recording stopped. The microphone was released.',
        });
      capture = null;
      sessionId = null;
      update({ phase: 'idle' });
    })().finally(() => {
      ending = null;
    });
    return ending;
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async start(participantId, deviceId) {
      if (disposed || state.phase !== 'idle') return;
      const startedAttempt = ++attempt;
      deliveryFailed = false;
      update({ phase: 'starting', error: null });

      const started = await bridge
        .startRecording({ participantId, deviceId })
        .catch(() => null);
      if (!started || !started.ok) {
        update({
          phase: 'idle',
          error: started
            ? started.error.message
            : 'TraceMate could not start recording.',
        });
        return;
      }
      const id = started.value.sessionId;
      if (disposed || startedAttempt !== attempt) {
        await bridge
          .stopRecording({ sessionId: id, reason: 'user' })
          .catch(() => null);
        return;
      }
      sessionId = id;

      let opened: Capture;
      try {
        opened = await openCapture(deviceId, {
          onSamples: (samples) => send(id, samples),
          onEnded: (reason) => void end(reason),
        });
      } catch (error) {
        if (sessionId !== id) return;
        sessionId = null;
        await bridge
          .stopRecording({ sessionId: id, reason: 'capture-failed' })
          .catch(() => null);
        update({
          phase: 'idle',
          error: describeMicrophoneError(error).message,
        });
        return;
      }

      if (disposed || sessionId !== id) {
        // Disposed, or main ended the session while the device was opening.
        await opened.stop({ flush: false });
        if (sessionId === id) {
          sessionId = null;
          await bridge
            .stopRecording({ sessionId: id, reason: 'user' })
            .catch(() => null);
        }
        if (!disposed && attempt === startedAttempt) update({ phase: 'idle' });
        return;
      }
      capture = opened;
      if (deliveryFailed) {
        await end('audio-delivery-failed', false);
        return;
      }
      update({ phase: 'recording' });
    },
    stop: () => end('user'),
    interrupt() {
      attempt += 1;
      void release().catch(() => undefined);
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      await end('user');
      listeners.clear();
    },
  };
}
