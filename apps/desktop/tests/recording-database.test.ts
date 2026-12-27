import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { migrateRecordingDatabase } from '../src/main/recorder/recording-database';

/** Takes a fully migrated test database back to its schema v11 shape. */
const dropV13 = `
  DROP TABLE silent_attendances;`;
const dropV12 = `${dropV13}
  DROP TABLE recording_original_starts;`;
const dropV11 = `${dropV12}
  DROP TABLE held_chunks;`;
const dropV10 = `${dropV11}
  DROP TABLE local_removals;`;

/** Takes a fully migrated test database back to its schema v8 shape. */
const dropV9 = `${dropV10}
  DROP TABLE privacy_holds;`;

/** Takes a fully migrated test database back to its schema v7 shape. */
const dropV8 = `${dropV9}
  DROP TABLE consent_withdrawals;
  ALTER TABLE recording_sessions DROP COLUMN consent_id;`;

/** Takes a fully migrated test database back to its schema v6 shape. */
const dropV7 = `${dropV8}
  DROP TABLE recording_clock_samples;
  ALTER TABLE recording_sessions DROP COLUMN clock_source;`;

/** Takes a fully migrated test database back to its schema v4 shape. */
const dropV5 = `${dropV7}
  DROP TABLE upload_manifests;
  DROP TABLE upload_chunks;
  DROP TABLE upload_sessions;
  DROP TABLE upload_holds;
  DROP TABLE upload_grants;
  ALTER TABLE recording_sessions DROP COLUMN mute_mode;`;

