import { parseTcpPort } from '@tracemate/shared';
import { Client } from 'pg';

export interface DatabaseConfig {
  connectionString: string;
}

const invalidDatabaseUrl =
  'DATABASE_URL must be a PostgreSQL URL with a host, database name, and valid port.';
const invalidConnectionSettings =
  'DATABASE_URL contains invalid PostgreSQL connection settings.';
const connectionKeys = [
  'host',
  'port',
  'dbname',
  'database',
  'user',
  'password',
];

export function readDatabaseConfig(
  env: NodeJS.ProcessEnv = process.env,
): DatabaseConfig | undefined {
  const connectionString = env.DATABASE_URL;
  if (connectionString === undefined) return undefined;

  const url = URL.parse(connectionString);
  if (
    !url ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname ||
    !url.pathname.slice(1) ||
    (url.port && parseTcpPort(url.port) === undefined) ||
    url.hash ||
    connectionString !== connectionString.trim() ||
    connectionKeys.some((key) => url.searchParams.has(key))
  ) {
    throw new Error(invalidDatabaseUrl);
  }

  try {
    decodeURIComponent(connectionString);
  } catch {
    throw new Error(invalidDatabaseUrl);
  }

  let port: number;
  try {
    // The driver resolves its options here. Only connect() opens the connection.
    ({ port } = new Client({ connectionString }));
  } catch {
    throw new Error(invalidConnectionSettings);
  }
  if (parseTcpPort(String(port)) === undefined) {
    throw new Error(invalidConnectionSettings);
  }

  return { connectionString };
}
