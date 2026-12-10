import { afterEach, describe, expect, it, vi } from 'vitest';
import * as bridgeModule from '../src/bridge';
import {
  pairingCodeClipboardMs,
  type BrowserExtensionStatus,
} from '../src/browser-extension';
import { registerTrustedHandlers } from '../src/main/account-ipc';
import {
  createBrowserExtensionBroadcaster,
  createBrowserExtensionHandlers,
} from '../src/main/mute/browser-extension-ipc';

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

const code = `TM1.47615.${'Q'.repeat(43)}`;
const status: BrowserExtensionStatus = {
  link: 'running',
  connected: true,
  meeting: 'in-call',
  lastSeenAt: 1,
};
const rendererUrl = 'file:///app/out/renderer/index.html';

function setup(pairingCode: string | null = code) {
  let clip = '';
  const clipboard = {
    writeText: vi.fn((text: string) => {
      clip = text;
    }),
    readText: vi.fn(async () => clip),
    clear: vi.fn(() => {
      clip = '';
    }),
  };
  const handlers = createBrowserExtensionHandlers({
    status: () => status,
    pairingCode: () => pairingCode,
    clipboard,
  });
  return {
    handlers,
    clipboard,
    clip: () => clip,
    setClip: (text: string) => {
      clip = text;
    },
  };
}

describe('browser extension IPC', () => {
  afterEach(() => vi.useRealTimers());

  it('returns the status without any token', async () => {
    const { handlers } = setup();
    const value = await handlers[bridgeModule.getBrowserExtensionChannel]!();
    expect(value).toEqual(status);
    expect(JSON.stringify(value)).not.toContain('Q'.repeat(43));
  });

  it('copies the pairing code in main and returns no code to the renderer', async () => {
    const { handlers, clip } = setup();
    const result =
      await handlers[bridgeModule.copyExtensionPairingCodeChannel]!();
    expect(result).toEqual({ ok: true, value: null });
    expect(clip()).toBe(code);
  });

  it('clears the code from the clipboard after a minute unless it changed', async () => {
    vi.useFakeTimers();
    const first = setup();
    await first.handlers[bridgeModule.copyExtensionPairingCodeChannel]!();
    await vi.advanceTimersByTimeAsync(pairingCodeClipboardMs);
    expect(first.clipboard.clear).toHaveBeenCalledOnce();

    const second = setup();
    await second.handlers[bridgeModule.copyExtensionPairingCodeChannel]!();
    second.setClip('something the user copied later');
    await vi.advanceTimersByTimeAsync(pairingCodeClipboardMs);
    expect(second.clipboard.clear).not.toHaveBeenCalled();
  });

  it('explains when the link is not running', async () => {
    const { handlers, clipboard } = setup(null);
    await expect(
      handlers[bridgeModule.copyExtensionPairingCodeChannel]!(),
    ).resolves.toMatchObject({ ok: false, error: { kind: 'configuration' } });
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it('refuses untrusted senders before the handler runs', async () => {
    const { handlers, clipboard } = setup();
    type Event = { trusted: boolean };
    const registered = new Map<
      string,
      (event: Event, ...args: unknown[]) => unknown
    >();
    registerTrustedHandlers<Event>(
      { handle: (channel, listener) => registered.set(channel, listener) },
      handlers,
      (event, action) => {
        if (!event.trusted) throw new Error(`This renderer cannot ${action}.`);
      },
    );
    const copy = registered.get(bridgeModule.copyExtensionPairingCodeChannel)!;
    await expect((async () => copy({ trusted: false }))()).rejects.toThrow(
      /cannot/u,
    );
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it('broadcasts status only to the app renderer', () => {
    const trusted = {
      isDestroyed: () => false,
      getURL: () => rendererUrl,
      send: vi.fn(),
    };
    const navigated = {
      isDestroyed: () => false,
      getURL: () => 'https://evil.example/',
      send: vi.fn(),
    };
    const destroyed = {
      isDestroyed: () => true,
      getURL: () => rendererUrl,
      send: vi.fn(),
    };
    createBrowserExtensionBroadcaster(
      () => [trusted, navigated, destroyed],
      rendererUrl,
    )(status);
    expect(trusted.send).toHaveBeenCalledWith(
      bridgeModule.browserExtensionChangedChannel,
      status,
    );
    expect(navigated.send).not.toHaveBeenCalled();
    expect(destroyed.send).not.toHaveBeenCalled();
  });

  it('exposes three typed preload methods and passes only the payload', async () => {
    await import('../src/preload/index');
    const bridge = electron.exposeInMainWorld.mock
      .calls[0]![1] as bridgeModule.DesktopBridge;
    await bridge.getBrowserExtension();
    expect(electron.invoke).toHaveBeenLastCalledWith(
      bridgeModule.getBrowserExtensionChannel,
    );
    await bridge.copyExtensionPairingCode();
    expect(electron.invoke).toHaveBeenLastCalledWith(
      bridgeModule.copyExtensionPairingCodeChannel,
    );
    const listener = vi.fn();
    const unsubscribe = bridge.onBrowserExtensionChanged(listener);
    const [channel, forward] = electron.on.mock.calls.at(-1)!;
    expect(channel).toBe(bridgeModule.browserExtensionChangedChannel);
    forward({ sender: 'event object' }, status);
    expect(listener).toHaveBeenCalledWith(status);
    unsubscribe();
    expect(electron.removeListener).toHaveBeenCalledWith(channel, forward);
  });
});
