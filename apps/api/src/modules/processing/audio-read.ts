import { and, eq, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  audioChunks,
  jobInputs,
  jobInputSessions,
  meetings,
  participants,
  processingJobs,
  recordingSessions,
} from '../../db/schema.js';
import type { Transaction } from '../idempotency.js';
import { lockAudioWrite, type AudioStorage } from '../recordings/storage.js';
import { isLeaseLive, isTerminal } from './state.js';
import type { Clock, Lease } from './worker-store.js';
import { recordJobWithdrawals } from './withdrawals.js';

/**
 * The checked audio read (ADR 030). A worker reads one frozen chunk of its own
 * job. The route never accepts a path. It authorizes against the database
 * twice, once before the file is read and once just before the first byte is
 * sent, and it never sends bytes that failed the stored length and SHA-256.
 */

/** What the log line says. It never names a participant, a path or a key. */
export type AudioReadOutcome =
  | 'served'
  | 'not_found'
  | 'lease_lost'
  | 'job_finished'
  | 'blocked'
  | 'unreadable'
  | 'unavailable'
  | 'busy';

export interface AudioReadRejection {
  kind: 'rejected';
  status: 404 | 409 | 503;
  code: string;
  message: string;
  outcome: AudioReadOutcome;
}

export interface AudioReadChunk {
  kind: 'served';
  bytes: Buffer;
  sha256: string;
  durationMs: number;
  startOffsetMs: number;
}

/** Test seams. They are never set in production. */
export interface AudioReadHooks {
  /** After the bytes are read and verified, before the second check. */
  afterVerify?(): Promise<void>;
  /** After the second check, before the first byte is sent. */
  afterRecheck?(): Promise<void>;
}

export interface AudioReadRequest {
  jobId: string;
  lease: Lease;
  sessionId: string;
  sequence: number;
}

type Authorized =
  | {
      kind: 'authorized';
      chunk: Omit<AudioReadChunk, 'kind' | 'bytes'> & {
        storageKey: string;
        byteLength: number;
      };
    }
  | AudioReadRejection
  | { kind: 'blocked' };

const reject = (
  status: AudioReadRejection['status'],
  code: string,
  message: string,
  outcome: AudioReadOutcome,
): AudioReadRejection => ({ kind: 'rejected', status, code, message, outcome });

const chunkMissing = () =>
  reject(404, 'audio_chunk_not_found', 'Audio chunk not found.', 'not_found');

/** Every refusal that ends the read because consent changed, with one answer. */
export const withdrawnRejection = (): AudioReadRejection =>
  reject(
    409,
    'consent_withdrawn',
    'This audio can no longer be read. Skip it and carry on with the job.',
    'blocked',
  );

/**
 * A counter for audio reads in flight. It is separate from the upload slots, so
 * a busy reader never takes an upload's capacity and the other way round.
 */
export function createReadAdmission(limit: number) {
  let active = 0;
  return {
    /** Returns the release function, or undefined when every slot is taken. */
    tryAcquire(): (() => void) | undefined {
      if (active >= limit) return undefined;
      active += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        active -= 1;
      };
    },
    get active() {
      return active;
    },
  };
}

/**
 * One authorization pass. It takes no lock on the job row, so it cannot invert
 * the lock order of Finalize and reruns (meeting, then job). It reads the lease
 * and the frozen input as plain snapshots, then takes the shared audio lock,
 * checks volume ownership, and locks the meeting and the participant `FOR
 * SHARE`, the same order as uploads and withdrawals (ADR 018, ADR 015). A
 * withdrawal holds the participant `FOR UPDATE`, so it waits for this short
 * pass and a pass waits for it.
 */
