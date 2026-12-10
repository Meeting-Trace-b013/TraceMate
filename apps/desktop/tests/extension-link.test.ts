import { request } from 'node:http';
import { connect, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLoopbackExtensionLink,
  extensionOrigin,
  readExtensionLinkConfig,
  type ExtensionLinkEvent,
  type ExtensionLinkLogEvent,
  type LoopbackExtensionLink,
} from '../src/main/mute/extension-link';
import {
  developmentExtensionId,
  maxExtensionMessageBytes,
  parseExtensionMessage,
} from '../src/main/mute/extension-protocol';

const token = `TestTokenNeverLogged_${'x'.repeat(22)}`;
const origin = extensionOrigin(developmentExtensionId);
const controlText = 'Turn on microphone (ctrl + d)';

interface Sent {
  status: number;
  headers: Record<string, string | string[] | undefined>;
}

let nonceCounter = 0;
function nonce(): string {
  nonceCounter += 1;
  return `x${String(nonceCounter).padStart(21, '0')}`;
}

function report(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    v: 1,
    kind: 'report',
    nonce: nonce(),
    sentAt: now,
    extensionVersion: '0.1.0',
    source: 'tab-12',
    app: 'google-meet',
    state: 'muted',
    detail: 'read',
    controlText,
    observedAt: now - 5,
    ...overrides,
  };
}

const links: LoopbackExtensionLink[] = [];
afterEach(async () => {
  for (const link of links.splice(0)) await link.stop();
  vi.restoreAllMocks();
});

async function startLink(
  options: Partial<Parameters<typeof createLoopbackExtensionLink>[0]> = {},
) {
  const logs: ExtensionLinkLogEvent[] = [];
  const events: ExtensionLinkEvent[] = [];
  const link = createLoopbackExtensionLink({
    port: 0,
    allowedOrigins: [origin],
    loadToken: async () => token,
    log: (event) => logs.push(event),
    ...options,
  });
  links.push(link);
  link.subscribe((event) => events.push(event));
  await link.start();
  const messages = () =>
    events.flatMap((event) =>
      event.type === 'message' ? [event.message] : [],
    );
  return { link, logs, events, messages, port: link.port! };
}

function send(
  port: number,
  {
    method = 'POST',
    path = '/v1/messages',
    headers = {},
    body,
    chunked = false,
  }: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: string;
    chunked?: boolean;
  },
): Promise<Sent> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: {
          host: `127.0.0.1:${port}`,
          origin,
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
          ...(body !== undefined && !chunked
            ? { 'content-length': String(Buffer.byteLength(body)) }
            : {}),
          ...headers,
        },
        agent: false,
      },
      (res) => {
        res.resume();
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers }),
        );
      },
    );
    req.on('error', (error) => {
      // The link may close the socket right after a refusal.
      if (
        'code' in error &&
        (error.code === 'ECONNRESET' || error.code === 'EPIPE')
      ) {
        resolve({ status: -1, headers: {} });
      } else reject(error);
    });
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const json = (value: unknown) => JSON.stringify(value);

