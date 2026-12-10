import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiTransport } from '../src/main/api-client';
import { parseRetryAfter } from '../src/main/upload/retry-policy';

/** The chunk PUT over a real socket: bytes, headers, errors and redirects. */
describe('binary chunk transport', () => {
  let server: Server;
  let origin: URL;
  let seen: {
    headers: IncomingMessage['headers'];
    body: Buffer;
    url: string;
  }[];
  let behave: (
    request: IncomingMessage,
    respond: import('node:http').ServerResponse,
  ) => void;

  beforeEach(async () => {
    seen = [];
    behave = (_request, respond) => {
      respond
        .writeHead(201, { 'content-type': 'application/json' })
        .end('{"ok":true}');
    };
    server = createServer((request, respond) => {
      const parts: Buffer[] = [];
      request.on('data', (part: Buffer) => parts.push(part));
      request.on('end', () => {
        seen.push({
          headers: request.headers,
          body: Buffer.concat(parts),
          url: request.url ?? '',
        });
        behave(request, respond);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    origin = new URL(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    );
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const transport = (timeoutMs = 2_000) =>
    createApiTransport({ origin: () => origin, timeoutMs });
  const bytes = Uint8Array.from(
    { length: 5_000 },
    (_, index) => (index * 7) % 256,
  );

  it('sends the exact bytes as octet-stream with the contract headers and the bearer token', async () => {
    const response = await transport()({
      method: 'PUT',
      path: '/api/v1/recording-sessions/abc/chunks/4',
      token: 'tkn',
      binaryBody: bytes,
      headers: {
        'x-chunk-sha256': 'f'.repeat(64),
        'x-chunk-start-ms': '4000',
        'x-chunk-duration-ms': '1000',
      },
    });
    expect(response).toMatchObject({ kind: 'ok', status: 201 });
    expect(seen[0]!.url).toBe('/api/v1/recording-sessions/abc/chunks/4');
    expect(seen[0]!.body).toEqual(Buffer.from(bytes));
    expect(seen[0]!.headers).toMatchObject({
      'content-type': 'application/octet-stream',
      authorization: 'Bearer tkn',
      'x-chunk-sha256': 'f'.repeat(64),
      'x-chunk-start-ms': '4000',
      'x-chunk-duration-ms': '1000',
      'content-length': '5000',
    });
  });

  it('never lets extra headers replace the token, the key or the content type', async () => {
    await transport()({
      method: 'PUT',
      path: '/p',
      token: 'real',
      idempotencyKey: 'real-key',
      binaryBody: bytes,
      headers: {
        Authorization: 'Bearer forged',
        'Idempotency-Key': 'forged-key',
        'content-type': 'text/plain',
        'x-chunk-start-ms': '9',
      },
    });
    expect(seen[0]!.headers).toMatchObject({
      authorization: 'Bearer real',
      'idempotency-key': 'real-key',
      'content-type': 'application/octet-stream',
      'x-chunk-start-ms': '9',
    });
  });

  it('sends the same bytes and headers again on a retry', async () => {
    const send = () =>
      transport()({
        method: 'PUT',
        path: '/p',
        token: 't',
        binaryBody: bytes,
        headers: { 'x-chunk-start-ms': '1' },
      });
    await send();
    await send();
    expect(seen[1]!.body).toEqual(seen[0]!.body);
    expect(seen[1]!.headers['x-chunk-start-ms']).toBe(
      seen[0]!.headers['x-chunk-start-ms'],
    );
  });

  it('still sends JSON bodies as JSON', async () => {
    await transport()({
      method: 'POST',
      path: '/j',
      body: { a: 1 },
      idempotencyKey: 'k',
    });
    expect(seen[0]!.headers['content-type']).toBe('application/json');
    expect(seen[0]!.headers['idempotency-key']).toBe('k');
    expect(JSON.parse(seen[0]!.body.toString())).toEqual({ a: 1 });
  });

  it('returns the status, the API error code and Retry-After', async () => {
    behave = (_request, respond) => {
      respond
        .writeHead(429, {
          'content-type': 'application/json',
          'retry-after': '3',
        })
        .end(
          '{"error":"Too Many","message":"busy","code":"audio_upload_busy"}',
        );
    };
    const response = await transport()({
      method: 'PUT',
      path: '/p',
      binaryBody: bytes,
    });
    expect(response).toMatchObject({
      kind: 'error',
      status: 429,
      error: { code: 'audio_upload_busy' },
      retryAfter: '3',
    });
    expect(
      parseRetryAfter((response as { retryAfter: string }).retryAfter, 0),
    ).toBe(3_000);
  });

  it('reports a dropped connection as a network failure and a slow server as a timeout', async () => {
    behave = (request) => request.socket.destroy();
    expect(
      await transport()({ method: 'PUT', path: '/p', binaryBody: bytes }),
    ).toMatchObject({
      kind: 'network',
    });
    behave = () => undefined;
    expect(
      await transport(150)({ method: 'PUT', path: '/p', binaryBody: bytes }),
    ).toMatchObject({ kind: 'timeout' });
  });

  it('is a network failure when nothing is listening', async () => {
    const closed = createApiTransport({
      origin: () => new URL('http://127.0.0.1:9'),
    });
    expect(
      await closed({ method: 'PUT', path: '/p', binaryBody: bytes }),
    ).toMatchObject({
      kind: 'network',
    });
  });

  it('refuses a redirect, so the bearer token is never sent elsewhere', async () => {
    let hits = 0;
    const elsewhere = createServer((_request, respond) => {
      hits += 1;
      respond.writeHead(201).end();
    });
    await new Promise<void>((resolve) =>
      elsewhere.listen(0, '127.0.0.1', resolve),
    );
    const target = (elsewhere.address() as AddressInfo).port;
    behave = (_request, respond) => {
      respond
        .writeHead(307, { location: `http://127.0.0.1:${target}/stolen` })
        .end();
    };
    const response = await transport()({
      method: 'PUT',
      path: '/p',
      token: 'secret',
      binaryBody: bytes,
    });
    elsewhere.closeAllConnections();
    await new Promise((resolve) => elsewhere.close(resolve));
    expect(hits).toBe(0);
    expect(response.kind).not.toBe('ok');
  });
});
