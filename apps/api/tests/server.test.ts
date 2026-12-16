import { randomBytes } from 'node:crypto';
import { healthPath, isHealthResponseV1 } from '@tracemate/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readApiConfig } from '../src/config/environment.js';
import { buildServer } from '../src/server.js';
import { currentAgreements } from './agreements.js';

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

  it('serves the same health contract before opening a database connection', async () => {
    const configuredApp = buildServer(
      readApiConfig({
        API_LOG_LEVEL: 'silent',
        DATABASE_URL: 'postgresql://127.0.0.1:1/tracemate',
        JWT_SECRET: randomBytes(32).toString('base64url'),
      }),
    );
    try {
      const response = await configuredApp.inject(healthPath);
      expect(response.statusCode).toBe(200);
      expect(isHealthResponseV1(response.json())).toBe(true);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(configuredApp.database?.$client.totalCount).toBe(0);
    } finally {
      await configuredApp.close();
    }
  });

  it('keeps account operations unavailable without persistent storage', async () => {
    const auth = await app.inject('/api/v1/users/me');
    expect(auth.statusCode).toBe(503);
    expect(auth.json()).toMatchObject({ code: 'auth_unavailable' });
    expect(auth.headers['cache-control']).toBe('no-store');

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/accounts',
      payload: {
        email: 'account@example.test',
        displayName: 'Account',
        password: 'synthetic-long-password',
        agreements: currentAgreements,
      },
    });
    expect(response.statusCode).toBe(503);

    // Server time is an authenticated read, so it is unavailable too.
    const time = await app.inject('/api/v1/time');
    expect(time.statusCode).toBe(503);
    expect(time.json()).toMatchObject({ code: 'auth_unavailable' });
    expect(time.headers['cache-control']).toBe('no-store');
  });

  it('sanitizes malformed account input and supports authentication CORS preflight', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/sessions',
      headers: { 'content-type': 'application/json' },
      payload: '{"password":"synthetic-input",',
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: 'Bad Request',
      code: 'invalid_input',
      message: 'Account input is invalid.',
    });
    const unsupported = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/sessions',
      headers: { 'content-type': 'text/plain' },
      payload: 'synthetic-text',
    });
    expect(unsupported.statusCode).toBe(415);
    expect(unsupported.json()).toMatchObject({
      code: 'unsupported_media_type',
    });
    const oversized = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/sessions',
      payload: { password: 'a'.repeat(4_096) },
    });
    expect(oversized.statusCode).toBe(413);
    expect(oversized.json()).toMatchObject({ code: 'body_too_large' });
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/api/v1/auth/sessions/current',
      headers: {
        origin: rendererOrigin,
        'access-control-request-method': 'DELETE',
        'access-control-request-headers': 'authorization',
      },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-methods']).toBe(
      'GET, HEAD, POST, PUT, DELETE',
    );
    expect(preflight.headers['access-control-allow-headers']).toContain(
      'authorization',
    );
  });
});

describe('API behind a tunnel', () => {
  it('ignores forwarded headers and allows no browser origin when CORS is empty', async () => {
    const app = buildServer(
      readApiConfig({
        API_LOG_LEVEL: 'silent',
        API_CORS_ORIGIN: '',
      }),
    );
    app.get('/test/client', async (request) => ({
      ip: request.ip,
      host: request.host,
      protocol: request.protocol,
    }));

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/test/client',
        remoteAddress: '172.18.0.5',
        headers: {
          host: 'api:3000',
          origin: rendererOrigin,
          'x-forwarded-for': '203.0.113.9',
          'x-forwarded-host': 'evil.example.com',
          'x-forwarded-proto': 'https',
        },
      });

      expect(response.json()).toEqual({
        ip: '172.18.0.5',
        host: 'api:3000',
        protocol: 'http',
      });
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});