describe('loopback extension link', () => {
  it('accepts a paired report and delivers the validated message', async () => {
    const { port, messages, link } = await startLink();
    const message = report();
    const sent = await send(port, { body: json(message) });
    expect(sent.status).toBe(204);
    expect(sent.headers['access-control-allow-origin']).toBeUndefined();
    expect(messages()).toEqual([parseExtensionMessage(message)]);
    expect(link.state).toBe('running');
    expect(link.pairingCode()).toBe(`TM1.${port}.${token}`);
  });

  it('accepts hello and closed messages', async () => {
    const { port, messages } = await startLink();
    const now = Date.now();
    const base = { v: 1, sentAt: now, extensionVersion: '0.1.0' };
    expect(
      (
        await send(port, {
          body: json({ ...base, kind: 'hello', nonce: nonce() }),
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await send(port, {
          body: json({
            ...base,
            kind: 'closed',
            nonce: nonce(),
            source: 'tab-3',
          }),
        })
      ).status,
    ).toBe(204);
    expect(messages().map((m) => m.kind)).toEqual(['hello', 'closed']);
  });

  it.each<[string, (port: number) => Record<string, string>, number]>([
    ['a missing token', () => ({ authorization: '' }), 401],
    [
      'a wrong token',
      () => ({ authorization: `Bearer ${'B'.repeat(43)}` }),
      401,
    ],
    [
      'a token prefix',
      () => ({ authorization: `Bearer ${token.slice(0, 20)}` }),
      401,
    ],
    [
      'a token in another scheme',
      () => ({ authorization: `Basic ${token}` }),
      401,
    ],
    ['a web page origin', () => ({ origin: 'https://evil.example' }), 403],
    ['the Meet origin', () => ({ origin: 'https://meet.google.com' }), 403],
    [
      'another extension',
      () => ({ origin: extensionOrigin('b'.repeat(32)) }),
      403,
    ],
    ['a null origin', () => ({ origin: 'null' }), 403],
    ['no origin', () => ({ origin: '' }), 403],
    [
      'a rebinding host name',
      (port) => ({ host: `evil.example:${port}` }),
      403,
    ],
    ['localhost as host', (port) => ({ host: `localhost:${port}` }), 403],
    ['a form content type', () => ({ 'content-type': 'text/plain' }), 415],
  ])('refuses %s', async (_name, headers, status) => {
    const { port, messages, logs } = await startLink();
    const sent = await send(port, {
      body: json(report()),
      headers: headers(port),
    });
    expect(sent.status).toBe(status);
    expect(messages()).toEqual([]);
    expect(logs.at(-1)).toMatchObject({ event: 'rejected', status });
  });

  it('refuses a CORS preflight without allowing any origin', async () => {
    const { port } = await startLink();
    const sent = await send(port, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://evil.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, content-type',
      },
    });
    expect(sent.status).toBe(403);
    expect(sent.headers['access-control-allow-origin']).toBeUndefined();
    expect(sent.headers['access-control-allow-headers']).toBeUndefined();
  });

  it('refuses other paths and methods', async () => {
    const { port } = await startLink();
    expect(
      (await send(port, { path: '/v1/messages?x=1', body: '{}' })).status,
    ).toBe(404);
    expect((await send(port, { path: '/', body: '{}' })).status).toBe(404);
    expect((await send(port, { method: 'GET' })).status).toBe(405);
    expect((await send(port, { method: 'PUT', body: '{}' })).status).toBe(405);
  });

  it.each([
    ['not JSON', '{"v":1,'],
    ['a JSON array', '[]'],
    ['an unknown field', json({ ...report(), screenshot: 'data:' })],
    ['a missing field', json({ ...report(), controlText: undefined })],
    ['a wrong version', json(report({ v: 2 }))],
    ['an unknown kind', json(report({ kind: 'command' }))],
    ['an unknown app', json(report({ app: 'zoom' }))],
    [
      'unmuted without a reading',
      json(report({ state: 'unmuted', detail: 'ambiguous' })),
    ],
    [
      'unknown with a reading',
      json(report({ state: 'unknown', detail: 'read' })),
    ],
    ['a bad nonce', json(report({ nonce: 'short' }))],
    ['a bad source', json(report({ source: 'https://meet.google.com' }))],
    ['control characters', json(report({ controlText: 'Mute\u0000' }))],
    ['overlong control text', json(report({ controlText: 'x'.repeat(201) }))],
    ['blank control text', json(report({ controlText: '  ' }))],
    [
      'a reading after its message',
      json(report({ observedAt: Date.now() + 5_000 })),
    ],
    ['a fractional time', json(report({ sentAt: 1.5 }))],
    ['a duplicate prototype key', '{"__proto__":{"v":1},"v":1}'],
  ])('refuses a body with %s', async (_name, body) => {
    const { port, messages } = await startLink();
    expect((await send(port, { body })).status).toBe(400);
    expect(messages()).toEqual([]);
  });

  it('refuses an oversized body by its declared length, unread', async () => {
    const { port, messages, logs } = await startLink();
    const sent = await send(port, {
      headers: { 'content-length': String(maxExtensionMessageBytes + 1) },
    });
    expect(sent.status).toBe(413);
    expect(logs.at(-1)).toEqual({
      event: 'rejected',
      reason: 'too-large',
      status: 413,
    });
    expect(messages()).toEqual([]);
  });

  it('refuses an oversized streamed body', async () => {
    const { port, messages, logs } = await startLink();
    const big = json(
      report({ controlText: null, pad: 'x'.repeat(maxExtensionMessageBytes) }),
    );
    const streamed = await send(port, { body: big, chunked: true });
    // The link answers 413 and closes; the client may see the reset first.
    expect([413, -1]).toContain(streamed.status);
    expect(logs).toContainEqual({
      event: 'rejected',
      reason: 'too-large',
      status: 413,
    });
    expect(messages()).toEqual([]);
  });

  it('refuses stale, future and replayed messages', async () => {
    const { port, messages } = await startLink();
    const now = Date.now();
    expect(
      (
        await send(port, {
          body: json(
            report({ sentAt: now - 11_000, observedAt: now - 11_000 }),
          ),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await send(port, {
          body: json(
            report({ sentAt: now + 60_000, observedAt: now + 59_995 }),
          ),
        })
      ).status,
    ).toBe(409);
    const once = json(report());
    expect((await send(port, { body: once })).status).toBe(204);
    expect((await send(port, { body: once })).status).toBe(409);
    expect(messages()).toHaveLength(1);
  });

  it('binds to 127.0.0.1 only', async () => {
    expect(() =>
      createLoopbackExtensionLink({
        port: 0,
        host: '0.0.0.0',
        allowedOrigins: [origin],
        loadToken: async () => token,
      }),
    ).toThrow(/127\.0\.0\.1 only/u);
    const { port } = await startLink();
    const external = Object.values(networkInterfaces())
      .flat()
      .find((info) => info && info.family === 'IPv4' && !info.internal);
    if (!external) return;
    await expect(
      new Promise((resolve, reject) => {
        const socket = connect({ host: external.address, port }, () => {
          socket.destroy();
          resolve('connected');
        });
        socket.on('error', reject);
        socket.setTimeout(2_000, () => {
          socket.destroy();
          reject(new Error('timeout'));
        });
      }),
    ).rejects.toThrow();
  });

  it('fails closed when the port is taken or the token cannot load', async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) =>
      blocker.listen(0, '127.0.0.1', resolve),
    );
    const taken = (blocker.address() as { port: number }).port;
    const logs: ExtensionLinkLogEvent[] = [];
    const link = createLoopbackExtensionLink({
      port: taken,
      allowedOrigins: [origin],
      loadToken: async () => token,
      log: (event) => logs.push(event),
    });
    await expect(link.start()).rejects.toThrow();
    expect(link.state).toBe('failed');
    expect(link.pairingCode()).toBeNull();
    expect(logs).toEqual([{ event: 'failed', code: 'EADDRINUSE' }]);
    await new Promise((resolve) => blocker.close(resolve));

    const noToken = createLoopbackExtensionLink({
      port: 0,
      allowedOrigins: [origin],
      loadToken: async () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      },
    });
    await expect(noToken.start()).rejects.toThrow('denied');
    expect(noToken.state).toBe('failed');
  });

  it('stops listening and forgets the token on stop', async () => {
    const { link, port } = await startLink();
    await link.stop();
    expect(link.state).toBe('stopped');
    expect(link.pairingCode()).toBeNull();
    await expect(send(port, { body: json(report()) })).rejects.toThrow();
  });

  it('never writes the token, a body or control text to its log or the console', async () => {
    const consoleSpies = (
      ['log', 'info', 'warn', 'error', 'debug'] as const
    ).map((method) => vi.spyOn(console, method));
    const { port, logs } = await startLink();
    await send(port, { body: json(report()) });
    await send(port, {
      body: json(report()),
      headers: { origin: 'https://evil.example' },
    });
    await send(port, {
      body: json(report()),
      headers: { authorization: `Bearer ${token}x` },
    });
    await send(port, { body: json(report({ controlText: 'x'.repeat(300) })) });
    await send(port, { body: 'not json' });
    const written = JSON.stringify([
      logs,
      consoleSpies.map((spy) => spy.mock.calls),
    ]);
    expect(written).not.toContain(token);
    expect(written).not.toContain(controlText);
    expect(written).not.toContain('evil.example');
    expect(written).not.toContain('not json');
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });
});