describe('recording database migrations', () => {
  it('asks SQLite to wait for the disk on every commit', () => {
    // The test setup turns the wait off, so read what the app asked for.
    const exec = vi.spyOn(DatabaseSync.prototype, 'exec');
    try {
      using db = new DatabaseSync(':memory:');
      migrateRecordingDatabase(db);
      const asked = exec.mock.calls
        .map(([sql]) => sql)
        .filter((sql) => /synchronous/u.test(sql));
      expect(asked).toEqual([
        'PRAGMA foreign_keys = ON; PRAGMA synchronous = EXTRA;',
      ]);
    } finally {
      exec.mockRestore();
    }
  });

  it('creates the versioned schema and enforces foreign keys on every open', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 13,
    });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({
      foreign_keys: 1,
    });
    expect(() =>
      db
        .prepare(
          `INSERT INTO recording_chunks VALUES
       ('missing', 0, 0, 1, 16, '', '', '1.flac', 16, ?, 'staged', 'pending')`,
        )
        .run('a'.repeat(64)),
    ).toThrow(/FOREIGN KEY/u);

    migrateRecordingDatabase(db);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 13,
    });
  });

  it('preserves existing v2 pause events while allowing an authorization pause', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    // Give the fixture the old v2 constraint before inserting existing rows.
    db.exec(`
      ${dropV5}
      DROP TABLE recording_overrides;
      DROP TABLE recording_events;
      CREATE TABLE recording_events (
        session_id TEXT NOT NULL REFERENCES recording_sessions(id),
        sequence INTEGER NOT NULL CHECK (sequence >= 0),
        event TEXT NOT NULL CHECK (event IN ('pause', 'resume')),
        reason TEXT NOT NULL CHECK (reason IN ('manual', 'mute_detected', 'mute_unavailable')),
        elapsed_ms INTEGER NOT NULL CHECK (elapsed_ms >= 0),
        captured_samples INTEGER NOT NULL CHECK (captured_samples >= 0),
        occurred_at TEXT NOT NULL,
        PRIMARY KEY (session_id, sequence)
      ) STRICT;
      PRAGMA user_version = 2;
      INSERT INTO recording_sessions (id, api_origin, account_id, meeting_id, participant_id, opened_at, chunk_duration_ms)
      VALUES ('session', 'https://api.example', 'account', 'meeting', 'participant', '2026-12-09T00:00:00Z', 10000);
      INSERT INTO recording_events VALUES ('session', 0, 'pause', 'manual', 400, 6400, '2026-12-09T00:00:00.400Z');
      INSERT INTO recording_events VALUES ('session', 1, 'resume', 'manual', 800, 6400, '2026-12-09T00:00:00.800Z');
    `);
    const events = () =>
      db.prepare('SELECT * FROM recording_events ORDER BY sequence').all();
    const existing = events();
    expect(() =>
      db.exec(
        "INSERT INTO recording_events VALUES ('session', 2, 'pause', 'authorization_unavailable', 1000, 8000, '2026-12-09T00:00:01Z')",
      ),
    ).toThrow(/CHECK constraint/u);
    migrateRecordingDatabase(db);
    expect(events()).toEqual(existing);
    db.exec(
      "INSERT INTO recording_events VALUES ('session', 2, 'pause', 'authorization_unavailable', 1000, 8000, '2026-12-09T00:00:01Z')",
    );
    expect(events()[2]).toMatchObject({ reason: 'authorization_unavailable' });
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('adds the offline audio table to a v10 journal, keeping its notices', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    db.exec(`
      ${dropV11}
      PRAGMA user_version = 10;
      INSERT INTO local_removals VALUES ('https://api.example', 'account', 'meeting', 'now');
    `);
    migrateRecordingDatabase(db);
    expect(db.prepare('SELECT count(*) AS n FROM held_chunks').get()).toEqual({
      n: 0,
    });
    expect(
      db.prepare('SELECT count(*) AS n FROM local_removals').get(),
    ).toEqual({ n: 1 });
  });

  it('corrects why a v11 journal says a recording never opened, and only that (REC-05)', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    db.exec(`${dropV12} PRAGMA user_version = 11;`);
    const cases = [
      // Refused as a whole: the old names were wrong.
      ['a', null, 'not_permitted', 'refused'],
      ['b', null, 'outside_consent_window', 'consent_not_covered'],
      ['c', null, 'timing_rejected', 'timing_rejected'],
      ['d', null, null, null],
      // Refused after its session opened: the role really was the reason.
      ['e', 'api-session', 'not_permitted', 'not_permitted'],
    ] as const;
    for (const [id, apiSessionId, reason] of cases) {
      db.prepare(
        `INSERT INTO recording_sessions (id, api_origin, account_id, meeting_id,
           participant_id, opened_at, chunk_duration_ms)
         VALUES (?, 'https://api.example', 'account', 'meeting', ?,
           '2026-12-09T00:00:00Z', 10000)`,
      ).run(id, id);
      db.prepare(
        `INSERT INTO upload_sessions VALUES ('https://api.example', 'account',
           'meeting', ?, 'grant', ?, ?, '2026-12-09T00:00:00Z', 54, 'default',
           ?, ?, ?)`,
      ).run(
        id,
        `key-${id}`,
        id,
        apiSessionId,
        apiSessionId && '2026-12-09T00:00:01Z',
        reason,
      );
    }
    migrateRecordingDatabase(db);
    expect(
      db
        .prepare(
          'SELECT participant_id, blocked_reason FROM upload_sessions ORDER BY 1',
        )
        .all(),
    ).toEqual(
      cases.map(([participant_id, , , blocked_reason]) => ({
        participant_id,
        blocked_reason,
      })),
    );
    expect(db.prepare('SELECT * FROM recording_original_starts').all()).toEqual(
      [],
    );
  });

  it('upgrades a v3 journal to v4 in place, keeping every existing row', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    // Put the fixture back at schema v3, as Task 2.11 shipped it.
    db.exec(`
      ${dropV5}
      DROP TABLE recording_overrides;
      PRAGMA user_version = 3;
      INSERT INTO recording_sessions (id, api_origin, account_id, meeting_id, participant_id, opened_at, chunk_duration_ms, elapsed_ms)
      VALUES ('session', 'https://api.example', 'account', 'meeting', 'participant', '2026-12-09T00:00:00Z', 10000, 900);
      INSERT INTO recording_events VALUES ('session', 0, 'pause', 'mute_unavailable', 400, 6400, '2026-12-09T00:00:00.400Z');
      INSERT INTO recording_events VALUES ('session', 1, 'resume', 'mute_unavailable', 800, 6400, '2026-12-09T00:00:00.800Z');
    `);
    const sessions = db.prepare('SELECT * FROM recording_sessions').all();
    const events = db.prepare('SELECT * FROM recording_events').all();

    migrateRecordingDatabase(db);

    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 13,
    });
    // Schemas v5, v7 and v8 each add one nullable column. Every existing
    // value is unchanged.
    expect(db.prepare('SELECT * FROM recording_sessions').all()).toEqual(
      sessions.map((row) => ({
        ...row,
        mute_mode: null,
        clock_source: null,
        consent_id: null,
      })),
    );
    expect(db.prepare('SELECT * FROM recording_events').all()).toEqual(events);
    expect(db.prepare('SELECT * FROM recording_overrides').all()).toEqual([]);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('constrains override rows to the documented shape', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    db.exec(`INSERT INTO recording_sessions (id, api_origin, account_id, meeting_id, participant_id, opened_at, chunk_duration_ms)
      VALUES ('session', 'https://api.example', 'account', 'meeting', 'participant', '2026-12-09T00:00:00Z', 10000)`);
    const insert = (values: string) =>
      db.exec(`INSERT INTO recording_overrides VALUES (${values})`);
    insert(
      "'session', 0, 'start', 'strict', '[]', 0, NULL, 100, '2026-12-09T00:00:01Z'",
    );
    insert(
      "'session', 1, 'end', 'strict', '[]', 0, 'participant', 200, '2026-12-09T00:00:02Z'",
    );
    // A start has no end reason, an end must have a known one.
    expect(() =>
      insert(
        "'session', 2, 'start', 'strict', '[]', 0, 'muted', 300, '2026-12-09T00:00:03Z'",
      ),
    ).toThrow(/CHECK constraint/u);
    expect(() =>
      insert(
        "'session', 3, 'end', 'strict', '[]', 0, NULL, 300, '2026-12-09T00:00:03Z'",
      ),
    ).toThrow(/CHECK constraint/u);
    expect(() =>
      insert(
        "'session', 4, 'end', 'strict', '[]', 0, 'because', 300, '2026-12-09T00:00:03Z'",
      ),
    ).toThrow(/CHECK constraint/u);
    expect(() =>
      insert(
        "'missing', 0, 'start', 'strict', '[]', 0, NULL, 300, '2026-12-09T00:00:03Z'",
      ),
    ).toThrow(/FOREIGN KEY/u);
  });

  it('rolls back all DDL and leaves the version unchanged on migration failure', () => {
    using db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE recording_chunks (old_value TEXT)');
    expect(() => migrateRecordingDatabase(db)).toThrow(/already exists/u);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 0,
    });
    expect(
      db.prepare('SELECT name FROM sqlite_schema WHERE type = ?').all('table'),
    ).toEqual([{ name: 'recording_chunks' }]);
  });

  it('refuses a newer schema without replacing it', () => {
    using db = new DatabaseSync(':memory:');
    db.exec('PRAGMA user_version = 50');
    expect(() => migrateRecordingDatabase(db)).toThrow(/Unsupported/u);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 50,
    });
  });
});
