import { createRequire } from 'node:module';
import cors from '@fastify/cors';
import Fastify from 'fastify';
import {
  audioUploadDefaults,
  readApiConfig,
  workerApiDefaults,
} from './config/environment.js';
import { createDatabase, type ApiDatabase } from './db/connection.js';
import { registerAuthentication } from './modules/auth/http.js';
import { loadSigningKey } from './modules/auth/signing-key.js';
import { registerMeetings } from './modules/meetings/http.js';
import type { Clock } from './modules/meetings/presence.js';
import { registerProcessing } from './modules/processing/http.js';
import {
  buildWorkerApi,
  type WorkerApi,
} from './modules/processing/worker-http.js';
import { registerProjects } from './modules/projects/http.js';
import { registerRecordings } from './modules/recordings/http.js';
import { registerErrorHandling } from './plugins/error-handling.js';
import { registerHealthRoute } from './routes/health.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json') as { version: string };

declare module 'fastify' {
  interface FastifyInstance {
    database: ApiDatabase | null;
    /** The private worker listener's app (ADR 030), or null when it is off. */
    workerApp: FastifyInstance | null;
    workerApi: WorkerApi | null;
  }
}

export interface ServerOptions {
  /** Replaces the wall clock for recorder presence. Tests move time with it. */
  clock?: Clock;
  /** Replaces the wall clock for job leases. Tests move time with it. */
  workerClock?: () => Date;
  /** The lease sweep period. Zero turns the timer off. */
  workerSweepIntervalMs?: number;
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
  // The worker listener is a second Fastify instance in this process. It shares
  // the pool and has no route on the public app. It is built only when the
  // token and database allow it, and it never opens a second audio owner.
  const workerApi =
    database && config.workerApi
      ? buildWorkerApi(
          database,
          {
            token: config.workerApi.token,
            settings: {
              leaseSeconds: config.workerApi.leaseSeconds,
              maxAttempts: config.workerApi.maxAttempts,
            },
            clock: options.workerClock ?? (() => new Date()),
            sweepIntervalMs:
              options.workerSweepIntervalMs ??
              workerApiDefaults.sweepIntervalMs,
          },
          app.log.child({ listener: 'worker' }),
        )
      : null;
  app.decorate('workerApi', workerApi);
  app.decorate('workerApp', workerApi?.app ?? null);
  const closeRecordings = registerRecordings(
    app,
    database,
    config.audioStorageDirectory,
    config.audioUploadSlots ?? audioUploadDefaults.slots,
    config.audioBodyTimeoutMs ?? audioUploadDefaults.bodyTimeoutMs,
  );
  if (database) {
    // Shutdown order: the worker listener and its sweep, then the audio
    // ownership lock, then the pool.
    app.addHook('onClose', async () => {
      await workerApi?.close();
      closeRecordings();
      await database.$client.end();
    });
  }

  return app;
}
