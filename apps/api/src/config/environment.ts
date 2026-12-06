import { parseTcpPort } from '@tracemate/shared';
import { isAbsolute } from 'node:path';
import { readDatabaseConfig, type DatabaseConfig } from './database.js';
import type { SigningKeySettings } from '../modules/auth/signing-key.js';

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
  database?: DatabaseConfig;
  signingKey?: SigningKeySettings;
  audioStorageDirectory?: string;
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

  const config: ApiConfig = { host, port, logLevel };
  const audioStorageDirectory = env.API_AUDIO_STORAGE_DIRECTORY?.trim();
  if (audioStorageDirectory) {
    if (!isAbsolute(audioStorageDirectory)) {
      throw new Error('API_AUDIO_STORAGE_DIRECTORY must be an absolute path.');
    }
    config.audioStorageDirectory = audioStorageDirectory;
  }
  const database = readDatabaseConfig(env);
  if (database) {
    config.database = database;
    config.signingKey = {
      secret: env.JWT_SECRET,
      file: env.JWT_SECRET_FILE,
    };
  }
  if (!corsOrigin) return config;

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

  return { ...config, corsOrigin };
}
