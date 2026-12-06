import { healthPath, isHealthResponseV1 } from '@tracemate/contracts';
import type { BackendHealth } from '../bridge';

export const defaultApiOrigin = 'http://127.0.0.1:3000';
const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'];

export const apiOriginMessage =
  'Set TRACEMATE_API_URL to a local HTTP origin or an HTTPS origin, then restart.';

/** The configured API origin, or null when it is not HTTPS or loopback HTTP. */
export function resolveApiOrigin(
  origin = process.env.TRACEMATE_API_URL ?? defaultApiOrigin,
): URL | null {
  const url = URL.parse(origin);
  const secure =
    url?.protocol === 'https:' ||
    (url?.protocol === 'http:' && loopbackHosts.includes(url.hostname));
  if (!url || !secure || ![url.origin, `${url.origin}/`].includes(origin)) {
    return null;
  }
  return url;
}

export async function checkBackendHealth(
  origin = process.env.TRACEMATE_API_URL ?? defaultApiOrigin,
): Promise<BackendHealth> {
  const url = resolveApiOrigin(origin);
  if (!url) {
    return {
      status: 'unavailable',
      message: apiOriginMessage,
    };
  }

  try {
    const response = await fetch(new URL(healthPath, url), {
      redirect: 'error',
      signal: AbortSignal.timeout(3_000),
      headers: { accept: 'application/json' },
    });

    if (!response.ok) {
      return {
        status: 'unavailable',
        message: `The backend returned HTTP ${response.status}. Check the API logs, then retry.`,
      };
    }

    const health: unknown = await response.json();
    if (isHealthResponseV1(health)) {
      return { status: 'connected', version: health.version };
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      return {
        status: 'unavailable',
        message: 'Check that the TraceMate API is running, then retry.',
      };
    }
  }

  return {
    status: 'unavailable',
    message:
      'The server returned an invalid health response. Check the TraceMate API URL.',
  };
}
