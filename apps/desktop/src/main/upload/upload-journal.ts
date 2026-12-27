/**
 * The upload queue's persistent state, beside the recording journal (schema
 * v5, ADR 027). Every method is a short synchronous SQLite statement or
 * transaction, so none interleaves with another on the main thread. File
 * reads are the only asynchronous part.
 *
 * The journal keeps IDs, sequence numbers, timestamps and reason codes. It
 * never keeps a token, a header, a raw response, audio or meeting content.
 */
import { open, lstat, rm } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { StoredMuteMode } from '@tracemate/contracts';
import { recordingFolderId, sha256 } from '../recorder/chunk-store';
import {
  moveSessionStart,
  recordingTransaction,
} from '../recorder/recording-database';
import type { RecorderStopReason, RecordingPauseReason } from '../../recorder';
import type { UploadReason, UploadSealState } from '../../upload';
import { buildManifest, type ManifestClockSample } from './manifest';
import {
  recoverableReasons,
  type RecoveryCase,
  type RecoveryPlan,
  type RecoveryRecording,
  type RefusedChunk,
} from './recovery';

export interface UploadScope {
  readonly apiOrigin: string;
  readonly accountId: string;
  readonly meetingId: string;
  readonly participantId: string;
}

/** A withdrawal made on this computer that the server does not have yet. */
export interface PendingWithdrawal {
  requestId: string;
  /** The decision time on the server clock, or null when it was not known. */
  decidedAt: string | null;
  requestedAt: string;
}

export interface UploadSessionRow {
  consentId: string;
  idempotencyKey: string;
  anchorSessionId: string;
  startedAt: string;
  clockUncertaintyMs: number;
  muteMode: StoredMuteMode;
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
  attempts: number;
  nextAttemptAt: number | null;
  lastError: UploadReason | null;
}

