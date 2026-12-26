import { deferred } from './fakes/deferred';
import { describe, expect, it, vi } from 'vitest';
import type { RecorderSnapshot } from '../src/recorder';
import { idleRecorderSnapshot } from '../src/recorder';
import {
  captureConstraints,
  flushTimeoutMs,
  openCapture,
  type CaptureContextLike,
  type CaptureEnvironment,
  type CaptureNodeLike,
} from '../src/renderer/audio/capture';
import {
  createRecorderController,
  type RecorderControllerBridge,
} from '../src/renderer/audio/recorder-controller';
import { FakeTrack, fakeStream } from './fakes/media';

const participantId = '55555555-5555-4555-8555-555555555555';
const sessionId = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

class FakeNode implements CaptureNodeLike {
  readonly commands: unknown[] = [];
  disconnected = false;
  /** Samples the fake worklet returns when flushed. */
  tail: Int16Array[] = [Int16Array.from([7, 8, 9])];
  answerFlush = true;
  onprocessorerror: ((event: ErrorEvent) => void) | null = null;
  readonly port = {
    onmessage: null as ((event: MessageEvent<unknown>) => void) | null,
    postMessage: (message: unknown) => {
      this.commands.push(message);
      if (!this.answerFlush) return;
      queueMicrotask(() => {
        for (const samples of this.tail)
          this.emit({ type: 'samples', samples });
        this.emit({ type: 'flushed' });
      });
    },
  };

  constructor(readonly options: AudioWorkletNodeOptions) {}

