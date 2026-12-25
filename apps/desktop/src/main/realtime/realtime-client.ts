/**
 * The realtime client (ADR 038, FIX-07). Electron main holds one server-sent
 * events stream for the signed-in account and forwards each validated signal
 * to the renderer. The token stays here.
 *
 * Rules this module keeps:
 * - One stream at a time, for the account that is signed in now. It starts at
 *   launch and sign-in, and ends at sign-out, a 401 and quit.
 * - A signal carries no data. The renderer reads what changed from the API.
 * - Every (re)connect publishes `resync`, so a signal missed while the stream
 *   was down is repaired by reading again.
 * - A lost stream reconnects with a backoff of 1 s doubling to 3 s, with
 *   jitter. A network-online hint skips the wait, and an attempt that gets no
 *   answer in 5 s is given up.
 * - The server sends a comment line at the pace its ready frame names. A
 *   stream silent for two and a half of those is dead and is dropped. An older
 *   server names no pace, so its stream is dropped after 45 s.
 * - 401 ends the sign-in, as any rejected request does, and stops. Anything
 *   else retries. Logs carry outcome classes and status codes only.
 */
import { parseRealtimeSignal, type RealtimeSignal } from '../../realtime';
import type { UploadAccount } from '../account-service';
import { createSseParser } from './sse-parser';

export const realtimePath = '/api/v1/events';
export const realtimeInactivityMs = 45_000;
export const realtimeBackoffBaseMs = 1_000;
export const realtimeBackoffMaxMs = 3_000;
export const realtimeConnectTimeoutMs = 5_000;

export type RealtimeLogEvent =
  | { event: 'connected' }
  | {
      event: 'disconnected';
      outcome:
        | 'network'
        | 'silent'
        | 'ended'
        | 'rejected'
        | 'server_error'
        | 'invalid_stream';
      httpStatus: number | null;
    };

/** How long this stream may be silent, from the pace in its ready frame. */
function silenceLimit(readyData: string, fallbackMs: number): number {
  try {
    const { heartbeatMs } = JSON.parse(readyData) as { heartbeatMs?: unknown };
    if (typeof heartbeatMs === 'number' && heartbeatMs >= 1_000)
      return Math.min(fallbackMs, heartbeatMs * 2.5);
  } catch {
    // Not a pace this client can read.
  }
  return fallbackMs;
}

export interface RealtimeClientOptions {
  /** The API origin, or null when the configuration is not allowed. */
  origin: URL | null;
  account: () => Promise<UploadAccount | null>;
  publish: (signal: RealtimeSignal) => void;
  fetchImpl?: typeof fetch;
  inactivityMs?: number;
  connectTimeoutMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** A number from 0 up to 1, for the jitter. */
  random?: () => number;
  log?: (event: RealtimeLogEvent) => void;
}

export interface RealtimeClient {
  /** Connects for the signed-in account. Does nothing while already running. */
  start(): void;
  /** Ends the stream and connects again for whoever is signed in now. */
  restart(): void;
  /** Ends the stream and stops trying. */
  stop(): void;
  /** The network came back: connect now instead of waiting out the backoff. */
  nudge(): void;
  /** Whether a stream is open and has said it is ready. */
  connected(): boolean;
}