/** The sealing request of one API session and what became of it. */
export interface ManifestRow {
  apiSessionId: string;
  expectedChunkCount: number;
  /** The exact JSON request body, resent unchanged. */
  body: string;
  attempts: number;
  nextAttemptAt: number | null;
  sealedAt: string | null;
  blockedReason: UploadReason | null;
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

/**
 * How a recording that captured nothing may end and still only mean a muted
 * microphone. A device, capture or storage failure is never one of these.
 */
const quietStops: ReadonlySet<string> = new Set<RecorderStopReason>([
  'user',
  'authorization-lost',
  'signed-out',
  'window-closed',
  'app-quit',
]);
/** The person muted or paused. Any other pause may have hidden speech. */
const mutedPauses: ReadonlySet<string> = new Set<RecordingPauseReason>([
  'mute_detected',
  'manual',
]);
/** An open microphone delivers audio well within this, unless it failed. */
const openMicrophoneMs = 5_000;
/** Older recordings are not looked through for a missed confirmation. */
const noAudioLookbackMs = 7 * 24 * 60 * 60 * 1_000;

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
      muteMode: text(row.mute_mode) as StoredMuteMode,
      apiSessionId:
        row.api_session_id === null ? null : text(row.api_session_id),
      openedAt: row.opened_at === null ? null : text(row.opened_at),
      blockedReason:
        row.blocked_reason === null
          ? null
          : (text(row.blocked_reason) as UploadReason),
    };
  }

  function manifestRow(scope: UploadScope): ManifestRow | null {
    const row = db
      .prepare(
        `SELECT * FROM upload_manifests
         WHERE api_origin = ? AND account_id = ? AND participant_id = ?`,
      )
      .get(scope.apiOrigin, scope.accountId, scope.participantId);
    return row
      ? {
          apiSessionId: text(row.api_session_id),
          expectedChunkCount: Number(row.expected_chunk_count),
          body: text(row.body),
          attempts: Number(row.attempts),
          nextAttemptAt: time(row.next_attempt_at),
          sealedAt: row.sealed_at === null ? null : text(row.sealed_at),
          blockedReason:
            row.blocked_reason === null
              ? null
              : (text(row.blocked_reason) as UploadReason),
        }
      : null;
  }

  /** A local session still recording, or not yet recovered after a crash. */
  function recordingOpen(scope: UploadScope): boolean {
    return (
      db
        .prepare(
          `SELECT 1 FROM recording_sessions
           WHERE api_origin = ? AND account_id = ? AND meeting_id = ?
             AND participant_id = ? AND status = 'open' LIMIT 1`,
        )
        .get(
          scope.apiOrigin,
          scope.accountId,
          scope.meetingId,
          scope.participantId,
        ) !== undefined
    );
  }

  /**
   * A chunk still being written has no final state and no API sequence. One
   * still waiting for the server's confirmation is not saved at all yet.
   */
  function chunkStaged(scope: UploadScope): boolean {
    return (
      db
        .prepare(
          `SELECT 1 FROM recording_chunks c
           JOIN recording_sessions s ON s.id = c.session_id
           WHERE s.api_origin = ? AND s.account_id = ? AND s.participant_id = ?
             AND c.file_state = 'staged'
           UNION ALL
           SELECT 1 FROM held_chunks h
           JOIN recording_sessions s ON s.id = h.session_id
           WHERE s.api_origin = ? AND s.account_id = ? AND s.participant_id = ?
           LIMIT 1`,
        )
        .get(
          scope.apiOrigin,
          scope.accountId,
          scope.participantId,
          scope.apiOrigin,
          scope.accountId,
          scope.participantId,
        ) !== undefined
    );
  }

  function sessionRow(scope: UploadScope): UploadSessionRow | null {
    const row = db
      .prepare(
        `SELECT * FROM upload_sessions
         WHERE api_origin = ? AND account_id = ? AND participant_id = ?`,
      )
      .get(scope.apiOrigin, scope.accountId, scope.participantId);
    return row ? sessionFromRow(row) : null;
  }

  /**
   * Chunks refused for their time or consent that a check could still help,
   * by local session. A chunk outside every consent window is one only while
   * its recording has no place on the server: then its start may be wrong.
   */
  function refusedChunks(scope: UploadScope): Map<string, RefusedChunk[]> {
    const chunks = new Map<string, RefusedChunk[]>();
    for (const row of db
      .prepare(
        `SELECT u.session_id, u.sequence, c.start_offset_ms, c.duration_ms
         FROM upload_chunks u
         JOIN recording_chunks c
           ON c.session_id = u.session_id AND c.sequence = u.sequence
         WHERE u.api_origin = ? AND u.account_id = ? AND u.participant_id = ?
           AND u.state = 'failed' AND c.file_state = 'available'
           AND (u.failed_reason = 'timing_rejected'
             OR (u.failed_reason = 'outside_consent_window'
               AND NOT EXISTS (
                 SELECT 1 FROM upload_chunks sent
                 WHERE sent.session_id = u.session_id AND sent.state = 'uploaded')
               AND NOT EXISTS (
                 SELECT 1 FROM upload_manifests m
                 WHERE m.api_origin = u.api_origin AND m.account_id = u.account_id
                   AND m.participant_id = u.participant_id)))
         ORDER BY u.api_sequence`,
      )
      .all(scope.apiOrigin, scope.accountId, scope.participantId)) {
      const id = text(row.session_id);
      const list = chunks.get(id) ?? [];
      list.push({
        sequence: Number(row.sequence),
        startOffsetMs: Number(row.start_offset_ms),
        durationMs: Number(row.duration_ms),
      });
      chunks.set(id, list);
    }
    return chunks;
  }

  /** True when Retry now could bring refused audio of this scope back. */
  function recoverable(scope: UploadScope): boolean {
    const session = sessionRow(scope);
    if (!session) return false;
    return session.blockedReason === null
      ? refusedChunks(scope).size > 0
      : recoverableReasons.has(session.blockedReason);
  }

  /**
   * Keeps clock samples beside the audio they were taken with after a first
   * sample moved `shiftMs` later. The shift is recorded, so the offsets as
   * measured can always be had back.
   */
  function shiftClockSamples(id: string, shiftMs: number) {
    if (!shiftMs) return;
    db.prepare(
      `UPDATE recording_original_starts
       SET clock_samples_shifted_ms = clock_samples_shifted_ms + ?
       WHERE session_id = ?`,
    ).run(shiftMs, id);
    // Written one by one from the far side, a sample never lands on another.
    const order = shiftMs > 0 ? 'ASC' : 'DESC';
    const move = db.prepare(
      `UPDATE recording_clock_samples SET offset_ms = ?
       WHERE session_id = ? AND offset_ms = ?`,
    );
    for (const { offset_ms } of db
      .prepare(
        `SELECT offset_ms FROM recording_clock_samples
         WHERE session_id = ? ORDER BY offset_ms ${order}`,
      )
      .all(id))
      move.run(Number(offset_ms) - shiftMs, id, Number(offset_ms));
  }

  /** Everything this computer knows about the scope's recordings (REC-06). */
  function recoveryCase(scope: UploadScope): RecoveryCase | null {
    const session = sessionRow(scope);
    if (!session) return null;
    const sealed = manifestRow(scope) !== null;
    const refused = refusedChunks(scope);
    const owner = [scope.apiOrigin, scope.accountId, scope.participantId];
    const samples = db.prepare(
      `SELECT offset_ms, server_time, uncertainty_ms
       FROM recording_clock_samples WHERE session_id = ? ORDER BY offset_ms`,
    );
    const recordings = db
      .prepare(
        `SELECT s.id, s.started_at, s.clock_uncertainty_ms, s.clock_source,
           s.consent_id, s.status,
           EXISTS (SELECT 1 FROM upload_chunks u
             WHERE u.session_id = s.id AND u.state = 'uploaded') AS sent,
           EXISTS (SELECT 1 FROM recording_original_starts o
             WHERE o.session_id = s.id) AS corrected,
           (SELECT MAX(c.start_offset_ms + c.duration_ms)
             FROM recording_chunks c WHERE c.session_id = s.id) AS audio_end
         FROM recording_sessions s
         WHERE s.api_origin = ? AND s.account_id = ? AND s.participant_id = ?
           AND s.started_at IS NOT NULL
         ORDER BY s.opened_at, s.id`,
      )
      .all(...owner)
      .map((row): RecoveryRecording => {
        const id = text(row.id);
        return {
          id,
          startedAt: text(row.started_at),
          clockUncertaintyMs: Number(row.clock_uncertainty_ms),
          clockSource:
            row.clock_source === 'measured' || row.clock_source === 'assumed'
              ? row.clock_source
              : null,
          consentId: row.consent_id === null ? null : text(row.consent_id),
          recording: row.status === 'open',
          placed:
            sealed ||
            Number(row.sent) === 1 ||
            (session.apiSessionId !== null && id === session.anchorSessionId),
          corrected: Number(row.corrected) === 1,
          audioEndMs: Number(row.audio_end ?? 0),
          clockSamples: samples.all(id).map((sample) => ({
            offsetMs: Number(sample.offset_ms),
            serverTime: text(sample.server_time),
            uncertaintyMs: Number(sample.uncertainty_ms),
          })),
          refused: refused.get(id) ?? [],
        };
      });
    return { session, recordings };
  }

  /**
   * An open API session that may still be sealed. A closed upload window stops
   * chunks, not the manifest: the server accepts it at any time.
   */
  function sealable(session: UploadSessionRow | null): boolean {
    return (
      session !== null &&
      session.apiSessionId !== null &&
      (session.blockedReason === null ||
        session.blockedReason === 'window_closed')
    );
  }

  return {
    // --- Consent references -------------------------------------------------

    /**
     * The grant an older build remembered for a participant, for a local
     * session from before schema v8 that does not carry its own. A session
     * now keeps the grant it began under (`anchor`). The first one written
     * stays: the same API session takes the audio of every consent window,
     * and the server judges each chunk by the window it was captured in
     * (ADR 037, FEAT-03).
     */
    recordGrant(scope: UploadScope, consentId: string, recordedAt: string) {
      db.prepare(
        `INSERT INTO upload_grants
           (api_origin, account_id, meeting_id, participant_id, consent_id, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (api_origin, account_id, participant_id) DO NOTHING`,
      ).run(
        scope.apiOrigin,
        scope.accountId,
        scope.meetingId,
        scope.participantId,
        consentId,
        recordedAt,
      );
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

    // --- A withdrawal that must reach the server ------------------------------

    /** Keeps a withdrawal until the server has it. An earlier one stays. */
    setWithdrawal(
      origin: string,
      accountId: string,
      withdrawal: PendingWithdrawal,
    ) {
      db.prepare(
        `INSERT OR IGNORE INTO consent_withdrawals
           (api_origin, account_id, request_id, decided_at, requested_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        origin,
        accountId,
        withdrawal.requestId,
        withdrawal.decidedAt,
        withdrawal.requestedAt,
      );
    },

    withdrawal(origin: string, accountId: string): PendingWithdrawal | null {
      const row = db
        .prepare(
          `SELECT * FROM consent_withdrawals
           WHERE api_origin = ? AND account_id = ?`,
        )
        .get(origin, accountId);
      return row
        ? {
            requestId: text(row.request_id),
            decidedAt: row.decided_at === null ? null : text(row.decided_at),
            requestedAt: text(row.requested_at),
          }
        : null;
    },

    /** The server has this withdrawal. Only the same request is cleared. */
    clearWithdrawal(origin: string, accountId: string, requestId: string) {
      db.prepare(
        `DELETE FROM consent_withdrawals
         WHERE api_origin = ? AND account_id = ? AND request_id = ?`,
      ).run(origin, accountId, requestId);
    },

    // --- The participant's Privacy stop (FR-040) ------------------------------

    /** Holds recording off for one meeting until Record again. */
    setPrivacyHold(origin: string, accountId: string, meetingId: string) {
      db.prepare(
        `INSERT OR IGNORE INTO privacy_holds
           (api_origin, account_id, meeting_id, held_at)
         VALUES (?, ?, ?, ?)`,
      ).run(origin, accountId, meetingId, now());
    },

    privacyHeld(origin: string, accountId: string, meetingId: string): boolean {
      return (
        db
          .prepare(
            `SELECT 1 AS held FROM privacy_holds
             WHERE api_origin = ? AND account_id = ? AND meeting_id = ?`,
          )
          .get(origin, accountId, meetingId) !== undefined
      );
    },

    clearPrivacyHold(origin: string, accountId: string, meetingId: string) {
      db.prepare(
        `DELETE FROM privacy_holds
         WHERE api_origin = ? AND account_id = ? AND meeting_id = ?`,
      ).run(origin, accountId, meetingId);
    },

    // --- A meeting the project Leader deleted (FR-048, ADR 043) -------------

    /** Meetings this account has any local recording of, on this server. */
    heldMeetings(origin: string, accountId: string): string[] {
      return db
        .prepare(
          `SELECT DISTINCT meeting_id FROM recording_sessions
           WHERE api_origin = ? AND account_id = ? ORDER BY meeting_id`,
        )
        .all(origin, accountId)
        .map((row) => text(row.meeting_id));
    },

    /**
     * Removes every local trace of one meeting for this account: its queue,
     * manifests, grants, holds and Privacy stop, its recording sessions with
     * their chunks, events and clock samples, then its audio folders. It
     * leaves one removal notice when anything was removed. A folder that
     * cannot be removed is counted; its files are no longer referenced.
     */
    async purgeMeeting(
      origin: string,
      accountId: string,
      meetingId: string,
      notify = true,
    ): Promise<{ sessions: number; failedFolders: number }> {
      const sessions = recordingTransaction(db, () => {
        const scope = [origin, accountId, meetingId] as const;
        const where = 'api_origin = ? AND account_id = ? AND meeting_id = ?';
        const ids = db
          .prepare(`SELECT id FROM recording_sessions WHERE ${where}`)
          .all(...scope)
          .map((row) => text(row.id));
        db.prepare(`DELETE FROM upload_manifests WHERE ${where}`).run(...scope);
        for (const id of ids)
          db.prepare('DELETE FROM upload_chunks WHERE session_id = ?').run(id);
        db.prepare(`DELETE FROM upload_sessions WHERE ${where}`).run(...scope);
        for (const table of [
          'held_chunks',
          'recording_chunks',
          'recording_events',
          'recording_overrides',
          'recording_clock_samples',
          'recording_original_starts',
        ])
          for (const id of ids)
            db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(id);
        for (const id of ids)
          db.prepare('DELETE FROM recording_sessions WHERE id = ?').run(id);
        db.prepare(`DELETE FROM upload_grants WHERE ${where}`).run(...scope);
        db.prepare(`DELETE FROM upload_holds WHERE ${where}`).run(...scope);
        db.prepare(`DELETE FROM privacy_holds WHERE ${where}`).run(...scope);
        db.prepare(`DELETE FROM silent_attendances WHERE ${where}`).run(
          ...scope,
        );
        if (ids.length && notify)
          db.prepare(
            `INSERT OR IGNORE INTO local_removals
               (api_origin, account_id, meeting_id, removed_at)
             VALUES (?, ?, ?, ?)`,
          ).run(...scope, now());
        return ids;
      });
      let failedFolders = 0;
      if (recordingFolderId.test(accountId)) {
        for (const id of sessions) {
          if (!recordingFolderId.test(id)) continue;
          const folder = resolve(
            join(audioRoot, sha256(origin), accountId, id),
          );
          if (!folder.startsWith(audioBase)) continue;
          try {
            await rm(folder, { recursive: true, force: true });
          } catch {
            failedFolders += 1;
          }
        }
      }
      return { sessions: sessions.length, failedFolders };
    },

    localRemovals(
      origin: string,
      accountId: string,
    ): { meetingId: string; removedAt: string }[] {
      return db
        .prepare(
          `SELECT meeting_id, removed_at FROM local_removals
           WHERE api_origin = ? AND account_id = ? ORDER BY removed_at`,
        )
        .all(origin, accountId)
        .map((row) => ({
          meetingId: text(row.meeting_id),
          removedAt: text(row.removed_at),
        }));
    },

    dismissLocalRemoval(origin: string, accountId: string, meetingId: string) {
      db.prepare(
        `DELETE FROM local_removals
         WHERE api_origin = ? AND account_id = ? AND meeting_id = ?`,
      ).run(origin, accountId, meetingId);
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
               AND NOT EXISTS (
                 SELECT 1 FROM upload_manifests m
                 WHERE m.api_origin = s.api_origin AND m.account_id = s.account_id
                   AND m.participant_id = s.participant_id)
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
                  c.relative_path
           FROM upload_chunks u
           JOIN recording_chunks c ON c.session_id = u.session_id AND c.sequence = u.sequence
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
        attempts: Number(row.attempts),
        nextAttemptAt: time(row.next_attempt_at),
        lastError:
          row.last_error === null
            ? null
            : (text(row.last_error) as UploadReason),
      };
    },

    /**
     * The local session's first-sample estimate, for the API timeline. A clock
     * correction can replace it until it is used, so read it when sending.
     */
    localStart(sessionId: string): string | null {
      const row = db
        .prepare('SELECT started_at FROM recording_sessions WHERE id = ?')
        .get(sessionId);
      return typeof row?.started_at === 'string' ? row.started_at : null;
    },

    // --- API session mapping ------------------------------------------------

    session: sessionRow,

    /** The local session whose first-sample estimate anchors the API session. */
    anchor(scope: UploadScope): {
      id: string;
      startedAt: string;
      clockUncertaintyMs: number;
      muteMode: StoredMuteMode | null;
      /** The grant the session began under. Null for an older session. */
      consentId: string | null;
    } | null {
      const row = db
        .prepare(
          `SELECT id, started_at, clock_uncertainty_ms, mute_mode, consent_id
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
              row.mute_mode === null
                ? null
                : (text(row.mute_mode) as StoredMuteMode),
            consentId: row.consent_id === null ? null : text(row.consent_id),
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
      const row = sessionRow(scope);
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

    /**
     * Lets recordings that were refused because their meeting had ended ask
     * again. The server now opens a session for 24 hours after the end
     * (ADR 027). The saved request and its key are sent unchanged.
     */
    retryNotLive(apiOrigin: string) {
      db.prepare(
        `UPDATE upload_sessions SET blocked_reason = NULL
         WHERE api_origin = ? AND blocked_reason = 'meeting_not_live'
           AND api_session_id IS NULL`,
      ).run(apiOrigin);
    },

    // --- Recovery of refused audio (REC-06) ---------------------------------

    recoverable,

    /**
     * Reads the refused recordings, asks `decide` and writes its plan, in one
     * transaction: a crash leaves either the blocked recording or the
     * corrected one, ready to send. The saved Idempotency-Key never changes,
     * so whatever is retried, the server opens at most one session with it.
     */
    recover(
      scope: UploadScope,
      decide: (found: RecoveryCase) => RecoveryPlan,
    ): RecoveryPlan | null {
      return recordingTransaction(db, () => {
        const found = recoverable(scope) ? recoveryCase(scope) : null;
        if (!found) return null;
        const plan = decide(found);
        const { session } = found;
        const owner = [scope.apiOrigin, scope.accountId, scope.participantId];
        for (const { id, start, shiftMs } of plan.moves) {
          db.prepare(
            `INSERT OR IGNORE INTO recording_original_starts
               (session_id, started_at, clock_uncertainty_ms, clock_source,
                clock_samples_shifted_ms, corrected_at)
             SELECT id, started_at, clock_uncertainty_ms, clock_source, 0, ?
             FROM recording_sessions WHERE id = ?`,
          ).run(now(), id);
          moveSessionStart(db, id, start);
          shiftClockSamples(id, shiftMs);
          if (id === session.anchorSessionId)
            db.prepare(
              `UPDATE upload_sessions SET started_at = ?, clock_uncertainty_ms = ?
               WHERE api_origin = ? AND account_id = ? AND participant_id = ?
                 AND api_session_id IS NULL`,
            ).run(start.startedAt, start.clockUncertaintyMs, ...owner);
        }
        for (const { id, sequence } of plan.requeue)
          db.prepare(
            `UPDATE upload_chunks
             SET state = 'queued', failed_reason = NULL, attempts = 0,
                 last_error = NULL, next_attempt_at = NULL
             WHERE session_id = ? AND sequence = ? AND state = 'failed'`,
          ).run(id, sequence);
        for (const { id, sequence, reason } of plan.settle)
          db.prepare(
            `UPDATE upload_chunks SET failed_reason = ?
             WHERE session_id = ? AND sequence = ? AND state = 'failed'`,
          ).run(reason, id, sequence);
        if (session.blockedReason === null || plan.outcome === 'recording')
          return plan;
        db.prepare(
          `UPDATE upload_sessions SET blocked_reason = ?
           WHERE api_origin = ? AND account_id = ? AND participant_id = ?`,
        ).run(plan.outcome === 'release' ? null : plan.reason, ...owner);
        if (plan.outcome !== 'release') return plan;
        // The manifest that met the same refusal. Its body stays the same.
        db.prepare(
          `UPDATE upload_manifests
           SET blocked_reason = NULL, attempts = 0, last_error = NULL,
               next_attempt_at = NULL
           WHERE api_origin = ? AND account_id = ? AND participant_id = ?
             AND sealed_at IS NULL AND blocked_reason = ?`,
        ).run(...owner, session.blockedReason);
        // The refused tries were for the old request. The next has its own.
        db.prepare(
          `UPDATE upload_chunks
             SET attempts = 0, last_error = NULL, next_attempt_at = NULL
             WHERE api_origin = ? AND account_id = ? AND participant_id = ?
               AND state = 'queued'`,
        ).run(...owner);
        return plan;
      });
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

    /** Clears every wait of the scope (Retry now, network back). */
    clearWaits(scope: UploadScope) {
      db.prepare(
        `UPDATE upload_chunks SET next_attempt_at = NULL
         WHERE api_origin = ? AND account_id = ? AND participant_id = ? AND state = 'queued'`,
      ).run(scope.apiOrigin, scope.accountId, scope.participantId);
      db.prepare(
        `UPDATE upload_manifests SET next_attempt_at = NULL
         WHERE api_origin = ? AND account_id = ? AND participant_id = ?`,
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

    // --- Nothing was recorded -------------------------------------------------

    /** This account's recent participants with no audio and no confirmation. */
    silentScopes(origin: string, accountId: string): UploadScope[] {
      return db
        .prepare(
          `SELECT s.meeting_id, s.participant_id FROM recording_sessions s
           LEFT JOIN silent_attendances a
             ON a.api_origin = s.api_origin AND a.account_id = s.account_id
             AND a.participant_id = s.participant_id
           WHERE s.api_origin = ? AND s.account_id = ?
             AND a.participant_id IS NULL
           GROUP BY s.meeting_id, s.participant_id
           HAVING count(s.started_at) = 0 AND max(s.opened_at) >= ?`,
        )
        .all(
          origin,
          accountId,
          new Date(Date.parse(now()) - noAudioLookbackMs).toISOString(),
        )
        .map((row) => ({
          apiOrigin: origin,
          accountId,
          meetingId: text(row.meeting_id),
          participantId: text(row.participant_id),
        }));
    },

    /**
     * True when this journal shows that the participant recorded nothing only
     * because their microphone was muted or paused: every session closed
     * normally and paused, no sample was ever captured, and the microphone
     * was never open for longer than it needs to deliver audio. Anything
     * else, a crash included, stays a missing recording on the server.
     */
    readyToConfirmNoAudio(scope: UploadScope): boolean {
      const owner = [
        scope.apiOrigin,
        scope.accountId,
        scope.meetingId,
        scope.participantId,
      ] as const;
      const confirmed = db
        .prepare(
          `SELECT 1 FROM silent_attendances
           WHERE api_origin = ? AND account_id = ? AND meeting_id = ? AND participant_id = ?`,
        )
        .get(...owner);
      if (confirmed || sessionRow(scope)) return false;
      const sessions = db
        .prepare(
          `SELECT id, status, stop_reason, started_at,
             EXISTS (SELECT 1 FROM recording_chunks c WHERE c.session_id = s.id)
               OR EXISTS (SELECT 1 FROM held_chunks h WHERE h.session_id = s.id) AS audio
           FROM recording_sessions s
           WHERE api_origin = ? AND account_id = ? AND meeting_id = ? AND participant_id = ?`,
        )
        .all(...owner);
      const events = db.prepare(
        `SELECT event, reason, elapsed_ms, captured_samples FROM recording_events
         WHERE session_id = ? ORDER BY sequence`,
      );
      return (
        sessions.length > 0 &&
        sessions.every((session) => {
          if (
            session.status !== 'closed' ||
            !quietStops.has(text(session.stop_reason)) ||
            session.started_at !== null ||
            session.audio !== 0
          )
            return false;
          let openSince: number | null = 0;
          for (const event of events.all(text(session.id))) {
            if (event.captured_samples !== 0) return false;
            const at = Number(event.elapsed_ms);
            if (event.event === 'resume') {
              openSince = at;
              continue;
            }
            if (
              !mutedPauses.has(text(event.reason)) ||
              (openSince !== null && at - openSince > openMicrophoneMs)
            )
              return false;
            openSince = null;
          }
          return openSince === null;
        })
      );
    },

    markNoAudioConfirmed(scope: UploadScope) {
      db.prepare(
        `INSERT OR IGNORE INTO silent_attendances
           (api_origin, account_id, meeting_id, participant_id, confirmed_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        scope.apiOrigin,
        scope.accountId,
        scope.meetingId,
        scope.participantId,
        now(),
      );
    },

    // --- Sealed manifest ----------------------------------------------------

    /** Participants of this account whose open API session is not sealed yet. */
    unsealedScopes(origin: string, accountId: string): UploadScope[] {
      return db
        .prepare(
          `SELECT u.meeting_id, u.participant_id FROM upload_sessions u
           LEFT JOIN upload_manifests m
             ON m.api_origin = u.api_origin AND m.account_id = u.account_id
             AND m.participant_id = u.participant_id
           WHERE u.api_origin = ? AND u.account_id = ? AND u.api_session_id IS NOT NULL
             AND (u.blocked_reason IS NULL OR u.blocked_reason = 'window_closed')
             AND m.sealed_at IS NULL AND m.blocked_reason IS NULL`,
        )
        .all(origin, accountId)
        .map((row) => ({
          apiOrigin: origin,
          accountId,
          meetingId: text(row.meeting_id),
          participantId: text(row.participant_id),
        }));
    },

    /**
     * True when only the server's view of the meeting still stands between
     * this participant and a sealed manifest: an open API session that is not
     * sealed, no local session recording or awaiting recovery, and no chunk
     * still being written.
     */
    readyToSeal(scope: UploadScope): boolean {
      const manifest = manifestRow(scope);
      return (
        sealable(sessionRow(scope)) &&
        !manifest?.sealedAt &&
        !manifest?.blockedReason &&
        !recordingOpen(scope) &&
        !chunkStaged(scope)
      );
    },

    manifest: manifestRow,

    /**
     * Returns the stored manifest, computing and saving it on first use. It is
     * computed once: every later attempt sends the same bytes. Returns null
     * while the journal is not ready, and 'invalid' if the API sequences have
     * a hole, which the queue never creates.
     */
    prepareManifest(scope: UploadScope): ManifestRow | 'invalid' | null {
      return recordingTransaction(db, () => {
        const stored = manifestRow(scope);
        if (stored) return stored;
        const session = sessionRow(scope);
        if (!sealable(session) || recordingOpen(scope) || chunkStaged(scope))
          return null;
        const owner = [scope.apiOrigin, scope.accountId, scope.participantId];
        const unmapped = db
          .prepare(
            `SELECT 1 FROM recording_chunks c
             JOIN recording_sessions s ON s.id = c.session_id
             LEFT JOIN upload_chunks u
               ON u.session_id = c.session_id AND u.sequence = c.sequence
             WHERE s.api_origin = ? AND s.account_id = ? AND s.participant_id = ?
               AND u.session_id IS NULL LIMIT 1`,
          )
          .get(...owner);
        if (unmapped) return null;
        const chunks = db
          .prepare(
            `SELECT u.api_sequence, u.session_id, c.start_offset_ms, c.duration_ms
             FROM upload_chunks u
             JOIN recording_chunks c
               ON c.session_id = u.session_id AND c.sequence = u.sequence
             WHERE u.api_origin = ? AND u.account_id = ? AND u.participant_id = ?`,
          )
          .all(...owner)
          .map((row) => ({
            apiSequence: Number(row.api_sequence),
            sessionId: text(row.session_id),
            startOffsetMs: Number(row.start_offset_ms),
            durationMs: Number(row.duration_ms),
          }));
        const sessions = db
          .prepare(
            `SELECT id, started_at, clock_uncertainty_ms, ended_at, stop_reason, status
             FROM recording_sessions
             WHERE api_origin = ? AND account_id = ? AND participant_id = ?`,
          )
          .all(...owner)
          .map((row) => ({
            id: text(row.id),
            startedAt: row.started_at === null ? null : text(row.started_at),
            clockUncertaintyMs: Number(row.clock_uncertainty_ms ?? 0),
            endedAt: row.ended_at === null ? null : text(row.ended_at),
            stopReason: row.stop_reason === null ? null : text(row.stop_reason),
            interrupted: text(row.status) === 'interrupted',
          }));
        // Sessions whose last journaled boundary is a pause.
        const openPauses = new Set(
          db
            .prepare(
              `SELECT e.session_id FROM recording_events e
               JOIN recording_sessions s ON s.id = e.session_id
               WHERE s.api_origin = ? AND s.account_id = ? AND s.participant_id = ?
                 AND e.event = 'pause'
                 AND e.sequence = (SELECT MAX(sequence) FROM recording_events
                                   WHERE session_id = e.session_id)`,
            )
            .all(...owner)
            .map((row) => text(row.session_id)),
        );
        const clockSamples = new Map<string, ManifestClockSample[]>();
        for (const row of db
          .prepare(
            `SELECT k.session_id, k.offset_ms, k.server_time, k.uncertainty_ms
             FROM recording_clock_samples k
             JOIN recording_sessions s ON s.id = k.session_id
             WHERE s.api_origin = ? AND s.account_id = ? AND s.participant_id = ?
             ORDER BY k.session_id, k.offset_ms`,
          )
          .all(...owner)) {
          const id = text(row.session_id);
          const list = clockSamples.get(id) ?? [];
          list.push({
            offsetMs: Number(row.offset_ms),
            serverTime: text(row.server_time),
            uncertaintyMs: Number(row.uncertainty_ms),
          });
          clockSamples.set(id, list);
        }
        const result = buildManifest({
          apiStartedAt: session!.startedAt,
          sessions,
          chunks,
          openPauses,
          clockSamples,
        });
        if (!result.ok) return 'invalid';
        db.prepare(
          `INSERT INTO upload_manifests
             (api_origin, account_id, meeting_id, participant_id, api_session_id,
              expected_chunk_count, body, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          scope.apiOrigin,
          scope.accountId,
          scope.meetingId,
          scope.participantId,
          session!.apiSessionId,
          result.manifest.expectedChunkCount,
          JSON.stringify(result.manifest),
          now(),
        );
        return manifestRow(scope);
      });
    },

    /** Records the server's acceptance. Idempotent: the first time stays. */
    markSealed(scope: UploadScope) {
      db.prepare(
        `UPDATE upload_manifests
         SET sealed_at = ?, next_attempt_at = NULL, last_error = NULL
         WHERE api_origin = ? AND account_id = ? AND participant_id = ?
           AND sealed_at IS NULL AND blocked_reason IS NULL`,
      ).run(now(), scope.apiOrigin, scope.accountId, scope.participantId);
    },

    /** The server refused the manifest for good. It is never sent again. */
    blockManifest(scope: UploadScope, reason: UploadReason) {
      db.prepare(
        `UPDATE upload_manifests SET blocked_reason = ?, next_attempt_at = NULL
         WHERE api_origin = ? AND account_id = ? AND participant_id = ?
           AND sealed_at IS NULL AND blocked_reason IS NULL`,
      ).run(reason, scope.apiOrigin, scope.accountId, scope.participantId);
    },

    recordSealFailure(
      scope: UploadScope,
      code: UploadReason,
      nextAttemptAt: number,
    ) {
      db.prepare(
        `UPDATE upload_manifests
         SET attempts = attempts + 1, last_error = ?, next_attempt_at = ?
         WHERE api_origin = ? AND account_id = ? AND participant_id = ?`,
      ).run(
        code,
        new Date(nextAttemptAt).toISOString(),
        scope.apiOrigin,
        scope.accountId,
        scope.participantId,
      );
    },

    sealState(scope: UploadScope): {
      seal: UploadSealState;
      sealReason: UploadReason | null;
    } {
      const manifest = manifestRow(scope);
      if (manifest?.blockedReason)
        return { seal: 'blocked', sealReason: manifest.blockedReason };
      if (manifest?.sealedAt) return { seal: 'sealed', sealReason: null };
      const waiting = sealable(sessionRow(scope)) && !recordingOpen(scope);
      return { seal: waiting ? 'waiting' : 'none', sealReason: null };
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
