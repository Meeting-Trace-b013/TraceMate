import { healthPath, isHealthResponseV1 } from '@tracemate/contracts';
import type { BackendHealth } from '../bridge';
import { buildProfile, type BuildProfile } from './build-profile';

export const defaultApiOrigin = 'http://127.0.0.1:3000';
const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'];

export const apiOriginMessage =
  'Set TRACEMATE_API_URL to a local HTTP origin or an HTTPS origin, then restart.';

/**
 * The server this build uses. A beta build has one fixed server, so no
 * environment variable can send its audio elsewhere (ADR 045).
 */
export function configuredApiOrigin(
  profile: BuildProfile = buildProfile,
  configured = process.env.TRACEMATE_API_URL,
): string {
  if (profile.beta) return profile.apiOrigin ?? '';
  return configured ?? defaultApiOrigin;
}

/** What a person can do when the server does not answer. */
export function unreachableMessage(
  profile: BuildProfile = buildProfile,
): string {
  return profile.beta
    ? 'TraceMate cannot reach the team server. Open Tailscale and check that it says Connected, then try again. If it is connected, the server is off: ask the person who runs it.'
    : 'TraceMate cannot reach the server. Check your network connection and that the API is running, then try again.';
}

/** Tailscale answers the server's name, so an unknown name means it is off. */
function isUnknownName(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined;
  const code =
    cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
  return code === 'ENOTFOUND' || code === 'EAI_AGAIN';
}

/** The configured API origin, or null when it is not HTTPS or loopback HTTP. */
export function resolveApiOrigin(
  origin: string = configuredApiOrigin(),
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
  origin: string = configuredApiOrigin(),
  profile: BuildProfile = buildProfile,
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
        message: profile.beta
          ? 'Tailscale is connected, but the team server is not running. Ask the person who runs it, then try again.'
          : `The backend returned HTTP ${response.status}. Check the API logs, then retry.`,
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
        message: !profile.beta
          ? 'Check that the TraceMate API is running, then retry.'
          : isUnknownName(error)
            ? 'Tailscale is not connected. Open Tailscale, connect, then try again.'
            : unreachableMessage(profile),
      };
    }
  }

  return {
    status: 'unavailable',
    message:
      'The server returned an invalid health response. Check the TraceMate API URL.',
  };
}
