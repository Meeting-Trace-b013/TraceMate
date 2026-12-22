import { describe, expect, it, vi } from 'vitest';
import * as bridgeModule from '../src/bridge';
import type { MicrophoneAccessStatus } from '../src/bridge';
import type { UploadAccount } from '../src/main/account-service';
import type { ApiRequest, ApiResponse } from '../src/main/api-client';
import {
  createMicrophoneReadinessHandlers,
  microphoneReadiness,
  microphoneReportTimeoutMs,
} from '../src/main/microphone-readiness';
import { meetingId, secretToken } from './fakes/api';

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

function setup({
  response = { kind: 'ok', status: 200, body: { microphone: 'ready' } },
  permission = 'granted',
  current = true,
}: {
  response?: ApiResponse;
  permission?: MicrophoneAccessStatus;
  current?: boolean;
} = {}) {
  const requests: ApiRequest[] = [];
  const reject = vi.fn(async () => undefined);
  const account = {
    accessToken: secretToken,
    isCurrent: () => current,
    reject,
  } as unknown as UploadAccount;
  const handlers = createMicrophoneReadinessHandlers({
    transport: async (request) => {
      requests.push(request);
      return response;
    },
    account: async () => account,
    permission: () => permission,
  });
  const report = handlers[bridgeModule.reportMicrophoneReadinessChannel]!;
  return { report, requests, reject };
}

describe('microphone readiness (FR-039)', () => {
  it.each<[MicrophoneAccessStatus, boolean, string]>([
    ['granted', true, 'ready'],
    ['unknown', true, 'ready'],
    ['granted', false, 'no_device'],
    ['denied', true, 'no_permission'],
    ['restricted', true, 'no_permission'],
    ['not-determined', false, 'no_permission'],
  ])('reads %s with a device %s as %s', (permission, device, word) => {
    expect(microphoneReadiness(permission, device)).toBe(word);
  });

  it('reports one word for the own attendance, with a short timeout', async () => {
    const { report, requests } = setup({ permission: 'denied' });
    await expect(report(meetingId, true)).resolves.toEqual({
      ok: true,
      value: null,
    });
    expect(requests).toEqual([
      {
        method: 'PUT',
        path: `/api/v1/meetings/${meetingId}/participants/me/microphone`,
        token: secretToken,
        body: { microphone: 'no_permission' },
        timeoutMs: microphoneReportTimeoutMs,
      },
    ]);
  });

  it('rejects anything but a meeting ID and a boolean before any request', async () => {
    const { report, requests } = setup();
    for (const args of [
      [],
      [meetingId],
      [meetingId, 'yes'],
      ['not-a-uuid', true],
      [`${meetingId}/../users`, true],
      [meetingId, true, 'extra'],
    ])
      await expect(report(...args)).resolves.toMatchObject({
        ok: false,
        error: { kind: 'invalid-input' },
      });
    expect(requests).toHaveLength(0);
  });

  it('sends nothing for a sign-in that is no longer current', async () => {
    const { report, requests } = setup({ current: false });
    await expect(report(meetingId, true)).resolves.toMatchObject({
      ok: false,
      error: { kind: 'signed-out' },
    });
    expect(requests).toHaveLength(0);
  });

  it('ends the sign-in on 401 and keeps other failures quiet', async () => {
    const unauthorized = setup({
      response: {
        kind: 'error',
        status: 401,
        error: { error: 'x', message: 'x', code: 'x' },
      },
    });
    await expect(unauthorized.report(meetingId, true)).resolves.toMatchObject({
      ok: false,
      error: { kind: 'signed-out' },
    });
    expect(unauthorized.reject).toHaveBeenCalledTimes(1);

    const notLive = setup({
      response: {
        kind: 'error',
        status: 409,
        error: { error: 'x', message: 'secret detail', code: 'x' },
      },
    });
    const result = await notLive.report(meetingId, true);
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).not.toContain('secret detail');
    expect(notLive.reject).not.toHaveBeenCalled();
  });

  it('passes through the preload bridge with only the meeting ID and a boolean', async () => {
    await import('../src/preload/index');
    const exposed = electron.exposeInMainWorld.mock.calls.at(
      -1,
    )?.[1] as bridgeModule.DesktopBridge;
    electron.invoke.mockClear();
    await exposed.reportMicrophoneReadiness(meetingId, false);
    expect(electron.invoke.mock.calls).toEqual([
      [bridgeModule.reportMicrophoneReadinessChannel, meetingId, false],
    ]);
  });
});
