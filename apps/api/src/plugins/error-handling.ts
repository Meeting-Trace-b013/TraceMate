import { STATUS_CODES } from 'node:http';
import type { FastifyInstance } from 'fastify';

export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler((_request, reply) => {
    return reply
      .code(404)
      .send({ error: 'Not Found', message: 'Route not found.' });
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof Error && 'statusCode' in error) {
      const status = error.statusCode;
      if (typeof status === 'number' && status >= 400 && status < 500) {
        return reply.code(status).send({
          error: STATUS_CODES[status] ?? 'Request Error',
          message: error.message,
        });
      }
    }

    request.log.error({ err: error }, 'Request failed');
    return reply.code(500).send({
      error: 'Internal Server Error',
      message: 'An unexpected error occurred.',
    });
  });
}
