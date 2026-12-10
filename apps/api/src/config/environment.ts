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

export const audioUploadDefaults = { slots: 8, bodyTimeoutMs: 20_000 };

export interface ApiConfig {
  host: string;
  port: number;
  logLevel: LogLevel;
  corsOrigin?: string;
  database?: DatabaseConfig;
  signingKey?: SigningKeySettings;
  audioStorageDirectory?: string;
  redisUrl?: string;
  speechPython?: string;
  audioUploadSlots?: number;
  audioBodyTimeoutMs?: number;
}

function readBoundedInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  min: number,
  max: number,
) {
  const raw = env[name];
  if (raw === undefined) return;
  const value = Number(raw);
  if (
    !/^\d+$/.test(raw) ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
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
  const slots = readBoundedInteger(env, 'API_AUDIO_UPLOAD_SLOTS', 1, 32);
  const timeout = readBoundedInteger(
    env,
    'API_AUDIO_BODY_TIMEOUT_MS',
    100,
    120_000,
  );
  if (slots !== undefined) config.audioUploadSlots = slots;
  if (timeout !== undefined) config.audioBodyTimeoutMs = timeout;
  const audioStorageDirectory = env.API_AUDIO_STORAGE_DIRECTORY?.trim();
  if (audioStorageDirectory) {
    if (!isAbsolute(audioStorageDirectory)) {
      throw new Error('API_AUDIO_STORAGE_DIRECTORY must be an absolute path.');
    }
    config.audioStorageDirectory = audioStorageDirectory;
  }
  const speechPython = env.API_SPEECH_PYTHON?.trim();
  if (speechPython) {
    if (!isAbsolute(speechPython))
      throw new Error('API_SPEECH_PYTHON must be an absolute path.');
    config.speechPython = speechPython;
  }
  const redisUrl = env.REDIS_URL?.trim();
  if (redisUrl) {
    const url = URL.parse(redisUrl);
    if (
      !url ||
      !url.hostname ||
      !['redis:', 'rediss:'].includes(url.protocol) ||
      (url.pathname !== '' && !/^\/\d*$/.test(url.pathname)) ||
      url.search ||
      url.hash
    )
      throw new Error('REDIS_URL must be a Redis connection URL.');
    config.redisUrl = redisUrl;
  }
  const database = readDatabaseConfig(env);
  if (env.NODE_ENV === 'production' && (!database || !audioStorageDirectory)) {
    throw new Error(
      'DATABASE_URL and API_AUDIO_STORAGE_DIRECTORY are required when NODE_ENV=production.',
    );
  }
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
