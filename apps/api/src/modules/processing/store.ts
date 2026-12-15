import type {
  MeetingRecordingCoverage,
  MissingAudioInterval,
  ProcessingJob,
  ProcessingPartialInput,
  SequenceRange,
} from '@tracemate/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  audioChunks,
  jobInputs,
  jobInputSessions,
  meetings,
  processingJobs,
  projectMembers,
  recordingSessions,
} from '../../db/schema.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Failure,
  type Transaction,
} from '../idempotency.js';
import type { ProjectAccess } from '../projects/authorization.js';
import { hasCapability, isProjectRole } from '../projects/capabilities.js';
import { readMeetingCoverage } from '../recordings/coverage.js';
import {
  planFinalize,
  readUsableSessions,
  type FinalizeChoice,
  type UsableSession,
} from './partial-inputs.js';

type JobRow = typeof processingJobs.$inferSelect;

export const jobMissing = {
  code: 'processing_job_not_found',
  message: 'Processing job not found.',
};

/**
 * The public job. It never carries the internal withdrawal record, a lease,
 * a checkpoint, a fencing token or an attempt count. A partial job names the
 * participants the leader left out (Task 3.4).
 */
export function toJob(row: JobRow): ProcessingJob {
  return {
    id: row.id,
    meetingId: row.meetingId,
    status: row.status,
    inputCoverage: row.inputCoverage,
    omissions: row.omissions as ProcessingJob['omissions'],
    partialInputs: row.partialInputs,
    createdAt: row.createdAt.toISOString(),
    progressPercent: row.progressPercent,
    failure:
      row.errorCode && row.errorStage && row.errorMessage
        ? {
            stage: row.errorStage,
            code: row.errorCode,
            message: row.errorMessage,
          }
        : null,
    previousJobId: row.previousJobId,
    rerunMode: row.rerunMode,
    supersededAt: row.supersededAt?.toISOString() ?? null,
  };
}

export async function getJob(database: ApiDatabase, id: string) {
  const [row] = await database
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.id, id));
  return row ? toJob(row) : undefined;
}

/** The newest job of a meeting. A rerun is a newer row, so this follows it. */
export async function getLatestJob(database: ApiDatabase, meetingId: string) {
  const [row] = await database
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.meetingId, meetingId))
    .orderBy(desc(processingJobs.createdAt), desc(processingJobs.id))
    .limit(1);
  return row ? toJob(row) : undefined;
}

