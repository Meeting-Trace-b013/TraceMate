import type { RecorderBridge, RecordingPolicyBridge } from '../../bridge';
import {
  idleRecorderSnapshot,
  type RecorderSnapshot,
  type RendererStopReason,
} from '../../recorder';
import type { Capture, CaptureHandlers } from './capture';
import { describeMicrophoneError } from './errors';

export type RecorderPhase = RecorderSnapshot['status'];

export interface RecorderViewState {
  phase: RecorderPhase;
  snapshot: RecorderSnapshot;
  error: string | null;
}

export type RecorderControllerBridge = Pick<
  RecorderBridge,
  | 'getRecorderState'
  | 'startRecording'
  | 'appendRecordingAudio'
  | 'stopRecording'
  | 'onRecorderStateChanged'
> &
  Pick<RecordingPolicyBridge, 'requestRecordingIntent'>;

export interface RecorderControllerDependencies {
  bridge: RecorderControllerBridge;
  openCapture(
    deviceId: string,
    handlers: CaptureHandlers,
    signal: AbortSignal,
  ): Promise<Capture>;
}

export interface RecorderController {
  getState(): RecorderViewState;
  subscribe(listener: () => void): () => void;
  start(participantId: string, deviceId: string): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
  dispose(): Promise<void>;
  interrupt(): void;
}

export const initialRecorderViewState: RecorderViewState = {
  phase: 'idle',
  snapshot: idleRecorderSnapshot,
  error: null,
};

interface CaptureGeneration {
  id: string;
  generation: number;
  abort: AbortController;
  capture: Capture | null;
  sending: Promise<void>;
  queued: number;
}

