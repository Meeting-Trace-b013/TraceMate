import { healthPath, isHealthResponseV1 } from '@tracemate/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readApiConfig } from '../src/config/environment.js';
import { buildServer } from '../src/server.js';

const rendererOrigin = 'http://127.0.0.1:5173';

describe('Fastify server', () => {
  let app: ReturnType<typeof buildServer>;

  beforeEach(() => {
    app = buildServer(readApiConfig({ API_LOG_LEVEL: 'silent' }));
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns a versioned health response without requiring infrastructure', async () => {
    const response = await app.inject({ method: 'GET', url: healthPath });
    const body: unknown = response.json();

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(isHealthResponseV1(body)).toBe(true);
    expect(body).toEqual({
      status: 'ok',
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
      timestamp: expect.any(String),
    });
  });

  it('allows the configured development origin only', async () => {
    const fromOrigin = (origin: string) =>
      app.inject({ method: 'GET', url: healthPath, headers: { origin } });

    expect(
      (await fromOrigin(rendererOrigin)).headers['access-control-allow-origin'],
    ).toBe(rendererOrigin);
    expect(
      (await fromOrigin('http://127.0.0.1:8000')).headers[
        'access-control-allow-origin'
      ],
    ).toBeUndefined();
  });

  it('uses the error envelope for missing routes', async () => {
    const response = await app.inject('/api/v1/unknown');

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      error: 'Not Found',
      message: 'Route not found.',
    });
  });

  it('keeps internal errors out of response bodies', async () => {
    app.get('/test-failure', async () => {
      throw new Error('Internal implementation detail');
    });

    const response = await app.inject('/test-failure');

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: 'Internal Server Error',
      message: 'An unexpected error occurred.',
    });
  });
});

describe('API configuration', () => {
  it('defaults to loopback and disables default CORS in production', () => {
    expect(readApiConfig({ NODE_ENV: 'production' })).toEqual({
      host: '127.0.0.1',
      port: 3000,
      logLevel: 'info',
    });
  });

  it.each(['0', '65536', '12x', '3.5'])(
    'rejects an invalid port %s',
    (port) => {
      expect(() => readApiConfig({ API_PORT: port })).toThrow('API_PORT');
    },
  );

  it('rejects malformed CORS origins and unsupported log levels', () => {
    expect(() =>
      readApiConfig({ API_CORS_ORIGIN: `${rendererOrigin}/settings` }),
    ).toThrow('API_CORS_ORIGIN');
    expect(() => readApiConfig({ API_LOG_LEVEL: 'verbose' })).toThrow(
      'API_LOG_LEVEL',
    );
  });
});
