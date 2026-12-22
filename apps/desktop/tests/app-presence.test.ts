import { appPresenceIntervalMs } from '@tracemate/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { UploadAccount } from '../src/main/account-service';
import type { ApiRequest, ApiResponse } from '../src/main/api-client';
import {
  appPresenceTimeoutMs,
  createAppPresence,
} from '../src/main/app-presence';
import { deferred } from './fakes/deferred';
import { secretToken } from './fakes/api';

const deviceId = '99999999-9999-4999-8999-999999999999';
const path = `/api/v1/users/me/presence/${deviceId}`;

function setup({
  responses = [] as ApiResponse[],
  signedIn = true,
}: { responses?: ApiResponse[]; signedIn?: boolean } = {}) {
  const requests: ApiRequest[] = [];
  let current = signedIn;
  const reject = vi.fn(async () => {
    current = false;
  });
  const account = {
    accessToken: secretToken,
    isCurrent: () => current,
    reject,
  } as unknown as UploadAccount;
  let tick: (() => void) | null = null;
  const timers = {
    setInterval: vi.fn((callback: () => void) => {
      tick = callback;
      return 'interval';
    }),
    clearInterval: vi.fn(() => {
      tick = null;
    }),
  };
  const transport = vi.fn(async (request: ApiRequest) => {
    requests.push(request);
    return (
      responses.shift() ?? { kind: 'ok' as const, status: 204, body: null }
    );
  });
  const presence = createAppPresence({
    transport,
    account: async () => (current ? account : null),
    deviceId,
    timers,
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    presence,
    requests,
    reject,
    timers,
    transport,
    settle,
    tick: () => tick?.(),
    signOut: () => {
      current = false;
    },
  };
}

describe('app presence (FEAT-08)', () => {
  it('reports at once and then on every interval, with a short timeout', async () => {
    const t = setup();
    t.presence.start();
    await t.settle();
    expect(t.timers.setInterval).toHaveBeenCalledWith(
      expect.any(Function),
      appPresenceIntervalMs,
    );
    expect(t.requests).toEqual([
      {
        method: 'PUT',
        path,
        token: secretToken,
        timeoutMs: appPresenceTimeoutMs,
      },
    ]);
    t.tick();
    await t.settle();
    expect(t.requests).toHaveLength(2);
    // Starting again while running changes nothing.
    t.presence.start();
    await t.settle();
    expect(t.timers.setInterval).toHaveBeenCalledTimes(1);
    expect(t.requests).toHaveLength(2);
  });

  it('sends nothing for nobody, and never a body', async () => {
    const t = setup({ signedIn: false });
    t.presence.start();
    await t.settle();
    t.tick();
    await t.settle();
    expect(t.requests).toEqual([]);
    await t.presence.leave();
    expect(t.requests).toEqual([]);
  });

  it('does not overlap a slow report', async () => {
    const t = setup();
    const slow = deferred<ApiResponse>();
    t.transport.mockImplementationOnce(async (request) => {
      t.requests.push(request);
      return slow.promise;
    });
    t.presence.start();
    await t.settle();
    t.tick();
    t.tick();
    await t.settle();
    expect(t.requests).toHaveLength(1);
    slow.resolve({ kind: 'ok', status: 204, body: null });
    await t.settle();
    t.tick();
    await t.settle();
    expect(t.requests).toHaveLength(2);
  });

  it('ends the sign-in on a 401 and keeps going after other failures', async () => {
    const t = setup({
      responses: [
        { kind: 'network' },
        { kind: 'error', status: 503, error: null },
        { kind: 'error', status: 401, error: null },
      ],
    });
    t.presence.start();
    await t.settle();
    t.tick();
    await t.settle();
    expect(t.reject).not.toHaveBeenCalled();
    t.tick();
    await t.settle();
    expect(t.reject).toHaveBeenCalledTimes(1);
    // Signed out now: nothing more is sent.
    t.tick();
    await t.settle();
    expect(t.requests).toHaveLength(3);
  });

  it('removes its report on leaving, after any report on its way, and stops', async () => {
    const t = setup();
    const slow = deferred<ApiResponse>();
    t.transport.mockImplementationOnce(async (request) => {
      t.requests.push(request);
      return slow.promise;
    });
    t.presence.start();
    await t.settle();
    const leaving = t.presence.leave();
    await t.settle();
    // The removal waits for the report, so it cannot land after it.
    expect(t.requests.map((request) => request.method)).toEqual(['PUT']);
    slow.resolve({ kind: 'ok', status: 204, body: null });
    await leaving;
    expect(t.requests.at(-1)).toEqual({
      method: 'DELETE',
      path,
      token: secretToken,
      timeoutMs: appPresenceTimeoutMs,
    });
    expect(t.timers.clearInterval).toHaveBeenCalledWith('interval');
    t.tick();
    await t.settle();
    expect(t.requests).toHaveLength(2);
    // It starts again for whoever signs in next.
    t.presence.start();
    await t.settle();
    expect(t.requests.at(-1)?.method).toBe('PUT');
  });

  it('leaves quietly when the removal fails', async () => {
    const t = setup();
    t.transport.mockRejectedValueOnce(new Error('socket closed'));
    await expect(t.presence.leave()).resolves.toBeUndefined();
  });

  it('picks a random device ID per launch, not one per computer', async () => {
    const account = {
      accessToken: secretToken,
      isCurrent: () => true,
    } as unknown as UploadAccount;
    const paths: string[] = [];
    for (let launch = 0; launch < 2; launch += 1) {
      const presence = createAppPresence({
        transport: async (request) => {
          paths.push(request.path);
          return { kind: 'ok', status: 204, body: null };
        },
        account: async () => account,
        timers: { setInterval: () => 1, clearInterval: () => undefined },
      });
      presence.start();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(paths).toHaveLength(2);
    for (const value of paths)
      expect(value).toMatch(/^\/api\/v1\/users\/me\/presence\/[0-9a-f-]{36}$/u);
    expect(paths[0]).not.toBe(paths[1]);
  });
});
