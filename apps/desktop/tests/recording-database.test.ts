import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrateRecordingDatabase } from '../src/main/recorder/recording-database';

describe('recording database migrations', () => {
  it('creates the versioned schema and enforces foreign keys on every open', () => {
    using db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    expect(db.prepare('PRAGMA user_version').get()).toEqual({
      user_version: 2,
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
      user_version: 2,
    });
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
