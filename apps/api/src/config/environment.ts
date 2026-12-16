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

/** The shortest worker token the private listener accepts (ADR 030). */
export const minimumWorkerTokenLength = 32;

export const workerApiDefaults = {
  host: '127.0.0.1',
  port: 3001,
  leaseSeconds: 60,
  maxAttempts: 3,
  sweepIntervalMs: 15_000,
  /** Audio reads in flight at once, separate from the upload slots (ADR 030). */
  readSlots: 4,
} as const;

export interface WorkerApiConfig {
  token: string;
  host: string;
  port: number;
  leaseSeconds: number;
  maxAttempts: number;
  readSlots: number;
}

/** Why the worker listener is off, so the entry point can say so without the token. */
export type WorkerApiStatus =
  'enabled' | 'token_missing' | 'token_too_short' | 'database_missing';

export interface ApiConfig {
  host: string;
  port: number;
  logLevel: LogLevel;
  corsOrigin?: string;
  database?: DatabaseConfig;
  signingKey?: SigningKeySettings;
  audioStorageDirectory?: string;
  audioUploadSlots?: number;
  audioBodyTimeoutMs?: number;
  /** Present only when the private worker listener is configured to start. */
  workerApi?: WorkerApiConfig;
  workerApiStatus: WorkerApiStatus;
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

/**
 * Fails closed. Without a database and a token of at least 32 characters the
 * worker listener does not exist, and the public API still starts.
 */
function readWorkerApi(
  env: NodeJS.ProcessEnv,
  config: ApiConfig,
  publicPort: number,
) {
  const token = env.WORKER_API_TOKEN?.trim() ?? '';
  config.workerApiStatus = !token
    ? 'token_missing'
    : token.length < minimumWorkerTokenLength
      ? 'token_too_short'
      : !config.database
        ? 'database_missing'
        : 'enabled';
  // Settings are checked even when the listener is off, so a typo shows early.
  const workerPort = parseTcpPort(
    env.WORKER_API_PORT ?? String(workerApiDefaults.port),
  );
  if (workerPort === undefined)
    throw new Error('WORKER_API_PORT must be an integer between 1 and 65535.');
  const leaseSeconds =
    readBoundedInteger(env, 'WORKER_API_LEASE_SECONDS', 15, 600) ??
    workerApiDefaults.leaseSeconds;
  const maxAttempts =
    readBoundedInteger(env, 'WORKER_API_MAX_ATTEMPTS', 1, 10) ??
    workerApiDefaults.maxAttempts;
  const readSlots =
    readBoundedInteger(env, 'WORKER_API_READ_SLOTS', 1, 32) ??
    workerApiDefaults.readSlots;
  if (config.workerApiStatus !== 'enabled') return;
  const host = env.WORKER_API_HOST?.trim() || workerApiDefaults.host;
  if (workerPort === publicPort && host === config.host)
    throw new Error('WORKER_API_PORT must differ from API_PORT.');
  config.workerApi = {
    token,
    host,
    port: workerPort,
    leaseSeconds,
    maxAttempts,
    readSlots,
  };
}

export function readApiConfig(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ApiConfig {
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

  const config: ApiConfig = {
    host,
    port,
    logLevel,
    workerApiStatus: 'token_missing',
  };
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
    // The audio volume is a private POSIX directory (ADR 018): its privacy
    // check reads owner and mode bits, which Windows does not have. Refuse
    // here, before the database, with the way out (FIX-09).
    if (platform === 'win32') {
      throw new Error(
        'API_AUDIO_STORAGE_DIRECTORY needs a POSIX filesystem. On Windows, run the API in Docker (npm run deploy:up) or leave it unset.',
      );
    }
    config.audioStorageDirectory = audioStorageDirectory;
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
  readWorkerApi(env, config, port);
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
