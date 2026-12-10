import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  defaultExtensionLinkPort,
  developmentExtensionId,
  extensionLinkHost,
  extensionLinkPath,
  maxExtensionClockSkewMs,
  maxExtensionMessageAgeMs,
  maxExtensionMessageBytes,
  parseExtensionMessage,
  type ExtensionMessage,
} from './extension-protocol';
import { formatPairingCode, tokensMatch } from './extension-token';

/**
 * The channel between the browser extension and main (Task 2.15, ADR 026).
 * Main reads only validated messages from it. The prototype is a loopback
 * HTTP listener. Task 3.10 can harden it or replace it, for example with
 * Chrome Native Messaging, behind this interface without touching the
 * detector or the policy.
 */
export interface ExtensionLink {
  /** Loads the token and starts listening. Rejects if it cannot. */
  start(): Promise<void>;
  stop(): Promise<void>;
  readonly state: ExtensionLinkState;
  /** Validated, fresh, first-seen messages, and changes of state. */
  subscribe(listener: (event: ExtensionLinkEvent) => void): () => void;
  /** The code to paste into the extension, once the link is running. */
  pairingCode(): string | null;
}

export type ExtensionLinkState = 'stopped' | 'starting' | 'running' | 'failed';

export type ExtensionLinkEvent =
  | { type: 'message'; message: ExtensionMessage }
  | { type: 'state'; state: ExtensionLinkState };

/**
 * Fixed diagnostic events. They never carry the token, a request body,
 * control text or header values (NFR-003).
 */
export type ExtensionLinkLogEvent =
  | { event: 'listening'; port: number }
  | { event: 'failed'; code: string }
  | { event: 'rejected'; reason: RejectReason; status: number };

export type RejectReason =
  | 'remote-address'
  | 'host'
  | 'preflight'
  | 'path'
  | 'method'
  | 'origin'
  | 'content-type'
  | 'token'
  | 'too-large'
  | 'malformed'
  | 'stale'
  | 'replay'
  | 'busy';

export interface LoopbackLinkOptions {
  /** 0 picks a free port, for tests. */
  port: number;
  /** Exact `chrome-extension://<id>` origins allowed to send reports. */
  allowedOrigins: readonly string[];
  loadToken(): Promise<string>;
  /** Only `127.0.0.1` is accepted. Anything else throws. */
  host?: string;
  now?(): number;
  log?(event: ExtensionLinkLogEvent): void;
}

const loopbackAddresses = new Set(['127.0.0.1', '::ffff:127.0.0.1']);
const extensionIdPattern = /^[a-p]{32}$/u;
const maxRememberedNonces = 4_096;

export function extensionOrigin(id: string): string {
  return `chrome-extension://${id}`;
}

export interface ExtensionLinkConfig {
  port: number;
  allowedOrigins: string[];
}

/**
 * Reads TRACEMATE_EXTENSION_PORT and TRACEMATE_EXTENSION_IDS. An invalid
 * value keeps the link closed rather than falling back to a guess.
 */
export function readExtensionLinkConfig(
  env: Partial<Record<string, string>>,
): { ok: true; value: ExtensionLinkConfig } | { ok: false; message: string } {
  const portText = env.TRACEMATE_EXTENSION_PORT?.trim();
  const port = portText ? Number(portText) : defaultExtensionLinkPort;
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 49151 ||
    (portText !== undefined && portText !== '' && !/^\d+$/u.test(portText))
  ) {
    return {
      ok: false,
      message:
        'TRACEMATE_EXTENSION_PORT must be a whole number from 1024 to 49151.',
    };
  }
  const idsText = env.TRACEMATE_EXTENSION_IDS?.trim();
  const ids = idsText
    ? idsText.split(',').map((id) => id.trim())
    : [developmentExtensionId];
  if (ids.length === 0 || ids.some((id) => !extensionIdPattern.test(id))) {
    return {
      ok: false,
      message:
        'TRACEMATE_EXTENSION_IDS must list 32-letter extension IDs (a to p), separated by commas.',
    };
  }
  return {
    ok: true,
    value: { port, allowedOrigins: ids.map(extensionOrigin) },
  };
}

interface RequestMeta {
  method: string | undefined;
  url: string | undefined;
  remoteAddress: string | undefined;
  host: string | undefined;
  origin: string | undefined;
  contentType: string | undefined;
  authorization: string | undefined;
  contentLength: string | undefined;
}

/**
 * Creates the loopback HTTP link. Each request must come from loopback, name
 * the bound address as its Host (against DNS rebinding), POST JSON to the one
 * path from an allowed extension origin with the per-install token, stay
 * under the size limit, pass the schema, be fresh and carry an unseen nonce.
 * Anything else is refused with a bare status and no CORS headers, so a web
 * page can neither complete a preflight nor read a response.
 */
export interface LoopbackExtensionLink extends ExtensionLink {
  /** The bound port while running, otherwise null. */
  readonly port: number | null;
}