describe('API configuration', () => {
  it('defaults to loopback and disables default CORS in production', () => {
    // Production runs on Linux, in the API container.
    const config = readApiConfig(
      {
        NODE_ENV: 'production',
        DATABASE_URL: 'postgresql://user:pw@db:5432/tracemate',
        API_AUDIO_STORAGE_DIRECTORY: '/var/lib/tracemate/audio',
      },
      'linux',
    );

    expect(config).toMatchObject({
      host: '127.0.0.1',
      port: 3000,
      logLevel: 'info',
    });
    expect(config.corsOrigin).toBeUndefined();
  });

  it('requires the database and audio directory in production', () => {
    const database = 'postgresql://user:pw@db:5432/tracemate';
    expect(() => readApiConfig({ NODE_ENV: 'production' })).toThrow(
      'NODE_ENV=production',
    );
    expect(() =>
      readApiConfig({ NODE_ENV: 'production', DATABASE_URL: database }),
    ).toThrow('API_AUDIO_STORAGE_DIRECTORY');
  });

  it('refuses an audio directory on Windows and says how to run the API there (FIX-09)', () => {
    // Absolute on every host, so the platform check is what refuses it.
    const env = { API_AUDIO_STORAGE_DIRECTORY: '/srv/tracemate/audio' };
    expect(() => readApiConfig(env, 'win32')).toThrow(
      'API_AUDIO_STORAGE_DIRECTORY needs a POSIX filesystem. On Windows, run the API in Docker',
    );
    // Without an audio directory the API still starts on Windows.
    expect(readApiConfig({}, 'win32').audioStorageDirectory).toBeUndefined();
    // Linux and macOS keep the volume.
    for (const platform of ['linux', 'darwin'] as const) {
      expect(
        readApiConfig(
          { API_AUDIO_STORAGE_DIRECTORY: '/var/lib/tracemate/audio' },
          platform,
        ).audioStorageDirectory,
      ).toBe('/var/lib/tracemate/audio');
    }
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

  it('validates bounded audio upload concurrency and body deadlines', () => {
    expect(
      readApiConfig({
        API_AUDIO_UPLOAD_SLOTS: '7',
        API_AUDIO_BODY_TIMEOUT_MS: '15000',
      }),
    ).toMatchObject({
      audioUploadSlots: 7,
      audioBodyTimeoutMs: 15000,
    });
    expect(() => readApiConfig({ API_AUDIO_UPLOAD_SLOTS: '33' })).toThrow(
      'API_AUDIO_UPLOAD_SLOTS',
    );
    expect(() => readApiConfig({ API_AUDIO_BODY_TIMEOUT_MS: '0' })).toThrow(
      'API_AUDIO_BODY_TIMEOUT_MS',
    );
  });

  it('accepts a PostgreSQL connection URL with escaped credentials and TLS options', () => {
    const url =
      'postgres://team:p%40ss@[::1]:5440/tracemate?sslmode=verify-full&sslnegotiation=direct';
    expect(
      readApiConfig({ DATABASE_URL: url }).database?.connectionString,
    ).toBe(url);
  });

  it.each([
    '',
    'https://postgres.example/tracemate',
    'postgresql:///tracemate',
    'postgresql://localhost',
    'postgresql://localhost:0/tracemate',
    'postgresql://localhost:65536/tracemate',
    'postgresql://localhost/tracemate?port=wrong',
    'postgresql://localhost/tracemate#fragment',
    'postgresql://team:bad%encoding@localhost/tracemate',
  ])('rejects unsupported DATABASE_URL configuration', (value) => {
    expect(() => readApiConfig({ DATABASE_URL: value })).toThrow(
      'DATABASE_URL',
    );
  });

  it('keeps the database URL and password out of configuration errors', () => {
    const password = 'secret-for-test';
    expect(() =>
      readApiConfig({
        DATABASE_URL: `postgresql://user:${password}@localhost/`,
      }),
    ).toThrow(
      /^DATABASE_URL must be a PostgreSQL URL with a host, database name, and valid port\.$/,
    );
  });

  it.each(['sslnegotiation=invalid', 'sslnegotiation=direct&sslmode=disable'])(
    'sanitizes database driver configuration errors for %s',
    (options) => {
      expect(() =>
        readApiConfig({
          DATABASE_URL: `postgresql://team:synthetic-secret@localhost/tracemate?${options}`,
        }),
      ).toThrow(
        /^DATABASE_URL contains invalid PostgreSQL connection settings\.$/,
      );
    },
  );

  it('validates the effective port when node-postgres falls back to PGPORT', () => {
    vi.stubEnv('PGPORT', 'invalid-port');
    try {
      expect(() =>
        readApiConfig({ DATABASE_URL: 'postgresql://localhost/tracemate' }),
      ).toThrow(
        /^DATABASE_URL contains invalid PostgreSQL connection settings\.$/,
      );
      expect(
        readApiConfig({ DATABASE_URL: 'postgresql://localhost:5432/tracemate' })
          .database,
      ).toBeDefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
