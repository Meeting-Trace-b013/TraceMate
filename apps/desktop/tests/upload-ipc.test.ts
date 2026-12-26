import { describe, expect, it, vi } from 'vitest';
import * as bridgeModule from '../src/bridge';
import { registerTrustedHandlers } from '../src/main/account-ipc';
import { isTrustedIpcSender } from '../src/main/permissions';
import {
  createUploadHandlers,
  readUploadScope,
} from '../src/main/upload/upload-ipc';
import { idleUploadStatus } from '../src/upload';
import { meetingId, participantId } from './fakes/api';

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
const scope = { meetingId, participantId };

function setup() {
  const uploads = {
    status: vi.fn(async (input) => ({ ...idleUploadStatus(input), saved: 4 })),
    retryNow: vi.fn(async (input) => idleUploadStatus(input)),
    hintNetworkOnline: vi.fn(),
  };
  const purge = {
    removals: vi.fn(async () => ({
      ok: true as const,
      value: [{ meetingId, removedAt: '2026-12-25T10:00:00.000Z' }],
    })),
    dismiss: vi.fn(async () => ({ ok: true as const, value: null })),
  };
  const handlers = createUploadHandlers(uploads, purge);
  const registered: Record<
    string,
    (event: { senderFrame: unknown }, ...a: unknown[]) => unknown
  > = {};
  const main = { url: rendererUrl };
  registerTrustedHandlers(
    { handle: (channel, listener) => void (registered[channel] = listener) },
    handlers,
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
  return { uploads, purge, registered, main };
}

describe('upload IPC', () => {
  it('accepts exactly a meeting and participant ID, lowercased', () => {
    expect(readUploadScope(scope)).toEqual(scope);
    expect(
      readUploadScope({ meetingId: meetingId.toUpperCase(), participantId }),
    ).toEqual(scope);
    for (const bad of [
      null,
      undefined,
      [],
      'x',
      {},
      { meetingId },
      { meetingId, participantId, accountId: 'x' },
      { meetingId, participantId: 'nope' },
      { meetingId: 5, participantId },
      { meetingId, participantId, extra: 1 },
    ])
      expect(readUploadScope(bad)).toBeNull();
  });

  it('answers status and retry only for valid scopes', async () => {
    const { uploads, registered, main } = setup();
    const event = { senderFrame: main };
    await expect(
      registered[bridgeModule.getUploadStatusChannel]!(event, scope),
    ).resolves.toMatchObject({
      ok: true,
      value: { saved: 4 },
    });
    await expect(
      registered[bridgeModule.retryUploadsChannel]!(event, scope),
    ).resolves.toMatchObject({ ok: true });
    expect(uploads.status).toHaveBeenCalledWith(scope);
    expect(uploads.retryNow).toHaveBeenCalledWith(scope);

    for (const channel of [
      bridgeModule.getUploadStatusChannel,
      bridgeModule.retryUploadsChannel,
    ]) {
      for (const bad of [
        null,
        { meetingId },
        { ...scope, sessionId: 'x' },
        'x',
      ]) {
        await expect(registered[channel]!(event, bad)).resolves.toMatchObject({
          ok: false,
          error: { kind: 'invalid-input' },
        });
      }
    }
    expect(uploads.status).toHaveBeenCalledTimes(1);
    expect(uploads.retryNow).toHaveBeenCalledTimes(1);
  });

  it('takes the network-online hint with no arguments only', async () => {
    const { uploads, registered, main } = setup();
    const event = { senderFrame: main };
    await expect(
      registered[bridgeModule.networkOnlineChannel]!(event),
    ).resolves.toMatchObject({ ok: true });
    expect(uploads.hintNetworkOnline).toHaveBeenCalledTimes(1);
    await expect(
      registered[bridgeModule.networkOnlineChannel]!(event, { force: true }),
    ).resolves.toMatchObject({ ok: false });
    expect(uploads.hintNetworkOnline).toHaveBeenCalledTimes(1);
  });

  it('lists and dismisses removal notices of deleted meetings with exact arguments (FR-048)', async () => {
    const { purge, registered, main } = setup();
    const event = { senderFrame: main };
    await expect(
      registered[bridgeModule.listLocalRemovalsChannel]!(event),
    ).resolves.toEqual({
      ok: true,
      value: [{ meetingId, removedAt: '2026-12-25T10:00:00.000Z' }],
    });
    await expect(
      registered[bridgeModule.listLocalRemovalsChannel]!(event, 'extra'),
    ).resolves.toMatchObject({ ok: false });
    for (const args of [[], ['../meetings'], [meetingId, 'extra']])
      await expect(
        registered[bridgeModule.dismissLocalRemovalChannel]!(event, ...args),
      ).resolves.toMatchObject({ ok: false });
    expect(purge.dismiss).not.toHaveBeenCalled();
    await expect(
      registered[bridgeModule.dismissLocalRemovalChannel]!(event, meetingId),
    ).resolves.toEqual({ ok: true, value: null });
    expect(purge.dismiss).toHaveBeenCalledWith(meetingId);
  });

  it('refuses an untrusted sender before touching the queue', () => {
    const { uploads, purge, registered, main } = setup();
    const foreign = { senderFrame: { url: 'https://evil.example/' } };
    for (const channel of [
      bridgeModule.getUploadStatusChannel,
      bridgeModule.retryUploadsChannel,
      bridgeModule.networkOnlineChannel,
      bridgeModule.listLocalRemovalsChannel,
      bridgeModule.dismissLocalRemovalChannel,
    ])
      expect(() => registered[channel]!(foreign, scope)).toThrow(/cannot/u);
    const subframe = { senderFrame: { url: rendererUrl, parent: main } };
    void subframe;
    expect(uploads.status).not.toHaveBeenCalled();
    expect(uploads.retryNow).not.toHaveBeenCalled();
    expect(uploads.hintNetworkOnline).not.toHaveBeenCalled();
    expect(purge.removals).not.toHaveBeenCalled();
    expect(purge.dismiss).not.toHaveBeenCalled();
  });

  it('exposes only counts and a reason to the renderer: no path, token, header or audio', async () => {
    const { registered, main } = setup();
    const result = (await registered[bridgeModule.getUploadStatusChannel]!(
      { senderFrame: main },
      scope,
    )) as { value: Record<string, unknown> };
    expect(Object.keys(result.value).sort()).toEqual([
      'failed',
      'lastUploadedAt',
      'meetingId',
      'participantId',
      'phase',
      'reason',
      'recovery',
      'retryInMs',
      'saved',
      'seal',
      'sealReason',
      'stalled',
      'uploaded',
      'waiting',
    ]);
  });

  it('passes through the preload bridge with only the scope fields', async () => {
    const { bridge } = (await import('../src/preload/index')) as unknown as {
      bridge?: unknown;
    };
    void bridge;
    const exposed = electron.exposeInMainWorld.mock.calls.at(
      -1,
    )?.[1] as bridgeModule.DesktopBridge;
    electron.invoke.mockClear();
    await exposed.getUploadStatus({ ...scope, token: 'x' } as never);
    await exposed.retryUploads(scope);
    await exposed.reportNetworkOnline();
    expect(electron.invoke.mock.calls).toEqual([
      [bridgeModule.getUploadStatusChannel, scope],
      [bridgeModule.retryUploadsChannel, scope],
      [bridgeModule.networkOnlineChannel],
    ]);
    const listener = vi.fn();
    const off = exposed.onUploadStatusChanged(listener);
    expect(electron.on.mock.calls.at(-1)?.[0]).toBe(
      bridgeModule.uploadStatusChangedChannel,
    );
    off();
    expect(electron.removeListener).toHaveBeenCalled();
    expect(() => exposed.onUploadStatusChanged(undefined as never)).toThrow(
      /listener/u,
    );
  });
});
