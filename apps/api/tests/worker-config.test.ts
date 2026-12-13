import { describe, expect, it } from 'vitest';
import { readApiConfig } from '../src/config/environment.js';
import { buildServer } from '../src/server.js';
import { tokensMatch } from '../src/modules/processing/worker-http.js';

const database = 'postgresql://user:pw@db:5432/tracemate';
const token = 'w'.repeat(32);
const base = {
  DATABASE_URL: database,
  JWT_SECRET: 'j'.repeat(40),
  API_LOG_LEVEL: 'silent',
};

describe('worker API configuration (ADR 030)', () => {
  it('has no worker listener and no error when the token is missing', () => {
    const config = readApiConfig(base);
    expect(config.workerApi).toBeUndefined();
    expect(config.workerApiStatus).toBe('token_missing');
    expect(config.host).toBe('127.0.0.1');
  });

  it('fails closed on a token shorter than 32 characters', () => {
    const config = readApiConfig({ ...base, WORKER_API_TOKEN: 'w'.repeat(31) });
    expect(config.workerApi).toBeUndefined();
    expect(config.workerApiStatus).toBe('token_too_short');
    // A blank token and a token of spaces count as missing.
    expect(
      readApiConfig({ ...base, WORKER_API_TOKEN: '   ' }).workerApiStatus,
    ).toBe('token_missing');
  });

  it('needs a database even with a good token', () => {
    const config = readApiConfig({
      WORKER_API_TOKEN: token,
      API_LOG_LEVEL: 'silent',
    });
    expect(config.workerApi).toBeUndefined();
    expect(config.workerApiStatus).toBe('database_missing');
  });

  it('starts on the private defaults when the token is long enough', () => {
    const config = readApiConfig({ ...base, WORKER_API_TOKEN: token });
    expect(config.workerApiStatus).toBe('enabled');
    expect(config.workerApi).toEqual({
      token,
      host: '127.0.0.1',
      port: 3001,
      leaseSeconds: 60,
      maxAttempts: 3,
      readSlots: 4,
    });
  });

  it('reads the host, port, lease and attempts', () => {
    const config = readApiConfig({
      ...base,
      WORKER_API_TOKEN: token,
      WORKER_API_HOST: '0.0.0.0',
      WORKER_API_PORT: '4100',
      WORKER_API_LEASE_SECONDS: '30',
      WORKER_API_MAX_ATTEMPTS: '5',
      WORKER_API_READ_SLOTS: '2',
    });
    expect(config.workerApi).toMatchObject({
      host: '0.0.0.0',
      port: 4100,
      leaseSeconds: 30,
      maxAttempts: 5,
      readSlots: 2,
    });
  });

  it.each([
    ['WORKER_API_PORT', '0'],
    ['WORKER_API_PORT', 'x'],
    ['WORKER_API_LEASE_SECONDS', '14'],
    ['WORKER_API_LEASE_SECONDS', '601'],
    ['WORKER_API_MAX_ATTEMPTS', '0'],
    ['WORKER_API_MAX_ATTEMPTS', '11'],
    ['WORKER_API_READ_SLOTS', '0'],
    ['WORKER_API_READ_SLOTS', '33'],
    ['WORKER_API_READ_SLOTS', 'x'],
  ])('rejects %s=%s', (name, value) => {
    expect(() =>
      readApiConfig({ ...base, WORKER_API_TOKEN: token, [name]: value }),
    ).toThrow(name);
  });

  it('refuses the public port for the worker listener', () => {
    expect(() =>
      readApiConfig({
        ...base,
        WORKER_API_TOKEN: token,
        API_PORT: '3001',
        WORKER_API_PORT: '3001',
      }),
    ).toThrow('must differ');
  });
});

describe('the worker token comparison', () => {
  it('matches only the exact token, whatever the length', () => {
    expect(tokensMatch(token, token)).toBe(true);
    expect(tokensMatch(token, `${token}x`)).toBe(false);
    expect(tokensMatch(token, token.slice(1))).toBe(false);
    expect(tokensMatch(token, '')).toBe(false);
    expect(tokensMatch(token, 'v'.repeat(32))).toBe(false);
  });
});

describe('buildServer with the worker listener off', () => {
  it('has no worker app and no worker route on the public app', async () => {
    const app = buildServer(readApiConfig({ API_LOG_LEVEL: 'silent' }));
    expect(app.workerApp).toBeNull();
    expect(app.workerApi).toBeNull();
    const response = await app.inject({
      method: 'POST',
      url: '/internal/v1/processing/claims',
    });
    expect(response.statusCode).toBe(404);
    await app.close();
  });
});
