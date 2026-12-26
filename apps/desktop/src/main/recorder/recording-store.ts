import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StoredMuteMode } from '@tracemate/contracts';
import {
  maxChunkBytes,
  type InterruptedRecording,
  type RecorderStopReason,
  type RecordingPauseReason,
} from '../../recorder';
import { resolveApiOrigin } from '../backend-health';
import {
  checkChunkFile,
  chunkFileName,
  createChunkFiles,
  errorCode,
  managedChunkPaths,
  recordingFolderId,
  sha256,
} from './chunk-store';
import {
  migrateRecordingDatabase,
  recordingTransaction,
} from './recording-database';
import {
  createUploadJournal,
  type UploadJournal,
} from '../upload/upload-journal';

export interface RecordingIdentity {
  readonly apiOrigin: string;
  readonly accountId: string;
  readonly meetingId: string;
  readonly participantId: string;
}

export interface RecordingSessionInput extends RecordingIdentity {
  id: string;
  openedAt: string;
  chunkDurationMs: number;
  /**
   * The mute mode in force, for the API recording session (Task 3.6). The
   * recorder writes only `default` (ADR 042); `strict` is a journal from
   * before then.
   */
  muteMode?: StoredMuteMode;
  /**
   * The grant that opened the consent window this session began in (ADR 037).
   * The API session opens with the first local session's.
   */
  consentId?: string | null;
}

export interface ChunkInput {
  sequence: number;
  startOffsetMs: number;
  durationMs: number;
  sampleCount: number;
  startedAt: string;
  clockUncertaintyMs: number;
  /** Whether `startedAt` came from the server clock (Task 3.7). */
  clockSource?: 'measured' | 'assumed';
  elapsedMs?: number;
}

/** One server clock sample by its media offset from the first audio sample. */
export interface JournaledClockSample {
  offsetMs: number;
  serverTime: string;
  uncertaintyMs: number;
  rttMs: number;
}

interface SavedChunkFile {
  path: string;
  byteLength: number;
  sha256: string;
}

export interface RecordingSessionWriter {
  writeChunk(input: ChunkInput, bytes: Uint8Array): Promise<SavedChunkFile>;
  recordBoundary(event: RecordingBoundary): void;
  /** Journals server clock samples. A repeated offset is ignored. */
  recordClockSamples(samples: readonly JournaledClockSample[]): void;
  /**
   * Replaces a start taken from the laptop's clock with a measured one, while
   * the upload queue has sent nothing that used it. False: keep the old one.
   */
  upgradeStart(start: {
    startedAt: string;
    clockUncertaintyMs: number;
  }): boolean;
  /**
   * Keeps a chunk that waits for the server's confirmation on disk, encrypted
   * (ADR 024, offline recording). False: this computer cannot encrypt, so the
   * chunk stays in memory only.
   */
  holdChunk?(chunk: HeldChunkInput, samples: Int16Array): boolean;
  /** With `keepHeld`, waiting chunks stay for `createHeldRecovery`. */
  finish(
    endedAt: string,
    reason: RecorderStopReason,
    elapsedMs?: number,
    keepHeld?: boolean,
  ): void;
}

export interface HeldChunkInput extends Required<
  Omit<ChunkInput, 'sampleCount'>
> {
  /** The start of the group recording window the session began under. */
  windowStartedAt: string | null;
}

/** A closed or interrupted local session with chunks still waiting. */
export interface HeldSession extends RecordingIdentity {
  sessionId: string;
  windowStartedAt: string | null;
  startedAt: string;
  clockUncertaintyMs: number;
  clockSource: 'measured' | 'assumed';
}

export interface RestoredChunk {
  sequence: number;
  startOffsetMs: number;
  durationMs: number;
  elapsedMs: number;
  samples: Int16Array;
}

/** Encrypts waiting audio with the operating system's key. */
export interface HeldAudioCipher {
  available(): boolean;
  seal(bytes: Uint8Array): Uint8Array;
  open(sealed: Uint8Array): Uint8Array;
}

export interface RecordingBoundary {
  event: 'pause' | 'resume';
  reason: RecordingPauseReason;
  elapsedMs: number;
  capturedSamples: number;
  occurredAt: string;
}

