import { parseTcpPort } from '@tracemate/shared';

const logLevels = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
] as const;
type LogLevel = (typeof logLevels)[number];

export interface ApiConfig {
  host: string;
  port: number;
  logLevel: LogLevel;
  corsOrigin?: string;
}

export function readApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const port = parseTcpPort(env.API_PORT ?? '3000');
  if (port === undefined) {
    throw new Error('API_PORT must be an integer between 1 and 65535.');
  }

  const logLevel = logLevels.find(
    (level) => level === (env.API_LOG_LEVEL ?? 'info'),
  );
  if (!logLevel) {
    throw new Error('API_LOG_LEVEL must be a valid Pino log level.');
  }

  const host = env.API_HOST?.trim() || '127.0.0.1';
  const corsOrigin =
    env.API_CORS_ORIGIN ??
    (env.NODE_ENV === 'production' ? '' : 'http://127.0.0.1:5173');

  if (!corsOrigin) return { host, port, logLevel };

  const url = URL.parse(corsOrigin);
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.origin !== corsOrigin
  ) {
    throw new Error(
      'API_CORS_ORIGIN must be an HTTP(S) origin without a trailing slash.',
    );
  }

  return { host, port, logLevel, corsOrigin };
}
