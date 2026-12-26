import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as bridgeModule from '../src/bridge';
import type { DesktopBridge } from '../src/bridge';
import { registerTrustedHandlers } from '../src/main/account-ipc';
import { isTrustedIpcSender } from '../src/main/permissions';
import {
  createRecorderHandlers,
  createRendererBroadcaster,
  readAudioBatch,
  readStartRecordingInput,
  readStopRecordingInput,
  toRendererChunk,
  type RendererTarget,
} from '../src/main/recorder/recorder-ipc';
import type {
  RecorderService,
  SavedRecordingChunk,
} from '../src/main/recorder/recorder-service';
import { idleRecorderSnapshot } from '../src/recorder';
import { participantId } from './fakes/api';

const electron = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(async (...args: unknown[]): Promise<unknown> => args),
  on: vi.fn(),
  removeListener: vi.fn(),
}));

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: {
    invoke: electron.invoke,
    on: electron.on,
    removeListener: electron.removeListener,
  },
}));

const rendererUrl = 'file:///app/out/renderer/index.html';
const sessionId = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

function fakeRecorder() {
  const recorder: RecorderService = {
    checkCaptureGap: vi.fn(),
    clockPending: vi.fn(() => null),
    confirmCapture: vi.fn(),
    policySnapshot: vi.fn(),
    goOffline: vi.fn(),
    goOnline: vi.fn(),
    forgetLastSession: vi.fn(),
    snapshot: vi.fn(() => idleRecorderSnapshot),
    subscribe: vi.fn(() => () => undefined),
    onChunkSaved: vi.fn(() => () => undefined),
    start: vi.fn(async () => ({
      ok: true as const,
      value: {
        sessionId,
        sampleRate: 16_000 as const,
        chunkDurationMs: 10_000,
        snapshot: idleRecorderSnapshot,
      },
    })),
    append: vi.fn(() => true),
    stop: vi.fn(async () => idleRecorderSnapshot),
  };
  return recorder;
}

describe('recorder IPC validation', () => {
  it('accepts a participant UUID and an opaque printable device ID', () => {
    expect(
      readStartRecordingInput({ participantId, deviceId: 'default' }),
    ).toEqual({ participantId, deviceId: 'default' });
    expect(
      readStartRecordingInput({ participantId, deviceId: 'a'.repeat(64) }),
    ).toBeDefined();
  });

  it.each([
    null,
    'start',
    [],
    {},
    { participantId },
    { participantId: 'not-a-uuid', deviceId: 'default' },
    { participantId, deviceId: '' },
    { participantId, deviceId: 'x'.repeat(257) },
    { participantId, deviceId: 'line\nbreak' },
    { participantId, deviceId: 'unicodé' },
    { participantId, deviceId: 7 },
    { participantId, deviceId: 'default', path: '/tmp' },
  ])('refuses the start payload %j', (value) => {
    expect(readStartRecordingInput(value)).toBeUndefined();
  });

  it('accepts only the stop reasons a renderer may give', () => {
    expect(readStopRecordingInput({ sessionId, reason: 'user' })).toEqual({
      sessionId,
      reason: 'user',
    });
    for (const reason of ['device-lost', 'capture-failed']) {
      expect(readStopRecordingInput({ sessionId, reason })).toBeUndefined();
      const input = { sessionId, reason, captureGeneration: 1 };
      expect(readStopRecordingInput(input)).toEqual(input);
    }
    for (const value of [
      { sessionId, reason: 'storage-failed' },
      { sessionId, reason: 'app-quit' },
      { sessionId: sessionId.toUpperCase(), reason: 'user' },
      { sessionId: '../x', reason: 'user' },
      { sessionId, reason: 'user', extra: true },
      { reason: 'user' },
    ]) {
      expect(readStopRecordingInput(value)).toBeUndefined();
    }
  });

  it('accepts one to 16,000 samples as an Int16Array and copies them', () => {
    const samples = Int16Array.from([1, -2, 3]);
    const batch = readAudioBatch(samples);
    expect(batch).toEqual(samples);
    expect(batch).not.toBe(samples);
    expect(readAudioBatch(new Int16Array(16_000))).toHaveLength(16_000);
  });

  it.each([
    ['an empty batch', new Int16Array(0)],
    ['more than one second', new Int16Array(16_001)],
    ['bytes', new Uint8Array(4)],
    ['float samples', new Float32Array(4)],
    ['a plain array', [1, 2, 3]],
    ['an ArrayBuffer', new ArrayBuffer(8)],
    ['a string', 'AAAA'],
  ])('refuses %s as audio', (_name, value) => {
    expect(readAudioBatch(value)).toBeUndefined();
  });
});

