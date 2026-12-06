import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';
import type { DatabaseConfig } from '../config/database.js';
import { databaseConnectTimeoutMs } from './connection.js';

export const migrationsFolder = fileURLToPath(
  new URL('../../drizzle/', import.meta.url),
);

export async function applyMigrations(
  config: DatabaseConfig,
  folder = migrationsFolder,
): Promise<void> {
  const client = new Client({
    connectionString: config.connectionString,
    connectionTimeoutMillis: databaseConnectTimeoutMs,
  });
  let connectionError: Error | undefined;
  client.on('error', (error) => {
    connectionError = error;
  });

  try {
    await client.connect();
    await client.query("set lock_timeout = '5s'");
    // The dedicated session holds the lock through both the journal check and writes.
    await client.query(
      "select pg_advisory_lock(hashtextextended('tracemate-api-migrations', 0))",
    );
    await migrate(drizzle({ client }), { migrationsFolder: folder });
    if (connectionError) throw connectionError;
  } finally {
    await client.end();
  }
}
