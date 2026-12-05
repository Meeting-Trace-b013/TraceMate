import { parseTcpPort } from '@tracemate/shared';

export interface DatabaseConfig {
  connectionString: string;
}

const invalidDatabaseUrl =
  'DATABASE_URL must be a PostgreSQL URL with a host, database name, and valid port.';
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

  return { connectionString };
}
