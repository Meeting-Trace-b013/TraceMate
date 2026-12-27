import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkBackendHealth,
  configuredApiOrigin,
  unreachableMessage,
} from '../src/main/backend-health';

const apiOrigin = 'http://127.0.0.1:3100';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('checkBackendHealth', () => {
  it('checks the versioned health endpoint and reports a valid response', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        status: 'ok',
        version: '0.1.0',
        timestamp: '2026-12-02T00:00:00.000Z',
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(checkBackendHealth(apiOrigin)).resolves.toEqual({
      status: 'connected',
      version: '0.1.0',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      new URL('/api/v1/health', apiOrigin),
      expect.objectContaining({
        redirect: 'error',
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('reports an unavailable backend when the connection fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('fetch failed')),
    );

    await expect(checkBackendHealth(apiOrigin)).resolves.toMatchObject({
      status: 'unavailable',
      message: expect.stringContaining('running'),
    });
  });

  it('reports an unavailable backend when the request times out', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new DOMException('Timeout', 'TimeoutError')),
    );

    await expect(checkBackendHealth(apiOrigin)).resolves.toMatchObject({
      status: 'unavailable',
    });
  });

  it('reports the HTTP response status on failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(null, { status: 503 })),
    );

    await expect(checkBackendHealth(apiOrigin)).resolves.toMatchObject({
      status: 'unavailable',
      message: expect.stringContaining('503'),
    });
  });

  it.each([
    ['non-JSON content', () => new Response('Error')],
    ['an incomplete response', () => Response.json({ status: 'ok' })],
    [
      'a non-ISO timestamp',
      () => Response.json({ status: 'ok', version: '0.1.0', timestamp: '1' }),
    ],
  ])('rejects %s', async (_description, createResponse) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(createResponse()));

    await expect(checkBackendHealth(apiOrigin)).resolves.toMatchObject({
      status: 'unavailable',
      message: expect.stringContaining('invalid health response'),
    });
  });

  it.each([
    'file:///etc/passwd',
    'http://192.0.2.1',
    'http://127.0.0.1:3100/some-path',
  ])('rejects an unsupported API origin %s', async (origin) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(checkBackendHealth(origin)).resolves.toMatchObject({
      status: 'unavailable',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('a beta build (ADR 045)', () => {
  const origin = 'https://team.example.ts.net:10000';
  const beta = { beta: true, apiOrigin: origin, macSigned: false };
  const other = { beta: false, apiOrigin: null, macSigned: false };

  it('uses its built-in server and ignores the environment', () => {
    expect(configuredApiOrigin(beta, 'http://127.0.0.1:3000')).toBe(origin);
    expect(configuredApiOrigin(beta, undefined)).toBe(origin);
    expect(configuredApiOrigin({ ...beta, apiOrigin: null }, origin)).toBe('');
  });

  it('leaves other builds on the environment and the local default', () => {
    expect(configuredApiOrigin(other, 'https://api.example.test')).toBe(
      'https://api.example.test',
    );
    expect(configuredApiOrigin(other, undefined)).toBe('http://127.0.0.1:3000');
  });

  it.each([
    [
      'names Tailscale when the server name is unknown',
      Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ENOTFOUND' },
      }),
      'Tailscale is not connected.',
    ],
    [
      'names both causes when nothing answers',
      new DOMException('Timeout', 'TimeoutError'),
      'Open Tailscale and check',
    ],
  ])('%s', async (_title, error, message) => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(error));
    await expect(checkBackendHealth(origin, beta)).resolves.toMatchObject({
      status: 'unavailable',
      message: expect.stringContaining(message),
    });
  });

  it('says the server is not running when only Tailscale answers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(null, { status: 502 })),
    );
    await expect(checkBackendHealth(origin, beta)).resolves.toMatchObject({
      message: expect.stringContaining('the team server is not running'),
    });
  });

  it('gives a teammate a step they can take when a request fails', () => {
    expect(unreachableMessage(beta)).toContain('Open Tailscale');
    expect(unreachableMessage(other)).toContain('the API is running');
  });
});
