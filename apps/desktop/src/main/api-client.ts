import type { APIError } from '@tracemate/contracts';
import { isApiError } from './api-validation';
import {
  describeTransportError,
  type TransportDiagnostic,
} from './transport-diagnostic';

export interface ApiRequest {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Uppercase: fetch does not normalize PATCH. */
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** A path below the API origin, such as `/api/v1/projects`. */
  path: string;
  /** Bearer token. Only main holds it. */
  token?: string;
  body?: unknown;
  idempotencyKey?: string;
  /**
   * Raw bytes sent as application/octet-stream (audio chunk upload). Mutually
   * exclusive with `body`. The same bytes and headers go out on every retry.
   */
  binaryBody?: Uint8Array;
  /** Extra request headers for the chunk upload. Never carries the token. */
  headers?: Readonly<Record<string, string>>;
}

export type ApiResponse =
  | { kind: 'ok'; status: number; body: unknown }
  | {
      kind: 'error';
      status: number;
      error: APIError | null;
      /** The raw Retry-After header, for the upload queue's backoff. */
      retryAfter?: string;
    }
  | {
      kind: 'network' | 'timeout';
      transportDiagnostic?: TransportDiagnostic;
      status?: number;
    }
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
    binaryBody,
    headers: extraHeaders,
    timeoutMs: requestTimeoutMs,
    signal: cancellation,
  }) => {
    const base = origin();
    if (!base) return { kind: 'configuration' };

    const headers: Record<string, string> = { accept: 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
    if (extraHeaders) {
      // Extra headers never replace the token, the key or the content type.
      for (const [name, value] of Object.entries(extraHeaders)) {
        if (
          ![
            'accept',
            'authorization',
            'content-type',
            'idempotency-key',
          ].includes(name.toLowerCase())
        )
          headers[name] = value;
      }
    }
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (binaryBody !== undefined)
      headers['content-type'] = 'application/octet-stream';

    const timeout = AbortSignal.timeout(requestTimeoutMs ?? timeoutMs);
    const signal = cancellation
      ? AbortSignal.any([timeout, cancellation])
      : timeout;
    let status: number | undefined;
    try {
      const response = await fetch(new URL(path, base), {
        method,
        headers,
        body:
          binaryBody !== undefined
            ? (binaryBody as Uint8Array<ArrayBuffer>)
            : body === undefined
              ? undefined
              : JSON.stringify(body),
        redirect: 'error',
        signal,
      });
      status = response.status;
      const payload = await readJson(response);
      return response.ok
        ? { kind: 'ok', status: response.status, body: payload }
        : {
            kind: 'error',
            status: response.status,
            error: isApiError(payload) ? payload : null,
            ...(response.headers.get('retry-after')
              ? { retryAfter: response.headers.get('retry-after') ?? '' }
              : {}),
          };
    } catch (error) {
      return {
        kind: timeout.aborted ? 'timeout' : 'network',
        transportDiagnostic: describeTransportError(
          error,
          status === undefined ? 'response_headers' : 'response_body',
        ),
        status,
      };
    }
  };
}