export function createRealtimeClient({
  origin,
  account,
  publish,
  fetchImpl = fetch,
  inactivityMs = realtimeInactivityMs,
  connectTimeoutMs = realtimeConnectTimeoutMs,
  backoffBaseMs = realtimeBackoffBaseMs,
  backoffMaxMs = realtimeBackoffMaxMs,
  random = Math.random,
  log = () => undefined,
}: RealtimeClientOptions): RealtimeClient {
  let running = false;
  /** Bumped by every start and stop, so a late result of an old run is ignored. */
  let generation = 0;
  let abort: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let ready = false;

  function emit(event: RealtimeLogEvent): void {
    try {
      log(event);
    } catch {
      // A failed log write must not change anything else.
    }
  }

  function send(signal: RealtimeSignal): void {
    try {
      publish(signal);
    } catch {
      // A closed window must not end the stream.
    }
  }

  function clearRetry(): void {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function retryLater(run: number): void {
    if (!running || run !== generation) return;
    const ceiling = Math.min(backoffMaxMs, backoffBaseMs * 2 ** attempt);
    attempt += 1;
    // Between half and all of the ceiling, so many desktops do not reconnect together.
    const delay = Math.round(ceiling * (0.5 + random() * 0.5));
    clearRetry();
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void connect(run);
    }, delay);
    retryTimer.unref?.();
  }

  function disconnected(
    run: number,
    outcome: Extract<RealtimeLogEvent, { event: 'disconnected' }>['outcome'],
    httpStatus: number | null,
    retry = true,
  ): void {
    if (run !== generation) return;
    ready = false;
    abort = null;
    emit({ event: 'disconnected', outcome, httpStatus });
    if (retry) retryLater(run);
  }

  async function connect(run: number): Promise<void> {
    if (!running || run !== generation || !origin) return;
    let current: UploadAccount | null;
    try {
      current = await account();
    } catch {
      current = null;
    }
    if (!running || run !== generation) return;
    // Nobody is signed in. Sign-in calls restart(), so there is nothing to wait for.
    if (!current?.isCurrent()) return;

    const controller = new AbortController();
    abort = controller;
    let silence: ReturnType<typeof setTimeout> | null = null;
    let silent = false;
    let limitMs = connectTimeoutMs;
    const watch = () => {
      if (silence !== null) clearTimeout(silence);
      silence = setTimeout(() => {
        silent = true;
        controller.abort();
      }, limitMs);
      silence.unref?.();
    };
    try {
      watch();
      const response = await fetchImpl(new URL(realtimePath, origin), {
        method: 'GET',
        headers: {
          accept: 'text/event-stream',
          authorization: `Bearer ${current.accessToken}`,
        },
        redirect: 'error',
        signal: controller.signal,
      });
      if (run !== generation) {
        controller.abort();
        return;
      }
      if (response.status === 401) {
        await response.body?.cancel();
        await current.reject();
        // The sign-in is over. There is no stream to keep for it.
        disconnected(run, 'rejected', 401, false);
        return;
      }
      const type = response.headers.get('content-type') ?? '';
      if (
        response.status !== 200 ||
        !response.body ||
        !type.startsWith('text/event-stream')
      ) {
        await response.body?.cancel();
        disconnected(
          run,
          response.status >= 500 ? 'server_error' : 'invalid_stream',
          response.status,
        );
        return;
      }

      let tooLong = false;
      const parser = createSseParser((frame) => {
        if (run !== generation) return;
        if (frame.event === 'ready') {
          ready = true;
          attempt = 0;
          limitMs = silenceLimit(frame.data, inactivityMs);
          watch();
          emit({ event: 'connected' });
          send({ kind: 'resync' });
          return;
        }
        if (frame.event !== 'signal') return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(frame.data);
        } catch {
          return;
        }
        const signal = parseRealtimeSignal(parsed);
        if (signal) send(signal);
      });
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        watch();
        if (!parser.push(decoder.decode(value, { stream: true }))) {
          tooLong = true;
          controller.abort();
          break;
        }
      }
      disconnected(run, tooLong ? 'invalid_stream' : 'ended', null);
    } catch {
      disconnected(run, silent ? 'silent' : 'network', null);
    } finally {
      if (silence !== null) clearTimeout(silence);
    }
  }

  function stop(): void {
    running = false;
    generation += 1;
    clearRetry();
    abort?.abort();
    abort = null;
    ready = false;
    attempt = 0;
  }

  return {
    start() {
      if (running) return;
      running = true;
      generation += 1;
      attempt = 0;
      void connect(generation);
    },
    restart() {
      stop();
      running = true;
      generation += 1;
      void connect(generation);
    },
    stop,
    nudge() {
      // Only a waiting client has anything to skip.
      if (!running || retryTimer === null) return;
      clearRetry();
      void connect(generation);
    },
    connected: () => ready,
  };
}
