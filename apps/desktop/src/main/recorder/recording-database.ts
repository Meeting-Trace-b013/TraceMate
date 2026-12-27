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
  // and observation bases only: no control text, reasons or audio. ADR 042
  // retired Strict and the override, so nothing writes here any more; the
  // table stays so journals written before then still open.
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
  // Schema v8 (FEAT-03, ADR 037): recording consent belongs to the account,
  // and is withdrawn in Settings. A withdrawal made on this computer is kept
  // here until the server has it, so it survives a restart and is never lost
  // offline. One row per account: a second withdrawal before the first
  // arrives keeps the first, which closed the window earlier. `decided_at` is
  // the decision time on the server clock, or NULL when it was not known. The
  // retired per-meeting route left decisions in upload_holds that never
  // reached the server: each account's earliest becomes its withdrawal, with
  // a new key and no decision time, and the holds are cleared. The hold's
  // time is left out on purpose: it was read from this laptop's clock, maybe
  // days ago, and the server closes every window of a meeting that ended
  // after a withdrawal's time, so it could cut off audio the account later
  // recorded with consent, on any device. Capture on this computer already
  // stopped when the person decided, so the server's receipt time loses
  // nothing. A held decline
  // becomes one too: the person said no to recording, and only a withdrawal
  // of the account's consent says that now. Each local recording session
  // keeps the grant that opened the consent window it began in, and the API
  // session opens with the first session's (NULL for an older session, which
  // still uses upload_grants). A session an older
  // build blocked as `consent_not_current` (a new grant, or a chunk refused
  // after a withdrawal) is released: the server now takes the audio of every
  // window into the one session and refuses only a chunk outside them, so
  // audio the old rule stranded uploads. Nothing else is touched. No token,
  // header, response, audio or content.
  `CREATE TABLE consent_withdrawals (
    api_origin TEXT NOT NULL,
    account_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    decided_at TEXT,
    requested_at TEXT NOT NULL,
    PRIMARY KEY (api_origin, account_id)
  ) STRICT;

  ALTER TABLE recording_sessions ADD COLUMN consent_id TEXT;

  INSERT OR IGNORE INTO consent_withdrawals
    (api_origin, account_id, request_id, decided_at, requested_at)
  SELECT api_origin, account_id, lower(hex(randomblob(16))), NULL, requested_at
  FROM upload_holds ORDER BY requested_at;

  DELETE FROM upload_holds;

  UPDATE upload_sessions SET blocked_reason = NULL
  WHERE blocked_reason = 'consent_not_current';

  UPDATE upload_manifests SET blocked_reason = NULL
  WHERE blocked_reason = 'consent_not_current' AND sealed_at IS NULL;`,
  // v9 (FR-040): the participant's Privacy stop for a meeting. The meeting
  // room starts recording by itself, so the hold must outlast reconnection,
  // a microphone change and a restart (FR-008, ADR 034). It names the server,
  // the account and the meeting, and only the participant's Record again
  // removes it. IDs and a time only.
  `CREATE TABLE privacy_holds (
    api_origin TEXT NOT NULL,
    account_id TEXT NOT NULL,
    meeting_id TEXT NOT NULL,
    held_at TEXT NOT NULL,
    PRIMARY KEY (api_origin, account_id, meeting_id)
  ) STRICT;`,
  // v10 (FR-048, ADR 043): a meeting the project Leader deleted. Its local
  // recording rows and audio files are removed; this row only tells the
  // person once that the recording left this computer, until they dismiss
  // it. IDs and a time only: no title, audio or content.
  `CREATE TABLE local_removals (
    api_origin TEXT NOT NULL,
    account_id TEXT NOT NULL,
    meeting_id TEXT NOT NULL,
    removed_at TEXT NOT NULL,
    PRIMARY KEY (api_origin, account_id, meeting_id)
  ) STRICT;`,
  // v11 (FR-040, offline recording): audio recorded while the server could not
  // be reached, until the server confirms it or says where recording stopped.
  // `audio` is the chunk's PCM, encrypted with the operating system's key. A
  // row is removed when its chunk is saved as FLAC or cut away. The window is
  // the group recording the session began under, which places the cut.
  `CREATE TABLE held_chunks (
    session_id TEXT NOT NULL REFERENCES recording_sessions(id),
    sequence INTEGER NOT NULL CHECK (sequence >= 0),
    start_offset_ms INTEGER NOT NULL CHECK (start_offset_ms >= 0),
    duration_ms INTEGER NOT NULL CHECK (duration_ms BETWEEN 1 AND 25000),
    started_at TEXT NOT NULL,
    clock_uncertainty_ms INTEGER NOT NULL CHECK (clock_uncertainty_ms >= 0),
    clock_source TEXT NOT NULL CHECK (clock_source IN ('assumed', 'measured')),
    elapsed_ms INTEGER NOT NULL CHECK (elapsed_ms >= 0),
    window_started_at TEXT,
    audio BLOB NOT NULL,
    PRIMARY KEY (session_id, sequence)
  ) STRICT;`,
  // v12 (REC-06): a recording the server refused because of its start can be
  // corrected once the server's records support it. This keeps what the
  // recorder first journaled. Older versions stored any 403 of an open request
  // as `not_permitted`, or as `outside_consent_window`, which speaks of part
  // of a recording. Neither can be told apart now, so the first becomes
  // `refused` and blames no role, and the second names the whole recording.
  // IDs and times only.
  `CREATE TABLE recording_original_starts (
    session_id TEXT PRIMARY KEY REFERENCES recording_sessions(id),
    started_at TEXT NOT NULL,
    clock_uncertainty_ms INTEGER NOT NULL CHECK (clock_uncertainty_ms >= 0),
    clock_source TEXT CHECK (clock_source IN ('assumed', 'measured')),
    clock_samples_shifted_ms INTEGER NOT NULL,
    corrected_at TEXT NOT NULL
  ) STRICT;

  UPDATE upload_sessions SET blocked_reason = 'refused'
  WHERE blocked_reason = 'not_permitted' AND api_session_id IS NULL;

  UPDATE upload_sessions SET blocked_reason = 'consent_not_covered'
  WHERE blocked_reason = 'outside_consent_window' AND api_session_id IS NULL;`,
  // v13 (ADR 027, ADR 030): the server knows that this computer captured
  // nothing for a participant, because the microphone stayed muted, so it is
  // not told again. IDs and a time only.
  `CREATE TABLE silent_attendances (
    api_origin TEXT NOT NULL,
    account_id TEXT NOT NULL,
    meeting_id TEXT NOT NULL,
    participant_id TEXT NOT NULL,
    confirmed_at TEXT NOT NULL,
    PRIMARY KEY (api_origin, account_id, participant_id)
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

/**
 * Gives a session a start measured against the server's clock. Audio still
 * waiting for the server and each chunk's capture time follow it. Offsets,
 * sample counts and files stay as they are. Call inside a transaction.
 */
export function moveSessionStart(
  db: DatabaseSync,
  sessionId: string,
  start: { startedAt: string; clockUncertaintyMs: number },
): void {
  for (const [table, key] of [
    ['recording_sessions', 'id'],
    ['held_chunks', 'session_id'],
  ] as const)
    db.prepare(
      `UPDATE ${table}
       SET started_at = ?, clock_uncertainty_ms = ?, clock_source = 'measured'
       WHERE ${key} = ?`,
    ).run(start.startedAt, start.clockUncertaintyMs, sessionId);
  const base = Date.parse(start.startedAt);
  const update = db.prepare(
    'UPDATE recording_chunks SET captured_at = ? WHERE session_id = ? AND sequence = ?',
  );
  for (const chunk of db
    .prepare(
      'SELECT sequence, start_offset_ms FROM recording_chunks WHERE session_id = ?',
    )
    .all(sessionId))
    update.run(
      new Date(base + Number(chunk.start_offset_ms)).toISOString(),
      sessionId,
      Number(chunk.sequence),
    );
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