/**
 * The participant's manifest for this meeting is already written (ADR 027), so
 * the server could never accept anything recorded now.
 */
export class SealedRecordingError extends Error {
  constructor() {
    super('The recording for this meeting is already sealed.');
  }
}

export interface RecordingStore {
  initialize(): Promise<void>;
  openSession(input: RecordingSessionInput): RecordingSessionWriter;
  /**
   * What the participant's API session has, or will be opened with: the
   * consent and the clock uncertainty of their first recording in the meeting.
   */
  firstSession?(
    scope: RecordingIdentity,
  ): { consentId: string | null; clockUncertaintyMs: number } | null;
  /** Sessions no longer recording that still have waiting chunks. */
  heldSessions(
    scope: AccountScope & { participantId?: string | undefined },
  ): Promise<HeldSession[]>;
  /** The session's waiting chunks in order, without any that cannot be read. */
  heldChunks(sessionId: string): RestoredChunk[];
  restoreChunk(
    held: HeldSession,
    chunk: RestoredChunk,
    bytes: Uint8Array,
  ): Promise<void>;
  /** Removes what still waits. After a cut, the session ends there too. */
  discardHeld(sessionId: string, cutMs: number | null): void;
}

type FileState = 'staged' | 'available' | 'missing' | 'corrupt';
type AccountScope = Pick<RecordingIdentity, 'apiOrigin' | 'accountId'>;

interface ChunkRow {
  session_id: string;
  sequence: number;
  start_offset_ms: number;
  duration_ms: number;
  sample_count: number;
  captured_at: string;
  relative_path: string;
  byte_length: number;
  sha256: string;
  file_state: FileState;
}

interface StorageOptions {
  root: string;
  platform: NodeJS.Platform;
  fileSystem?: Parameters<typeof createChunkFiles>[1];
  /** Without it, audio waiting for the server is kept in memory only. */
  cipher?: HeldAudioCipher | undefined;
}

function sessionDirectory(
  scope: Pick<RecordingSessionInput, 'apiOrigin' | 'accountId' | 'id'>,
): string {
  return [sha256(scope.apiOrigin), scope.accountId, scope.id].join('/');
}

async function entry(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
    return null;
  }
}

