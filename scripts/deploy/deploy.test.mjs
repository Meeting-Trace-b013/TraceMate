/* global Response */

import { describe, expect, it } from 'vitest';
import {
  buildEnvFile,
  checkHealth,
  countLeaks,
  normalizeServerUrl,
  parseEnv,
  parseTunnelUrl,
  validateDeployEnv,
} from './deploy.mjs';

describe('deployment helper', () => {
  it('reads the newest quick tunnel address from logs', () => {
    const logs = [
      'INF |  https://first-one.trycloudflare.com  |',
      'INF Registered tunnel connection',
      'INF |  https://second-two.trycloudflare.com  |',
    ].join('\n');
    expect(parseTunnelUrl(logs)).toBe('https://second-two.trycloudflare.com');
    expect(parseTunnelUrl('nothing here')).toBeUndefined();
    expect(parseTunnelUrl('https://api.trycloudflare.com/tunnel')).toBe(
      'https://api.trycloudflare.com',
    );
  });

  it('rejects missing, default and weak database passwords', () => {
    expect(validateDeployEnv({})).toHaveLength(1);
    expect(
      validateDeployEnv({ POSTGRES_PASSWORD: 'tracemate_local' }),
    ).toHaveLength(1);
    expect(validateDeployEnv({ POSTGRES_PASSWORD: 'short' })).toHaveLength(1);
    expect(
      validateDeployEnv({ POSTGRES_PASSWORD: 'p@ss/word-with-symbols-1' }),
    ).toHaveLength(1);
    expect(validateDeployEnv({ POSTGRES_PASSWORD: 'a'.repeat(32) })).toEqual(
      [],
    );
  });

  it('requires a tunnel token only for the stable tunnel', () => {
    const values = { POSTGRES_PASSWORD: 'a'.repeat(32) };
    expect(validateDeployEnv(values)).toEqual([]);
    expect(validateDeployEnv(values, { stable: true })).toHaveLength(1);
    expect(
      validateDeployEnv({ ...values, TUNNEL_TOKEN: 'x' }, { stable: true }),
    ).toEqual([]);
  });

  it('writes the generated password and keeps the other settings', () => {
    const template =
      'POSTGRES_DB=tracemate\nPOSTGRES_PASSWORD=\nTUNNEL_TOKEN=\n';
    const values = parseEnv(buildEnvFile(template, 'secret-value'));
    expect(values).toEqual({
      POSTGRES_DB: 'tracemate',
      POSTGRES_PASSWORD: 'secret-value',
      TUNNEL_TOKEN: '',
    });
  });

  it('accepts only HTTPS origins as the server address', () => {
    expect(normalizeServerUrl('https://a-b.trycloudflare.com/')).toBe(
      'https://a-b.trycloudflare.com',
    );
    for (const bad of [
      'http://a.example.com',
      'https://a.example.com/api',
      'https://a.example.com/?x=1',
      'nope',
      undefined,
    ]) {
      expect(() => normalizeServerUrl(bad)).toThrow();
    }
  });

  it('checks the health endpoint', async () => {
    const ok = async (url) => {
      expect(url).toBe('https://a.example.com/api/v1/health');
      return Response.json({ status: 'ok', version: '0.1.0' });
    };
    await expect(
      checkHealth('https://a.example.com', ok),
    ).resolves.toMatchObject({ status: 'ok' });
    const down = async () => new Response('bad gateway', { status: 502 });
    await expect(checkHealth('https://a.example.com', down)).rejects.toThrow(
      '502',
    );
  });

  it('counts secrets that appear in logs and ignores empty ones', () => {
    const logs = 'login ok token=abc123 user=a@example.test';
    expect(countLeaks(logs, ['abc123', 'zzz', undefined, ''])).toBe(1);
    expect(countLeaks(logs, ['nope'])).toBe(0);
  });
});