/** Main authorizes each uninterrupted stretch; the page opens a fresh stream for it. */
export function createRecorderController({
  bridge,
  openCapture,
}: RecorderControllerDependencies): RecorderController {
  const listeners = new Set<() => void>();
  let state = initialRecorderViewState;
  let sessionId: string | null = null;
  let device: string | null = null;
  let active: CaptureGeneration | null = null;
  let opening = Promise.resolve();
  let ending: { generation: number | null; finished: Promise<void> } | null =
    null;
  let latestEvent: RecorderSnapshot | null = null;
  let disposed = false;
  let attempt = 0;
  const deliveryError =
    'Audio could not be delivered to the recorder. Recording stopped and saved audio was kept.';

  function update(patch: Partial<RecorderViewState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function release(): void {
    const old = active;
    active = null;
    // Invalidate callbacks first. Never drain an old worklet across a boundary.
    old?.abort.abort();
    void old?.capture?.stop({ flush: false }).catch(() => undefined);
  }

  function stop(
    reason: RendererStopReason,
    source?: CaptureGeneration,
  ): Promise<void> {
    if (ending && (source || ending.generation === null)) {
      return ending.finished;
    }
    const id = sessionId;
    if (!id || (source && active !== source)) return Promise.resolve();
    update({ phase: 'stopping' });
    release();
    const finished = bridge
      .stopRecording({
        sessionId: id,
        reason,
        ...(source ? { captureGeneration: source.generation } : {}),
      })
      .then((result) => {
        if (ending !== request) return;
        ending = null;
        if (
          source &&
          active &&
          active !== source &&
          (!result.ok || result.value.status !== 'idle')
        )
          return;
        if (result.ok) {
          synchronize(result.value);
        } else {
          update({ phase: 'idle', error: result.error.message });
        }
      })
      .catch(() => {
        if (ending !== request) return;
        ending = null;
        if (source && active && active !== source) return;
        update({
          phase: 'idle',
          error:
            'TraceMate could not confirm that recording stopped. The microphone was released.',
        });
      });
    const request = { generation: source?.generation ?? null, finished };
    ending = request;
    return finished;
  }

  function failDelivery(source: CaptureGeneration): void {
    if (active !== source) return;
    update({ error: deliveryError });
    void stop('audio-delivery-failed', source);
  }

  function send(source: CaptureGeneration, samples: Int16Array): void {
    if (active !== source) return;
    if (source.queued >= 15) {
      failDelivery(source);
      return;
    }
    source.queued += 1;
    source.sending = source.sending
      .then(async () => {
        if (active !== source) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeout = new Promise<false>((resolve) => {
            timer = setTimeout(() => resolve(false), 1_500);
          });
          const accepted = await Promise.race([
            bridge.appendRecordingAudio(source.id, source.generation, samples),
            timeout,
          ]);
          if (!accepted && active === source) {
            // A rejection can arrive before the pause event. Confirm that main
            // still expects this generation before treating it as delivery loss.
            const snapshot = await bridge.getRecorderState();
            if (active !== source) return;
            if (
              snapshot.status === 'recording' &&
              snapshot.captureGeneration === source.generation &&
              snapshot.session?.sessionId === source.id
            )
              failDelivery(source);
            else synchronize(snapshot);
          }
        } catch {
          failDelivery(source);
        } finally {
          clearTimeout(timer);
        }
      })
      .finally(() => {
        source.queued -= 1;
      });
  }

  function beginCapture(
    id: string,
    generation: number,
    deviceId: string,
  ): void {
    const source: CaptureGeneration = {
      id,
      generation,
      abort: new AbortController(),
      capture: null,
      sending: Promise.resolve(),
      queued: 0,
    };
    active = source;
    opening = opening.then(async () => {
      if (active !== source) return;
      try {
        const capture = await openCapture(
          deviceId,
          {
            onSamples: (samples) => send(source, samples),
            onEnded: (reason) => void stop(reason, source),
          },
          source.abort.signal,
        );
        if (active !== source) {
          await capture.stop({ flush: false });
          return;
        }
        source.capture = capture;
        update({ phase: 'recording' });
      } catch (error) {
        if (active !== source) return;
        const failure = describeMicrophoneError(error);
        update({ error: failure.message });
        void stop(
          failure.kind === 'missing' ? 'device-lost' : 'capture-failed',
          source,
        );
      }
    });
  }

  function synchronize(snapshot: RecorderSnapshot): void {
    const id = sessionId;
    if (!id) {
      if (!device && !disposed) update({ snapshot });
      return;
    }
    if (snapshot.session?.sessionId !== id) {
      if (snapshot.status === 'idle') {
        release();
        sessionId = null;
        device = null;
        update({ snapshot, phase: 'idle' });
      }
      return;
    }
    if (ending?.generation === null && snapshot.status === 'paused') return;
    if (snapshot.status !== 'recording') {
      release();
      if (snapshot.status === 'idle') {
        sessionId = null;
        device = null;
      }
      update({ snapshot, phase: snapshot.status });
      return;
    }
    if (disposed || !device || snapshot.captureGeneration === null) return;
    if (
      ending &&
      (ending.generation === null ||
        ending.generation === snapshot.captureGeneration)
    )
      return;
    if (active?.generation !== snapshot.captureGeneration) {
      release();
      beginCapture(id, snapshot.captureGeneration, device);
    }
    update({ snapshot, phase: active?.capture ? 'recording' : 'starting' });
  }

  const unsubscribe = bridge.onRecorderStateChanged((snapshot) => {
    latestEvent = snapshot;
    if (sessionId || !device) synchronize(snapshot);
  });
  const getLatestEvent = () => latestEvent;
  void bridge.getRecorderState().then(
    (snapshot) => {
      if (!latestEvent && !device && !disposed) synchronize(snapshot);
    },
    () => undefined,
  );

  async function intent(action: 'pause' | 'resume'): Promise<void> {
    const id = sessionId;
    if (!id || state.phase === 'stopping') return;
    const result = await bridge
      .requestRecordingIntent(id, action)
      .catch(() => null);
    if (sessionId !== id || ending) return;
    // Duplicate clicks are harmless. Main publishes authoritative state.
    if (!result || (!result.ok && result.error.kind !== 'conflict'))
      update({
        error:
          result?.error.message ??
          'TraceMate could not change recording state.',
      });
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async start(participantId, deviceId) {
      if (disposed || state.phase !== 'idle' || sessionId) return;
      const startedAttempt = ++attempt;
      latestEvent = null;
      device = deviceId;
      update({ phase: 'starting', error: null });
      const result = await bridge
        .startRecording({ participantId, deviceId })
        .catch(() => null);
      if (disposed || startedAttempt !== attempt) {
        if (result?.ok)
          await bridge
            .stopRecording({
              sessionId: result.value.sessionId,
              reason: 'user',
            })
            .catch(() => null);
        return;
      }
      if (!result?.ok) {
        device = null;
        update({
          phase: 'idle',
          error:
            result?.error.message ?? 'TraceMate could not start recording.',
        });
        return;
      }
      sessionId = result.value.sessionId;
      const event = getLatestEvent();
      synchronize(
        event?.session?.sessionId === sessionId ? event : result.value.snapshot,
      );
      await opening;
    },
    pause: () => intent('pause'),
    resume: () => intent('resume'),
    stop: () => stop('user'),
    interrupt() {
      attempt += 1;
      release();
      sessionId = null;
      device = null;
      if (!disposed) update({ phase: 'idle' });
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      attempt += 1;
      unsubscribe();
      await stop('user');
      release();
      listeners.clear();
    },
  };
}
