import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeSignal } from '../src/realtime';
import type { UploadAccount } from '../src/main/account-service';
import {
  createRealtimeClient,
  realtimeConnectTimeoutMs,
  realtimeInactivityMs,
  type RealtimeLogEvent,
} from '../src/main/realtime/realtime-client';

const token = 'secret-token-must-stay-in-main';
const project = '33333333-3333-4333-8333-333333333333';
const origin = new URL('http://127.0.0.1:3000');
const encoder = new TextEncoder();

/** A stream the test writes to and ends by hand. */
function openStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    body,
    write: (text: string) => controller.enqueue(encoder.encode(text)),
    end: () => controller.close(),
    fail: () => controller.error(new DOMException('Aborted', 'AbortError')),
  };
}

const signalFrame = (data: object) =>
  `event: signal\ndata: ${JSON.stringify(data)}\n\n`;
const readyFrame = 'retry: 3000\nevent: ready\ndata: {}\n\n';

function setup(
  options: {
    signedIn?: boolean;
    answer?: (
      call: number,
      signal: AbortSignal,
    ) => Response | Promise<Response>;
  } = {},
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const published: RealtimeSignal[] = [];
  const logs: RealtimeLogEvent[] = [];
  const state = { signedIn: options.signedIn ?? true };
  const account = {
    userId: 'u',
    accessToken: token,
    isCurrent: () => state.signedIn,
    isExpired: () => false,
    reject: vi.fn(async () => {
      state.signedIn = false;
    }),
  } as UploadAccount & { reject: ReturnType<typeof vi.fn> };
  const streams: ReturnType<typeof openStream>[] = [];
  const answer =
    options.answer ??
    ((_call: number, signal: AbortSignal) => {
      const stream = openStream();
      streams.push(stream);
      // A real fetch errors the body when the request is aborted.
      signal.addEventListener('abort', () => {
        try {
          stream.fail();
        } catch {
          // Already closed.
        }
      });
      return new Response(stream.body, {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' },
      });
    });
  const client = createRealtimeClient({
    origin,
    account: async () => (state.signedIn ? account : null),
    publish: (signal) => published.push(signal),
    fetchImpl: (async (input: URL | string, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} });
      return answer(calls.length - 1, init?.signal as AbortSignal);
    }) as typeof fetch,
    random: () => 1,
    log: (event) => logs.push(event),
  });
  return { client, calls, published, logs, account, state, streams };
}

