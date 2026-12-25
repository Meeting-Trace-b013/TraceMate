import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compare } from 'bcrypt';
import { eq, sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { Client } from 'pg';
import type {
  AccountUser,
  AuthSession,
  RegisterAccount,
} from '@tracemate/contracts';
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
import { applyMigrations, migrationsFolder } from '../src/db/migrations.js';
import { authSessions, users } from '../src/db/schema.js';
import { buildServer } from '../src/server.js';
import { currentAgreements } from './agreements.js';

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');

const admin = new Client({
  connectionString: testUrl,
  connectionTimeoutMillis: 3_000,
});
const runCommand = promisify(execFile);
const cli = fileURLToPath(new URL('../src/db/migrate-cli.ts', import.meta.url));
const resetCli = fileURLToPath(
  new URL('../src/modules/auth/reset-password-cli.ts', import.meta.url),
);
const signingSecret = randomBytes(32).toString('base64url');
const registration = {
  displayName: '  TraceMate member  ',
  email: '  Member@EXAMPLE.TEST  ',
  password: 'test-only-account-password',
  agreements: currentAgreements,
} satisfies RegisterAccount;
const credentials = {
  email: registration.email,
  password: registration.password,
};
const accountsPath = '/api/v1/auth/accounts';
const sessionsPath = '/api/v1/auth/sessions';
const mePath = '/api/v1/users/me';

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
    const env = {
      DATABASE_URL: url.toString(),
      API_LOG_LEVEL: 'silent',
      JWT_SECRET: signingSecret,
    };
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

  const checkedInMigrations = readMigrationFiles({ migrationsFolder }).map(
    ({ hash, folderMillis }) => ({ hash, appliedAt: String(folderMillis) }),
  );

  async function expectAllMigrationsApplied() {
    const applied = await database.execute(sql`
      select hash, created_at::text as "appliedAt"
      from drizzle.__drizzle_migrations
      order by id
    `);
    expect(applied.rowCount).toBe(checkedInMigrations.length);
    expect(applied.rows).toEqual(checkedInMigrations);
  }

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
    await expectAllMigrationsApplied();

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

  it('preserves data and records each migration once across concurrent and repeated runs', async () => {
    await Promise.all([applyMigrations(config), applyMigrations(config)]);
    const [original] = await database
      .insert(users)
      .values(accountRow)
      .returning();
    await applyMigrations(config);
    expect(await database.select().from(users)).toEqual([original]);
    await expectAllMigrationsApplied();
  });

  it('upgrades the Task 2.1 schema without modifying existing accounts', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tracemate-task-2-1-'));
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as {
        entries: unknown[];
      };
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({
          ...journal,
          entries: journal.entries.slice(0, 1),
        }),
      );
      await copyFile(
        join(migrationsFolder, '0000_initialize_users.sql'),
        join(folder, '0000_initialize_users.sql'),
      );
      await applyMigrations(config, folder);
      const [original] = await database
        .insert(users)
        .values(accountRow)
        .returning();
      expect((await knownMigrations()).rowCount).toBe(1);

      await applyMigrations(config);
      expect(await database.select().from(users)).toEqual([original]);
      expect(await database.select().from(authSessions)).toEqual([]);
      await expectAllMigrationsApplied();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('upgrades the previous schema (0006) to the processing-job schema without touching existing rows', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tracemate-pre-processing-'));
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const previous = journal.entries.slice(0, 7);
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: previous }),
      );
      for (const { tag } of previous)
        await copyFile(
          join(migrationsFolder, `${tag}.sql`),
          join(folder, `${tag}.sql`),
        );
      await applyMigrations(config, folder);
      expect((await knownMigrations()).rowCount).toBe(7);
      const [original] = await database
        .insert(users)
        .values(accountRow)
        .returning();

      await applyMigrations(config);
      await expectAllMigrationsApplied();
      expect(await database.select().from(users)).toEqual([original]);
      const tables = await database.execute(
        sql`select table_name from information_schema.tables
            where table_schema = 'public'
              and table_name in ('processing_jobs', 'job_inputs', 'job_input_sessions')`,
      );
      expect(tables.rowCount).toBe(3);
      // The widened status check is the only change to an existing table.
      const check = await database.execute(
        sql`select pg_get_constraintdef(oid) as definition from pg_constraint
            where conname = 'recording_sessions_status_valid'`,
      );
      expect(JSON.stringify(check.rows)).toContain('finalized');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('upgrades the processing-job schema (0007) to the worker API schema and keeps an existing job', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tracemate-pre-worker-api-'));
    const client = new Client({ connectionString: config.connectionString });
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const previous = journal.entries.slice(0, 8);
      expect(previous.at(-1)?.tag).toBe('0007_processing_jobs');
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: previous }),
      );
      for (const { tag } of previous)
        await copyFile(
          join(migrationsFolder, `${tag}.sql`),
          join(folder, `${tag}.sql`),
        );
      await applyMigrations(config, folder);
      expect((await knownMigrations()).rowCount).toBe(8);

      // A job written by the previous release. The foreign keys and the input
      // trigger are switched off for this one session, so the row can stand
      // alone without building a whole meeting around it.
      const jobId = randomUUID();
      await client.connect();
      await client.query('SET session_replication_role = replica');
      await client.query(
        `INSERT INTO processing_jobs (id, meeting_id, requested_by, status, progress_percent, current_stage, attempt_count)
         VALUES ($1, $2, $3, 'queued', 0, NULL, 0)`,
        [jobId, randomUUID(), randomUUID()],
      );
      await client.query('RESET session_replication_role');

      await applyMigrations(config);
      await expectAllMigrationsApplied();
      const { rows } = await client.query(
        `SELECT status, lease_epoch, previous_job_id, rerun_mode, superseded_at
         FROM processing_jobs WHERE id = $1`,
        [jobId],
      );
      expect(rows).toEqual([
        {
          status: 'queued',
          lease_epoch: '0',
          previous_job_id: null,
          rerun_mode: null,
          superseded_at: null,
        },
      ]);
      const constraints = await client.query(
        `SELECT conname FROM pg_constraint
         WHERE conrelid = 'processing_jobs'::regclass
           AND conname IN ('processing_jobs_rerun_valid', 'processing_jobs_superseded_valid',
                           'processing_jobs_epoch_range', 'processing_jobs_previous_job_id_processing_jobs_id_fk')
         ORDER BY conname`,
      );
      expect(constraints.rows.map(({ conname }) => conname)).toEqual([
        'processing_jobs_epoch_range',
        'processing_jobs_previous_job_id_processing_jobs_id_fk',
        'processing_jobs_rerun_valid',
        'processing_jobs_superseded_valid',
      ]);
      // A job that is still queued cannot be marked as replaced.
      await expect(
        client.query(
          `UPDATE processing_jobs SET superseded_at = now() WHERE id = $1`,
          [jobId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      // The identity trigger keeps the rerun link fixed once a job exists.
      await expect(
        client.query(
          `UPDATE processing_jobs SET rerun_mode = 'from_start' WHERE id = $1`,
          [jobId],
        ),
      ).rejects.toMatchObject({ code: '23000' });
    } finally {
      await client.end().catch(() => undefined);
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('upgrades the review schema (0009) to the results schema and numbers existing lines', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tracemate-pre-results-'));
    const client = new Client({ connectionString: config.connectionString });
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const previous = journal.entries.slice(0, 10);
      expect(previous.at(-1)?.tag).toBe('0009_review_api');
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: previous }),
      );
      for (const { tag } of previous)
        await copyFile(
          join(migrationsFolder, `${tag}.sql`),
          join(folder, `${tag}.sql`),
        );
      await applyMigrations(config, folder);
      expect((await knownMigrations()).rowCount).toBe(10);

      // Lines written by the previous release, in two jobs and out of order.
      // Foreign keys and triggers are off for this one session, so the rows
      // stand alone without a whole meeting around them.
      const [first, second, session] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      await client.connect();
      await client.query('SET session_replication_role = replica');
      for (const jobId of [first, second])
        await client.query(
          `INSERT INTO job_input_sessions (job_id, session_id, participant_id, started_at, clock_uncertainty_ms, expected_chunk_count, capture_gaps, clock_samples)
           VALUES ($1, $2, $3, now(), 75, 1, '[]', '[]')`,
          [jobId, session, randomUUID()],
        );
      for (const [jobId, startMs, text] of [
        [first, 2000, 'later'],
        [first, 1000, 'earlier'],
        [second, 5000, 'only'],
      ] as const)
        await client.query(
          `INSERT INTO transcript_segments (job_id, session_id, start_ms, end_ms, speaker_name, original_text, text)
           VALUES ($1, $2, $3::bigint, $3::bigint + 500, 'Fixture speaker', $4, $4)`,
          [jobId, session, startMs, text],
        );
      await client.query('RESET session_replication_role');

      await applyMigrations(config);
      await expectAllMigrationsApplied();
      const { rows } = await client.query(
        `SELECT job_id = $1 AS first, text, line_number, clock_uncertainty_ms, quality_flags,
                published_epoch, source_segment_id, media_start_ms, duplicate_of_line
         FROM transcript_segments ORDER BY job_id = $1 DESC, line_number`,
        [first],
      );
      const legacy = {
        clock_uncertainty_ms: '75',
        quality_flags: [],
        published_epoch: null,
        source_segment_id: null,
        media_start_ms: null,
        duplicate_of_line: null,
      };
      expect(rows).toEqual([
        { first: true, text: 'earlier', line_number: 1, ...legacy },
        { first: true, text: 'later', line_number: 2, ...legacy },
        { first: false, text: 'only', line_number: 1, ...legacy },
      ]);
      const columns = await client.query(
        `SELECT column_name, is_nullable FROM information_schema.columns
         WHERE table_name = 'transcript_segments'
           AND column_name IN ('line_number', 'clock_uncertainty_ms')
         ORDER BY column_name`,
      );
      expect(columns.rows).toEqual([
        { column_name: 'clock_uncertainty_ms', is_nullable: 'NO' },
        { column_name: 'line_number', is_nullable: 'NO' },
      ]);
      const tables = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name IN ('meeting_summaries', 'summary_entries', 'summary_evidence')`,
      );
      expect(tables.rowCount).toBe(3);
    } finally {
      await client.end().catch(() => undefined);
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('upgrades the results schema (0010) to the hardened schema, and stops on a row the new rules refuse', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tracemate-pre-hardening-'));
    const client = new Client({ connectionString: config.connectionString });
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const previous = journal.entries.slice(0, 11);
      expect(previous.at(-1)?.tag).toBe('0010_results_publishing');
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: previous }),
      );
      for (const { tag } of previous)
        await copyFile(
          join(migrationsFolder, `${tag}.sql`),
          join(folder, `${tag}.sql`),
        );
      await applyMigrations(config, folder);
      expect((await knownMigrations()).rowCount).toBe(11);

      // Rows the 0010 triggers allowed. Foreign keys and triggers are off for
      // this one session, so the rows stand alone.
      const [jobId, session, item] = [randomUUID(), randomUUID(), randomUUID()];
      const [canonical, echo, chained] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      await client.connect();
      await client.query('SET session_replication_role = replica');
      for (const [id, lineNumber, flags, duplicateOf] of [
        [canonical, 1, [], null],
        [echo, 2, ['echo'], 1],
        [chained, 3, ['repeat'], 2],
      ] as const)
        await client.query(
          `INSERT INTO transcript_segments (id, job_id, session_id, line_number, start_ms, end_ms, clock_uncertainty_ms,
             speaker_name, original_text, text, quality_flags, duplicate_of_line)
           VALUES ($1, $2, $3, $4, $4 * 1000, $4 * 1000 + 500, 0, 'Fixture speaker', 'line', 'line', $5, $6)`,
          [id, jobId, session, lineNumber, flags, duplicateOf],
        );
      await client.query(
        `INSERT INTO item_evidence (item_id, job_id, segment_id) VALUES ($1, $2, $3)`,
        [item, jobId, canonical],
      );
      await client.query('RESET session_replication_role');

      // A chain of suppressed lines (R10) stops the upgrade before any change.
      await expect(applyMigrations(config)).rejects.toThrow();
      expect((await knownMigrations()).rowCount).toBe(11);
      await client.query('SET session_replication_role = replica');
      await client.query(`DELETE FROM transcript_segments WHERE id = $1`, [
        chained,
      ]);
      await client.query('RESET session_replication_role');

      await applyMigrations(config);
      await expectAllMigrationsApplied();
      const { rows } = await client.query(
        `SELECT id, line_number, duplicate_of_line FROM transcript_segments ORDER BY line_number`,
      );
      expect(rows).toEqual([
        { id: canonical, line_number: 1, duplicate_of_line: null },
        { id: echo, line_number: 2, duplicate_of_line: 1 },
      ]);
      const evidence = await client.query(
        `SELECT item_id, segment_id FROM item_evidence`,
      );
      expect(evidence.rows).toEqual([{ item_id: item, segment_id: canonical }]);
      const triggers = await client.query(
        `SELECT tgname FROM pg_trigger WHERE tgrelid = 'item_evidence'::regclass AND NOT tgisinternal ORDER BY tgname`,
      );
      expect(triggers.rows.map(({ tgname }) => tgname)).toEqual([
        'item_evidence_canonical_line',
        'item_evidence_protect_decided',
        // Split from the guard above for meeting deletion (migration 0029).
        'item_evidence_protect_decided_delete',
      ]);
    } finally {
      await client.end().catch(() => undefined);
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('upgrades the hardened schema (0011) to the extraction schema and lists each existing task source', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tracemate-pre-extraction-'));
    const client = new Client({ connectionString: config.connectionString });
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const previous = journal.entries.slice(0, 12);
      expect(previous.at(-1)?.tag).toBe('0011_results_schema_hardening');
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: previous }),
      );
      for (const { tag } of previous)
        await copyFile(
          join(migrationsFolder, `${tag}.sql`),
          join(folder, `${tag}.sql`),
        );
      await applyMigrations(config, folder);
      expect((await knownMigrations()).rowCount).toBe(12);

      // A task approved from an item and a manual task, as 0011 allowed. Foreign
      // keys and triggers are off for this one session, so the rows stand alone.
      const [project, item, approved, manual] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      await client.connect();
      await client.query('SET session_replication_role = replica');
      await client.query(
        `INSERT INTO extracted_items (id, job_id, type_key, title, details, original, warnings, review_status, revision)
         VALUES ($1, $2, 'task', 'Approved', '{}', '{}', '{}', 'approved', 2)`,
        [item, randomUUID()],
      );
      await client.query(
        `INSERT INTO tasks (id, project_id, source_item_id, title) VALUES ($1, $2, $3, 'Approved'), ($4, $2, NULL, 'Manual')`,
        [approved, project, item, manual],
      );
      await client.query('RESET session_replication_role');

      await applyMigrations(config);
      await expectAllMigrationsApplied();
      const sources = await client.query(
        `SELECT task_id, item_id FROM task_source_items`,
      );
      expect(sources.rows).toEqual([{ task_id: approved, item_id: item }]);
      const columns = await client.query(
        `SELECT table_name, column_name FROM information_schema.columns
         WHERE (table_name = 'extracted_items' AND column_name IN ('position', 'published_epoch', 'duplicate_of_task_id'))
            OR (table_name = 'processing_jobs' AND column_name = 'items_sealed_at')
         ORDER BY table_name, column_name`,
      );
      expect(columns.rows).toEqual([
        { table_name: 'extracted_items', column_name: 'duplicate_of_task_id' },
        { table_name: 'extracted_items', column_name: 'position' },
        { table_name: 'extracted_items', column_name: 'published_epoch' },
        { table_name: 'processing_jobs', column_name: 'items_sealed_at' },
      ]);
    } finally {
      await client.end().catch(() => undefined);
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('upgrades the extraction schema (0012) to partial audio inputs and keeps an existing job (FIX-04)', async () => {
    const folder = await mkdtemp(
      join(tmpdir(), 'tracemate-pre-partial-audio-'),
    );
    const client = new Client({ connectionString: config.connectionString });
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const previous = journal.entries.slice(0, 13);
      expect(previous.at(-1)?.tag).toBe('0012_extraction_publishing');
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: previous }),
      );
      for (const { tag } of previous)
        await copyFile(
          join(migrationsFolder, `${tag}.sql`),
          join(folder, `${tag}.sql`),
        );
      await applyMigrations(config, folder);
      expect((await knownMigrations()).rowCount).toBe(13);

      // A job and its frozen session from the previous release, standing alone.
      const [jobId, sessionId] = [randomUUID(), randomUUID()];
      await client.connect();
      await client.query('SET session_replication_role = replica');
      await client.query(
        `INSERT INTO processing_jobs (id, meeting_id, requested_by, status, progress_percent, current_stage, attempt_count)
         VALUES ($1, $2, $3, 'queued', 0, NULL, 0)`,
        [jobId, randomUUID(), randomUUID()],
      );
      await client.query(
        `INSERT INTO job_input_sessions (job_id, session_id, participant_id, started_at, clock_uncertainty_ms, expected_chunk_count, capture_gaps, clock_samples)
         VALUES ($1, $2, $3, now(), 40, 3, '[]', '[]')`,
        [jobId, sessionId, randomUUID()],
      );
      await client.query('RESET session_replication_role');

      await applyMigrations(config);
      await expectAllMigrationsApplied();
      const job = await client.query(
        `SELECT input_coverage, partial_inputs FROM processing_jobs WHERE id = $1`,
        [jobId],
      );
      expect(job.rows).toEqual([
        { input_coverage: 'complete', partial_inputs: [] },
      ]);
      const session = await client.query(
        `SELECT expected_chunk_count, missing_sequence_ranges, missing_intervals
         FROM job_input_sessions WHERE job_id = $1`,
        [jobId],
      );
      expect(session.rows).toEqual([
        {
          expected_chunk_count: '3',
          missing_sequence_ranges: [],
          missing_intervals: [],
        },
      ]);
      const partial = JSON.stringify([
        {
          participantId: randomUUID(),
          sessionId,
          includedChunkCount: 2,
          expectedChunkCount: 3,
          missingSequenceRanges: [{ first: 1, last: 1 }],
          missingIntervals: [{ startOffsetMs: 10000, endOffsetMs: 20000 }],
        },
      ]);
      // Partial inputs need partial coverage, and the trigger keeps them fixed.
      await client.query('SET session_replication_role = replica');
      await expect(
        client.query(
          `INSERT INTO processing_jobs (id, meeting_id, requested_by, status, progress_percent, current_stage, attempt_count, partial_inputs)
           VALUES ($1, $2, $3, 'queued', 0, NULL, 0, $4::jsonb)`,
          [randomUUID(), randomUUID(), randomUUID(), partial],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query('RESET session_replication_role');
      await expect(
        client.query(
          `UPDATE processing_jobs SET input_coverage = 'partial', partial_inputs = $2::jsonb WHERE id = $1`,
          [jobId, partial],
        ),
      ).rejects.toMatchObject({ code: '23000' });
      await expect(
        client.query(
          `UPDATE processing_jobs SET rerun_mode = 'include_late_audio' WHERE id = $1`,
          [jobId],
        ),
      ).rejects.toMatchObject({ code: '23000' });
    } finally {
      await client.end().catch(() => undefined);
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('upgrades to bilingual summaries (0022) and keeps an existing sealed summary as the main one', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tracemate-pre-bilingual-'));
    const client = new Client({ connectionString: config.connectionString });
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const previous = journal.entries.slice(0, 22);
      expect(previous.at(-1)?.tag).toBe('0021_task_history');
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: previous }),
      );
      for (const { tag } of previous)
        await copyFile(
          join(migrationsFolder, `${tag}.sql`),
          join(folder, `${tag}.sql`),
        );
      await applyMigrations(config, folder);

      // A sealed Arabic summary from the previous release, standing alone.
      const [jobId, segmentId] = [randomUUID(), randomUUID()];
      await client.connect();
      await client.query('SET session_replication_role = replica');
      await client.query(
        `INSERT INTO processing_jobs (id, meeting_id, requested_by, status, progress_percent, current_stage, attempt_count)
         VALUES ($1, $2, $3, 'queued', 0, NULL, 0)`,
        [jobId, randomUUID(), randomUUID()],
      );
      await client.query(
        `INSERT INTO transcript_segments (id, job_id, session_id, line_number, start_ms, end_ms, clock_uncertainty_ms,
           speaker_name, original_text, text, quality_flags)
         VALUES ($1, $2, $3, 1, 0, 500, 0, 'Fixture speaker', 'line', 'line', '{}')`,
        [segmentId, jobId, randomUUID()],
      );
      await client.query(
        `INSERT INTO meeting_summaries (job_id, overview, language_tag, published_epoch, sealed_at)
         VALUES ($1, 'Fixture overview', 'ar', 1, now())`,
        [jobId],
      );
      await client.query(
        `INSERT INTO summary_entries (job_id, kind, position, title, body) VALUES ($1, 'topic', 1, 'Topic', '')`,
        [jobId],
      );
      await client.query(
        `INSERT INTO summary_evidence (job_id, kind, position, segment_id) VALUES ($1, 'topic', 1, $2)`,
        [jobId, segmentId],
      );
      await client.query('RESET session_replication_role');

      await applyMigrations(config);
      await expectAllMigrationsApplied();
      const { rows } = await client.query(
        `SELECT s.is_main, s.sealed_at IS NOT NULL AS sealed, e.language_tag AS entry, v.language_tag AS evidence
         FROM meeting_summaries s JOIN summary_entries e USING (job_id) JOIN summary_evidence v USING (job_id)`,
      );
      expect(rows).toEqual([
        { is_main: true, sealed: true, entry: 'ar', evidence: 'ar' },
      ]);
      // The guards are on again after the upgrade.
      await expect(
        client.query(`UPDATE meeting_summaries SET overview = 'Changed'`),
      ).rejects.toMatchObject({ code: '23000' });
      await expect(
        client.query(`DELETE FROM summary_evidence`),
      ).rejects.toMatchObject({ code: '23000' });
    } finally {
      await client.end().catch(() => undefined);
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('upgrades the partial-audio schema (0013) to policy acceptance and keeps an existing account (FEAT-01)', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tracemate-pre-policy-'));
    const client = new Client({ connectionString: config.connectionString });
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const previous = journal.entries.slice(0, 14);
      expect(previous.at(-1)?.tag).toBe('0013_partial_audio_finalization');
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: previous }),
      );
      for (const { tag } of previous)
        await copyFile(
          join(migrationsFolder, `${tag}.sql`),
          join(folder, `${tag}.sql`),
        );
      await applyMigrations(config, folder);
      expect((await knownMigrations()).rowCount).toBe(14);

      // An account from the previous release, with no acceptance and no consent.
      await client.connect();
      const [account] = (
        await client.query(
          `INSERT INTO users (email, display_name, password_hash)
           VALUES ('earlier@example.test', 'Earlier account', 'synthetic-hash')
           RETURNING id`,
        )
      ).rows as { id: string }[];
      expect(account).toBeDefined();

      await applyMigrations(config);
      await expectAllMigrationsApplied();
      const users = await client.query('SELECT email FROM users');
      expect(users.rows).toEqual([{ email: 'earlier@example.test' }]);
      const documents = await client.query(
        'SELECT kind, version, char_length(text) > 1000 AS long FROM policy_documents ORDER BY kind, version',
      );
      expect(documents.rows).toEqual([
        { kind: 'privacy', version: 'privacy-v1', long: true },
        { kind: 'privacy', version: 'privacy-v2', long: true },
        { kind: 'privacy', version: 'privacy-v3', long: true },
        { kind: 'privacy', version: 'privacy-v4', long: true },
        { kind: 'terms', version: 'terms-v1', long: true },
        { kind: 'terms', version: 'terms-v2', long: true },
        { kind: 'terms', version: 'terms-v3', long: true },
        { kind: 'terms', version: 'terms-v4', long: true },
      ]);
      const notices = await client.query(
        'SELECT version FROM consent_notices ORDER BY version',
      );
      expect(notices.rows.map((row) => row.version)).toEqual([
        'recording-v1',
        'recording-v2',
        'recording-v3',
        'recording-v4',
        'recording-v5',
      ]);
      for (const table of ['policy_acceptances', 'account_consents'])
        expect((await client.query(`SELECT 1 FROM ${table}`)).rowCount).toBe(0);
    } finally {
      await client.end().catch(() => undefined);
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('upgrades the policy-acceptance schema (0014) to the account consent lifecycle and keeps existing records (FEAT-02)', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tracemate-pre-lifecycle-'));
    const client = new Client({ connectionString: config.connectionString });
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const previous = journal.entries.slice(0, 15);
      expect(previous.at(-1)?.tag).toBe('0014_policy_acceptance');
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: previous }),
      );
      for (const { tag } of previous)
        await copyFile(
          join(migrationsFolder, `${tag}.sql`),
          join(folder, `${tag}.sql`),
        );
      await applyMigrations(config, folder);
      expect((await knownMigrations()).rowCount).toBe(15);

      // A grant and a sealed session from the previous release, standing alone.
      const [participantId, consentId, sessionId] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      await client.connect();
      await client.query('SET session_replication_role = replica');
      await client.query(
        `INSERT INTO consent_records (id, participant_id, event_number, decision, notice_version)
         VALUES ($1, $2, 1, 'granted', 'recording-v1')`,
        [consentId, participantId],
      );
      await client.query(
        `INSERT INTO recording_sessions (id, participant_id, consent_id, started_at, clock_uncertainty_ms, mute_mode, status, expected_chunk_count)
         VALUES ($1, $2, $3, now(), 40, 'default', 'finalized', 2)`,
        [sessionId, participantId, consentId],
      );
      await client.query('RESET session_replication_role');

      await applyMigrations(config);
      await expectAllMigrationsApplied();
      // The new columns are filled for existing rows without rewriting them.
      const records = await client.query(
        'SELECT id, source FROM consent_records',
      );
      expect(records.rows).toEqual([{ id: consentId, source: 'participant' }]);
      const sessions = await client.query(
        'SELECT id, status, continues_session_id FROM recording_sessions',
      );
      expect(sessions.rows).toEqual([
        { id: sessionId, status: 'finalized', continues_session_id: null },
      ]);
      // The checks hold even with foreign keys and triggers set aside.
      await client.query('SET session_replication_role = replica');
      await expect(
        client.query(
          `INSERT INTO consent_records (participant_id, event_number, decision, notice_version, source)
           VALUES ($1, 2, 'withdrawn', 'recording-v1', 'device')`,
          [participantId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await expect(
        client.query(
          'UPDATE recording_sessions SET continues_session_id = id WHERE id = $1',
          [sessionId],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      await client.query('RESET session_replication_role');
      // Rule R12 now refuses only a quarantined session (approved in FEAT-02).
      const guard = await client.query(
        `SELECT prosrc FROM pg_proc WHERE proname = 'transcript_segment_guard'`,
      );
      expect(guard.rows).toHaveLength(1);
      const body = (guard.rows[0] as { prosrc: string }).prosrc;
      expect(body).toContain(
        'A transcript line needs an unquarantined session',
      );
      expect(body).not.toContain('consent_state');
    } finally {
      await client.end().catch(() => undefined);
      await rm(folder, { recursive: true, force: true });
    }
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
    await expectAllMigrationsApplied();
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
      await expectAllMigrationsApplied();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('upgrades attendance (0027) to stays: one per attendance, closed at the meeting end or open while live (FEAT-09)', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tracemate-pre-stays-'));
    const client = new Client({ connectionString: config.connectionString });
    try {
      await mkdir(join(folder, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const previous = journal.entries.slice(0, 28);
      expect(previous.at(-1)?.tag).toBe('0027_rerun_carry_over');
      await writeFile(
        join(folder, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: previous }),
      );
      for (const { tag } of previous)
        await copyFile(
          join(migrationsFolder, `${tag}.sql`),
          join(folder, `${tag}.sql`),
        );
      await applyMigrations(config, folder);

      // Rows of the previous release, written without their project and
      // members, so the foreign keys are off for this one session.
      const [ended, live, joinedEnded, joinedLive, lateJoin] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      const project = randomUUID();
      await client.connect();
      await client.query('SET session_replication_role = replica');
      await client.query(
        `INSERT INTO meetings (id, project_id, title, host_user_id, starts_at, status, started_at, ended_at)
         VALUES ($1, $3, 'Ended', $4, '2026-12-20T10:00:00Z', 'ended', '2026-12-20T10:00:00Z', '2026-12-20T11:00:00Z'),
                ($2, $3, 'Live', $4, '2026-12-25T10:00:00Z', 'in_progress', '2026-12-25T10:00:00Z', NULL)`,
        [ended, live, project, randomUUID()],
      );
      await client.query(
        `INSERT INTO participants (id, meeting_id, project_id, user_id, joined_at, conference_app)
         VALUES ($1, $4, $6, $7, '2026-12-20T10:05:00Z', 'zoom'),
                ($2, $5, $6, $7, '2026-12-25T10:05:00Z', 'zoom'),
                ($3, $4, $6, $8, '2026-12-20T10:10:00Z', 'teams')`,
        [
          joinedEnded,
          joinedLive,
          lateJoin,
          ended,
          live,
          project,
          randomUUID(),
          randomUUID(),
        ],
      );
      await client.query('RESET session_replication_role');

      await applyMigrations(config);
      await expectAllMigrationsApplied();
      const { rows } = await client.query(
        `SELECT participant_id, joined_at, left_at, leave_reason
         FROM attendance_intervals ORDER BY joined_at`,
      );
      expect(rows).toEqual([
        {
          participant_id: joinedEnded,
          joined_at: new Date('2026-12-20T10:05:00Z'),
          left_at: new Date('2026-12-20T11:00:00Z'),
          leave_reason: 'meeting_ended',
        },
        {
          participant_id: lateJoin,
          joined_at: new Date('2026-12-20T10:10:00Z'),
          left_at: new Date('2026-12-20T11:00:00Z'),
          leave_reason: 'meeting_ended',
        },
        {
          participant_id: joinedLive,
          joined_at: new Date('2026-12-25T10:05:00Z'),
          left_at: null,
          leave_reason: null,
        },
      ]);
      // At most one stay stays open per attendance.
      await expect(
        client.query(
          `INSERT INTO attendance_intervals (participant_id, joined_at) VALUES ($1, now())`,
          [joinedLive],
        ),
      ).rejects.toThrow(/attendance_intervals_one_open_idx/);
    } finally {
      await client.end().catch(() => undefined);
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

  describe('account authentication', () => {
    function server() {
      if (!app) throw new Error('Expected the test API.');
      return app;
    }

    const register = (payload: RegisterAccount = registration) =>
      server().inject({ method: 'POST', url: accountsPath, payload });
    const login = (payload = credentials) =>
      server().inject({ method: 'POST', url: sessionsPath, payload });
    const authHeader = (token: string) => ({
      authorization: `Bearer ${token}`,
    });
    const me = (token: string) =>
      server().inject({ url: mePath, headers: authHeader(token) });

    async function signIn(payload = credentials) {
      const response = await login(payload);
      expect(response.statusCode).toBe(201);
      expect(response.headers['cache-control']).toBe('no-store');
      return response.json<AuthSession>();
    }

    beforeEach(async () => applyMigrations(config));

    it('normalizes identity, stores a bcrypt hash, and preserves a 24-hour session across API restart', async () => {
      const created = await register();
      expect(created.statusCode).toBe(201);
      const account = created.json<AccountUser>();
      expect(account).toEqual({
        id: expect.any(String),
        email: 'member@example.test',
        displayName: 'TraceMate member',
      });
      const [stored] = await database.select().from(users);
      expect(stored?.passwordHash).toMatch(/^\$2b\$12\$/u);
      expect(
        await compare(registration.password, stored?.passwordHash ?? ''),
      ).toBe(true);

      const session = await signIn();
      expect(session.user).toEqual(account);
      const claims = server().jwt.decode<{
        jti: string;
        sub: string;
        exp: number;
        iat: number;
      }>(session.accessToken);
      if (!claims) throw new Error('Expected issued JWT claims.');
      expect(claims.exp - claims.iat).toBe(86_400);
      expect(new Date(claims.exp * 1_000).toISOString()).toBe(
        session.expiresAt,
      );
      expect(await database.select().from(authSessions)).toEqual([
        {
          id: claims.jti,
          userId: account.id,
          expiresAt: new Date(session.expiresAt),
        },
      ]);
      await server().close();
      app = buildServer(
        readApiConfig({
          DATABASE_URL: config.connectionString,
          API_LOG_LEVEL: 'silent',
          JWT_SECRET: signingSecret,
        }),
      );
      const identity = await me(session.accessToken);
      expect(identity.statusCode).toBe(200);
      expect(identity.json()).toEqual(account);
    });

    it('allows one concurrent registration per normalized email and rejects later duplicates', async () => {
      const results = await Promise.all([
        register(),
        register({ ...registration, email: 'member@example.test' }),
      ]);
      expect(results.map(({ statusCode }) => statusCode).sort()).toEqual([
        201, 409,
      ]);
      const duplicate = await register();
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.json()).toMatchObject({ code: 'email_in_use' });
      expect(await database.select().from(users)).toHaveLength(1);
    });

    it('rejects invalid input and returns the same error for incorrect and unknown credentials', async () => {
      const invalid = [
        { ...registration, email: 'invalid-email' },
        { ...registration, displayName: '   ' },
        { ...registration, password: 'short' },
        { ...registration, password: 'é'.repeat(37) },
        { ...registration, role: 'admin' },
      ];
      for (const payload of invalid) {
        const response = await register(payload);
        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ code: 'invalid_input' });
      }
      expect(await database.select().from(users)).toHaveLength(0);
      expect((await register()).statusCode).toBe(201);
      const wrong = await login({
        ...credentials,
        password: 'different-password',
      });
      const unknown = await login({
        ...credentials,
        email: 'unknown@example.test',
      });
      expect(wrong.statusCode).toBe(401);
      expect(unknown.statusCode).toBe(401);
      expect(wrong.json()).toEqual(unknown.json());
      expect(
        (await login({ ...credentials, password: 'a'.repeat(73) })).statusCode,
      ).toBe(400);
      expect(await database.select().from(authSessions)).toHaveLength(0);
    });

    it('requires a valid signed JWT with matching subject, issuer, audience and expiry', async () => {
      expect((await register()).statusCode).toBe(201);
      const { accessToken } = await signIn();
      const claims = server().jwt.decode<{
        jti: string;
        sub: string;
        exp: number;
        iat: number;
      }>(accessToken);
      if (!claims) throw new Error('Expected issued JWT claims.');
      const { jti, sub, exp, iat } = claims;
      const [header, payload, signature = ''] = accessToken.split('.');
      const wrongSignature = `${header}.${payload}.${signature.startsWith('a') ? 'b' : 'a'}${signature.slice(1)}`;
      const missingExpiry = server().jwt.sign({ jti, sub, iat });
      const wrongSubject = server().jwt.sign({
        jti,
        sub: randomUUID(),
        exp,
        iat,
      });
      const wrongAudience = server().jwt.sign(
        { jti, sub, exp, iat },
        { aud: 'other-api' },
      );
      const wrongIssuer = server().jwt.sign(
        { jti, sub, exp, iat },
        { iss: 'other-service' },
      );
      for (const token of [
        'not-a-token',
        wrongSignature,
        missingExpiry,
        wrongSubject,
        wrongAudience,
        wrongIssuer,
      ]) {
        const response = await me(token);
        expect(response.statusCode).toBe(401);
        expect(response.json()).toMatchObject({ code: 'invalid_session' });
      }
      expect((await server().inject(mePath)).statusCode).toBe(401);
      expect(
        (await server().inject({ url: mePath, query: { accessToken } }))
          .statusCode,
      ).toBe(401);
      expect((await me(accessToken)).statusCode).toBe(200);

      const past = iat - 1;
      await database
        .update(authSessions)
        .set({ expiresAt: new Date(past * 1_000) })
        .where(eq(authSessions.id, jti));
      const expired = server().jwt.sign({
        jti,
        sub,
        iat: past - 86_400,
        exp: past,
      });
      expect((await me(expired)).statusCode).toBe(401);
    });

    it('revokes only the signed-out session and rejects reuse immediately', async () => {
      expect((await register()).statusCode).toBe(201);
      const first = await signIn();
      const second = await signIn();
      const signOut = (token: string) =>
        server().inject({
          method: 'DELETE',
          url: `${sessionsPath}/current`,
          headers: authHeader(token),
        });
      const result = await signOut(first.accessToken);
      expect(result.statusCode).toBe(204);
      expect(result.body).toBe('');
      expect((await me(first.accessToken)).statusCode).toBe(401);
      expect((await signOut(first.accessToken)).statusCode).toBe(401);
      expect((await me(second.accessToken)).statusCode).toBe(200);
      expect(await database.select().from(authSessions)).toHaveLength(1);
    });

    it('resets passwords through the server CLI and invalidates every session for that account', async () => {
      const other = {
        email: 'other@example.test',
        password: 'other-test-password',
      };
      expect((await register()).statusCode).toBe(201);
      expect((await register({ ...registration, ...other })).statusCode).toBe(
        201,
      );
      const first = await signIn();
      const second = await signIn();
      const independent = await signIn(other);
      const password = 'replacement-test-password';
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', resetCli, registration.email],
        {
          env: { ...process.env, DATABASE_URL: config.connectionString },
          stdio: ['pipe', 'pipe', 'pipe'],
          timeout: 5_000,
        },
      );
      const resetResult = new Promise<{
        code: number | null;
        stdout: string;
        stderr: string;
      }>((resolve, reject) => {
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
          stdout += chunk;
        });
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
          stderr += chunk;
        });
        child.once('error', reject);
        child.once('close', (code) => resolve({ code, stdout, stderr }));
      });
      child.stdin.end(`${password}\n`);
      expect(await resetResult).toEqual({
        code: 0,
        stdout: 'Password reset. Existing sessions are revoked.\n',
        stderr: '',
      });
      expect((await me(first.accessToken)).statusCode).toBe(401);
      expect((await me(second.accessToken)).statusCode).toBe(401);
      expect((await me(independent.accessToken)).statusCode).toBe(200);
      expect((await login()).statusCode).toBe(401);
      const replacement = await signIn({ ...credentials, password });
      expect((await me(replacement.accessToken)).statusCode).toBe(200);
    }, 15_000);

    it('fails closed when session state is unavailable', async () => {
      expect((await register()).statusCode).toBe(201);
      const { accessToken } = await signIn();
      await database.execute(sql`drop table auth_sessions`);
      const response = await me(accessToken);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({
        error: 'Service Unavailable',
        message: 'Authentication is unavailable.',
        code: 'auth_unavailable',
      });
    });
  });
});