  emit(data: unknown): void {
    this.port.onmessage?.({ data } as MessageEvent<unknown>);
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeContext implements CaptureContextLike<FakeNode> {
  state = 'running';
  currentTime = 0;
  readonly modules: string[] = [];
  connected: FakeNode | null = null;
  sourceDisconnected = false;
  failModule = false;

  constructor(readonly sampleRate = 48_000) {}

  readonly audioWorklet = {
    addModule: async (url: string) => {
      if (this.failModule) throw new Error('module failed');
      this.modules.push(url);
    },
  };

  createMediaStreamSource() {
    return {
      connect: (node: FakeNode) => {
        this.connected = node;
      },
      disconnect: () => {
        this.sourceDisconnected = true;
      },
    };
  }

  async resume() {
    this.state = 'running';
  }

  async close() {
    this.state = 'closed';
  }
}

function environment(failure: Error | null = null) {
  const track = new FakeTrack('usb');
  const requests: MediaStreamConstraints[] = [];
  const contexts: FakeContext[] = [];
  const nodes: FakeNode[] = [];
  const env: CaptureEnvironment<FakeContext, FakeNode> = {
    getUserMedia: async (constraints) => {
      requests.push(constraints);
      if (failure) throw failure;
      return fakeStream(track);
    },
    createContext: () => {
      const context = new FakeContext();
      contexts.push(context);
      return context;
    },
    createNode: (_context, name, options) => {
      expect(name).toBe('tracemate-capture');
      const node = new FakeNode(options);
      nodes.push(node);
      return node;
    },
    workletUrl: '/assets/capture.worklet.js',
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  };
  return { env, track, requests, contexts, nodes };
}

describe('recording capture', () => {
  it('asks for the chosen device only, audio only, with processing off', () => {
    expect(captureConstraints('usb')).toEqual({
      audio: {
        deviceId: { exact: 'usb' },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: { ideal: 1 },
      },
      video: false,
    });
  });

  it('streams worklet batches and delivers the tail before a flushed stop', async () => {
    const { env, track, requests, contexts, nodes } = environment();
    const samples: Int16Array[] = [];
    const capture = await openCapture('usb', env, {
      onSamples: (batch) => samples.push(batch),
      onEnded: vi.fn(),
    });

    expect(requests).toEqual([captureConstraints('usb')]);
    expect(contexts[0]?.modules).toEqual(['/assets/capture.worklet.js']);
    expect(nodes[0]?.options).toMatchObject({
      numberOfOutputs: 0,
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: { inputRate: 48_000, batchSamples: 1_600 },
    });
    expect(contexts[0]?.connected).toBe(nodes[0]);
    expect(capture.inputRate).toBe(48_000);

    nodes[0]!.emit({ type: 'samples', samples: Int16Array.from([1, 2]) });
    nodes[0]!.emit({ type: 'samples', samples: [3] });
    nodes[0]!.emit('noise');
    await capture.stop({ flush: true });

    expect(samples).toEqual([
      Int16Array.from([1, 2]),
      Int16Array.from([7, 8, 9]),
    ]);
    expect(nodes[0]?.commands).toEqual([{ type: 'flush' }]);
    expect(track.stopped).toBe(true);
    expect(nodes[0]?.disconnected).toBe(true);
    expect(contexts[0]?.state).toBe('closed');
  });

  it('reports how long ago the first sample was processed, however late the message is read (REC-01)', async () => {
    const { env, contexts, nodes } = environment();
    const onSamples = vi.fn();
    const capture = await openCapture('usb', env, {
      onSamples,
      onEnded: vi.fn(),
    });
    // The page was busy: 450 ms of audio passed since that sample.
    contexts[0]!.currentTime = 2.45;
    const samples = Int16Array.from([1]);
    nodes[0]!.emit({ type: 'samples', samples, startTime: 2 });
    nodes[0]!.emit({ type: 'samples', samples });
    nodes[0]!.emit({ type: 'samples', samples, startTime: 3 });
    nodes[0]!.emit({ type: 'samples', samples, startTime: Number.NaN });
    expect(onSamples.mock.calls).toEqual([
      [samples, 450],
      [samples],
      // Never a time in the future or a broken one.
      [samples],
      [samples],
    ]);
    await capture.stop();
  });

  it('gives up waiting for a silent worklet after the flush timeout', async () => {
    vi.useFakeTimers();
    try {
      const { env, nodes, track } = environment();
      const capture = await openCapture('usb', env, {
        onSamples: vi.fn(),
        onEnded: vi.fn(),
      });
      nodes[0]!.answerFlush = false;
      const stopping = expect(capture.stop({ flush: true })).rejects.toThrow(
        'did not return the final samples',
      );
      await vi.advanceTimersByTimeAsync(flushTimeoutMs);
      await stopping;
      expect(track.stopped).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports an unplugged device once and not after a stop', async () => {
    const { env, track } = environment();
    const onEnded = vi.fn();
    const capture = await openCapture('usb', env, {
      onSamples: vi.fn(),
      onEnded,
    });
    track.end();
    expect(onEnded).toHaveBeenCalledExactlyOnceWith('device-lost');
    await capture.stop();
    track.end();
    expect(onEnded).toHaveBeenCalledOnce();
  });

  it('reports a worklet failure as a capture failure', async () => {
    const { env, nodes } = environment();
    const onEnded = vi.fn();
    await openCapture('usb', env, { onSamples: vi.fn(), onEnded });
    nodes[0]!.onprocessorerror?.({} as ErrorEvent);
    expect(onEnded).toHaveBeenCalledWith('capture-failed');
  });

  it('releases the microphone when the worklet cannot load', async () => {
    const { env, track, contexts } = environment();
    const createContext = env.createContext;
    env.createContext = () => {
      const context = createContext();
      context.failModule = true;
      return context;
    };
    await expect(
      openCapture('usb', env, { onSamples: vi.fn(), onEnded: vi.fn() }),
    ).rejects.toThrow('module failed');
    expect(track.stopped).toBe(true);
    expect(contexts[0]?.state).toBe('closed');
  });
});

const activeSnapshot: RecorderSnapshot = {
  ...idleRecorderSnapshot,
  status: 'recording',
  captureGeneration: 1,
  session: {
    sessionId,
    participantId,
    startedAt: null,
    clockUncertaintyMs: null,
    chunkDurationMs: 10_000,
  },
};

function fakeBridge() {
  let listener: ((snapshot: RecorderSnapshot) => void) | null = null;
  const appended: Int16Array[] = [];
  let state = idleRecorderSnapshot;
  const bridge = {
    getRecorderState: vi.fn(async () => state),
    startRecording: vi.fn(async () => {
      state = activeSnapshot;
      return {
        ok: true as const,
        value: {
          sessionId,
          sampleRate: 16_000 as const,
          chunkDurationMs: 10_000,
          snapshot: state,
        },
      };
    }),
    appendRecordingAudio: vi.fn(
      async (_id: string, _generation: number, samples: Int16Array) => {
        appended.push(samples);
        return true;
      },
    ),
    stopRecording: vi.fn(async () => ({
      ok: true as const,
      value: {
        ...idleRecorderSnapshot,
        chunksSaved: 2,
        stopReason: 'user' as const,
      },
    })),
    onRecorderStateChanged: vi.fn(
      (next: (snapshot: RecorderSnapshot) => void) => {
        listener = next;
        return () => {
          listener = null;
        };
      },
    ),
  } satisfies RecorderControllerBridge;
  return {
    bridge,
    appended,
    push: (snapshot: RecorderSnapshot) => {
      state = snapshot;
      listener?.(snapshot);
    },
  };
}

describe('renderer recorder controller', () => {
  function setup(failure: Error | null = null) {
    const media = environment(failure);
    const fake = fakeBridge();
    const openCaptureSpy = vi.fn(
      (deviceId: string, handlers, signal: AbortSignal) =>
        openCapture(deviceId, media.env, handlers, signal),
    );
    const controller = createRecorderController({
      bridge: fake.bridge,
      openCapture: openCaptureSpy,
    });
    return { ...media, ...fake, controller, openCaptureSpy };
  }

  it('opens the microphone only after main accepts the session', async () => {
    const { controller, bridge, requests, openCaptureSpy } = setup();
    bridge.startRecording.mockResolvedValueOnce({
      ok: false,
      error: {
        kind: 'forbidden',
        message:
          'TraceMate records only after you agree to recording for this meeting.',
      },
    } as never);
    await controller.start(participantId, 'usb');
    expect(openCaptureSpy).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    expect(controller.getState()).toMatchObject({
      phase: 'idle',
      error:
        'TraceMate records only after you agree to recording for this meeting.',
    });
  });

  it('forwards samples in order and seals the session on Stop', async () => {
    const { controller, bridge, nodes, appended, track } = setup();
    await controller.start(participantId, 'usb');
    expect(bridge.startRecording).toHaveBeenCalledWith({
      participantId,
      deviceId: 'usb',
    });
    expect(controller.getState().phase).toBe('recording');

    nodes[0]!.emit({ type: 'samples', samples: Int16Array.from([1]) });
    nodes[0]!.emit({ type: 'samples', samples: Int16Array.from([2]) });
    await vi.waitFor(() =>
      expect(appended).toEqual([Int16Array.from([1]), Int16Array.from([2])]),
    );
    await controller.stop();
    expect(appended).toHaveLength(2);
    expect(bridge.stopRecording).toHaveBeenCalledWith({
      sessionId,
      reason: 'user',
    });
    expect(
      bridge.appendRecordingAudio.mock.invocationCallOrder.at(-1),
    ).toBeLessThan(bridge.stopRecording.mock.invocationCallOrder[0]!);
    expect(track.stopped).toBe(true);
    expect(controller.getState()).toMatchObject({
      phase: 'idle',
      snapshot: { chunksSaved: 2 },
    });
  });

  it.each(['rejected', 'failed', 'stalled'] as const)(
    'releases input and stops when audio delivery is %s',
    async (mode) => {
      const { controller, bridge, nodes, track } = setup();
      if (mode === 'rejected')
        bridge.appendRecordingAudio.mockResolvedValueOnce(false);
      if (mode === 'failed')
        bridge.appendRecordingAudio.mockRejectedValueOnce(
          new Error('IPC lost'),
        );
      if (mode === 'stalled')
        bridge.appendRecordingAudio.mockImplementationOnce(
          () => new Promise(() => undefined),
        );
      await controller.start(participantId, 'usb');
      nodes[0]!.emit({ type: 'samples', samples: Int16Array.from([1]) });
      nodes[0]!.emit({ type: 'samples', samples: Int16Array.from([2]) });
      await vi.waitFor(() => expect(controller.getState().phase).toBe('idle'), {
        timeout: 2_500,
      });
      expect(track.stopped).toBe(true);
      expect(bridge.appendRecordingAudio).toHaveBeenCalledTimes(1);
      expect(bridge.stopRecording).toHaveBeenCalledWith({
        sessionId,
        reason: 'audio-delivery-failed',
        captureGeneration: 1,
      });
      expect(controller.getState().error).toMatch(/could not be delivered/u);
    },
  );

  it('releases capture without flushing when authorization is lost', async () => {
    const { controller, bridge, track } = setup();
    await controller.start(participantId, 'usb');
    controller.interrupt();
    await vi.waitFor(() => expect(controller.getState().phase).toBe('idle'));
    expect(track.stopped).toBe(true);
    expect(bridge.appendRecordingAudio).not.toHaveBeenCalled();
  });

  it('discards old worklet callbacks and a late rejection across a pause', async () => {
    const { controller, bridge, push, openCaptureSpy, track } = setup();
    const delivery = deferred<boolean>();
    bridge.appendRecordingAudio.mockReturnValueOnce(delivery.promise);
    await controller.start(participantId, 'usb');
    const before = openCaptureSpy.mock.calls[0]![1];
    before.onSamples(Int16Array.from([1]));
    await vi.waitFor(() =>
      expect(bridge.appendRecordingAudio).toHaveBeenCalledOnce(),
    );
    before.onSamples(Int16Array.from([2]));
    // Main pauses on a detected mute and resumes in a new generation.
    push({
      ...activeSnapshot,
      status: 'paused',
      captureGeneration: null,
      pauseReason: 'mute_detected',
    });
    expect(track.stopped).toBe(true);
    expect(controller.getState().phase).toBe('paused');
    before.onSamples(Int16Array.from([3]));
    push({ ...activeSnapshot, captureGeneration: 2 });
    delivery.resolve(false);
    await vi.waitFor(() => expect(openCaptureSpy).toHaveBeenCalledTimes(2));
    before.onEnded('device-lost');
    const after = openCaptureSpy.mock.calls[1]![1];
    after.onSamples(Int16Array.from([4]));
    await vi.waitFor(() =>
      expect(bridge.appendRecordingAudio.mock.calls).toEqual([
        [sessionId, 1, Int16Array.from([1])],
        [sessionId, 2, Int16Array.from([4])],
      ]),
    );
    expect(bridge.stopRecording).not.toHaveBeenCalled();
    await controller.dispose();
  });

  it('tells main when the first sample was processed on the laptop clock (REC-01)', async () => {
    const { controller, bridge, openCaptureSpy } = setup();
    vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    try {
      await controller.start(participantId, 'usb');
      const { onSamples } = openCaptureSpy.mock.calls[0]![1];
      onSamples(Int16Array.from([1]), 120.4);
      // The send waits its turn; the time it carries does not move.
      vi.setSystemTime(1_000_500);
      onSamples(Int16Array.from([2]));
      await vi.waitFor(() =>
        expect(bridge.appendRecordingAudio.mock.calls).toEqual([
          [sessionId, 1, Int16Array.from([1]), 999_880],
          [sessionId, 1, Int16Array.from([2])],
        ]),
      );
    } finally {
      vi.useRealTimers();
    }
    await controller.dispose();
  });

  it('sends terminal Stop even when an outdated device failure is awaiting its response', async () => {
    const { controller, bridge, push, openCaptureSpy } = setup();
    const failure =
      deferred<Awaited<ReturnType<typeof bridge.stopRecording>>>();
    bridge.stopRecording.mockReturnValueOnce(failure.promise);
    await controller.start(participantId, 'usb');
    openCaptureSpy.mock.calls[0]![1].onEnded('device-lost');
    push({
      ...activeSnapshot,
      status: 'paused',
      captureGeneration: null,
      pauseReason: 'mute_detected',
    });
    push({ ...activeSnapshot, captureGeneration: 2 });
    await vi.waitFor(() => expect(openCaptureSpy).toHaveBeenCalledTimes(2));
    await controller.stop();
    failure.resolve({
      ok: true,
      value: { ...idleRecorderSnapshot, chunksSaved: 2, stopReason: 'user' },
    });
    expect(bridge.stopRecording.mock.calls).toEqual([
      [{ sessionId, reason: 'device-lost', captureGeneration: 1 }],
      [{ sessionId, reason: 'user' }],
    ]);
    expect(controller.getState().phase).toBe('idle');
  });

  it('keeps the renderer stopped while a reconnecting snapshot races manual Stop', async () => {
    const { controller, bridge, push, openCaptureSpy, track } = setup();
    const pending =
      deferred<Awaited<ReturnType<typeof bridge.stopRecording>>>();
    bridge.stopRecording.mockReturnValueOnce(pending.promise);
    await controller.start(participantId, 'usb');
    const stopped = controller.stop();
    push({
      ...activeSnapshot,
      status: 'paused',
      captureGeneration: null,
      pauseReason: 'authorization_unavailable',
      reconnecting: true,
    });
    push({ ...activeSnapshot, captureGeneration: 2 });
    expect(controller.getState().phase).toBe('stopping');
    expect(track.stopped).toBe(true);
    expect(openCaptureSpy).toHaveBeenCalledOnce();
    pending.resolve({
      ok: true,
      value: { ...idleRecorderSnapshot, chunksSaved: 2, stopReason: 'user' },
    });
    await stopped;
    expect(controller.getState().phase).toBe('idle');
  });

  it('stops with device-lost when the microphone is unplugged', async () => {
    const { controller, bridge, track } = setup();
    await controller.start(participantId, 'usb');
    track.end();
    await vi.waitFor(() => expect(controller.getState().phase).toBe('idle'));
    expect(bridge.stopRecording).toHaveBeenCalledWith({
      sessionId,
      reason: 'device-lost',
      captureGeneration: 1,
    });
  });

  it('closes the main session when the device cannot open', async () => {
    const denied = Object.assign(new Error('denied'), {
      name: 'NotAllowedError',
    });
    const { controller, bridge } = setup(denied);
    await controller.start(participantId, 'usb');
    expect(bridge.stopRecording).toHaveBeenCalledWith({
      sessionId,
      reason: 'capture-failed',
      captureGeneration: 1,
    });
    expect(controller.getState().phase).toBe('idle');
    expect(controller.getState().error).toMatch(/blocked/u);
  });

  it('releases the microphone when main ends the session on its own', async () => {
    const { controller, bridge, push, track } = setup();
    await controller.start(participantId, 'usb');
    push({
      ...idleRecorderSnapshot,
      session: {
        sessionId,
        participantId,
        startedAt: null,
        clockUncertaintyMs: null,
        chunkDurationMs: 10_000,
      },
      stopReason: 'storage-failed',
      error: { kind: 'storage', message: 'disk' },
    });
    await vi.waitFor(() => expect(controller.getState().phase).toBe('idle'));
    expect(track.stopped).toBe(true);
    expect(bridge.stopRecording).not.toHaveBeenCalled();
  });

  it('stops recording and releases the microphone on dispose', async () => {
    const { controller, bridge, track } = setup();
    await controller.start(participantId, 'usb');
    await controller.dispose();
    expect(track.stopped).toBe(true);
    expect(bridge.stopRecording).toHaveBeenCalledWith({
      sessionId,
      reason: 'user',
    });
    await controller.start(participantId, 'usb');
    expect(bridge.startRecording).toHaveBeenCalledOnce();
  });
});
