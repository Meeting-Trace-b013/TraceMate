/**
 * The upload queue's persistent state, beside the recording journal (schema
 * v5, ADR 027). Every method is a short synchronous SQLite statement or
 * transaction, so none interleaves with another on the main thread. File
 * reads are the only asynchronous part.
 *
 * The journal keeps IDs, sequence numbers, timestamps and reason codes. It
 * never keeps a token, a header, a raw response, audio or meeting content.
 */
import { open, lstat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { MuteMode } from '@tracemate/contracts';
import { sha256 } from '../recorder/chunk-store';
import { recordingTransaction } from '../recorder/recording-database';
import type { UploadReason } from '../../upload';

export interface UploadScope {
  readonly apiOrigin: string;
  readonly accountId: string;
  readonly meetingId: string;
  readonly participantId: string;
}

export interface ConsentHold {
  decision: 'declined' | 'withdrawn';
  noticeVersion: string;
  requestId: string;
  conferenceApp: string;
  requestedAt: string;
}

export interface UploadSessionRow {
  consentId: string;
  idempotencyKey: string;
  anchorSessionId: string;
  startedAt: string;
  clockUncertaintyMs: number;
  muteMode: MuteMode;
  apiSessionId: string | null;
  openedAt: string | null;
  blockedReason: UploadReason | null;
}

/** One queued chunk with everything needed to verify and send it. */
export interface QueuedChunk {
  sessionId: string;
  sequence: number;
  apiSequence: number;
  startOffsetMs: number;
  durationMs: number;
  byteLength: number;
  sha256: string;
  relativePath: string;
  /** The local session's first-sample estimate, for the API timeline. */
  localStartedAt: string;
  attempts: number;
  nextAttemptAt: number | null;
  lastError: UploadReason | null;
}

export interface UploadCounts {
  saved: number;
  uploaded: number;
  waiting: number;
  failed: number;
  /** Consecutive failures of the chunk at the head of the queue. */
  headAttempts: number;
  headNextAttemptAt: number | null;
  /** The code of the head chunk's last transient failure. */
  headError: UploadReason | null;
  /** The code of the most recent permanently failed chunk. */
  failedReason: UploadReason | null;
  /** When this computer last recorded a server receipt (ISO 8601), if ever. */
  lastUploadedAt: string | null;
}

export type VerifiedChunk =
  | { ok: true; bytes: Buffer }
  | { ok: false; reason: 'file_missing' | 'file_corrupt' };

type Row = Record<string, unknown>;

const text = (value: unknown) => String(value);
const time = (value: unknown) =>
  value === null || value === undefined ? null : Date.parse(text(value));

/** A managed relative path is hash/account/session/NNNNNN.flac, nothing else. */
const relativePathShape =
  /^[0-9a-f]{64}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/\d{6,}\.flac$/u;

export function createUploadJournal(
  db: DatabaseSync,
  audioRoot: string,
  now: () => string = () => new Date().toISOString(),
) {
  const audioBase = resolve(audioRoot) + sep;

  function sessionFromRow(row: Row): UploadSessionRow {
    return {
      consentId: text(row.consent_id),
      idempotencyKey: text(row.idempotency_key),
      anchorSessionId: text(row.anchor_session_id),
      startedAt: text(row.started_at),
      clockUncertaintyMs: Number(row.clock_uncertainty_ms),
      muteMode: text(row.mute_mode) as MuteMode,
      apiSessionId:
        row.api_session_id === null ? null : text(row.api_session_id),
      openedAt: row.opened_at === null ? null : text(row.opened_at),
      blockedReason:
        row.blocked_reason === null
          ? null
          : (text(row.blocked_reason) as UploadReason),
    };
  }

  return {
    // --- Consent references -------------------------------------------------

    /**
     * Remembers the consent record a grant created. The API names it when it
     * opens a recording session, and no read route returns it later.
     * A newer grant replaces an older one and ends any pending hold.
     */
    recordGrant(scope: UploadScope, consentId: string, recordedAt: string) {
      recordingTransaction(db, () => {
        db.prepare(
          `INSERT INTO upload_grants
             (api_origin, account_id, meeting_id, participant_id, consent_id, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (api_origin, account_id, participant_id) DO UPDATE SET
             meeting_id = excluded.meeting_id,
             consent_id = excluded.consent_id,
             recorded_at = excluded.recorded_at
           WHERE excluded.recorded_at >= upload_grants.recorded_at`,
        ).run(
          scope.apiOrigin,
          scope.accountId,
          scope.meetingId,
          scope.participantId,
          consentId,
          recordedAt,
        );
        db.prepare(
          'DELETE FROM upload_holds WHERE api_origin = ? AND account_id = ? AND meeting_id = ?',
        ).run(scope.apiOrigin, scope.accountId, scope.meetingId);
      });
    },

    grantFor(scope: UploadScope): string | null {
      const row = db
        .prepare(
          `SELECT consent_id FROM upload_grants
           WHERE api_origin = ? AND account_id = ? AND participant_id = ?`,
        )
        .get(scope.apiOrigin, scope.accountId, scope.participantId);
      return row ? text(row.consent_id) : null;
    },

    // --- Consent changes that must reach the server first -------------------

    /** Blocks the meeting's uploads before the network is touched. */
    setHold(
      identity: Pick<UploadScope, 'apiOrigin' | 'accountId' | 'meetingId'>,
      hold: ConsentHold,
    ) {
      db.prepare(
        `INSERT INTO upload_holds
           (api_origin, account_id, meeting_id, decision, notice_version, request_id, conference_app, requested_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (api_origin, account_id, meeting_id) DO UPDATE SET
           decision = CASE WHEN upload_holds.decision = 'withdrawn' THEN 'withdrawn' ELSE excluded.decision END,
           notice_version = CASE WHEN upload_holds.decision = 'withdrawn' THEN upload_holds.notice_version ELSE excluded.notice_version END,
           request_id = CASE WHEN upload_holds.decision = 'withdrawn' THEN upload_holds.request_id ELSE excluded.request_id END,
           conference_app = CASE WHEN upload_holds.decision = 'withdrawn' THEN upload_holds.conference_app ELSE excluded.conference_app END,
           requested_at = CASE WHEN upload_holds.decision = 'withdrawn' THEN upload_holds.requested_at ELSE excluded.requested_at END`,
      ).run(
        identity.apiOrigin,
        identity.accountId,
        identity.meetingId,
        hold.decision,
        hold.noticeVersion,
        hold.requestId,
        hold.conferenceApp,
        hold.requestedAt,
      );
    },

    holdFor(
      identity: Pick<UploadScope, 'apiOrigin' | 'accountId' | 'meetingId'>,
    ): ConsentHold | null {
      const row = db
        .prepare(
          `SELECT * FROM upload_holds
           WHERE api_origin = ? AND account_id = ? AND meeting_id = ?`,
        )
        .get(identity.apiOrigin, identity.accountId, identity.meetingId);
      return row
        ? {
            decision: text(row.decision) as ConsentHold['decision'],
            noticeVersion: text(row.notice_version),
            requestId: text(row.request_id),
            conferenceApp: text(row.conference_app),
            requestedAt: text(row.requested_at),
          }
        : null;
    },

    holds(
      origin: string,
      accountId: string,
    ): (ConsentHold & { meetingId: string })[] {
      return db
        .prepare(
          'SELECT * FROM upload_holds WHERE api_origin = ? AND account_id = ? ORDER BY requested_at',
        )
        .all(origin, accountId)
        .map((row) => ({
          meetingId: text(row.meeting_id),
          decision: text(row.decision) as ConsentHold['decision'],
          noticeVersion: text(row.notice_version),
          requestId: text(row.request_id),
          conferenceApp: text(row.conference_app),
          requestedAt: text(row.requested_at),
        }));
    },

    clearHold(
      identity: Pick<UploadScope, 'apiOrigin' | 'accountId' | 'meetingId'>,
      requestId: string,
    ) {
      db.prepare(
        `DELETE FROM upload_holds
         WHERE api_origin = ? AND account_id = ? AND meeting_id = ? AND request_id = ?`,
      ).run(
        identity.apiOrigin,
        identity.accountId,
        identity.meetingId,
        requestId,
      );
    },

    // --- Queue ---------------------------------------------------------------

    /**
     * Gives every saved chunk without a queue row its place, in the order the
     * chunks were recorded: local session opening time, then sequence. A
     * chunk whose file was found missing or corrupt takes a place too, as
     * failed, so the API sequence leaves a visible gap rather than a shift.
     * Chunks still being written (staged) wait for the next call.
     * Returns the number of rows added.
     */
    enqueue(origin: string, accountId: string): number {
      return recordingTransaction(db, () => {
        const pending = db
          .prepare(
            `SELECT c.session_id, c.sequence, c.file_state, s.participant_id
             FROM recording_chunks c
             JOIN recording_sessions s ON s.id = c.session_id
             WHERE s.api_origin = ? AND s.account_id = ?
               AND c.file_state != 'staged'
               AND NOT EXISTS (
                 SELECT 1 FROM upload_chunks u
                 WHERE u.session_id = c.session_id AND u.sequence = c.sequence)
             ORDER BY s.opened_at, s.id, c.sequence`,
          )
          .all(origin, accountId);
        const nextSequence = db.prepare(
          `SELECT COALESCE(MAX(api_sequence) + 1, 0) AS next FROM upload_chunks
           WHERE api_origin = ? AND account_id = ? AND participant_id = ?`,
        );
        const insert = db.prepare(
          `INSERT INTO upload_chunks
             (session_id, sequence, api_origin, account_id, participant_id,
              api_sequence, state, failed_reason, queued_at, uploaded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const queuedAt = now();
        for (const row of pending) {
          const participantId = text(row.participant_id);
          const fileState = text(row.file_state);
          const apiSequence = Number(
            nextSequence.get(origin, accountId, participantId)?.next,
          );
          const legacy = db
            .prepare(
              'SELECT upload_state FROM recording_chunks WHERE session_id = ? AND sequence = ?',
            )
            .get(text(row.session_id), Number(row.sequence));
          const alreadyUploaded = legacy?.upload_state === 'uploaded';
          const failedReason =
            fileState === 'missing'
              ? 'file_missing'
              : fileState === 'corrupt'
                ? 'file_corrupt'
                : null;
          insert.run(
            text(row.session_id),
            Number(row.sequence),
            origin,
            accountId,
            participantId,
            apiSequence,
            alreadyUploaded ? 'uploaded' : failedReason ? 'failed' : 'queued',
            alreadyUploaded ? null : failedReason,
            queuedAt,
            // A v4 row already marked uploaded keeps that fact.
            alreadyUploaded ? queuedAt : null,
          );
        }
        return pending.length;
      });
    },

    /** Meetings and participants with work to do for this account. */
    scopes(origin: string, accountId: string): UploadScope[] {
      const rows = db
        .prepare(
          `SELECT DISTINCT s.meeting_id, s.participant_id
           FROM upload_chunks u
           JOIN recording_sessions s ON s.id = u.session_id
           WHERE u.api_origin = ? AND u.account_id = ? AND u.state = 'queued'`,
        )
        .all(origin, accountId);
      return rows.map((row) => ({
        apiOrigin: origin,
        accountId,
        meetingId: text(row.meeting_id),
        participantId: text(row.participant_id),
      }));
    },

    /** Participants this account recorded in a meeting. */
    participantsOf(
      identity: Pick<UploadScope, 'apiOrigin' | 'accountId' | 'meetingId'>,
    ): UploadScope[] {
      return db
        .prepare(
          `SELECT DISTINCT participant_id FROM recording_sessions
           WHERE api_origin = ? AND account_id = ? AND meeting_id = ?`,
        )
        .all(identity.apiOrigin, identity.accountId, identity.meetingId)
        .map((row) => ({
          apiOrigin: identity.apiOrigin,
          accountId: identity.accountId,
          meetingId: identity.meetingId,
          participantId: text(row.participant_id),
        }));
    },

    scopeOfSession(sessionId: string): UploadScope | null {
      const row = db
        .prepare(
          `SELECT api_origin, account_id, meeting_id, participant_id
           FROM recording_sessions WHERE id = ?`,
        )
        .get(sessionId);
      return row
        ? {
            apiOrigin: text(row.api_origin),
            accountId: text(row.account_id),
            meetingId: text(row.meeting_id),
            participantId: text(row.participant_id),
          }
        : null;
    },

    /** The next chunk to send, lowest API sequence first. */
    head(scope: UploadScope): QueuedChunk | null {
      const row = db
        .prepare(
          `SELECT u.*, c.start_offset_ms, c.duration_ms, c.byte_length, c.sha256,
                  c.relative_path, s.started_at AS local_started_at
           FROM upload_chunks u
           JOIN recording_chunks c ON c.session_id = u.session_id AND c.sequence = u.sequence
           JOIN recording_sessions s ON s.id = u.session_id
           WHERE u.api_origin = ? AND u.account_id = ? AND u.participant_id = ?
             AND u.state = 'queued'
           ORDER BY u.api_sequence LIMIT 1`,
        )
        .get(scope.apiOrigin, scope.accountId, scope.participantId);
      if (!row) return null;
      return {
        sessionId: text(row.session_id),
        sequence: Number(row.sequence),
        apiSequence: Number(row.api_sequence),
        startOffsetMs: Number(row.start_offset_ms),
        durationMs: Number(row.duration_ms),
        byteLength: Number(row.byte_length),
        sha256: text(row.sha256),
        relativePath: text(row.relative_path),
        localStartedAt: text(row.local_started_at),
        attempts: Number(row.attempts),
        nextAttemptAt: time(row.next_attempt_at),
        lastError:
          row.last_error === null
            ? null
            : (text(row.last_error) as UploadReason),
      };
    },

    // --- API session mapping ------------------------------------------------

    session(scope: UploadScope): UploadSessionRow | null {
      const row = db
        .prepare(
          `SELECT * FROM upload_sessions
           WHERE api_origin = ? AND account_id = ? AND participant_id = ?`,
        )
        .get(scope.apiOrigin, scope.accountId, scope.participantId);
      return row ? sessionFromRow(row) : null;
    },

    /** The local session whose first-sample estimate anchors the API session. */
    anchor(scope: UploadScope): {
      id: string;
      startedAt: string;
      clockUncertaintyMs: number;
      muteMode: MuteMode | null;
    } | null {
      const row = db
        .prepare(
          `SELECT id, started_at, clock_uncertainty_ms, mute_mode
           FROM recording_sessions
           WHERE api_origin = ? AND account_id = ? AND participant_id = ?
             AND started_at IS NOT NULL
           ORDER BY opened_at, id LIMIT 1`,
        )
        .get(scope.apiOrigin, scope.accountId, scope.participantId);
      return row
        ? {
            id: text(row.id),
            startedAt: text(row.started_at),
            clockUncertaintyMs: Number(row.clock_uncertainty_ms),
            muteMode:
              row.mute_mode === null ? null : (text(row.mute_mode) as MuteMode),
          }
        : null;
    },

    /**
     * Saves the open request, with its Idempotency-Key, before it is sent. A
     * retry after a crash or lost response then replays the same request and
     * the server returns the same session. An existing draft is kept as is.
     */
    beginSession(
      scope: UploadScope,
      draft: Omit<
        UploadSessionRow,
        'apiSessionId' | 'openedAt' | 'blockedReason'
      >,
    ): UploadSessionRow {
      db.prepare(
        `INSERT OR IGNORE INTO upload_sessions
           (api_origin, account_id, meeting_id, participant_id, consent_id,
            idempotency_key, anchor_session_id, started_at, clock_uncertainty_ms, mute_mode)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        scope.apiOrigin,
        scope.accountId,
        scope.meetingId,
        scope.participantId,
        draft.consentId,
        draft.idempotencyKey,
        draft.anchorSessionId,
        draft.startedAt,
        draft.clockUncertaintyMs,
        draft.muteMode,
      );
      const row = this.session(scope);
      if (!row) throw new Error('Upload session could not be saved.');
      return row;
    },

    markSessionOpened(
      scope: UploadScope,
      apiSessionId: string,
      openedAt: string,
    ) {
      db.prepare(
        `UPDATE upload_sessions SET api_session_id = ?, opened_at = ?
         WHERE api_origin = ? AND account_id = ? AND participant_id = ?
           AND api_session_id IS NULL`,
      ).run(
        apiSessionId,
        openedAt,
        scope.apiOrigin,
        scope.accountId,
        scope.participantId,
      );
    },

    /** Stops the session for good. Its audio and queue rows stay. */
    blockSession(scope: UploadScope, reason: UploadReason) {
      db.prepare(
        `UPDATE upload_sessions SET blocked_reason = ?
         WHERE api_origin = ? AND account_id = ? AND participant_id = ?
           AND blocked_reason IS NULL`,
      ).run(reason, scope.apiOrigin, scope.accountId, scope.participantId);
    },

    // --- Outcomes -----------------------------------------------------------

    recordFailure(
      chunk: Pick<QueuedChunk, 'sessionId' | 'sequence'>,
      code: UploadReason,
      nextAttemptAt: number,
    ) {
      db.prepare(
        `UPDATE upload_chunks
         SET attempts = attempts + 1, last_error = ?, next_attempt_at = ?
         WHERE session_id = ? AND sequence = ? AND state = 'queued'`,
      ).run(
        code,
        new Date(nextAttemptAt).toISOString(),
        chunk.sessionId,
        chunk.sequence,
      );
    },

    /** Clears the wait on every queued chunk of the scope (Retry now). */
    clearWaits(scope: UploadScope) {
      db.prepare(
        `UPDATE upload_chunks SET next_attempt_at = NULL
         WHERE api_origin = ? AND account_id = ? AND participant_id = ? AND state = 'queued'`,
      ).run(scope.apiOrigin, scope.accountId, scope.participantId);
    },

    /**
     * Records the server's durable receipt. Idempotent: a chunk already marked
     * uploaded keeps its first receipt time. Returns true when this call
     * changed the row.
     */
    markUploaded(
      chunk: Pick<QueuedChunk, 'sessionId' | 'sequence'>,
      receiptAt: string | null,
    ): boolean {
      return recordingTransaction(db, () => {
        const changed = db
          .prepare(
            `UPDATE upload_chunks
             SET state = 'uploaded', uploaded_at = ?, receipt_at = ?,
                 next_attempt_at = NULL, last_error = NULL
             WHERE session_id = ? AND sequence = ? AND state = 'queued'`,
          )
          .run(now(), receiptAt, chunk.sessionId, chunk.sequence);
        db.prepare(
          `UPDATE recording_chunks SET upload_state = 'uploaded'
           WHERE session_id = ? AND sequence = ?`,
        ).run(chunk.sessionId, chunk.sequence);
        return Number(changed.changes) > 0;
      });
    },

    failChunk(
      chunk: Pick<QueuedChunk, 'sessionId' | 'sequence'>,
      reason: UploadReason,
    ) {
      db.prepare(
        `UPDATE upload_chunks
         SET state = 'failed', failed_reason = ?, next_attempt_at = NULL
         WHERE session_id = ? AND sequence = ? AND state = 'queued'`,
      ).run(reason, chunk.sessionId, chunk.sequence);
    },

    /** Records what the pre-send check found, like startup reconciliation. */
    markFileState(
      chunk: Pick<QueuedChunk, 'sessionId' | 'sequence'>,
      state: 'missing' | 'corrupt',
    ) {
      db.prepare(
        'UPDATE recording_chunks SET file_state = ? WHERE session_id = ? AND sequence = ?',
      ).run(state, chunk.sessionId, chunk.sequence);
    },

    // --- Status -------------------------------------------------------------

    counts(scope: UploadScope): UploadCounts {
      const row = db
        .prepare(
          `SELECT
             COUNT(*) AS saved,
             COUNT(*) FILTER (WHERE u.state = 'uploaded' OR (u.state IS NULL AND c.upload_state = 'uploaded')) AS uploaded,
             COUNT(*) FILTER (WHERE u.state = 'failed') AS failed,
             MAX(u.uploaded_at) AS last_uploaded_at
           FROM recording_chunks c
           JOIN recording_sessions s ON s.id = c.session_id
           LEFT JOIN upload_chunks u ON u.session_id = c.session_id AND u.sequence = c.sequence
           WHERE s.api_origin = ? AND s.account_id = ? AND s.meeting_id = ? AND s.participant_id = ?
             AND (c.file_state != 'staged' OR u.state IS NOT NULL)`,
        )
        .get(
          scope.apiOrigin,
          scope.accountId,
          scope.meetingId,
          scope.participantId,
        );
      const head = this.head(scope);
      const lastFailed = db
        .prepare(
          `SELECT failed_reason FROM upload_chunks
           WHERE api_origin = ? AND account_id = ? AND participant_id = ? AND state = 'failed'
           ORDER BY api_sequence DESC LIMIT 1`,
        )
        .get(scope.apiOrigin, scope.accountId, scope.participantId);
      const saved = Number(row?.saved ?? 0);
      const uploaded = Number(row?.uploaded ?? 0);
      const failed = Number(row?.failed ?? 0);
      return {
        saved,
        uploaded,
        failed,
        waiting: Math.max(0, saved - uploaded - failed),
        headAttempts: head?.attempts ?? 0,
        headNextAttemptAt: head?.nextAttemptAt ?? null,
        headError: head?.lastError ?? null,
        failedReason: lastFailed
          ? (text(lastFailed.failed_reason) as UploadReason)
          : null,
        lastUploadedAt:
          typeof row?.last_uploaded_at === 'string'
            ? row.last_uploaded_at
            : null,
      };
    },

    // --- Files --------------------------------------------------------------

    /**
     * Reads the chunk's file and checks it against the journal: the file
     * exists, is a regular file, and its length and SHA-256 match. Only
     * bytes that pass are ever sent.
     */
    async readVerified(
      chunk: Pick<QueuedChunk, 'relativePath' | 'byteLength' | 'sha256'>,
    ): Promise<VerifiedChunk> {
      if (!relativePathShape.test(chunk.relativePath))
        return { ok: false, reason: 'file_corrupt' };
      const path = resolve(join(audioRoot, ...chunk.relativePath.split('/')));
      if (!path.startsWith(audioBase))
        return { ok: false, reason: 'file_corrupt' };
      try {
        const info = await lstat(path);
        if (!info.isFile()) return { ok: false, reason: 'file_corrupt' };
        if (info.size !== chunk.byteLength)
          return { ok: false, reason: 'file_corrupt' };
        const handle = await open(path, 'r');
        try {
          const bytes = await handle.readFile();
          return bytes.byteLength === chunk.byteLength &&
            sha256(bytes) === chunk.sha256
            ? { ok: true, bytes }
            : { ok: false, reason: 'file_corrupt' };
        } finally {
          await handle.close();
        }
      } catch (error) {
        const code =
          error && typeof error === 'object' && 'code' in error
            ? String(error.code)
            : '';
        return code === 'ENOENT' || code === 'ENOTDIR'
          ? { ok: false, reason: 'file_missing' }
          : { ok: false, reason: 'file_corrupt' };
      }
    },
  };
}

export type UploadJournal = ReturnType<typeof createUploadJournal>;
