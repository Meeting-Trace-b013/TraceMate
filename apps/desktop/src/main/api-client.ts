import type { APIError } from '@tracemate/contracts';
import { isApiError } from './api-validation';

export interface ApiRequest {
  timeoutMs?: number;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** A path below the API origin, such as `/api/v1/projects`. */
  path: string;
  /** Bearer token. Only main holds it. */
  token?: string;
  body?: unknown;
  idempotencyKey?: string;
}

export type ApiResponse =
  | { kind: 'ok'; status: number; body: unknown }
  | { kind: 'error'; status: number; error: APIError | null }
  | { kind: 'network' }
  | { kind: 'timeout' }
  | { kind: 'configuration' };

export type ApiTransport = (request: ApiRequest) => Promise<ApiResponse>;

export interface ApiTransportOptions {
  /** The validated API origin, or null when the configuration is unusable. */
  origin: () => URL | null;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

async function readJson(response: Response): Promise<unknown> {
  if (response.status === 204) return null;
  try {
    return await response.json();
  } catch (error) {
    // Even if an error body is unreadable, the HTTP status is authoritative.
    if (!response.ok || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/**
 * Sends one JSON request to the TraceMate API from the main process. It
 * refuses redirects so a bearer token never follows a redirect elsewhere.
 */
export function createApiTransport({
  origin,
  fetch = globalThis.fetch,
  timeoutMs = 10_000,
}: ApiTransportOptions): ApiTransport {
  return async ({
    method,
    path,
    token,
    body,
    idempotencyKey,
    timeoutMs: requestTimeoutMs,
  }) => {
    const base = origin();
    if (!base) return { kind: 'configuration' };

    const headers: Record<string, string> = { accept: 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
    if (body !== undefined) headers['content-type'] = 'application/json';

    const signal = AbortSignal.timeout(requestTimeoutMs ?? timeoutMs);
    try {
      const response = await fetch(new URL(path, base), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal,
      });
      const payload = await readJson(response);
      return response.ok
        ? { kind: 'ok', status: response.status, body: payload }
        : {
            kind: 'error',
            status: response.status,
            error: isApiError(payload) ? payload : null,
          };
    } catch {
      return signal.aborted ? { kind: 'timeout' } : { kind: 'network' };
    }
  };
}