export function getCoverage(
  database: ApiDatabase,
  meetingId: string,
  projectId: string,
): Promise<MeetingRecordingCoverage | undefined> {
  // One snapshot, so the meeting, the receipts and the job lookup agree.
  return database.transaction(
    async (tx) => {
      const [meeting] = await tx
        .select()
        .from(meetings)
        .where(
          and(eq(meetings.id, meetingId), eq(meetings.projectId, projectId)),
        );
      if (!meeting) return undefined;
      const [existing] = await tx
        .select({ id: processingJobs.id })
        .from(processingJobs)
        .where(eq(processingJobs.meetingId, meetingId))
        .limit(1);
      return readMeetingCoverage(tx, meeting, Boolean(existing));
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

/**
 * Freezes sessions taken with the chunks they have (FIX-04): their timing as
 * read under the meeting lock, with the missing sequence ranges and the
 * stretches of their timeline that have no audio. Every chunk the session has
 * is copied with the others, so sequence numbers and offsets stay their own.
 */
export async function freezePartialSessions(
  tx: Transaction,
  jobId: string,
  partial: readonly { session: UsableSession; input: ProcessingPartialInput }[],
) {
  if (partial.length === 0) return;
  await tx.insert(jobInputSessions).values(
    partial.map(({ session, input }) => ({
      jobId,
      sessionId: session.sessionId,
      participantId: session.participantId,
      startedAt: session.startedAt,
      clockUncertaintyMs: session.clockUncertaintyMs,
      expectedChunkCount: session.expectedChunkCount,
      captureGaps: session.captureGaps,
      clockSamples: session.clockSamples,
      missingSequenceRanges: input.missingSequenceRanges,
      missingIntervals: input.missingIntervals,
    })),
  );
}

/** True when the error, or one of its causes, carries one of these PostgreSQL codes. */
function hasDatabaseCode(error: unknown, codes: readonly string[]): boolean {
  for (let cause = error, depth = 0; cause && depth < 5; depth++) {
    const code = (cause as { code?: unknown }).code;
    if (typeof code === 'string' && codes.includes(code)) return true;
    cause = (cause as { cause?: unknown }).cause;
  }
  return false;
}

/** A lock wait, a deadlock or a serialization failure that a retry can pass. */
export function isRetryableLockError(error: unknown): boolean {
  return hasDatabaseCode(error, ['55P03', '40P01', '40001']);
}

/** A statement that ran past its `statement_timeout` (query_canceled). */
export function isStatementTimeout(error: unknown): boolean {
  return hasDatabaseCode(error, ['57014']);
}

/**
 * Finalize & process. Locks the meeting row first, as uploads and consent writes
 * do, which excludes uploads, sealing, joins and consent writes. It then locks
 * the caller's membership row and no participant row. Under those locks it
 * rechecks the caller's role and coverage, then freezes the chunks and creates
 * the queued job in one transaction.
 *
 * The meeting lock is enough for the coverage: uploads, sealing, joins, consent
 * changes and withdrawals all take that row first and wait on it. The named
 * participants are therefore judged against the coverage that is frozen
 * (Task 3.4). The sessions of a left-out participant never enter the job
 * inputs. A participant processed with the audio they have (FIX-04) enters
 * with the verified chunks of their usable sessions and the ranges they lack.
 */
export function requestProcessing(
  database: ApiDatabase,
  meetingId: string,
  access: ProjectAccess,
  key: string,
  choice: FinalizeChoice = { omit: [], available: [] },
) {
  let meeting: typeof meetings.$inferSelect | undefined;
  return runIdempotent<ProcessingJob>(
    database,
    {
      actorId: access.userId,
      operation: 'requestProcessing',
      resource: meetingId,
      key,
      // Without a choice the digest is the one a request with no body has
      // always had, and a choice to leave out only keeps its Task 3.4 digest,
      // so keys stored earlier still replay.
      digest: digestRequest(
        choice.available.length
          ? {
              omitParticipantIds: choice.omit,
              processAvailableParticipantIds: choice.available,
            }
          : choice.omit.length
            ? { omitParticipantIds: choice.omit }
            : null,
      ),
    },
    async (tx) => {
      if (!meeting) throw new Error('Meeting was not locked.');
      const [existing] = await tx
        .select({ id: processingJobs.id })
        .from(processingJobs)
        .where(eq(processingJobs.meetingId, meetingId))
        .limit(1);
      if (existing)
        return failure(
          409,
          'processing_already_requested',
          'Processing was already requested for this meeting.',
        );
      if (meeting.status !== 'ended')
        return failure(
          409,
          'meeting_not_ended',
          'End the meeting before finalizing.',
        );
      const coverage = await readMeetingCoverage(tx, meeting, false);
      const incomplete = () =>
        failure(
          409,
          'recordings_incomplete',
          'Every expected recording must be complete before processing.',
          { coverage },
        );
      // With nobody named, the gate is the one from before Task 3.4.
      const named = choice.omit.length + choice.available.length;
      if (!named && !coverage.eligibleForFinalization) return incomplete();
      const plan = planFinalize(
        coverage.expectedParticipants,
        choice,
        await readUsableSessions(tx, meetingId, choice.available),
      );
      if (plan.kind === 'invalid_omission')
        return failure(
          409,
          'invalid_omission',
          'A named participant cannot be left out or processed with the audio they have. Read the recording coverage again.',
        );
      if (plan.kind === 'recordings_incomplete') return incomplete();
      if (plan.kind === 'no_recordings_to_process')
        return failure(
          409,
          'no_recordings_to_process',
          'At least one complete recording is needed for processing.',
        );

      const { sessionIds, partial, omissions } = plan;
      const partialInputs = partial.map(({ input }) => input);
      const [job] = await tx
        .insert(processingJobs)
        .values({
          meetingId,
          requestedBy: access.userId,
          inputCoverage:
            omissions.length || partialInputs.length ? 'partial' : 'complete',
          omissions,
          partialInputs,
        })
        .returning();
      if (!job) throw new Error('Job insert returned no row.');
      // The snapshot copies what alignment needs, so later edits to a session
      // cannot change what a job sees.
      await tx.insert(jobInputSessions).select(
        tx
          .select({
            jobId: sql<string>`${job.id}::uuid`.as('job_id'),
            sessionId: recordingSessions.id,
            participantId: recordingSessions.participantId,
            startedAt: recordingSessions.startedAt,
            clockUncertaintyMs: recordingSessions.clockUncertaintyMs,
            expectedChunkCount:
              sql<number>`${recordingSessions.expectedChunkCount}`.as(
                'expected_chunk_count',
              ),
            captureGaps: recordingSessions.captureGaps,
            clockSamples: recordingSessions.clockSamples,
            // A complete session misses nothing.
            missingSequenceRanges: sql<SequenceRange[]>`'[]'::jsonb`.as(
              'missing_sequence_ranges',
            ),
            missingIntervals: sql<MissingAudioInterval[]>`'[]'::jsonb`.as(
              'missing_intervals',
            ),
          })
          .from(recordingSessions)
          .where(inArray(recordingSessions.id, sessionIds)),
      );
      await freezePartialSessions(tx, job.id, partial);
      await tx.insert(jobInputs).select(
        tx
          .select({
            jobId: sql<string>`${job.id}::uuid`.as('job_id'),
            sessionId: audioChunks.sessionId,
            sequence: audioChunks.sequence,
            startOffsetMs: audioChunks.startOffsetMs,
            durationMs: audioChunks.durationMs,
            byteLength: audioChunks.byteLength,
            sha256: audioChunks.sha256,
          })
          .from(audioChunks)
          .where(
            inArray(audioChunks.sessionId, [
              ...sessionIds,
              ...partial.map(({ session }) => session.sessionId),
            ]),
          ),
      );
      return { kind: 'success', status: 202, body: toJob(job) };
    },
    async (tx): Promise<Failure | undefined> => {
      // A slow upload must not hold this request. The caller sees a retryable
      // 503 when a lock cannot be taken in time.
      await tx.execute(sql`SET LOCAL lock_timeout = '3s'`);
      await tx.execute(sql`SET LOCAL synchronous_commit = on`);
      const [row] = await tx
        .select()
        .from(meetings)
        .where(
          and(
            eq(meetings.id, meetingId),
            eq(meetings.projectId, access.projectId),
          ),
        )
        .for('update');
      const [member] = await tx
        .select({ role: projectMembers.roleKey })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, access.projectId),
            eq(projectMembers.userId, access.userId),
          ),
        )
        .for('share');
      if (!row || !member)
        return failure(404, 'meeting_not_found', 'Meeting not found.');
      if (
        !isProjectRole(member.role) ||
        !hasCapability(member.role, 'processing.request')
      )
        return failure(
          403,
          'forbidden',
          'Your project role does not allow this action.',
        );
      meeting = row;
    },
  );
}
