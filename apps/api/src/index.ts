import { readApiConfig } from './config/environment.js';
import { buildServer } from './server.js';

const config = readApiConfig();
const app = buildServer(config);
let closing = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (closing) return;
  closing = true;

  app.log.info({ signal }, 'Shutting down API');
  try {
    await app.close();
  } catch (error) {
    app.log.error({ err: error }, 'API shutdown failed');
    process.exitCode = 1;
  }
}

try {
  await app.listen({ host: config.host, port: config.port });
  if (app.workerApp && config.workerApi) {
    await app.workerApp.listen({
      host: config.workerApi.host,
      port: config.workerApi.port,
    });
    app.log.info(
      { host: config.workerApi.host, port: config.workerApi.port },
      'Worker API listening on a private port',
    );
  } else if (config.workerApiStatus === 'token_missing') {
    app.log.info('The worker API is off: WORKER_API_TOKEN is not set.');
  } else {
    app.log.warn(
      { reason: config.workerApiStatus },
      'The worker API is off: WORKER_API_TOKEN needs at least 32 characters and a database.',
    );
  }
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
} catch (error) {
  app.log.fatal({ err: error }, 'API startup failed');
  process.exitCode = 1;
  await app.close().catch(() => {
    app.log.error('API startup cleanup failed.');
  });
}