describe('recorder handlers', () => {
  it('passes valid requests to the recorder', async () => {
    const recorder = fakeRecorder();
    const handlers = createRecorderHandlers(recorder);
    await expect(
      handlers[bridgeModule.getRecorderStateChannel]?.(),
    ).resolves.toBe(idleRecorderSnapshot);
    await expect(
      handlers[bridgeModule.startRecordingChannel]?.({
        participantId,
        deviceId: 'default',
      }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      handlers[bridgeModule.appendRecordingAudioChannel]?.(
        sessionId,
        1,
        new Int16Array(1_600),
      ),
    ).resolves.toBe(true);
    await expect(
      handlers[bridgeModule.stopRecordingChannel]?.({
        sessionId,
        reason: 'device-lost',
        captureGeneration: 1,
      }),
    ).resolves.toEqual({ ok: true, value: idleRecorderSnapshot });
    expect(recorder.stop).toHaveBeenCalledWith('device-lost', sessionId, 1);
  });

  it('passes on when the first sample was processed, and drops a value that is no time (REC-01)', async () => {
    const recorder = fakeRecorder();
    const append =
      createRecorderHandlers(recorder)[
        bridgeModule.appendRecordingAudioChannel
      ]!;
    const samples = new Int16Array(16);
    await append(sessionId, 1, samples, 1_790_000_000_123);
    for (const value of ['now', Number.NaN, -1, 1.5, {}, undefined])
      await expect(append(sessionId, 1, samples, value)).resolves.toBe(true);
    expect(vi.mocked(recorder.append).mock.calls.map((call) => call[3])).toEqual(
      [1_790_000_000_123, ...Array(6).fill(undefined)],
    );
  });

  it('refuses malformed requests without touching the recorder', async () => {
    const recorder = fakeRecorder();
    const handlers = createRecorderHandlers(recorder);
    await expect(
      handlers[bridgeModule.startRecordingChannel]?.({ participantId }),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'invalid-input' } });
    await expect(
      handlers[bridgeModule.stopRecordingChannel]?.({
        sessionId,
        reason: 'storage-failed',
      }),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'invalid-input' } });
    for (const [id, samples] of [
      [sessionId, new Float32Array(16)],
      [sessionId, new Int16Array(16_001)],
      ['not-a-session', new Int16Array(16)],
      [42, new Int16Array(16)],
    ]) {
      await expect(
        handlers[bridgeModule.appendRecordingAudioChannel]?.(id, 1, samples),
      ).resolves.toBe(false);
    }
    expect(recorder.start).not.toHaveBeenCalled();
    expect(recorder.append).not.toHaveBeenCalled();
    expect(recorder.stop).not.toHaveBeenCalled();
  });

  it('offers no channel that reads files, sets consent or names a path', () => {
    expect(Object.keys(createRecorderHandlers(fakeRecorder()))).toEqual([
      bridgeModule.getRecorderStateChannel,
      bridgeModule.startRecordingChannel,
      bridgeModule.appendRecordingAudioChannel,
      bridgeModule.stopRecordingChannel,
    ]);
  });
});

describe('recorder sender validation', () => {
  type Frame = { url: string };
  type FakeEvent = { senderFrame: Frame; sender: { mainFrame: Frame } };

  function setup() {
    const recorder = fakeRecorder();
    const listeners = new Map<
      string,
      (event: FakeEvent, ...args: unknown[]) => unknown
    >();
    registerTrustedHandlers<FakeEvent>(
      { handle: (channel, listener) => listeners.set(channel, listener) },
      createRecorderHandlers(recorder),
      (event, action) => {
        if (
          !isTrustedIpcSender(
            event.senderFrame as never,
            event.sender.mainFrame as never,
            rendererUrl,
          )
        ) {
          throw new Error(`This renderer cannot ${action}.`);
        }
      },
    );
    return { recorder, listeners };
  }

  it('serves the app renderer main frame', async () => {
    const { recorder, listeners } = setup();
    const frame = { url: rendererUrl };
    await expect(
      listeners.get(bridgeModule.appendRecordingAudioChannel)?.(
        { senderFrame: frame, sender: { mainFrame: frame } },
        sessionId,
        1,
        new Int16Array(160),
      ),
    ).resolves.toBe(true);
    expect(recorder.append).toHaveBeenCalledOnce();
  });

  it('looks up where the Host’s recording ended only for a stop from the window', async () => {
    const recorder = { stop: vi.fn(), snapshot: () => idleRecorderSnapshot };
    const end = async () => ({ kind: 'live' as const });
    const stop = createRecorderHandlers(
      recorder as unknown as RecorderService,
      undefined,
      () => end,
    )[bridgeModule.stopRecordingChannel]!;
    await stop({ sessionId, reason: 'user' });
    expect(recorder.stop).toHaveBeenLastCalledWith(
      'user',
      sessionId,
      undefined,
      end,
    );
    await stop({ sessionId, reason: 'device-lost', captureGeneration: 1 });
    expect(recorder.stop).toHaveBeenLastCalledWith('device-lost', sessionId, 1);
  });

  it('refuses subframes and other documents before reaching the recorder', () => {
    const { recorder, listeners } = setup();
    const main = { url: rendererUrl };
    const evil = { url: 'https://evil.example/' };
    const args = {
      [bridgeModule.getRecorderStateChannel]: [],
      [bridgeModule.startRecordingChannel]: [
        { participantId, deviceId: 'default' },
      ],
      [bridgeModule.appendRecordingAudioChannel]: [
        sessionId,
        1,
        new Int16Array(160),
      ],
      [bridgeModule.stopRecordingChannel]: [{ sessionId, reason: 'user' }],
    };
    for (const [channel, values] of Object.entries(args)) {
      const listener = listeners.get(channel);
      expect(() =>
        listener?.(
          { senderFrame: { url: rendererUrl }, sender: { mainFrame: main } },
          ...values,
        ),
      ).toThrow(new RegExp(`cannot use ${channel}`, 'u'));
      expect(() =>
        listener?.(
          { senderFrame: evil, sender: { mainFrame: evil } },
          ...values,
        ),
      ).toThrow();
    }
    expect(recorder.snapshot).not.toHaveBeenCalled();
    expect(recorder.start).not.toHaveBeenCalled();
    expect(recorder.append).not.toHaveBeenCalled();
    expect(recorder.stop).not.toHaveBeenCalled();
  });
});

