/**
 * App presence (FEAT-08). While someone is signed in, main tells the API every
 * `appPresenceIntervalMs` that this TraceMate is running, under a random
 * device ID picked at launch and never stored. Signing out, switching account
 * or quitting removes that report, so a Leader or Co-Leader can take hosting
 * from a Host who left at once instead of after `appStaleAfterMs`. Nothing
 * here touches the microphone, and nothing about it reaches a log.
 */
import { randomUUID } from 'node:crypto';
import { appPresenceIntervalMs } from '@tracemate/contracts';
import type { UploadAccount } from './account-service';
import type { ApiTransport } from './api-client';

export const appPresenceTimeoutMs = 3_000;

export interface AppPresenceTimers {
  setInterval(callback: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface AppPresenceOptions {
  transport: ApiTransport;
  account: () => Promise<UploadAccount | null>;
  deviceId?: string;
  intervalMs?: number;
  timers?: AppPresenceTimers;
}

export interface AppPresence {
  /** Reports now and then on every interval. Does nothing while running. */
  start(): void;
  /** Stops reporting and removes this device's report, best effort. */
  leave(): Promise<void>;
}

const systemTimers: AppPresenceTimers = {
  setInterval: (callback, ms) => {
    const handle = setInterval(callback, ms);
    // A heartbeat never keeps the app alive on its own.
    handle.unref?.();
    return handle;
  },
  clearInterval: (handle) =>
    clearInterval(handle as ReturnType<typeof setInterval>),
};

export function createAppPresence({
  transport,
  account,
  deviceId = randomUUID(),
  intervalMs = appPresenceIntervalMs,
  timers = systemTimers,
}: AppPresenceOptions): AppPresence {
  const path = `/api/v1/users/me/presence/${encodeURIComponent(deviceId)}`;
  let timer: unknown = null;
  let inFlight: Promise<void> | null = null;

  async function report(): Promise<void> {
    const current = await account();
    if (!current?.isCurrent()) return;
    const response = await transport({
      method: 'PUT',
      path,
      token: current.accessToken,
      timeoutMs: appPresenceTimeoutMs,
    });
    // A failed report only waits for the next one; the API reads silence
    // as a closed app after a while, which is the safe side.
    if (response.kind === 'error' && response.status === 401)
      await current.reject();
  }

  function tick(): void {
    // A slow report is not overtaken by the next one.
    if (inFlight) return;
    inFlight = report()
      .catch(() => undefined)
      .finally(() => {
        inFlight = null;
      });
  }

  return {
    start() {
      if (timer !== null) return;
      timer = timers.setInterval(tick, intervalMs);
      tick();
    },
    async leave() {
      if (timer !== null) timers.clearInterval(timer);
      timer = null;
      // A report still on its way would otherwise land after the removal.
      await inFlight;
      try {
        const current = await account();
        if (!current?.isCurrent()) return;
        await transport({
          method: 'DELETE',
          path,
          token: current.accessToken,
          timeoutMs: appPresenceTimeoutMs,
        });
      } catch {
        // Best effort: an unremoved report goes stale on its own.
      }
    },
  };
}
