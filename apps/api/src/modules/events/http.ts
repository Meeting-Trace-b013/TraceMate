import type { FastifyInstance } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { getActiveUser } from '../auth/store.js';
import {
  createEventHub,
  type EventHub,
  type HubOptions,
  type StreamSink,
} from './hub.js';
import {
  createEventPublisher,
  noEvents,
  type EventPublisher,
} from './publisher.js';

export const eventsPath = '/api/v1/events';

export interface EventTimings {
  /**
   * A comment line keeps proxies and the client's watchdog quiet. The client
   * is told the pace, so it notices a dead stream after a few missed lines.
   */
  heartbeatMs: number;
  /** How often the stream checks that its session is still valid. */
  revalidateMs: number;
}

export const eventTimingDefaults: EventTimings = {
  heartbeatMs: 5_000,
  revalidateMs: 30_000,
};

export interface EventsModule {
  hub: EventHub;
  publisher: EventPublisher;
}

export type EventOptions = Partial<HubOptions & EventTimings>;

/**
 * Registers `GET /api/v1/events` (ADR 038): one server-sent-events stream per
 * signed-in desktop. Returns the publisher the other modules call after they
 * save a change. Streams end when the session is revoked or expires and when
 * the server closes.
 */
export function registerEvents(
  app: FastifyInstance,
  database: ApiDatabase | null,
  options: EventOptions = {},
): EventsModule {
  const { heartbeatMs, revalidateMs, ...hubOptions } = options;
  const timings = {
    heartbeatMs: heartbeatMs ?? eventTimingDefaults.heartbeatMs,
    revalidateMs: revalidateMs ?? eventTimingDefaults.revalidateMs,
  };
  const hub = createEventHub(hubOptions);
  const publisher = database
    ? createEventPublisher(database, hub, app.log)
    : noEvents;

  app.get(eventsPath, { preHandler: app.authenticate }, (request, reply) => {
    const identity = request.identity;
    const expiry = (request.user as { exp?: unknown } | undefined)?.exp;
    if (!database || !identity || typeof expiry !== 'number') {
      return reply.code(401).header('www-authenticate', 'Bearer').send({
        error: 'Unauthorized',
        message: 'A valid session is required.',
        code: 'invalid_session',
      });
    }
    const expiresAt = new Date(expiry * 1000);
    const { user, sessionId } = identity;

    // The stream is written by hand, so Fastify must not touch the response.
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    raw.socket?.setNoDelay(true);
    raw.socket?.setKeepAlive(true);

    const sink: StreamSink = {
      write: (chunk) => raw.write(chunk),
      end: () => {
        raw.end();
        // The connection is never reused, and an open one would hold the
        // server's shutdown for the keep-alive time.
        raw.socket?.destroySoon();
      },
      get bufferedBytes() {
        return raw.writableLength;
      },
    };

    let timers: NodeJS.Timeout[] = [];
    const stop = () => {
      for (const timer of timers) clearInterval(timer);
      timers = [];
    };
    const connection = hub.connect(user.id, sink, stop);
    raw.on('close', () => {
      connection.close('client');
    });

    // The first frame tells the client the stream is live. It reads everything
    // again at this point, so anything it missed before is repaired.
    raw.write(
      `retry: 3000\nevent: ready\ndata: ${JSON.stringify({ heartbeatMs: timings.heartbeatMs })}\n\n`,
    );

    const beat = setInterval(() => {
      connection.heartbeat();
    }, timings.heartbeatMs);
    let checking = false;
    const check = setInterval(() => {
      if (checking) return;
      if (expiresAt.getTime() <= Date.now()) {
        connection.close('revoked');
        return;
      }
      checking = true;
      getActiveUser(database, user.id, sessionId, expiresAt)
        .then((active) => {
          if (!active) connection.close('revoked');
        })
        .catch(() => {
          // A database blip must not end healthy streams. The next tick retries.
        })
        .finally(() => {
          checking = false;
        });
    }, timings.revalidateMs);
    beat.unref();
    check.unref();
    timers = [beat, check];
    return reply;
  });

  // `preClose` runs before the server stops, which waits for open connections.
  app.addHook('preClose', () => {
    hub.closeAll('shutdown');
  });

  return { hub, publisher };
}
