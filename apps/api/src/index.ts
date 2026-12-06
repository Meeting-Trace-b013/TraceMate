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
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
} catch (error) {
  app.log.fatal({ err: error }, 'API startup failed');
  process.exitCode = 1;
  await app.close().catch(() => {
    app.log.error('API startup cleanup failed.');
  });
}
