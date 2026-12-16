import { describe, expect, it, vi } from 'vitest';
import * as bridgeModule from '../src/bridge';
import { createRendererBroadcaster } from '../src/main/recorder/recorder-ipc';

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

describe('realtime signals over IPC (ADR 038)', () => {
  it('reach only the trusted renderer', () => {
    const trusted = {
      isDestroyed: () => false,
      getURL: () => rendererUrl,
      send: vi.fn(),
    };
    const foreign = {
      isDestroyed: () => false,
      getURL: () => 'https://evil.example/',
      send: vi.fn(),
    };
    const broadcast = createRendererBroadcaster(
      () => [trusted, foreign],
      rendererUrl,
    );
    const signal = {
      kind: 'signal',
      topic: 'meetings',
      projectId: null,
      meetingId: null,
    };
    broadcast(bridgeModule.realtimeSignalChannel, signal);
    expect(trusted.send).toHaveBeenCalledWith(
      bridgeModule.realtimeSignalChannel,
      signal,
    );
    expect(foreign.send).not.toHaveBeenCalled();
  });

  it('pass through the preload bridge as the payload only', async () => {
    await import('../src/preload/index');
    const exposed = electron.exposeInMainWorld.mock.calls.at(
      -1,
    )?.[1] as bridgeModule.DesktopBridge;
    const listener = vi.fn();
    const off = exposed.onRealtimeSignal(listener);
    const [channel, forward] = electron.on.mock.calls.at(-1)!;
    expect(channel).toBe(bridgeModule.realtimeSignalChannel);
    (forward as (event: unknown, payload: unknown) => void)(
      { sender: 'event-object' },
      { kind: 'resync' },
    );
    expect(listener).toHaveBeenCalledWith({ kind: 'resync' });
    off();
    expect(electron.removeListener).toHaveBeenCalledWith(
      bridgeModule.realtimeSignalChannel,
      forward,
    );
    expect(() => exposed.onRealtimeSignal(undefined as never)).toThrow(
      /listener/u,
    );
    // The renderer can listen. It has no call that opens the stream or reads a token.
    expect(
      Object.keys(exposed).filter((name) => /realtime/iu.test(name)),
    ).toEqual(['onRealtimeSignal']);
  });
});
