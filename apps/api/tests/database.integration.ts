import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { sql } from 'drizzle-orm';
import { Client } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import {
  readDatabaseConfig,
  type DatabaseConfig,
} from '../src/config/database.js';
import { readApiConfig } from '../src/config/environment.js';
import type { ApiDatabase } from '../src/db/connection.js';
import { applyMigrations } from '../src/db/migrations.js';
import { users } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');

const admin = new Client({
  connectionString: testUrl,
  connectionTimeoutMillis: 3_000,
});
const runCommand = promisify(execFile);
const cli = fileURLToPath(new URL('../src/db/migrate-cli.ts', import.meta.url));

const accountRow = {
  email: 'reference@example.test',
  displayName: 'Reference user',
  passwordHash: 'synthetic-hash-for-testing',
};

describe('PostgreSQL persistence', () => {
  let app: ReturnType<typeof buildServer> | undefined;
  let databaseName: string | undefined;
  let database: ApiDatabase;
  let config: DatabaseConfig;

  beforeAll(async () => admin.connect());
  afterAll(async () => admin.end());

  beforeEach(async () => {
    const name = `tracemate_test_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`create database "${name}"`);
    databaseName = name;
    const url = new URL(testUrl);
    url.pathname = `/${name}`;
    const env = { DATABASE_URL: url.toString(), API_LOG_LEVEL: 'silent' };
    const databaseConfig = readDatabaseConfig(env);
    app = buildServer(readApiConfig(env));
    if (!databaseConfig || !app.database)
      throw new Error('Database config was not loaded.');
    config = databaseConfig;
    database = app.database;
  });

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      app = undefined;
      if (databaseName) {
        await admin.query(`drop database "${databaseName}" with (force)`);
        databaseName = undefined;
      }
    }
  });

  const knownMigrations = () =>
    database.execute(sql`select hash from drizzle.__drizzle_migrations`);

  it('connects through Fastify and closes the pool with the API', async () => {
    expect((await database.execute(sql`select 1 as ping`)).rows).toEqual([
      { ping: 1 },
    ]);
    expect(database.$client.totalCount).toBe(1);
    await app?.close();
    app = undefined;
    expect(database.$client.totalCount).toBe(0);
    await expect(database.$client.query('select 1')).rejects.toThrow(
      'Cannot use a pool after calling end',
    );
  });

  it('applies the versioned schema to a fresh database and records it', async () => {
    const result = await runCommand(
      process.execPath,
      ['--import', 'tsx', cli],
      {
        env: { ...process.env, DATABASE_URL: config.connectionString },
        timeout: 10_000,
      },
    );
    expect(result.stdout).toContain('PostgreSQL migrations are up to date.');
    const accounts = await database
      .insert(users)
      .values(accountRow)
      .returning();
    expect(accounts).toEqual([{ ...accountRow, id: expect.any(String) }]);
    expect((await knownMigrations()).rowCount).toBe(1);

    await expect(
      database.insert(users).values(accountRow),
    ).rejects.toMatchObject({
      cause: { code: '23505' },
    });
    await expect(
      database
        .insert(users)
        .values({ ...accountRow, email: ' NOT-NORMALIZED@example.test ' }),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
  });

  it('preserves data and records migration once across concurrent and repeated runs', async () => {
    await Promise.all([applyMigrations(config), applyMigrations(config)]);
    const [original] = await database
      .insert(users)
      .values(accountRow)
      .returning();
    await applyMigrations(config);
    expect(await database.select().from(users)).toEqual([original]);
    expect((await knownMigrations()).rowCount).toBe(1);
  });

  it('times out on a held migration lock despite URL options, closes the session, and retries', async () => {
    const holder = new Client({
      connectionString: config.connectionString,
      connectionTimeoutMillis: 3_000,
    });
    const applicationName = 'tracemate-migration-lock-test';
    const url = new URL(config.connectionString);
    url.searchParams.set('application_name', applicationName);
    url.searchParams.set('lock_timeout', '0');
    url.searchParams.set('options', '-c lock_timeout=0');
    // The separate watchdog ends the query even if a regression removes the lock timeout.
    url.searchParams.set('statement_timeout', '8000');
    const migrationConfig = { connectionString: url.toString() };

    try {
      await holder.connect();
      await holder.query(
        "select pg_advisory_lock(hashtextextended('tracemate-api-migrations', 0))",
      );

      const startedAt = performance.now();
      await expect(applyMigrations(migrationConfig)).rejects.toMatchObject({
        code: '55P03',
      });
      expect(performance.now() - startedAt).toBeGreaterThanOrEqual(4_500);
      expect(performance.now() - startedAt).toBeLessThan(8_000);

      await expect
        .poll(async () => {
          const sessions = await holder.query(
            'select pid from pg_stat_activity where datname = current_database() and application_name = $1',
            [applicationName],
          );
          return sessions.rowCount;
        })
        .toBe(0);
      expect(
        (await holder.query("select to_regclass('public.users') as users"))
          .rows,
      ).toEqual([{ users: null }]);
    } finally {
      await holder.end();
    }

    await applyMigrations(migrationConfig);
    expect((await knownMigrations()).rowCount).toBe(1);
  }, 15_000);

  it('rolls back a failed migration and allows the checked-in migration to run afterward', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tracemate-migrations-'));
    try {
      await mkdir(join(folder, 'meta'));
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({
          entries: [
            {
              idx: 0,
              when: 1,
              tag: '0000_intentional_failure',
              breakpoints: true,
            },
          ],
        }),
      );
      await writeFile(
        join(folder, '0000_intentional_failure.sql'),
        'create table probe (id integer);\n--> statement-breakpoint\nselect * from missing_table;',
      );

      await expect(applyMigrations(config, folder)).rejects.toMatchObject({
        cause: { code: '42P01' },
      });
      expect(
        (
          await database.execute(
            sql`select to_regclass('public.probe') as probe`,
          )
        ).rows,
      ).toEqual([{ probe: null }]);
      expect((await knownMigrations()).rowCount).toBe(0);

      await applyMigrations(config);
      expect((await knownMigrations()).rowCount).toBe(1);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('fails a migration command safely when PostgreSQL cannot open the target database', async () => {
    const url = new URL(config.connectionString);
    url.pathname = '/tracemate_does_not_exist';
    const result = runCommand(process.execPath, ['--import', 'tsx', cli], {
      env: { ...process.env, DATABASE_URL: url.toString() },
      timeout: 10_000,
    });
    await expect(result).rejects.toMatchObject({
      code: 1,
      stderr:
        'PostgreSQL migration failed. Check the connection, database permissions, and pending migration SQL.\n',
    });
  });
});
