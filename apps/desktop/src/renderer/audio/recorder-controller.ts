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
      snapshot.status === 'idle' &&
      sessionId !== null &&
      snapshot.session?.sessionId === sessionId &&
      ending === null
    ) {
      void release();
    }
  });
  void bridge.getRecorderState().then(
    (snapshot) => {
      if (!disposed && state.phase === 'idle') update({ snapshot });
    },
    () => undefined,
  );

  function send(id: string, samples: Int16Array): void {
    sending = sending
      .then(() => bridge.appendRecordingAudio(id, samples))
      .then(
        (accepted) => {
          if (!accepted && sessionId === id && ending === null) void release();
        },
        () => undefined,
      );
  }

  function end(reason: RendererStopReason): Promise<void> {
    if (ending) return ending;
    const id = sessionId;
    const current = capture;
    if (!id || !current) return Promise.resolve();
    update({ phase: 'stopping' });
    ending = (async () => {
      await current.stop({ flush: true });
      await sending;
      const result = await bridge
        .stopRecording({ sessionId: id, reason })
        .catch(() => null);
      if (result?.ok) update({ snapshot: result.value });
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
      if (disposed) {
        await bridge
          .stopRecording({ sessionId: id, reason: 'user' })
          .catch(() => null);
        return;
      }
      sessionId = id;

      try {
        capture = await openCapture(deviceId, {
          onSamples: (samples) => send(id, samples),
          onEnded: (reason) => void end(reason),
        });
      } catch (error) {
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
        const opened = capture;
        capture = null;
        await opened.stop({ flush: false });
        if (sessionId === id) {
          sessionId = null;
          await bridge
            .stopRecording({ sessionId: id, reason: 'user' })
            .catch(() => null);
        }
        if (!disposed) update({ phase: 'idle' });
        return;
      }
      update({ phase: 'recording' });
    },
    stop: () => end('user'),
    async dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      await end('user');
      listeners.clear();
    },
  };
}
