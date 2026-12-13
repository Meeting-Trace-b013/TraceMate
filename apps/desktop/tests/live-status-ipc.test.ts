import { describe, expect, it, vi } from 'vitest';
import * as bridgeModule from '../src/bridge';
import { registerTrustedHandlers } from '../src/main/account-ipc';
import { createLiveStatusHandlers } from '../src/main/live-status/live-status-ipc';
import { isTrustedIpcSender } from '../src/main/permissions';
import { createRendererBroadcaster } from '../src/main/recorder/recorder-ipc';
import { meetingId } from './fakes/api';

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

function setup() {
  const poller = { watch: vi.fn(), unwatch: vi.fn() };
  const registered: Record<
    string,
    (event: { senderFrame: unknown }, ...a: unknown[]) => unknown
  > = {};
  const main = { url: rendererUrl };
  registerTrustedHandlers(
    { handle: (channel, listener) => void (registered[channel] = listener) },
    createLiveStatusHandlers(poller),
    (event: { senderFrame: unknown }) => {
      if (
        !isTrustedIpcSender(
          event.senderFrame as never,
          main as never,
          rendererUrl,
        )
      )
        throw new Error('This renderer cannot do that.');
    },
  );
  return { poller, registered, main };
}

describe('live status IPC', () => {
  it('watches exactly one meeting ID and unwatches with no arguments', async () => {
    const { poller, registered, main } = setup();
    const event = { senderFrame: main };
    await expect(
      registered[bridgeModule.watchLiveStatusChannel]!(event, meetingId),
    ).resolves.toEqual({ ok: true, value: null });
    expect(poller.watch).toHaveBeenCalledWith(meetingId);
    await expect(
      registered[bridgeModule.unwatchLiveStatusChannel]!(event),
    ).resolves.toEqual({ ok: true, value: null });
    expect(poller.unwatch).toHaveBeenCalledTimes(1);
  });

  it('rejects anything but a meeting ID before the poller runs', async () => {
    const { poller, registered, main } = setup();
    const event = { senderFrame: main };
    for (const args of [
      [],
      [null],
      ['not-a-uuid'],
      [{ meetingId }],
      [meetingId, 'extra'],
      [`${meetingId}/../users`],
    ])
      await expect(
        registered[bridgeModule.watchLiveStatusChannel]!(event, ...args),
      ).resolves.toMatchObject({ ok: false, error: { kind: 'invalid-input' } });
    await expect(
      registered[bridgeModule.unwatchLiveStatusChannel]!(event, meetingId),
    ).resolves.toMatchObject({ ok: false });
    expect(poller.watch).not.toHaveBeenCalled();
    expect(poller.unwatch).not.toHaveBeenCalled();
  });

  it('refuses an untrusted sender or a subframe before touching the poller', () => {
    const { poller, registered, main } = setup();
    const foreign = { senderFrame: { url: 'https://evil.example/' } };
    const subframe = {
      senderFrame: { url: rendererUrl, parent: main },
    };
    for (const event of [foreign, subframe, { senderFrame: null }]) {
      expect(() =>
        registered[bridgeModule.watchLiveStatusChannel]!(event, meetingId),
      ).toThrow(/cannot/u);
      expect(() =>
        registered[bridgeModule.unwatchLiveStatusChannel]!(event),
      ).toThrow(/cannot/u);
    }
    expect(poller.watch).not.toHaveBeenCalled();
    expect(poller.unwatch).not.toHaveBeenCalled();
  });

  it('pushes rows only to the trusted renderer', () => {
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
    const snapshot = {
      meetingId,
      state: 'loading',
      rows: [],
      lastUpdatedAt: null,
    };
    broadcast(bridgeModule.liveStatusChangedChannel, snapshot);
    expect(trusted.send).toHaveBeenCalledWith(
      bridgeModule.liveStatusChangedChannel,
      snapshot,
    );
    expect(foreign.send).not.toHaveBeenCalled();
  });

  it('passes through the preload bridge with only the meeting ID', async () => {
    await import('../src/preload/index');
    const exposed = electron.exposeInMainWorld.mock.calls.at(
      -1,
    )?.[1] as bridgeModule.DesktopBridge;
    electron.invoke.mockClear();
    await exposed.watchLiveStatus(meetingId);
    await exposed.unwatchLiveStatus();
    expect(electron.invoke.mock.calls).toEqual([
      [bridgeModule.watchLiveStatusChannel, meetingId],
      [bridgeModule.unwatchLiveStatusChannel],
    ]);
    const listener = vi.fn();
    const off = exposed.onLiveStatusChanged(listener);
    const [channel, forward] = electron.on.mock.calls.at(-1)!;
    expect(channel).toBe(bridgeModule.liveStatusChangedChannel);
    // The listener gets the snapshot only, never the IPC event.
    (forward as (event: unknown, payload: unknown) => void)(
      { sender: 'event-object' },
      { state: 'live' },
    );
    expect(listener).toHaveBeenCalledWith({ state: 'live' });
    off();
    expect(electron.removeListener).toHaveBeenCalledWith(
      bridgeModule.liveStatusChangedChannel,
      forward,
    );
    expect(() => exposed.onLiveStatusChanged(undefined as never)).toThrow(
      /listener/u,
    );
  });
});