describe('extension link configuration', () => {
  it('defaults to the development ID and port', () => {
    expect(readExtensionLinkConfig({})).toEqual({
      ok: true,
      value: { port: 47615, allowedOrigins: [origin] },
    });
  });

  it('accepts another port and a list of IDs', () => {
    expect(
      readExtensionLinkConfig({
        TRACEMATE_EXTENSION_PORT: '48000',
        TRACEMATE_EXTENSION_IDS: `${'a'.repeat(32)}, ${'p'.repeat(32)}`,
      }),
    ).toEqual({
      ok: true,
      value: {
        port: 48000,
        allowedOrigins: [
          extensionOrigin('a'.repeat(32)),
          extensionOrigin('p'.repeat(32)),
        ],
      },
    });
  });

  it.each([
    { TRACEMATE_EXTENSION_PORT: '80' },
    { TRACEMATE_EXTENSION_PORT: '50000' },
    { TRACEMATE_EXTENSION_PORT: '47615.5' },
    { TRACEMATE_EXTENSION_PORT: '0x1000' },
    { TRACEMATE_EXTENSION_IDS: 'not-an-id' },
    { TRACEMATE_EXTENSION_IDS: `${'a'.repeat(32)},` },
    { TRACEMATE_EXTENSION_IDS: 'chrome-extension://abc' },
  ])('refuses %o', (env) => {
    expect(readExtensionLinkConfig(env).ok).toBe(false);
  });
});
