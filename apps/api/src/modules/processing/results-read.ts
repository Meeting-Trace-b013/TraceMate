import type { MeetingSummary, TranscriptSegment } from '@tracemate/contracts';
import { and, asc, count, eq, gt, isNull } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  extractedItems,
  jobInputSessions,
  meetingSummaries,
  processingJobs,
  summaryEntries,
  summaryEvidence,
  transcriptSegments,
} from '../../db/schema.js';
import { encodeCursor, pageSize } from '../projects/inputs.js';
import { toJob } from './store.js';
export type TranscriptRead =
  | { kind: 'ok'; items: TranscriptSegment[]; nextCursor: string | null }
  | { kind: 'not_ready' }
  | { kind: 'invalid_cursor' };

/**
 * One page of a job's sealed transcript (ADR 033). Draft lines are never
 * shown, and a suppressed duplicate is never a normal line (R4).
 */
export async function readTranscriptPage(
  database: ApiDatabase,
  jobId: string,
  afterSegmentId: string | null,
): Promise<TranscriptRead> {
  const [job] = await database
    .select({
      meetingId: processingJobs.meetingId,
      sealedAt: processingJobs.transcriptSealedAt,
    })
    .from(processingJobs)
    .where(eq(processingJobs.id, jobId));
  if (!job || !job.sealedAt) return { kind: 'not_ready' };

  let afterLine = 0;
  if (afterSegmentId) {
    const [cursorRow] = await database
      .select({ line: transcriptSegments.lineNumber })
      .from(transcriptSegments)
      .where(
        and(
          eq(transcriptSegments.jobId, jobId),
          eq(transcriptSegments.id, afterSegmentId),
        ),
      );
    if (!cursorRow) return { kind: 'invalid_cursor' };
    afterLine = cursorRow.line;
  }

  const rows = await database
    .select({
      id: transcriptSegments.id,
      participantId: jobInputSessions.participantId,
      startMs: transcriptSegments.startMs,
      endMs: transcriptSegments.endMs,
      clockUncertaintyMs: transcriptSegments.clockUncertaintyMs,
      speakerName: transcriptSegments.speakerName,
      originalText: transcriptSegments.originalText,
      text: transcriptSegments.text,
      languageTag: transcriptSegments.languageTag,
      revision: transcriptSegments.revision,
    })
    .from(transcriptSegments)
    .innerJoin(
      jobInputSessions,
      and(
        eq(jobInputSessions.jobId, transcriptSegments.jobId),
        eq(jobInputSessions.sessionId, transcriptSegments.sessionId),
      ),
    )
    .where(
      and(
        eq(transcriptSegments.jobId, jobId),
        isNull(transcriptSegments.duplicateOfLine),
        gt(transcriptSegments.lineNumber, afterLine),
      ),
    )
    .orderBy(asc(transcriptSegments.lineNumber))
    .limit(pageSize + 1);

  const page = rows.slice(0, pageSize);
  const items = page.map((row) => ({
    ...row,
    meetingId: job.meetingId,
    processingJobId: jobId,
  }));
  const last = page.at(-1);
  return {
    kind: 'ok',
    items,
    nextCursor: rows.length > pageSize && last ? encodeCursor(last.id) : null,
  };
}
export type SummaryRead =
  { kind: 'ok'; summary: MeetingSummary } | { kind: 'not_ready' };

/**
 * A job's sealed summary (ADR 033 "Summaries"). A summary that is missing or
 * still being written is not ready. Every entry cites at least one line once
 * sealed, which the database checks at the seal.
 */
export async function readSummary(
  database: ApiDatabase,
  jobId: string,
): Promise<SummaryRead> {
  const [job] = await database
    .select()
    .from(processingJobs)
    .where(eq(processingJobs.id, jobId));
  const [stored] = await database
    .select()
    .from(meetingSummaries)
    .where(eq(meetingSummaries.jobId, jobId));
  if (!job || !stored || !stored.sealedAt) return { kind: 'not_ready' };

  const entries = await database
    .select()
    .from(summaryEntries)
    .where(eq(summaryEntries.jobId, jobId))
    .orderBy(asc(summaryEntries.kind), asc(summaryEntries.position));
  const evidence = await database
    .select()
    .from(summaryEvidence)
    .where(eq(summaryEvidence.jobId, jobId));
  const [approved] = await database
    .select({ count: count() })
    .from(extractedItems)
    .where(
      and(
        eq(extractedItems.jobId, jobId),
        eq(extractedItems.reviewStatus, 'approved'),
      ),
    );

  const citedBy = (kind: string, position: number) =>
    evidence
      .filter((row) => row.kind === kind && row.position === position)
      .map((row) => row.segmentId) as [string, ...string[]];

  const { inputCoverage, omissions } = toJob(job);
  return {
    kind: 'ok',
    summary: {
      meetingId: job.meetingId,
      processingJobId: jobId,
      inputCoverage,
      omissions,
      approvedItemCount: approved?.count ?? 0,
      summary: stored.overview,
      topics: entries
        .filter((entry) => entry.kind === 'topic')
        .map((entry) => ({
          title: entry.title ?? '',
          summary: entry.body,
          evidenceSegmentIds: citedBy('topic', entry.position),
        })),
      nextSteps: entries
        .filter((entry) => entry.kind === 'next_step')
        .map((entry) => ({
          text: entry.body,
          evidenceSegmentIds: citedBy('next_step', entry.position),
        })),
      languageTag: stored.languageTag,
    },
  };
}
