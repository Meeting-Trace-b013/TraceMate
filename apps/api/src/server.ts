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
import { registerServerTime } from './modules/clock/http.js';
import { registerRecordingConsent } from './modules/consent/http.js';
import { registerPreferences } from './modules/preferences/http.js';
import { loadSigningKey } from './modules/auth/signing-key.js';
import { registerEvents, type EventOptions } from './modules/events/http.js';
import { noEvents, type EventPublisher } from './modules/events/publisher.js';
import { registerMeetings } from './modules/meetings/http.js';
import type { Clock } from './modules/meetings/presence.js';
import { registerProcessing } from './modules/processing/http.js';
import type { AudioReadHooks } from './modules/processing/audio-read.js';
import {
  buildWorkerApi,
  type WorkerApi,
} from './modules/processing/worker-http.js';
import { registerProjects } from './modules/projects/http.js';
import { registerRecordings } from './modules/recordings/http.js';
import { registerReviews } from './modules/reviews/http.js';
import { registerTasks } from './modules/tasks/http.js';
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
    /** Removes the queued audio of deleted meetings now (ADR 043). */
    purgeAudio: () => Promise<unknown>;
  }
}

export interface ServerOptions {
  /** Replaces the wall clock for recorder presence. Tests move time with it. */
  clock?: Clock;
  /** Replaces the wall clock for job leases. Tests move time with it. */
  workerClock?: () => Date;
  /** The lease sweep period. Zero turns the timer off. */
  workerSweepIntervalMs?: number;
  /**
   * How often stays of disconnected accounts close (FEAT-09). Zero turns the
   * timer off; tests run the sweep themselves.
   */
  attendanceSweepIntervalMs?: number;
  /**
   * How often the audio of deleted meetings is removed (ADR 043). Zero turns
   * the timer off; tests run a pass with `app.purgeAudio()`.
   */
  audioPurgeIntervalMs?: number;
  /** Test seams in the audio read route. Never set in production. */
  workerAudioHooks?: AudioReadHooks;
  /** Timings and limits of the realtime stream. Tests shorten them. */
  events?: EventOptions;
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
  // The sign-in prompt publishes once the realtime module below exists.
  const realtime: { publisher: EventPublisher } = { publisher: noEvents };
  registerAuthentication(app, database, signingKey, () => realtime.publisher);
  registerServerTime(app, database);
  const { publisher: events } = registerEvents(app, database, options.events);
  realtime.publisher = events;
  registerRecordingConsent(app, database, events);
  registerPreferences(app, database);
  registerProjects(app, database, events);
  registerMeetings(app, database, signingKey, options.clock, events, {
    attendanceSweepIntervalMs: options.attendanceSweepIntervalMs,
  });
  registerProcessing(app, database, events);
  registerReviews(app, database, events);
  registerTasks(app, database, events);
  const recordings = registerRecordings(
    app,
    database,
    config.audioStorageDirectory,
    config.audioUploadSlots ?? audioUploadDefaults.slots,
    config.audioBodyTimeoutMs ?? audioUploadDefaults.bodyTimeoutMs,
    events,
    { audioPurgeIntervalMs: options.audioPurgeIntervalMs },
  );
  app.decorate('purgeAudio', recordings.purgeAudio);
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
            readSlots: config.workerApi.readSlots,
            events,
            audio: recordings.storage,
            ...(options.workerAudioHooks
              ? { audioHooks: options.workerAudioHooks }
              : {}),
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
  if (database) {
    // Shutdown order: the worker listener and its sweep, then the audio
    // ownership lock, then the pool.
    app.addHook('onClose', async () => {
      await workerApi?.close();
      recordings.close();
      await database.$client.end();
    });
  }

  return app;
}