async function authorize(
  database: ApiDatabase,
  storage: AudioStorage | undefined,
  read: AudioReadRequest,
  now: Date,
): Promise<Authorized> {
  return database.transaction(async (tx): Promise<Authorized> => {
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);

    // 1. The caller holds this job's current lease.
    const [job] = await tx
      .select()
      .from(processingJobs)
      .where(eq(processingJobs.id, read.jobId));
    if (!job)
      return reject(
        404,
        'processing_job_not_found',
        'Processing job not found.',
        'not_found',
      );
    // 2. The job is still running and the chunk is one of its frozen inputs.
    if (isTerminal(job.status))
      return reject(
        409,
        'job_finished',
        'The processing job has already finished.',
        'job_finished',
      );
    if (
      job.leaseOwner !== read.lease.workerId ||
      job.leaseEpoch !== read.lease.fencingToken ||
      !isLeaseLive(job.leaseUntil, now)
    )
      return reject(
        409,
        'lease_lost',
        'This worker no longer holds the job. Stop work on it and claim again.',
        'lease_lost',
      );
    const [input] = await tx
      .select({
        participantId: jobInputSessions.participantId,
        startOffsetMs: jobInputs.startOffsetMs,
        durationMs: jobInputs.durationMs,
        byteLength: jobInputs.byteLength,
        sha256: jobInputs.sha256,
      })
      .from(jobInputs)
      .innerJoin(
        jobInputSessions,
        and(
          eq(jobInputSessions.jobId, jobInputs.jobId),
          eq(jobInputSessions.sessionId, jobInputs.sessionId),
        ),
      )
      .where(
        and(
          eq(jobInputs.jobId, read.jobId),
          eq(jobInputs.sessionId, read.sessionId),
          eq(jobInputs.sequence, read.sequence),
        ),
      );
    if (!input) return chunkMissing();

    if (!storage)
      return reject(
        503,
        'audio_storage_unavailable',
        'Audio storage is unavailable.',
        'unavailable',
      );
    // Same order as an upload: the shared audio lock, then volume ownership.
    await tx.execute(lockAudioWrite);
    try {
      await storage.assertOwned(tx);
    } catch {
      return reject(
        503,
        'audio_storage_unavailable',
        'Audio storage is unavailable.',
        'unavailable',
      );
    }
    const [receipt] = await tx
      .select({
        storageKey: audioChunks.storageKey,
        byteLength: audioChunks.byteLength,
        sha256: audioChunks.sha256,
      })
      .from(audioChunks)
      .where(
        and(
          eq(audioChunks.sessionId, read.sessionId),
          eq(audioChunks.sequence, read.sequence),
        ),
      );
    // The receipt is immutable and was copied at the freeze. A difference means
    // the store is not what the job froze, so nothing is served.
    if (
      !receipt ||
      receipt.byteLength !== input.byteLength ||
      receipt.sha256 !== input.sha256
    )
      return reject(
        503,
        'audio_chunk_unavailable',
        'The stored audio could not be verified. The recording is kept.',
        'unreadable',
      );

    // 3. The session's quarantine state, under the shared meeting and
    // participant locks. Consent that stands now is no longer asked: every
    // stored chunk lies inside a consent window, which the upload checked, so
    // a job that began before a withdrawal finishes with the audio it froze
    // (ADR 037, C4).
    const [meeting] = await tx
      .select({ id: meetings.id })
      .from(meetings)
      .where(eq(meetings.id, job.meetingId))
      .for('share');
    const [participant] = await tx
      .select({ id: participants.id })
      .from(participants)
      .where(eq(participants.id, input.participantId))
      .for('share');
    const [session] = await tx
      .select({ status: recordingSessions.status })
      .from(recordingSessions)
      .where(eq(recordingSessions.id, read.sessionId));
    if (!meeting || !participant || !session) return chunkMissing();
    // A quarantine ends the read.
    if (session.status === 'quarantined') return { kind: 'blocked' };
    return {
      kind: 'authorized',
      chunk: {
        storageKey: receipt.storageKey,
        byteLength: receipt.byteLength,
        sha256: receipt.sha256,
        durationMs: input.durationMs,
        startOffsetMs: input.startOffsetMs,
      },
    };
  });
}

/**
 * Notes who withdrew in the job's internal column (D5). It runs after the
 * consent locks are released and locks only the job row, like every worker
 * call. A job that already ended has recorded its own list.
 */
async function noteWithdrawals(database: ApiDatabase, jobId: string) {
  await database.transaction(async (tx: Transaction) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`);
    const [job] = await tx
      .select({ status: processingJobs.status })
      .from(processingJobs)
      .where(eq(processingJobs.id, jobId))
      .for('update');
    if (job && !isTerminal(job.status)) await recordJobWithdrawals(tx, jobId);
  });
}

async function refuse(
  database: ApiDatabase,
  jobId: string,
): Promise<AudioReadRejection> {
  // The job is not failed. A failed note must not turn into a failed read.
  await noteWithdrawals(database, jobId).catch(() => undefined);
  return withdrawnRejection();
}

/**
 * Reads one frozen chunk for the leased job: authorize, read and verify in
 * memory, authorize again, then hand the bytes back to be sent.
 *
 * The second check narrows the window between consent and the first byte, and
 * it does not close it. A withdrawal that commits after the second check can
 * still be followed by these bytes (ADR 030, "The residual window").
 */
export async function readChunkForJob(
  database: ApiDatabase,
  storage: AudioStorage | undefined,
  read: AudioReadRequest,
  clock: Clock,
  hooks: AudioReadHooks = {},
): Promise<AudioReadChunk | AudioReadRejection> {
  const first = await authorize(database, storage, read, clock());
  if (first.kind === 'rejected') return first;
  if (first.kind === 'blocked') return refuse(database, read.jobId);
  const { storageKey, byteLength, sha256, durationMs, startOffsetMs } =
    first.chunk;

  let bytes: Buffer;
  try {
    bytes = await storage!.readVerified(storageKey, byteLength, sha256);
  } catch {
    // A missing or damaged file is never served and never deleted here.
    return reject(
      503,
      'audio_chunk_unavailable',
      'The stored audio could not be verified. The recording is kept.',
      'unreadable',
    );
  }
  await hooks.afterVerify?.();

  const second = await authorize(database, storage, read, clock());
  if (second.kind === 'rejected') return second;
  if (second.kind === 'blocked') return refuse(database, read.jobId);
  await hooks.afterRecheck?.();
  return { kind: 'served', bytes, sha256, durationMs, startOffsetMs };
}