describe('recorder events', () => {
  function target(url: string, destroyed = false) {
    const sent: unknown[][] = [];
    const value: RendererTarget = {
      isDestroyed: () => destroyed,
      getURL: () => url,
      send: (...args) => sent.push(args),
    };
    return { value, sent };
  }

  it('sends only to live windows showing the app renderer, without file paths', () => {
    const saved: SavedRecordingChunk = {
      sessionId,
      sequence: 4,
      startOffsetMs: 40_000,
      durationMs: 10_000,
      sampleCount: 160_000,
      byteLength: 123_456,
      sha256: 'a'.repeat(64),
      path: 'C:\\Users\\someone\\AppData\\recordings\\000004.flac',
    };
    const app = target(`${rendererUrl}#/join`);
    const navigated = target('https://evil.example/');
    const closed = target(rendererUrl, true);
    createRendererBroadcaster(
      () => [app.value, navigated.value, closed.value],
      rendererUrl,
    )(bridgeModule.recordingChunkSavedChannel, toRendererChunk(saved));

    expect(app.sent).toHaveLength(1);
    const [channel, payload] = app.sent[0]!;
    expect(channel).toBe(bridgeModule.recordingChunkSavedChannel);
    expect(payload).not.toHaveProperty('path');
    expect(JSON.stringify(payload)).not.toContain('recordings');
    expect(navigated.sent).toEqual([]);
    expect(closed.sent).toEqual([]);
  });
});

describe('recorder preload', () => {
  beforeEach(() => {
    vi.resetModules();
    electron.exposeInMainWorld.mockClear();
    electron.invoke.mockClear();
    electron.on.mockClear();
    electron.removeListener.mockClear();
  });

  async function loadBridge(): Promise<DesktopBridge> {
    await import('../src/preload/index');
    return electron.exposeInMainWorld.mock.calls[0]?.[1] as DesktopBridge;
  }

  it('invokes the fixed recorder channels with the given arguments', async () => {
    const bridge = await loadBridge();
    const samples = new Int16Array(4);
    await bridge.getRecorderState();
    await bridge.startRecording({ participantId, deviceId: 'default' });
    await bridge.appendRecordingAudio(sessionId, 1, samples);
    await bridge.appendRecordingAudio(sessionId, 1, samples, 1_790);
    await bridge.stopRecording({ sessionId, reason: 'user' });
    expect(electron.invoke.mock.calls).toEqual([
      [bridgeModule.getRecorderStateChannel],
      [
        bridgeModule.startRecordingChannel,
        { participantId, deviceId: 'default' },
      ],
      [bridgeModule.appendRecordingAudioChannel, sessionId, 1, samples],
      [bridgeModule.appendRecordingAudioChannel, sessionId, 1, samples, 1_790],
      [bridgeModule.stopRecordingChannel, { sessionId, reason: 'user' }],
    ]);
  });

  it('forwards only the payload of recorder events and unsubscribes', async () => {
    const bridge = await loadBridge();
    const states = vi.fn();
    const chunks = vi.fn();
    const stopStates = bridge.onRecorderStateChanged(states);
    bridge.onRecordingChunkSaved(chunks);

    const [stateChannel, forwardState] = electron.on.mock.calls[0] as [
      string,
      (event: unknown, payload: unknown) => void,
    ];
    const [chunkChannel, forwardChunk] = electron.on.mock.calls[1] as [
      string,
      (event: unknown, payload: unknown) => void,
    ];
    expect(stateChannel).toBe(bridgeModule.recorderStateChangedChannel);
    expect(chunkChannel).toBe(bridgeModule.recordingChunkSavedChannel);

    forwardState({ sender: 'secret' }, idleRecorderSnapshot);
    forwardChunk({ sender: 'secret' }, { sequence: 0 });
    expect(states).toHaveBeenCalledWith(idleRecorderSnapshot);
    expect(chunks).toHaveBeenCalledWith({ sequence: 0 });

    stopStates();
    expect(electron.removeListener).toHaveBeenCalledWith(
      bridgeModule.recorderStateChangedChannel,
      forwardState,
    );
    expect(() =>
      bridge.onRecordingChunkSaved('nope' as unknown as () => void),
    ).toThrow(TypeError);
  });
});
