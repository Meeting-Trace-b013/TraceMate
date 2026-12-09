import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrateRecordingDatabase } from '../src/main/recorder/recording-database';

describe('recording database migrations', () => {
  it('creates the versioned schema and enforces foreign keys on every open', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 3,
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
      user_version: 3,
    });
  });

  it('preserves existing v2 pause events while allowing an authorization pause', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    // Give the fixture the old v2 constraint before inserting existing rows.
    db.exec(`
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
