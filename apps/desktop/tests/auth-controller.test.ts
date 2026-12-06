import { describe, expect, it, vi } from 'vitest';
import type {
  AccountBridge,
  DesktopResult,
  SessionSummary,
} from '../src/bridge';
import {
  bridgeMissingNotice,
  createAuthController,
  sessionEndedNotice,
  sessionExpiredNotice,
  type AuthTimers,
} from '../src/renderer/auth/auth-controller';
import { now, user } from './fakes/api';

const summary: SessionSummary = {
  user,
  expiresAt: new Date(now + 60_000).toISOString(),
  remembered: true,
};

function fakeTimers() {
  const scheduled: {
    callback: () => void;
    delayMs: number;
    cleared: boolean;
  }[] = [];
  const timers: AuthTimers = {
    set: (callback, delayMs) => {
      const entry = { callback, delayMs, cleared: false };
      scheduled.push(entry);
      return entry;
    },
    clear: (handle) => {
      (handle as { cleared: boolean }).cleared = true;
    },
  };
  return { timers, scheduled };
}

function fakeBridge(overrides: Partial<AccountBridge> = {}): AccountBridge {
  const ok = <T>(value: T): Promise<DesktopResult<T>> =>
    Promise.resolve({ ok: true, value });
  return {
    getSession: vi.fn(async () => ({ status: 'signed-out' as const })),
    signIn: vi.fn(() => ok(summary)),
    register: vi.fn(() => ok(summary)),
    signOut: vi.fn(() => ok(null)),
    listProjects: vi.fn(() => ok({ items: [], nextCursor: null })),
    createProject: vi.fn(),
    listMeetings: vi.fn(),
    getMeeting: vi.fn(),
    getConsentNotice: vi.fn(),
    joinMeeting: vi.fn(),
    ...overrides,
  } as AccountBridge;
}

function controllerFor(bridge: AccountBridge | null) {
  const clock = fakeTimers();
  const controller = createAuthController(bridge, {
    timers: clock.timers,
    now: () => now,
  });
  const listener = vi.fn();
  controller.subscribe(listener);
  return { controller, listener, ...clock };
}

describe('auth controller', () => {
  it('restores a remembered session or shows sign-in', async () => {
    const remembered = controllerFor(
      fakeBridge({
        getSession: vi.fn(async () => ({
          status: 'signed-in' as const,
          session: summary,
        })),
      }),
    );
    expect(remembered.controller.getState()).toEqual({ status: 'loading' });
    await remembered.controller.restore();
    expect(remembered.controller.getState()).toEqual({
      status: 'signed-in',
      session: summary,
    });

    const fresh = controllerFor(fakeBridge());
    await fresh.controller.restore();
    expect(fresh.controller.getState()).toEqual({
      status: 'signed-out',
      notice: null,
    });
    expect(fresh.listener).toHaveBeenCalled();
  });

  it('signs in and keeps the error for the form on failure', async () => {
    const failing = controllerFor(
      fakeBridge({
        signIn: vi.fn(async () => ({
          ok: false as const,
          error: {
            kind: 'invalid-credentials' as const,
            message: 'The email or password is incorrect.',
          },
        })),
      }),
    );
    await failing.controller.restore();
    const result = await failing.controller.signIn({
      email: user.email,
      password: 'wrong',
    });
    expect(result.ok).toBe(false);
    expect(failing.controller.getState().status).toBe('signed-out');

    const working = controllerFor(fakeBridge());
    await working.controller.signIn({ email: user.email, password: 'right' });
    expect(working.controller.getState()).toEqual({
      status: 'signed-in',
      session: summary,
    });
  });

  it('returns to sign-in when a request finds the session expired or revoked', async () => {
    const bridge = fakeBridge({
      listProjects: vi.fn(async () => ({
        ok: false as const,
        error: { kind: 'signed-out' as const, message: 'ended' },
      })),
    });
    const { controller } = controllerFor(bridge);
    await controller.signIn({ email: user.email, password: 'right' });

    const result = await controller.run((api) => api.listProjects(null));
    expect(result.ok).toBe(false);
    expect(controller.getState()).toEqual({
      status: 'signed-out',
      notice: sessionEndedNotice,
    });
  });

  it('keeps the session for other errors', async () => {
    const { controller } = controllerFor(
      fakeBridge({
        listProjects: vi.fn(async () => ({
          ok: false as const,
          error: { kind: 'network' as const, message: 'offline' },
        })),
      }),
    );
    await controller.signIn({ email: user.email, password: 'right' });
    await controller.run((api) => api.listProjects(null));
    expect(controller.getState().status).toBe('signed-in');
  });

  it('signs out when the session reaches its expiry time', async () => {
    const bridge = fakeBridge();
    const { controller, scheduled } = controllerFor(bridge);
    await controller.signIn({ email: user.email, password: 'right' });
    expect(scheduled[0]?.delayMs).toBe(60_000);

    scheduled[0]?.callback();
    expect(controller.getState()).toEqual({
      status: 'signed-out',
      notice: sessionExpiredNotice,
    });
    expect(bridge.getSession).toHaveBeenCalled();
  });

  it('treats an already expired session as signed out', async () => {
    const { controller } = controllerFor(
      fakeBridge({
        getSession: vi.fn(async () => ({
          status: 'signed-in' as const,
          session: { ...summary, expiresAt: new Date(now - 1).toISOString() },
        })),
      }),
    );
    await controller.restore();
    expect(controller.getState()).toEqual({
      status: 'signed-out',
      notice: sessionExpiredNotice,
    });
  });

  it('signs out through main and cancels the expiry timer', async () => {
    const bridge = fakeBridge();
    const { controller, scheduled } = controllerFor(bridge);
    await controller.signIn({ email: user.email, password: 'right' });
    await controller.signOut();
    expect(bridge.signOut).toHaveBeenCalledTimes(1);
    expect(scheduled[0]?.cleared).toBe(true);
    expect(controller.getState()).toEqual({
      status: 'signed-out',
      notice: null,
    });
  });

  it('explains when the desktop bridge is missing', async () => {
    const { controller } = controllerFor(null);
    expect(controller.getState()).toEqual({
      status: 'signed-out',
      notice: bridgeMissingNotice,
    });
    const result = await controller.signIn({
      email: user.email,
      password: 'x',
    });
    expect(!result.ok && result.error.kind).toBe('configuration');
  });
});
