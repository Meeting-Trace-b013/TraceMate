import { STATUS_CODES } from 'node:http';
import {
  serverTimePath,
  type APIError,
  type ServerTime,
} from '@tracemate/contracts';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';

/**
 * The server clock as PostgreSQL reads it (ADR 010). Recording admission
 * compares chunk and session times with `clock_timestamp()` (ADR 018), so the
 * desktop measures its offset against that same clock and never against the
 * API process clock, which may be on another host.
 */
export async function readServerClock(database: ApiDatabase): Promise<number> {
  const result = await database.execute<{ now: number }>(
    sql`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::double precision AS now`,
  );
  const now = Number(result.rows[0]?.now);
  if (!Number.isSafeInteger(now)) throw new Error('Invalid database clock.');
  return now;
}

/**
 * `GET /api/v1/time` (sampleServerTime). Authenticated, uncached, no body.
 * The handler does one statement after authentication, so the reading sits
 * inside the client's round trip and its midpoint bound holds (ADR 010).
 */
export function registerServerTime(
  app: FastifyInstance,
  database: ApiDatabase | null,
): void {
  app.get<{ Reply: ServerTime | APIError }>(
    serverTimePath,
    { preHandler: app.authenticate },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      if (!database || !request.identity)
        return reply.code(503).send({
          error: STATUS_CODES[503] ?? 'Service Unavailable',
          message: 'Server time is unavailable.',
          code: 'time_unavailable',
        });
      try {
        const now = await readServerClock(database);
        return reply.send({ serverTime: new Date(now).toISOString() });
      } catch {
        request.log.error('Could not read the server clock.');
        return reply.code(503).send({
          error: STATUS_CODES[503] ?? 'Service Unavailable',
          message: 'Server time is unavailable.',
          code: 'time_unavailable',
        });
      }
    },
  );
}
