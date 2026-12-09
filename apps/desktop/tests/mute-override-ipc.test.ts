import { describe, expect, it, vi } from 'vitest';
import * as bridgeModule from '../src/bridge';
import { registerTrustedHandlers } from '../src/main/account-ipc';
import { createRecordingPolicyController } from '../src/main/mute/policy-controller';
import {
  createRecordingPolicyHandlers,
  isOverrideAction,
} from '../src/main/mute/policy-ipc';
import { createScriptedDetector } from '../src/main/mute/scripted-detector';
import { isTrustedIpcSender } from '../src/main/permissions';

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

const sessionId = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const otherSession = '1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d';
const rendererUrl = 'file:///app/out/renderer/index.html';

async function strictPaused() {
  const mic = createScriptedDetector({
    id: 'os-mic',
    kind: 'system-microphone',
  });
  const zoom = createScriptedDetector({
    id: 'zoom',
    kind: 'desktop-meeting-app',
  });
  const controller = createRecordingPolicyController({
    detectors: [mic, zoom],
    mode: 'strict',
    consent: 'granted',
    unknownNoticeDelayMs: 0,
  });
  await controller.start();
  mic.report('unmuted');
  zoom.unavailable('Zoom is not running');
  const active = { current: sessionId as string | null };
  const startOverride = vi.spyOn(controller, 'startOverride');
  const handlers = createRecordingPolicyHandlers(
    () => controller.snapshot(),
    (id, intent) =>
      id === active.current ? controller.applyIntent(intent) : null,
    (id, action) =>
      id !== active.current
        ? null
        : action === 'start'
          ? controller.startOverride()
          : controller.endOverride(),
  );
  return { controller, handlers, active, startOverride, mic, zoom };
}

describe('override IPC', () => {
  it('starts and ends the override for the open session and returns the snapshot', async () => {
    const { controller, handlers } = await strictPaused();
    const handler = handlers[bridgeModule.recordingOverrideChannel]!;
    await expect(handler(sessionId, 'start')).resolves.toMatchObject({
      ok: true,
      value: { override: { checks: [{ detectorId: 'zoom' }] } },
    });
    expect(controller.snapshot().decision.state).toBe('recording');
    await expect(handler(sessionId, 'end')).resolves.toMatchObject({
      ok: true,
      value: { override: null },
    });
    expect(controller.snapshot().decision.state).toBe('paused');
  });

  it.each([
    [undefined, 'start'],
    [null, 'start'],
    ['not-a-uuid', 'start'],
    [sessionId.toUpperCase(), 'start'],
    [sessionId, undefined],
    [sessionId, 'START'],
    [sessionId, 'extend'],
    [sessionId, { action: 'start' }],
    [{ sessionId }, 'start'],
  ])(
    'refuses the malformed request %j / %j without touching the controller',
    async (id, action) => {
      const { handlers, startOverride } = await strictPaused();
      await expect(
        handlers[bridgeModule.recordingOverrideChannel]?.(id, action),
      ).resolves.toMatchObject({
        ok: false,
        error: { kind: 'invalid-input' },
      });
      expect(startOverride).not.toHaveBeenCalled();
    },
  );

  it('accepts exactly the two documented actions', () => {
    expect(isOverrideAction('start')).toBe(true);
    expect(isOverrideAction('end')).toBe(true);
    for (const value of ['START', 'stop', '', null, undefined, 1, {}])
      expect(isOverrideAction(value)).toBe(false);
  });

  it('refuses a request for another or a finished session (forged or replayed)', async () => {
    const { handlers, active, controller, startOverride } =
      await strictPaused();
    const handler = handlers[bridgeModule.recordingOverrideChannel]!;
    await expect(handler(otherSession, 'start')).resolves.toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        message: 'This recording session has ended.',
      },
    });
    expect(startOverride).not.toHaveBeenCalled();

    // A valid request, then the session ends: replaying it does nothing.
    await expect(handler(sessionId, 'start')).resolves.toMatchObject({
      ok: true,
    });
    active.current = null;
    await expect(handler(sessionId, 'start')).resolves.toMatchObject({
      ok: false,
      error: { kind: 'conflict' },
    });
    expect(startOverride).toHaveBeenCalledTimes(1);
    expect(controller.snapshot().override).not.toBeNull();
  });

  it('cannot clear a detected mute, consent, a manual Pause or Stop', async () => {
    const { handlers, controller, mic } = await strictPaused();
    const handler = handlers[bridgeModule.recordingOverrideChannel]!;

    mic.report('muted');
    await expect(handler(sessionId, 'start')).resolves.toMatchObject({
      ok: false,
      error: { kind: 'conflict' },
    });
    expect(controller.snapshot().decision.pauseReason).toBe('mute_detected');
    mic.report('unmuted');

    controller.applyIntent('pause');
    await expect(handler(sessionId, 'start')).resolves.toMatchObject({
      ok: false,
    });
    expect(controller.snapshot().decision.pauseReason).toBe('manual');
    controller.applyIntent('resume');

    controller.setConsent('withdrawn');
    await expect(handler(sessionId, 'start')).resolves.toMatchObject({
      ok: false,
    });
    expect(controller.snapshot().decision.state).toBe('idle');
    controller.setConsent('granted');

    controller.applyIntent('stop');
    await expect(handler(sessionId, 'start')).resolves.toMatchObject({
      ok: false,
    });
    expect(controller.snapshot().override).toBeNull();
  });
});

describe('override sender validation', () => {
  type Frame = { url: string };
  type FakeEvent = { senderFrame: Frame; sender: { mainFrame: Frame } };

  async function register() {
    const ctx = await strictPaused();
    const listeners = new Map<
      string,
      (event: FakeEvent, ...args: unknown[]) => unknown
    >();
    registerTrustedHandlers<FakeEvent>(
      { handle: (channel, listener) => listeners.set(channel, listener) },
      ctx.handlers,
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
    return { ...ctx, listeners };
  }

  it('serves the app renderer main frame only', async () => {
    const { listeners, startOverride } = await register();
    const listener = listeners.get(bridgeModule.recordingOverrideChannel)!;
    const main = { url: rendererUrl };
    const evil = { url: 'https://evil.example/' };

    expect(() =>
      listener(
        { senderFrame: evil, sender: { mainFrame: evil } },
        sessionId,
        'start',
      ),
    ).toThrow(/cannot use tracemate:recording-override/u);
    // A subframe of the app renderer is refused too.
    expect(() =>
      listener(
        { senderFrame: { url: rendererUrl }, sender: { mainFrame: main } },
        sessionId,
        'start',
      ),
    ).toThrow(/cannot use/u);
    expect(startOverride).not.toHaveBeenCalled();

    await expect(
      listener(
        { senderFrame: main, sender: { mainFrame: main } },
        sessionId,
        'start',
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(startOverride).toHaveBeenCalledTimes(1);
  });
});

describe('preload override bridge', () => {
  it('sends the session and action over the dedicated channel only', async () => {
    vi.resetModules();
    electron.invoke.mockClear();
    await import('../src/preload/index');
    const bridge = electron.exposeInMainWorld.mock.calls.at(-1)?.[1] as {
      requestUnknownOverride(id: string, action: string): Promise<unknown>;
    };
    await bridge.requestUnknownOverride(sessionId, 'start');
    expect(electron.invoke).toHaveBeenCalledWith(
      bridgeModule.recordingOverrideChannel,
      sessionId,
      'start',
    );
  });
});
