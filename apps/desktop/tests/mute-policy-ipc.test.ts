import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as bridgeModule from '../src/bridge';
import type { DesktopBridge } from '../src/bridge';
import { registerTrustedHandlers } from '../src/main/account-ipc';
import { isTrustedIpcSender } from '../src/main/permissions';
import { createRecordingPolicyController } from '../src/main/mute/policy-controller';
import {
  createPolicyBroadcaster,
  createRecordingPolicyHandlers,
  type PolicyTarget,
} from '../src/main/mute/policy-ipc';
import { createScriptedDetector } from '../src/main/mute/scripted-detector';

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

async function grantedController() {
  const zoom = createScriptedDetector({
    id: 'zoom',
    kind: 'desktop-meeting-app',
  });
  const controller = createRecordingPolicyController({
    detectors: [zoom],
    consent: 'granted',
  });
  await controller.start();
  zoom.report('unmuted', 'Mute');
  return { controller, zoom };
}

describe('recording policy handlers', () => {
  it('returns the current snapshot', async () => {
    const { controller } = await grantedController();
    const handlers = createRecordingPolicyHandlers(() => controller.snapshot());
    await expect(
      handlers[bridgeModule.getRecordingPolicyChannel]?.(),
    ).resolves.toBe(controller.snapshot());
  });

  it('offers no channel that sets consent, observations, an override or a manual Pause', async () => {
    const { controller } = await grantedController();
    // FR-040: recording pauses only automatically, so no Pause, Resume or
    // Stop intent reaches the policy from the renderer. ADR 042 removed the
    // unknown-state override, so only the read channel remains.
    expect(
      Object.keys(createRecordingPolicyHandlers(() => controller.snapshot())),
    ).toEqual([bridgeModule.getRecordingPolicyChannel]);
    expect(bridgeModule).not.toHaveProperty('recordingIntentChannel');
    expect(bridgeModule).not.toHaveProperty('recordingOverrideChannel');
  });
});

describe('recording policy sender validation', () => {
  type Frame = { url: string };
  type FakeEvent = { senderFrame: Frame; sender: { mainFrame: Frame } };

  async function setup() {
    const { controller } = await grantedController();
    const snapshot = vi.spyOn(controller, 'snapshot');
    const listeners = new Map<
      string,
      (event: FakeEvent, ...args: unknown[]) => unknown
    >();
    registerTrustedHandlers<FakeEvent>(
      { handle: (channel, listener) => listeners.set(channel, listener) },
      createRecordingPolicyHandlers(() => controller.snapshot()),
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
    return { listeners, snapshot };
  }

  it('serves the app renderer main frame', async () => {
    const { listeners, snapshot } = await setup();
    const frame = { url: rendererUrl };
    await expect(
      listeners.get(bridgeModule.getRecordingPolicyChannel)?.({
        senderFrame: frame,
        sender: { mainFrame: frame },
      }),
    ).resolves.toMatchObject({ consent: 'granted' });
    expect(snapshot).toHaveBeenCalled();
  });

  it('refuses subframes and other origins before reading or changing state', async () => {
    const { listeners, snapshot } = await setup();
    snapshot.mockClear();
    const main = { url: rendererUrl };
    const evil = { url: 'https://evil.example/' };
    const channel = bridgeModule.getRecordingPolicyChannel;
    const listener = listeners.get(channel);
    expect(listener).toBeDefined();
    expect(() =>
      listener?.({
        senderFrame: { url: rendererUrl },
        sender: { mainFrame: main },
      }),
    ).toThrow(new RegExp(`cannot use ${channel}`, 'u'));
    expect(() =>
      listener?.({ senderFrame: evil, sender: { mainFrame: evil } }),
    ).toThrow();
    expect(snapshot).not.toHaveBeenCalled();
  });
});

describe('recording policy broadcaster', () => {
  function target(url: string, destroyed = false) {
    const sent: unknown[][] = [];
    const value: PolicyTarget = {
      isDestroyed: () => destroyed,
      getURL: () => url,
      send: (...args) => sent.push(args),
    };
    return { value, sent };
  }

  it('sends snapshots only to live windows showing the app renderer', async () => {
    const { controller } = await grantedController();
    const app = target(`${rendererUrl}#/meeting`);
    const navigated = target('https://evil.example/');
    const closed = target(rendererUrl, true);
    createPolicyBroadcaster(
      () => [app.value, navigated.value, closed.value],
      rendererUrl,
    )(controller.snapshot());

    expect(app.sent).toEqual([
      [bridgeModule.recordingPolicyChangedChannel, controller.snapshot()],
    ]);
    expect(navigated.sent).toEqual([]);
    expect(closed.sent).toEqual([]);
  });
});

describe('recording policy preload methods', () => {
  let bridge: DesktopBridge;

  beforeEach(async () => {
    for (const mock of Object.values(electron)) mock.mockClear();
    vi.resetModules();
    await import('../src/preload/index');
    bridge = electron.exposeInMainWorld.mock.calls[0]?.[1] as DesktopBridge;
  });

  it('invokes the policy channel and offers no manual Pause or override', async () => {
    await bridge.getRecordingPolicy();
    expect(electron.invoke.mock.calls).toEqual([
      [bridgeModule.getRecordingPolicyChannel],
    ]);
    expect(bridge).not.toHaveProperty('requestRecordingIntent');
    expect(bridge).not.toHaveProperty('requestUnknownOverride');
  });

  it('forwards only the snapshot and removes the listener', () => {
    const listener = vi.fn();
    const unsubscribe = bridge.onRecordingPolicyChanged(listener);
    const [channel, forward] = electron.on.mock.calls[0] ?? [];
    expect(channel).toBe(bridgeModule.recordingPolicyChangedChannel);

    const snapshot = { decision: { state: 'paused' } };
    (forward as (event: unknown, value: unknown) => void)(
      { sender: 'ipc internals' },
      snapshot,
    );
    expect(listener).toHaveBeenCalledWith(snapshot);
    expect(listener.mock.calls[0]).toHaveLength(1);

    unsubscribe();
    expect(electron.removeListener).toHaveBeenCalledWith(
      bridgeModule.recordingPolicyChangedChannel,
      forward,
    );
  });

  it('refuses a listener that is not a function', () => {
    expect(() => bridge.onRecordingPolicyChanged('x' as never)).toThrow(
      TypeError,
    );
    expect(electron.on).not.toHaveBeenCalled();
  });
});
