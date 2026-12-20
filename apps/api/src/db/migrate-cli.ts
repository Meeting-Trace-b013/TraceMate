import { readDatabaseConfig } from '../config/database.js';
import { applyMigrations } from './migrations.js';

try {
  const config = readDatabaseConfig();
  if (!config) throw new Error('DATABASE_URL is required to apply migrations.');

  await applyMigrations(config).catch((error: unknown) => {
    const cause = error instanceof Error ? error.cause : undefined;
    if (
      cause instanceof Error &&
      cause.message.startsWith('Ambiguous legacy project leadership:')
    )
      throw new Error(cause.message);
    throw new Error(
      'PostgreSQL migration failed. Check the connection, database permissions, and pending migration SQL.',
    );
  });
  console.log('PostgreSQL migrations are up to date.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Migration failed.');
  process.exitCode = 1;
}
