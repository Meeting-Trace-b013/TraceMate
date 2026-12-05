import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import type { DatabaseConfig } from '../config/database.js';
import * as schema from './schema.js';

export const databaseConnectTimeoutMs = 3_000;

export function createDatabase(
  config: DatabaseConfig,
  onIdleError: () => void,
) {
  const pool = new Pool({
    connectionString: config.connectionString,
    connectionTimeoutMillis: databaseConnectTimeoutMs,
  });
  pool.on('error', onIdleError);

  return drizzle({ client: pool, schema });
}

export type ApiDatabase = ReturnType<typeof createDatabase>;
