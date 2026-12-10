import { createRequire } from 'node:module';
import cors from '@fastify/cors';
import Fastify from 'fastify';
import { audioUploadDefaults, readApiConfig } from './config/environment.js';
import { createDatabase, type ApiDatabase } from './db/connection.js';
import { registerAuthentication } from './modules/auth/http.js';
import { loadSigningKey } from './modules/auth/signing-key.js';
import { registerMeetings } from './modules/meetings/http.js';
import {
  createCoordinator,
  prepareInputs,
  readWorkerAudio,
  type CoordinatorOptions,
  type StageHandlers,
} from './modules/processing/coordinator.js';
import { registerProcessing } from './modules/processing/http.js';
import { createProcessingQueue } from './modules/processing/queue.js';
import { speechHandler } from './modules/processing/speech.js';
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

export function buildServer(
  config = readApiConfig(),
  processing: { handlers?: StageHandlers; options?: CoordinatorOptions } = {},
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
  registerMeetings(app, database, signingKey);
  const recordings = registerRecordings(
    app,
    database,
    config.audioStorageDirectory,
    config.audioUploadSlots ?? audioUploadDefaults.slots,
    config.audioBodyTimeoutMs ?? audioUploadDefaults.bodyTimeoutMs,
  );
  const coordinator =
    database && config.redisUrl && config.audioStorageDirectory
      ? createCoordinator(
          database,
          createProcessingQueue(database, config.redisUrl, () =>
            app.log.warn('Processing queue connection is unavailable.'),
          ),
          {
            preparing: prepareInputs,
            transcribing: config.speechPython
              ? speechHandler(config.speechPython)
              : undefined,
            ...processing.handlers,
          },
          readWorkerAudio(database, recordings.getStorage),
          () =>
            app.log.warn(
              'Processing coordinator will retry after an infrastructure error.',
            ),
          processing.options,
        )
      : undefined;
  registerProcessing(app, database, Boolean(coordinator));
  if (coordinator) app.addHook('onReady', async () => coordinator.start());
  if (database) {
    app.addHook('onClose', async () => {
      await coordinator?.close();
      recordings.close();
      await database.$client.end();
    });
  }

  return app;
}