export function createLoopbackExtensionLink(
  options: LoopbackLinkOptions,
): LoopbackExtensionLink {
  const host = options.host ?? extensionLinkHost;
  if (host !== extensionLinkHost) {
    throw new Error('The extension link binds to 127.0.0.1 only.');
  }
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const origins = new Set(options.allowedOrigins);
  const listeners = new Set<(event: ExtensionLinkEvent) => void>();
  const nonces = new Map<string, number>();
  let server: Server | null = null;
  let token: string | null = null;
  let boundPort: number | null = null;
  let state: ExtensionLinkState = 'stopped';

  function emit(event: ExtensionLinkEvent): void {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        // A failing listener must not affect the link or other listeners.
      }
    }
  }

  function setState(next: ExtensionLinkState): void {
    if (state === next) return;
    state = next;
    emit({ type: 'state', state: next });
  }

  function rejectMeta(meta: RequestMeta): [RejectReason, number] | null {
    if (!meta.remoteAddress || !loopbackAddresses.has(meta.remoteAddress)) {
      return ['remote-address', 403];
    }
    if (meta.host !== `${extensionLinkHost}:${boundPort}`) return ['host', 403];
    if (meta.method === 'OPTIONS') return ['preflight', 403];
    if (meta.url !== extensionLinkPath) return ['path', 404];
    if (meta.method !== 'POST') return ['method', 405];
    if (!meta.origin || !origins.has(meta.origin)) return ['origin', 403];
    const type = meta.contentType?.split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/json') return ['content-type', 415];
    const presented = meta.authorization?.startsWith('Bearer ')
      ? meta.authorization.slice('Bearer '.length)
      : '';
    if (!token || !tokensMatch(token, presented)) return ['token', 401];
    if (
      meta.contentLength !== undefined &&
      !(Number(meta.contentLength) <= maxExtensionMessageBytes)
    ) {
      return ['too-large', 413];
    }
    return null;
  }

  function acceptBody(body: string): [RejectReason, number] | ExtensionMessage {
    let decoded: unknown;
    try {
      decoded = JSON.parse(body);
    } catch {
      return ['malformed', 400];
    }
    const message = parseExtensionMessage(decoded);
    if (!message) return ['malformed', 400];
    const at = now();
    if (
      message.sentAt < at - maxExtensionMessageAgeMs ||
      message.sentAt > at + maxExtensionClockSkewMs
    ) {
      return ['stale', 409];
    }
    for (const [nonce, expiresAt] of nonces) {
      if (expiresAt < at) nonces.delete(nonce);
    }
    if (nonces.has(message.nonce)) return ['replay', 409];
    if (nonces.size >= maxRememberedNonces) return ['busy', 503];
    nonces.set(
      message.nonce,
      message.sentAt + maxExtensionMessageAgeMs + maxExtensionClockSkewMs,
    );
    return message;
  }

  function finish(response: ServerResponse, status: number): void {
    if (response.headersSent) return;
    response.writeHead(status, {
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-length': '0',
    });
    response.end();
  }

  function refuse(
    request: IncomingMessage,
    response: ServerResponse,
    [reason, status]: [RejectReason, number],
    close = false,
  ): void {
    log({ event: 'rejected', reason, status });
    if (close) {
      // Do not read the rest of the body. Close once the status is sent.
      response.setHeader('connection', 'close');
      response.once('finish', () => request.destroy());
    }
    finish(response, status);
  }

  function handle(request: IncomingMessage, response: ServerResponse): void {
    const header = (name: string) => {
      const value = request.headers[name];
      return Array.isArray(value) ? undefined : value;
    };
    const rejected = rejectMeta({
      method: request.method,
      url: request.url,
      remoteAddress: request.socket.remoteAddress,
      host: header('host'),
      origin: header('origin'),
      contentType: header('content-type'),
      authorization: header('authorization'),
      contentLength: header('content-length'),
    });
    if (rejected) {
      // Unread bodies are discarded with the connection.
      refuse(request, response, rejected, true);
      return;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    request.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > maxExtensionMessageBytes) {
        done = true;
        refuse(request, response, ['too-large', 413], true);
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (done) return;
      done = true;
      const result = acceptBody(Buffer.concat(chunks).toString('utf8'));
      if (Array.isArray(result)) {
        refuse(request, response, result);
        return;
      }
      finish(response, 204);
      emit({ type: 'message', message: result });
    });
    request.on('error', () => {
      done = true;
    });
  }

  return {
    get state() {
      return state;
    },

    get port() {
      return boundPort;
    },

    async start() {
      if (server) return;
      setState('starting');
      try {
        token = await options.loadToken();
        const created = createServer(
          {
            maxHeaderSize: 8_192,
            requestTimeout: 5_000,
            headersTimeout: 5_000,
          },
          handle,
        );
        created.maxConnections = 32;
        created.keepAliveTimeout = 2_000;
        await new Promise<void>((resolve, reject) => {
          created.once('error', reject);
          created.listen({ host, port: options.port, exclusive: true }, () => {
            created.off('error', reject);
            resolve();
          });
        });
        const address = created.address() as AddressInfo;
        if (address.address !== extensionLinkHost) {
          created.close();
          throw new Error('The extension link is not bound to loopback.');
        }
        server = created;
        boundPort = address.port;
        log({ event: 'listening', port: boundPort });
        setState('running');
      } catch (error) {
        token = null;
        const code =
          error instanceof Error && 'code' in error
            ? String((error as NodeJS.ErrnoException).code)
            : 'error';
        log({ event: 'failed', code });
        setState('failed');
        throw error;
      }
    },

    async stop() {
      const current = server;
      server = null;
      token = null;
      boundPort = null;
      nonces.clear();
      if (current) {
        current.closeAllConnections();
        await new Promise<void>((resolve) => current.close(() => resolve()));
      }
      setState('stopped');
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    pairingCode() {
      return token && boundPort !== null
        ? formatPairingCode(boundPort, token)
        : null;
    },
  };
}