/** Main owns these connections and files for the lifetime of the profile lock. */
export function createRecordingStore({
  root,
  platform,
  fileSystem,
  cipher,
}: StorageOptions) {
  const directory = join(root, 'v1');
  const audio = join(directory, 'audio');
  const files = createChunkFiles(platform, fileSystem);
  let database: DatabaseSync | null = null;
  let queue: UploadJournal | null = null;
  let initializing: Promise<void> | null = null;

  async function findChunk(row: ChunkRow): Promise<FileState> {
    let parent = audio;
    for (const part of row.relative_path.split('/').slice(0, -1)) {
      parent = join(parent, part);
      const info = await entry(parent);
      if (!info) return 'missing';
      if (!info.isDirectory()) return 'corrupt';
    }
    const target = join(audio, row.relative_path);
    const current = await checkChunkFile(target, row.byte_length, row.sha256);
    if (current !== 'missing') {
      if (current === 'available' && row.file_state !== 'available') {
        await files.syncDirectory(parent);
      }
      return current;
    }

    const partial = `${target}.partial`;
    const staged = await checkChunkFile(partial, row.byte_length, row.sha256);
    if (staged !== 'available') return staged;
    await files.recoverPartial(partial, target);
    return 'available';
  }

  function updateState(db: DatabaseSync, row: ChunkRow, state: FileState) {
    db.prepare(
      'UPDATE recording_chunks SET file_state = ? WHERE session_id = ? AND sequence = ?',
    ).run(state, row.session_id, row.sequence);
  }

  async function reconcile(db: DatabaseSync) {
    const rows = db
      .prepare(
        `SELECT c.*, s.api_origin, s.account_id FROM recording_chunks c
       JOIN recording_sessions s ON s.id = c.session_id`,
      )
      .all() as unknown as (ChunkRow & {
      api_origin: string;
      account_id: string;
    })[];

    for (const row of rows) {
      const accountId = row.account_id;
      const id = row.session_id;
      const folder = sessionDirectory({
        apiOrigin: row.api_origin,
        accountId,
        id,
      });
      if (
        !recordingFolderId.test(accountId) ||
        !recordingFolderId.test(id) ||
        row.relative_path !== `${folder}/${chunkFileName(row.sequence)}`
      )
        throw new Error('Invalid recording reference.');
      const state = await findChunk(row);
      if (state !== row.file_state) updateState(db, row, state);
    }

    const known = db.prepare(
      'SELECT file_state FROM recording_chunks WHERE relative_path = ?',
    );
    const recordOrphan = db.prepare(
      'INSERT OR IGNORE INTO recording_orphans VALUES (?, ?)',
    );
    const discoveredAt = new Date().toISOString();
    for await (const path of managedChunkPaths(audio)) {
      const partial = path.endsWith('.partial');
      const row = known.get(partial ? path.slice(0, -'.partial'.length) : path);
      if (!row || (partial && row.file_state === 'available')) {
        recordOrphan.run(path, discoveredAt);
      }
    }
  }

  async function initializeDatabase() {
    await files.privateDirectory(root);
    await files.privateDirectory(directory);
    await files.privateDirectory(audio);
    const journal = join(directory, 'journal.sqlite');
    const existing = await entry(journal);
    if (existing && !existing.isFile())
      throw new Error('Invalid recording database file.');
    if (!existing) {
      const handle = await open(journal, 'wx', 0o600);
      await handle.close();
    }
    const db = new DatabaseSync(journal, { timeout: 2_000 });
    try {
      db.exec('PRAGMA journal_mode = DELETE');
      migrateRecordingDatabase(db);
      await files.syncDirectory(directory);
      await reconcile(db);
      db.prepare(
        'UPDATE recording_sessions SET interrupted_at = ? WHERE status = ?',
      ).run(new Date().toISOString(), 'open');
      database = db;
      queue = createUploadJournal(db, audio);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  function initialize(): Promise<void> {
    if (database) return Promise.resolve();
    initializing ??= initializeDatabase().finally(() => {
      initializing = null;
    });
    return initializing;
  }

  return {
    initialize,
    async close(): Promise<void> {
      await initializing?.catch(() => undefined);
      database?.close();
      database = null;
      queue = null;
    },
    /** The upload queue's journal, once the recording journal is open. */
    async uploadJournal(): Promise<UploadJournal> {
      await initialize();
      if (!queue) throw new Error('Recording database is unavailable.');
      return queue;
    },
    firstSession(scope: RecordingIdentity) {
      if (!queue) throw new Error('Recording database is unavailable.');
      return queue.session(scope) ?? queue.anchor(scope);
    },
    async interrupted(
      scope: RecordingIdentity,
    ): Promise<InterruptedRecording[]> {
      await initialize();
      if (!database) throw new Error('Recording database is unavailable.');
      return database
        .prepare(
          `SELECT s.id AS sessionId, s.opened_at AS openedAt, s.interrupted_at AS interruptedAt,
          s.elapsed_ms AS lastKnownElapsedMs,
          COUNT(c.sequence) FILTER (WHERE c.file_state = 'available') AS chunksSaved,
          COALESCE(SUM(c.sample_count) FILTER (WHERE c.file_state = 'available'), 0) / 16 AS recordedMs,
          COUNT(c.sequence) FILTER (WHERE c.file_state != 'available') AS unavailableChunks
         FROM recording_sessions s LEFT JOIN recording_chunks c ON c.session_id = s.id
         WHERE s.status = 'interrupted' AND s.api_origin = ? AND s.account_id = ?
           AND s.meeting_id = ? AND s.participant_id = ?
         GROUP BY s.id ORDER BY s.opened_at DESC, s.id`,
        )
        .all(
          scope.apiOrigin,
          scope.accountId,
          scope.meetingId,
          scope.participantId,
        ) as unknown as InterruptedRecording[];
    },
    async folder(scope: AccountScope, id: string): Promise<string | null> {
      await initialize();
      if (!database) throw new Error('Recording database is unavailable.');
      if (
        !recordingFolderId.test(id) ||
        !recordingFolderId.test(scope.accountId)
      )
        return null;
      const found = database
        .prepare(
          `SELECT 1 FROM recording_sessions s JOIN recording_chunks c ON c.session_id = s.id
         WHERE s.api_origin = ? AND s.account_id = ? AND s.id = ? AND c.file_state = 'available'
         LIMIT 1`,
        )
        .get(scope.apiOrigin, scope.accountId, id);
      if (!found) return null;
      let folder = root;
      if (!(await entry(folder))?.isDirectory()) return null;
      for (const part of [
        'v1',
        'audio',
        ...sessionDirectory({ ...scope, id }).split('/'),
      ]) {
        folder = join(folder, part);
        if (!(await entry(folder))?.isDirectory()) return null;
      }
      return folder;
    },
    openSession(input: RecordingSessionInput): RecordingSessionWriter {
      const db = database;
      if (!db) throw new Error('Recording database is unavailable.');
      if (
        ![
          input.accountId,
          input.id,
          input.meetingId,
          input.participantId,
        ].every((id) => recordingFolderId.test(id)) ||
        input.apiOrigin !== resolveApiOrigin(input.apiOrigin)?.origin
      )
        throw new Error('Invalid recording identity.');

      const sessionId = input.id;
      const folder = sessionDirectory(input);
      const sealed = db
        .prepare(
          `SELECT 1 FROM upload_manifests
           WHERE api_origin = ? AND account_id = ? AND participant_id = ?`,
        )
        .get(input.apiOrigin, input.accountId, input.participantId);
      if (sealed) throw new SealedRecordingError();
      db.prepare(
        `INSERT INTO recording_sessions
           (id, api_origin, account_id, meeting_id, participant_id, opened_at, chunk_duration_ms, elapsed_ms, mute_mode, consent_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      ).run(
        sessionId,
        input.apiOrigin,
        input.accountId,
        input.meetingId,
        input.participantId,
        input.openedAt,
        input.chunkDurationMs,
        input.muteMode ?? null,
        input.consentId?.toLowerCase() ?? null,
      );

      let busy = false;
      let finished = false;
      let eventSequence = 0;
      return {
        async writeChunk(chunk, bytes) {
          if (busy || finished)
            throw new Error('Recording session is not writable.');
          busy = true;
          try {
            return await writeChunk(db, sessionId, folder, chunk, bytes);
          } finally {
            busy = false;
          }
        },
        recordBoundary(event) {
          if (finished) throw new Error('Recording session is closed.');
          recordingTransaction(db, () => {
            db.prepare(
              `INSERT INTO recording_events
                 (session_id, sequence, event, reason, elapsed_ms, captured_samples, occurred_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            ).run(
              sessionId,
              eventSequence,
              event.event,
              event.reason,
              event.elapsedMs,
              event.capturedSamples,
              event.occurredAt,
            );
            checkpointElapsed(db, sessionId, event.elapsedMs);
          });
          eventSequence += 1;
        },
        recordClockSamples(samples) {
          if (finished) throw new Error('Recording session is closed.');
          const insert = db.prepare(
            `INSERT OR IGNORE INTO recording_clock_samples
               (session_id, offset_ms, server_time, uncertainty_ms, rtt_ms)
             VALUES (?, ?, ?, ?, ?)`,
          );
          recordingTransaction(db, () => {
            for (const sample of samples) {
              if (
                !Number.isSafeInteger(sample.offsetMs) ||
                !Number.isSafeInteger(sample.uncertaintyMs) ||
                sample.uncertaintyMs < 0 ||
                !Number.isSafeInteger(sample.rttMs) ||
                sample.rttMs < 0 ||
                new Date(Date.parse(sample.serverTime)).toISOString() !==
                  sample.serverTime
              )
                throw new RangeError('Invalid clock sample.');
              insert.run(
                sessionId,
                sample.offsetMs,
                sample.serverTime,
                sample.uncertaintyMs,
                sample.rttMs,
              );
            }
          });
        },
        upgradeStart(start) {
          if (busy || finished) return false;
          if (
            !Number.isSafeInteger(start.clockUncertaintyMs) ||
            start.clockUncertaintyMs < 0 ||
            new Date(Date.parse(start.startedAt)).toISOString() !==
              start.startedAt
          )
            throw new RangeError('Invalid recording start time.');
          return recordingTransaction(db, () => {
            const row = db
              .prepare(
                'SELECT started_at, clock_source FROM recording_sessions WHERE id = ?',
              )
              .get(sessionId);
            if (!row) return false;
            // Copies of audio still waiting for the server carry the start too.
            const correctHeld = () =>
              db
                .prepare(
                  `UPDATE held_chunks
                   SET started_at = ?, clock_uncertainty_ms = ?, clock_source = 'measured'
                   WHERE session_id = ?`,
                )
                .run(start.startedAt, start.clockUncertaintyMs, sessionId);
            // Nothing written yet: the first chunk stores the new start.
            if (row.started_at === null) {
              correctHeld();
              return true;
            }
            if (row.clock_source !== 'assumed') return false;
            const used = db
              .prepare(
                `SELECT 1 FROM upload_sessions WHERE anchor_session_id = ?
                 UNION ALL
                 SELECT 1 FROM upload_chunks
                 WHERE session_id = ? AND (attempts > 0 OR state != 'queued')
                 LIMIT 1`,
              )
              .get(sessionId, sessionId);
            if (used) return false;
            db.prepare(
              `UPDATE recording_sessions
               SET started_at = ?, clock_uncertainty_ms = ?, clock_source = 'measured'
               WHERE id = ?`,
            ).run(start.startedAt, start.clockUncertaintyMs, sessionId);
            correctHeld();
            const base = Date.parse(start.startedAt);
            const chunks = db
              .prepare(
                'SELECT sequence, start_offset_ms FROM recording_chunks WHERE session_id = ?',
              )
              .all(sessionId);
            const update = db.prepare(
              'UPDATE recording_chunks SET captured_at = ? WHERE session_id = ? AND sequence = ?',
            );
            for (const chunk of chunks)
              update.run(
                new Date(base + Number(chunk.start_offset_ms)).toISOString(),
                sessionId,
                Number(chunk.sequence),
              );
            return true;
          });
        },
        holdChunk(chunk, samples) {
          if (finished) throw new Error('Recording session is closed.');
          if (!cipher?.available()) return false;
          const audio = cipher.seal(
            new Uint8Array(
              samples.buffer,
              samples.byteOffset,
              samples.byteLength,
            ),
          );
          db.prepare(
            `INSERT OR REPLACE INTO held_chunks
               (session_id, sequence, start_offset_ms, duration_ms, started_at,
                clock_uncertainty_ms, clock_source, elapsed_ms, window_started_at, audio)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            sessionId,
            chunk.sequence,
            chunk.startOffsetMs,
            chunk.durationMs,
            chunk.startedAt,
            chunk.clockUncertaintyMs,
            chunk.clockSource,
            chunk.elapsedMs,
            chunk.windowStartedAt,
            audio,
          );
          return true;
        },
        finish(endedAt, reason, elapsedMs, keepHeld = false) {
          if (busy || finished)
            throw new Error('Recording session cannot be closed.');
          recordingTransaction(db, () => {
            db.prepare(
              'UPDATE recording_sessions SET ended_at = ?, stop_reason = ?, elapsed_ms = ? WHERE id = ?',
            ).run(endedAt, reason, elapsedMs ?? null, sessionId);
            if (!keepHeld)
              db.prepare('DELETE FROM held_chunks WHERE session_id = ?').run(
                sessionId,
              );
          });
          finished = true;
        },
      };
    },
    async heldSessions(
      scope: AccountScope & { participantId?: string | undefined },
    ): Promise<HeldSession[]> {
      await initialize();
      if (!database) throw new Error('Recording database is unavailable.');
      if (!cipher?.available()) return [];
      return database
        .prepare(
          `SELECT s.id AS sessionId, s.api_origin AS apiOrigin, s.account_id AS accountId,
             s.meeting_id AS meetingId, s.participant_id AS participantId,
             h.window_started_at AS windowStartedAt,
             coalesce(s.started_at, h.started_at) AS startedAt,
             coalesce(s.clock_uncertainty_ms, h.clock_uncertainty_ms) AS clockUncertaintyMs,
             coalesce(s.clock_source, h.clock_source) AS clockSource
           FROM recording_sessions s JOIN held_chunks h ON h.session_id = s.id
           WHERE s.api_origin = ? AND s.account_id = ? AND s.status != 'open'
             AND (? IS NULL OR s.participant_id = ?)
             AND h.sequence = (SELECT MIN(sequence) FROM held_chunks WHERE session_id = s.id)
           ORDER BY s.opened_at, s.id`,
        )
        .all(
          scope.apiOrigin,
          scope.accountId,
          scope.participantId ?? null,
          scope.participantId ?? null,
        ) as unknown as HeldSession[];
    },
    heldChunks(sessionId: string): RestoredChunk[] {
      if (!database || !cipher)
        throw new Error('Recording database is unavailable.');
      return database
        .prepare(
          `SELECT * FROM held_chunks h WHERE session_id = ?
             AND NOT EXISTS (SELECT 1 FROM recording_chunks c
               WHERE c.session_id = h.session_id AND c.sequence = h.sequence
                 AND c.file_state = 'available')
           ORDER BY sequence`,
        )
        .all(sessionId)
        .flatMap((row) => {
          let pcm: Uint8Array;
          try {
            pcm = cipher.open(row.audio as Uint8Array);
          } catch {
            // The system key changed. This chunk is lost, the others are not.
            return [];
          }
          // A copy, because an Int16Array needs an aligned buffer.
          const samples = new Int16Array(
            new Uint8Array(pcm).buffer,
            0,
            Math.floor(pcm.byteLength / 2),
          );
          if (Math.ceil(samples.length / 16) !== Number(row.duration_ms))
            return [];
          return [
            {
              sequence: Number(row.sequence),
              startOffsetMs: Number(row.start_offset_ms),
              durationMs: Number(row.duration_ms),
              elapsedMs: Number(row.elapsed_ms),
              samples,
            },
          ];
        });
    },
    async restoreChunk(
      held: HeldSession,
      { samples, ...chunk }: RestoredChunk,
      bytes: Uint8Array,
    ): Promise<void> {
      if (!database) throw new Error('Recording database is unavailable.');
      await writeChunk(
        database,
        held.sessionId,
        sessionDirectory({ ...held, id: held.sessionId }),
        {
          ...chunk,
          sampleCount: samples.length,
          startedAt: held.startedAt,
          clockUncertaintyMs: held.clockUncertaintyMs,
          clockSource: held.clockSource,
        },
        bytes,
      );
    },
    discardHeld(sessionId: string, cutMs: number | null): void {
      const db = database;
      if (!db) throw new Error('Recording database is unavailable.');
      recordingTransaction(db, () => {
        db.prepare('DELETE FROM held_chunks WHERE session_id = ?').run(
          sessionId,
        );
        if (cutMs === null) return;
        const row = db
          .prepare(
            'SELECT started_at, ended_at FROM recording_sessions WHERE id = ?',
          )
          .get(sessionId);
        if (!row?.started_at || !row.ended_at) return;
        const end = new Date(
          Date.parse(String(row.started_at)) + cutMs,
        ).toISOString();
        if (Date.parse(end) < Date.parse(String(row.ended_at)))
          db.prepare(
            'UPDATE recording_sessions SET ended_at = ? WHERE id = ?',
          ).run(end, sessionId);
      });
    },
  };

  function checkpointElapsed(
    db: DatabaseSync,
    sessionId: string,
    elapsedMs: number,
  ) {
    db.prepare(
      'UPDATE recording_sessions SET elapsed_ms = max(coalesce(elapsed_ms, 0), ?) WHERE id = ?',
    ).run(elapsedMs, sessionId);
  }

  async function writeChunk(
    db: DatabaseSync,
    sessionId: string,
    folder: string,
    chunk: ChunkInput,
    bytes: Uint8Array,
  ): Promise<SavedChunkFile> {
    if (
      !Number.isSafeInteger(chunk.sequence) ||
      chunk.sequence < 0 ||
      !bytes.byteLength ||
      bytes.byteLength > maxChunkBytes
    ) {
      throw new RangeError('Invalid recording chunk.');
    }
    const relative = `${folder}/${chunkFileName(chunk.sequence)}`;
    const path = join(audio, relative);
    const partial = `${path}.partial`;
    const hash = sha256(bytes);
    const capturedAt = new Date(
      Date.parse(chunk.startedAt) + chunk.startOffsetMs,
    ).toISOString();
    const saved = { path, byteLength: bytes.byteLength, sha256: hash };
    const previous = db
      .prepare(
        `SELECT c.*, s.started_at, s.clock_uncertainty_ms FROM recording_chunks c
       JOIN recording_sessions s ON s.id = c.session_id
       WHERE c.session_id = ? AND c.sequence = ?`,
      )
      .get(sessionId, chunk.sequence) as unknown as
      | (ChunkRow & { started_at: string; clock_uncertainty_ms: number })
      | undefined;

    if (previous) {
      if (
        previous.start_offset_ms !== chunk.startOffsetMs ||
        previous.duration_ms !== chunk.durationMs ||
        previous.sample_count !== chunk.sampleCount ||
        previous.started_at !== chunk.startedAt ||
        previous.clock_uncertainty_ms !== chunk.clockUncertaintyMs ||
        previous.captured_at !== capturedAt ||
        previous.relative_path !== relative ||
        previous.byte_length !== bytes.byteLength ||
        previous.sha256 !== hash
      )
        throw new Error('Conflicting recording chunk.');

      const state = await findChunk(previous);
      if (state === 'available') {
        if (previous.file_state !== state) updateState(db, previous, state);
        return saved;
      }
      if (previous.file_state !== state) updateState(db, previous, state);
      if (state === 'corrupt')
        throw new Error('Recording chunk failed integrity verification.');
    }

    let dir = audio;
    for (const part of folder.split('/')) {
      dir = join(dir, part);
      await files.privateDirectory(dir);
    }
    if ((await entry(path)) || (await entry(partial))) {
      throw new Error('Recording chunk path already exists.');
    }

    recordingTransaction(db, () => {
      const started = db
        .prepare(
          `UPDATE recording_sessions SET started_at = ?, clock_uncertainty_ms = ?,
             clock_source = coalesce(clock_source, ?)
         WHERE id = ? AND (started_at IS NULL OR (started_at = ? AND clock_uncertainty_ms = ?))`,
        )
        .run(
          chunk.startedAt,
          chunk.clockUncertaintyMs,
          chunk.clockSource ?? 'assumed',
          sessionId,
          chunk.startedAt,
          chunk.clockUncertaintyMs,
        );
      if (!started.changes)
        throw new Error('Conflicting recording start time.');
      if (chunk.elapsedMs !== undefined)
        checkpointElapsed(db, sessionId, chunk.elapsedMs);
      if (previous) {
        updateState(db, previous, 'staged');
      } else {
        db.prepare(
          `INSERT INTO recording_chunks
             (session_id, sequence, start_offset_ms, duration_ms, sample_count,
              captured_at, staged_at, relative_path, byte_length, sha256, file_state)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'staged')`,
        ).run(
          sessionId,
          chunk.sequence,
          chunk.startOffsetMs,
          chunk.durationMs,
          chunk.sampleCount,
          capturedAt,
          new Date().toISOString(),
          relative,
          bytes.byteLength,
          hash,
        );
      }
    });

    // The committed intent lets the next launch verify either filename.
    await files.writePartial(partial, bytes);
    await files.publish(partial, path);
    recordingTransaction(db, () => {
      db.prepare(
        "UPDATE recording_chunks SET file_state = 'available' WHERE session_id = ? AND sequence = ?",
      ).run(sessionId, chunk.sequence);
      // The saved chunk replaces the copy that waited for confirmation.
      db.prepare(
        'DELETE FROM held_chunks WHERE session_id = ? AND sequence = ?',
      ).run(sessionId, chunk.sequence);
    });
    return saved;
  }
}
