import type { DatabaseSync } from 'node:sqlite';

const migrations = [
  `CREATE TABLE recording_sessions (
    id TEXT PRIMARY KEY,
    api_origin TEXT NOT NULL,
    account_id TEXT NOT NULL,
    meeting_id TEXT NOT NULL,
    participant_id TEXT NOT NULL,
    opened_at TEXT NOT NULL,
    chunk_duration_ms INTEGER NOT NULL CHECK (chunk_duration_ms BETWEEN 1000 AND 25000),
    started_at TEXT,
    clock_uncertainty_ms INTEGER CHECK (clock_uncertainty_ms >= 0),
    ended_at TEXT,
    stop_reason TEXT,
    CHECK ((started_at IS NULL) = (clock_uncertainty_ms IS NULL)),
    CHECK ((ended_at IS NULL) = (stop_reason IS NULL))
  ) STRICT;

  CREATE INDEX recording_sessions_scope
    ON recording_sessions (api_origin, account_id, meeting_id, participant_id);

  CREATE TABLE recording_chunks (
    session_id TEXT NOT NULL REFERENCES recording_sessions(id),
    sequence INTEGER NOT NULL CHECK (sequence >= 0),
    start_offset_ms INTEGER NOT NULL CHECK (start_offset_ms >= 0),
    duration_ms INTEGER NOT NULL CHECK (duration_ms BETWEEN 1 AND 25000),
    sample_count INTEGER NOT NULL CHECK (sample_count > 0 AND (sample_count + 15) / 16 = duration_ms),
    captured_at TEXT NOT NULL,
    staged_at TEXT NOT NULL,
    relative_path TEXT NOT NULL UNIQUE,
    byte_length INTEGER NOT NULL CHECK (byte_length BETWEEN 1 AND 2097152),
    sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
    file_state TEXT NOT NULL CHECK (file_state IN ('staged', 'available', 'missing', 'corrupt')),
    upload_state TEXT NOT NULL DEFAULT 'pending' CHECK (upload_state IN ('pending', 'uploaded')),
    PRIMARY KEY (session_id, sequence)
  ) STRICT;

  CREATE TABLE recording_orphans (
    relative_path TEXT PRIMARY KEY,
    discovered_at TEXT NOT NULL
  ) STRICT;`,
  `ALTER TABLE recording_sessions ADD COLUMN elapsed_ms INTEGER CHECK (elapsed_ms >= 0);
  ALTER TABLE recording_sessions ADD COLUMN interrupted_at TEXT;
  ALTER TABLE recording_sessions ADD COLUMN status TEXT GENERATED ALWAYS AS (
    CASE
      WHEN interrupted_at IS NOT NULL THEN 'interrupted'
      WHEN ended_at IS NOT NULL THEN 'closed'
      ELSE 'open'
    END
  ) VIRTUAL;

  CREATE TABLE recording_events (
    session_id TEXT NOT NULL REFERENCES recording_sessions(id),
    sequence INTEGER NOT NULL CHECK (sequence >= 0),
    event TEXT NOT NULL CHECK (event IN ('pause', 'resume')),
    reason TEXT NOT NULL CHECK (reason IN ('manual', 'mute_detected', 'mute_unavailable')),
    elapsed_ms INTEGER NOT NULL CHECK (elapsed_ms >= 0),
    captured_samples INTEGER NOT NULL CHECK (captured_samples >= 0),
    occurred_at TEXT NOT NULL,
    PRIMARY KEY (session_id, sequence)
  ) STRICT;`,
  `ALTER TABLE recording_events RENAME TO recording_events_v2;
  CREATE TABLE recording_events (
    session_id TEXT NOT NULL REFERENCES recording_sessions(id),
    sequence INTEGER NOT NULL CHECK (sequence >= 0),
    event TEXT NOT NULL CHECK (event IN ('pause', 'resume')),
    reason TEXT NOT NULL CHECK (reason IN ('manual', 'mute_detected', 'mute_unavailable', 'authorization_unavailable')),
    elapsed_ms INTEGER NOT NULL CHECK (elapsed_ms >= 0),
    captured_samples INTEGER NOT NULL CHECK (captured_samples >= 0),
    occurred_at TEXT NOT NULL,
    PRIMARY KEY (session_id, sequence)
  ) STRICT;
  INSERT INTO recording_events
    (session_id, sequence, event, reason, elapsed_ms, captured_samples, occurred_at)
    SELECT session_id, sequence, event, reason, elapsed_ms, captured_samples, occurred_at
    FROM recording_events_v2;
  DROP TABLE recording_events_v2;`,
  // Schema v4 (Task 2.14, ADR 025): the participant's Strict unknown-state
  // override. Additive, so every v3 row is untouched. It stores detector IDs
  // and observation bases only: no control text, reasons or audio.
  `CREATE TABLE recording_overrides (
    session_id TEXT NOT NULL REFERENCES recording_sessions(id),
    sequence INTEGER NOT NULL CHECK (sequence >= 0),
    event TEXT NOT NULL CHECK (event IN ('start', 'end')),
    mode TEXT NOT NULL CHECK (mode IN ('default', 'strict')),
    checks TEXT NOT NULL,
    covers_missing_meeting_app INTEGER NOT NULL CHECK (covers_missing_meeting_app IN (0, 1)),
    end_reason TEXT CHECK (end_reason IN ('participant', 'known_state', 'muted', 'new_unknown', 'manual_pause', 'stop', 'consent', 'mode_switch', 'session_end')),
    elapsed_ms INTEGER NOT NULL CHECK (elapsed_ms >= 0),
    occurred_at TEXT NOT NULL,
    CHECK ((event = 'end') = (end_reason IS NOT NULL)),
    PRIMARY KEY (session_id, sequence)
  ) STRICT;`,
];

export function recordingTransaction<T>(db: DatabaseSync, write: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = write();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    // SQLite can roll back automatically on disk and I/O errors.
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function migrateRecordingDatabase(db: DatabaseSync): void {
  db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = EXTRA;');
  recordingTransaction(db, () => {
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (
      typeof version !== 'number' ||
      version < 0 ||
      version > migrations.length
    ) {
      throw new Error('Unsupported recording database version.');
    }
    for (const [index, sql] of migrations.entries()) {
      if (index < version) continue;
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${index + 1}`);
    }
  });
}
