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
  // Schema v5 (Task 3.6, ADR 027): the upload queue. Additive. The v4
  // recording_chunks.upload_state column and every existing row are untouched.
  // 'uploaded' there is written together with the receipt below. Nothing here
  // stores a token, header, raw response, audio or meeting content.
  `ALTER TABLE recording_sessions ADD COLUMN mute_mode TEXT CHECK (mute_mode IN ('default', 'strict'));

  CREATE TABLE upload_grants (
    api_origin TEXT NOT NULL,
    account_id TEXT NOT NULL,
    meeting_id TEXT NOT NULL,
    participant_id TEXT NOT NULL,
    consent_id TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (api_origin, account_id, participant_id)
  ) STRICT;

  CREATE TABLE upload_holds (
    api_origin TEXT NOT NULL,
    account_id TEXT NOT NULL,
    meeting_id TEXT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('declined', 'withdrawn')),
    notice_version TEXT NOT NULL,
    request_id TEXT NOT NULL,
    conference_app TEXT NOT NULL,
    requested_at TEXT NOT NULL,
    PRIMARY KEY (api_origin, account_id, meeting_id)
  ) STRICT;

  CREATE TABLE upload_sessions (
    api_origin TEXT NOT NULL,
    account_id TEXT NOT NULL,
    meeting_id TEXT NOT NULL,
    participant_id TEXT NOT NULL,
    consent_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    anchor_session_id TEXT NOT NULL REFERENCES recording_sessions(id),
    started_at TEXT NOT NULL,
    clock_uncertainty_ms INTEGER NOT NULL CHECK (clock_uncertainty_ms >= 0),
    mute_mode TEXT NOT NULL CHECK (mute_mode IN ('default', 'strict')),
    api_session_id TEXT,
    opened_at TEXT,
    blocked_reason TEXT,
    PRIMARY KEY (api_origin, account_id, participant_id),
    CHECK ((api_session_id IS NULL) = (opened_at IS NULL))
  ) STRICT;

  CREATE TABLE upload_chunks (
    session_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    api_origin TEXT NOT NULL,
    account_id TEXT NOT NULL,
    participant_id TEXT NOT NULL,
    api_sequence INTEGER NOT NULL CHECK (api_sequence >= 0),
    state TEXT NOT NULL CHECK (state IN ('queued', 'uploaded', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TEXT,
    last_error TEXT,
    failed_reason TEXT,
    uploaded_at TEXT,
    receipt_at TEXT,
    queued_at TEXT NOT NULL,
    PRIMARY KEY (session_id, sequence),
    FOREIGN KEY (session_id, sequence) REFERENCES recording_chunks(session_id, sequence),
    UNIQUE (api_origin, account_id, participant_id, api_sequence),
    CHECK ((state = 'uploaded') = (uploaded_at IS NOT NULL)),
    CHECK ((state = 'failed') = (failed_reason IS NOT NULL))
  ) STRICT;

  CREATE INDEX upload_chunks_queue ON upload_chunks (api_origin, account_id, participant_id, state, api_sequence);`,
  // Schema v6 (desktop manifest sealing, ADR 027). Additive: every v5 table
  // and row is untouched. One row per API session. `body` is the exact sealing
  // request, computed once and resent unchanged: a chunk count, gap offsets and
  // kinds, and clock samples. No token, header, response, audio or content.
  `CREATE TABLE upload_manifests (
    api_origin TEXT NOT NULL,
    account_id TEXT NOT NULL,
    meeting_id TEXT NOT NULL,
    participant_id TEXT NOT NULL,
    api_session_id TEXT NOT NULL,
    expected_chunk_count INTEGER NOT NULL CHECK (expected_chunk_count >= 0),
    body TEXT NOT NULL CHECK (json_valid(body)),
    created_at TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at TEXT,
    last_error TEXT,
    sealed_at TEXT,
    blocked_reason TEXT,
    PRIMARY KEY (api_origin, account_id, participant_id),
    UNIQUE (api_origin, account_id, api_session_id),
    FOREIGN KEY (api_origin, account_id, participant_id)
      REFERENCES upload_sessions(api_origin, account_id, participant_id),
    CHECK (sealed_at IS NULL OR blocked_reason IS NULL)
  ) STRICT;`,
  // Schema v7 (Task 3.7, ADR 010): clock alignment. Additive: every v6 table
  // and row is untouched. `clock_source` says whether `started_at` came from
  // the server clock or the laptop's own (NULL for sessions recorded before
  // v7, which used the laptop's). Each clock sample is stored by its media
  // offset from the session's first audio sample (negative for a sample taken
  // just before it): times, bounds and round trips only.
  `ALTER TABLE recording_sessions ADD COLUMN clock_source TEXT CHECK (clock_source IN ('assumed', 'measured'));

  CREATE TABLE recording_clock_samples (
    session_id TEXT NOT NULL REFERENCES recording_sessions(id),
    offset_ms INTEGER NOT NULL,
    server_time TEXT NOT NULL,
    uncertainty_ms INTEGER NOT NULL CHECK (uncertainty_ms >= 0),
    rtt_ms INTEGER NOT NULL CHECK (rtt_ms >= 0),
    PRIMARY KEY (session_id, offset_ms)
  ) STRICT;`,
];

/** The schema version this build writes. */
export const recordingSchemaVersion = migrations.length;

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
