import { createRequire } from 'node:module';
import cors from '@fastify/cors';
import Fastify from 'fastify';
import { readApiConfig } from './config/environment.js';
import { registerErrorHandling } from './plugins/error-handling.js';
import { registerHealthRoute } from './routes/health.js';

const require = createRequire(import.meta.url);
const { version } = require('../package.json') as { version: string };

export function buildServer(config = readApiConfig()) {
  const app = Fastify({ logger: { level: config.logLevel } });

  registerErrorHandling(app);
  if (config.corsOrigin) {
    void app.register(cors, { origin: [config.corsOrigin], methods: ['GET'] });
  }
  registerHealthRoute(app, version);

  return app;
}