async function settle() {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('realtime client', () => {
  it('connects for the signed-in account with its token and publishes a resync when ready', async () => {
    const { client, calls, published, streams, logs } = setup();
    client.start();
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:3000/api/v1/events');
    expect(calls[0]?.init).toMatchObject({
      method: 'GET',
      redirect: 'error',
      headers: {
        accept: 'text/event-stream',
        authorization: `Bearer ${token}`,
      },
    });
    expect(client.connected()).toBe(false);
    streams[0]?.write(readyFrame);
    await settle();
    expect(published).toEqual([{ kind: 'resync' }]);
    expect(client.connected()).toBe(true);
    expect(logs).toEqual([{ event: 'connected' }]);
    client.stop();
  });

  it('forwards valid signals, drops invalid ones and never forwards the token', async () => {
    const { client, published, streams } = setup();
    client.start();
    await settle();
    streams[0]?.write(readyFrame);
    streams[0]?.write(
      signalFrame({ topic: 'meetings', projectId: project, meetingId: null }),
    );
    streams[0]?.write(signalFrame({ topic: 'secrets' }));
    streams[0]?.write('event: signal\ndata: not json\n\n');
    streams[0]?.write(': keepalive\n\n');
    streams[0]?.write('event: other\ndata: {}\n\n');
    streams[0]?.write(signalFrame({ topic: 'members', projectId: project }));
    await settle();
    expect(published).toEqual([
      { kind: 'resync' },
      {
        kind: 'signal',
        topic: 'meetings',
        projectId: project,
        meetingId: null,
      },
      {
        kind: 'signal',
        topic: 'members',
        projectId: project,
        meetingId: null,
      },
    ]);
    expect(JSON.stringify(published)).not.toContain(token);
    client.stop();
  });

  it('reads a frame that arrives in several pieces', async () => {
    const { client, published, streams } = setup();
    client.start();
    await settle();
    streams[0]?.write(readyFrame);
    const frame = signalFrame({ topic: 'processing', projectId: project });
    streams[0]?.write(frame.slice(0, 17));
    await settle();
    expect(published).toHaveLength(1);
    streams[0]?.write(frame.slice(17));
    await settle();
    expect(published).toHaveLength(2);
    client.stop();
  });

  it('ends the sign-in on 401 and does not retry', async () => {
    const { client, calls, account, logs } = setup({
      answer: () => new Response('{}', { status: 401 }),
    });
    client.start();
    await settle();
    expect(account.reject).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
    expect(logs).toEqual([
      { event: 'disconnected', outcome: 'rejected', httpStatus: 401 },
    ]);
  });

  it('retries with a growing wait after a server error', async () => {
    const { client, calls } = setup({
      answer: () => new Response('{}', { status: 503 }),
    });
    client.start();
    await settle();
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(calls).toHaveLength(3);
    // The wait doubles up to the cap and stays there.
    const startedAt = Date.now();
    const times: number[] = [];
    for (let step = 0; step < 6; step += 1) {
      const seen = calls.length;
      while (calls.length === seen) {
        await vi.advanceTimersByTimeAsync(500);
        await settle();
      }
      times.push(Date.now() - startedAt);
    }
    const gaps = times.slice(1).map((time, index) => time - times[index]!);
    expect(gaps).toEqual([3_000, 3_000, 3_000, 3_000, 3_000]);
    client.stop();
  });

  it('reconnects after the stream ends and resyncs again', async () => {
    const { client, calls, published, streams } = setup();
    client.start();
    await settle();
    streams[0]?.write(readyFrame);
    await settle();
    streams[0]?.end();
    await settle();
    expect(client.connected()).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(calls).toHaveLength(2);
    streams[1]?.write(readyFrame);
    await settle();
    expect(published.filter((signal) => signal.kind === 'resync')).toHaveLength(
      2,
    );
    client.stop();
  });

  it('starts the wait over after a successful connection', async () => {
    const { client, calls, streams } = setup();
    client.start();
    await settle();
    for (let round = 1; round <= 3; round += 1) {
      streams[round - 1]?.write(readyFrame);
      await settle();
      streams[round - 1]?.end();
      await settle();
      // A fresh connection waits the first step again, not a longer one.
      await vi.advanceTimersByTimeAsync(1_000);
      await settle();
      expect(calls).toHaveLength(round + 1);
    }
    client.stop();
  });

  it('drops a stream that goes silent and connects again', async () => {
    const { client, calls, streams, logs } = setup();
    client.start();
    await settle();
    streams[0]?.write(readyFrame);
    await settle();
    // Comment lines keep it alive.
    await vi.advanceTimersByTimeAsync(realtimeInactivityMs - 1_000);
    streams[0]?.write(': keepalive\n\n');
    await vi.advanceTimersByTimeAsync(realtimeInactivityMs - 1_000);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(logs.at(-1)).toMatchObject({
      event: 'disconnected',
      outcome: 'silent',
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(calls).toHaveLength(2);
    client.stop();
  });

  it('notices a dead stream after two and a half missed lines of the server’s pace', async () => {
    const { client, calls, streams, logs } = setup();
    client.start();
    await settle();
    streams[0]?.write('event: ready\ndata: {"heartbeatMs":5000}\n\n');
    await settle();
    await vi.advanceTimersByTimeAsync(12_000);
    streams[0]?.write(': keepalive\n\n');
    await settle();
    await vi.advanceTimersByTimeAsync(12_499);
    expect(client.connected()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(client.connected()).toBe(false);
    expect(logs.at(-1)).toMatchObject({ outcome: 'silent' });
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(calls).toHaveLength(2);
    client.stop();
  });

  it.each(['{"heartbeatMs":0}', '{"heartbeatMs":"5"}', 'null', 'nonsense'])(
    'keeps the long limit for a pace it cannot use: %s',
    async (data) => {
      const { client, streams } = setup();
      client.start();
      await settle();
      streams[0]?.write(`event: ready\ndata: ${data}\n\n`);
      await settle();
      await vi.advanceTimersByTimeAsync(realtimeInactivityMs - 1);
      expect(client.connected()).toBe(true);
      client.stop();
    },
  );

  it('gives up an attempt that gets no answer and tries again', async () => {
    const { client, calls } = setup({
      answer: (_call, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });
    client.start();
    await settle();
    await vi.advanceTimersByTimeAsync(realtimeConnectTimeoutMs - 1);
    await settle();
    expect(calls[0]?.init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(calls[0]?.init.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await settle();
    expect(calls).toHaveLength(2);
    client.stop();
  });

  it('refuses an answer that is not an event stream', async () => {
    const { client, logs, published } = setup({
      answer: () =>
        new Response('<html></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    });
    client.start();
    await settle();
    expect(published).toEqual([]);
    expect(logs[0]).toMatchObject({ outcome: 'invalid_stream' });
    client.stop();
  });

  it('does nothing while nobody is signed in, and connects after restart', async () => {
    const { client, calls, state, streams } = setup({ signedIn: false });
    client.start();
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(0);
    state.signedIn = true;
    client.restart();
    await settle();
    expect(calls).toHaveLength(1);
    expect(streams).toHaveLength(1);
    client.stop();
  });

  it('stops for good: the stream is aborted and nothing more is published', async () => {
    const { client, calls, published, streams } = setup();
    client.start();
    await settle();
    streams[0]?.write(readyFrame);
    await settle();
    const signal = calls[0]?.init.signal as AbortSignal;
    client.stop();
    expect(signal.aborted).toBe(true);
    const seen = published.length;
    // The aborted request has closed this stream, so a late write is refused.
    expect(() =>
      streams[0]?.write(signalFrame({ topic: 'meetings', projectId: project })),
    ).toThrow();
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(published).toHaveLength(seen);
    expect(calls).toHaveLength(1);
  });

  it('restart replaces the old stream with a new one', async () => {
    const { client, calls, streams } = setup();
    client.start();
    await settle();
    const first = calls[0]?.init.signal as AbortSignal;
    client.restart();
    await settle();
    expect(first.aborted).toBe(true);
    expect(calls).toHaveLength(2);
    expect(streams).toHaveLength(2);
    client.stop();
  });

  it('connects at once when the network comes back during a wait', async () => {
    const { client, calls } = setup({
      answer: (call) =>
        call === 0
          ? new Response('{}', { status: 503 })
          : new Response(openStream().body, {
              status: 200,
              headers: { 'content-type': 'text/event-stream' },
            }),
    });
    client.start();
    await settle();
    expect(calls).toHaveLength(1);
    client.nudge();
    await settle();
    expect(calls).toHaveLength(2);
    client.stop();
  });

  it('ignores a nudge while connected', async () => {
    const { client, calls, streams } = setup();
    client.start();
    await settle();
    streams[0]?.write(readyFrame);
    await settle();
    client.nudge();
    await settle();
    expect(calls).toHaveLength(1);
    client.stop();
  });

  it('never connects when the configured origin is not allowed', async () => {
    const calls: unknown[] = [];
    const client = createRealtimeClient({
      origin: null,
      account: async () => null,
      publish: () => undefined,
      fetchImpl: (async () => {
        calls.push(1);
        return new Response('');
      }) as typeof fetch,
    });
    client.start();
    await settle();
    expect(calls).toHaveLength(0);
    client.stop();
  });
});
