import { createRequire } from 'node:module';
import cors from '@fastify/cors';
import Fastify from 'fastify';
import { audioUploadDefaults, readApiConfig } from './config/environment.js';
import { createDatabase, type ApiDatabase } from './db/connection.js';
import { registerAuthentication } from './modules/auth/http.js';
import { loadSigningKey } from './modules/auth/signing-key.js';
import { registerMeetings } from './modules/meetings/http.js';
import type { Clock } from './modules/meetings/presence.js';
import { registerProcessing } from './modules/processing/http.js';
import { registerProjects } from './modules/projects/http.js';
import { registerRecordings } from './modules/recordings/http.js';
import { registerErrorHandling } from './plugins/error-handling.js';
import { registerHealthRoute } from './routes/health.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json') as { version: string };

declare module 'fastify' {
  interface FastifyInstance {
    database: ApiDatabase | null;
  }
}

export interface ServerOptions {
  /** Replaces the wall clock for recorder presence. Tests move time with it. */
  clock?: Clock;
}

export function buildServer(
  config = readApiConfig(),
  options: ServerOptions = {},
) {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      serializers: {
        req: (request) => ({
          method: request.method,
          url: request.url?.split('?', 1)[0],
          version: request.headers['accept-version']?.toString(),
          host: request.host,
          remoteAddress: request.ip,
          remotePort: request.socket.remotePort,
        }),
      },
    },
  });

  registerErrorHandling(app);
  const database = config.database
    ? createDatabase(config.database, () => {
        app.log.warn('PostgreSQL closed an idle connection.');
      })
    : null;

  app.decorate('database', database);
  if (config.corsOrigin) {
    void app.register(cors, {
      origin: [config.corsOrigin],
      methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'],
    });
  }
  registerHealthRoute(app, version);
  const signingKey = database ? loadSigningKey(config.signingKey) : undefined;
  registerAuthentication(app, database, signingKey);
  registerProjects(app, database);
  registerMeetings(app, database, signingKey, options.clock);
  registerProcessing(app, database);
  const closeRecordings = registerRecordings(
    app,
    database,
    config.audioStorageDirectory,
    config.audioUploadSlots ?? audioUploadDefaults.slots,
    config.audioBodyTimeoutMs ?? audioUploadDefaults.bodyTimeoutMs,
  );
  if (database) {
    app.addHook('onClose', async () => {
      closeRecordings();
      await database.$client.end();
    });
  }

  return app;
}
