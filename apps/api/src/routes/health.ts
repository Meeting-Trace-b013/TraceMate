import type { FastifyInstance } from 'fastify';
import { healthPath, type HealthResponseV1 } from '@tracemate/contracts';

export function registerHealthRoute(
  app: FastifyInstance,
  version: string,
): void {
  app.get<{ Reply: HealthResponseV1 }>(healthPath, async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return {
      status: 'ok',
      version,
      timestamp: new Date().toISOString(),
    };
  });
}
