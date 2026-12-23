import type {
  MeetingSummary,
  SummaryLanguageTag,
  TranscriptSegment,
} from '@tracemate/contracts';
import { and, asc, count, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  extractedItems,
  jobInputSessions,
  meetings,
  meetingSummaries,
  processingJobs,
  projects,
  summaryEntries,
  summaryEvidence,
  transcriptSegments,
  userPreferences,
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
/** The project's fixed summary language, or none for the meeting's own. */
function projectLanguage(
  setting: string | undefined,
): SummaryLanguageTag | undefined {
  if (setting === 'arabic') return 'ar';
  if (setting === 'english') return 'en';
  return undefined;
}

export type SummaryRead =
  { kind: 'ok'; summary: MeetingSummary } | { kind: 'not_ready' };

/**
 * A job's sealed summary in one language (ADR 033 "Summaries", ADR 041): the
 * requested one, else the one the reader chose, else the project's fixed
 * summary language (FR-018), else the meeting's main one. A language this job has no summary in falls back to the
 * main one, so an older meeting still shows its only summary. A summary that is
 * missing or still being written is not ready. Every entry cites at least one
 * line once sealed, which the database checks at the seal.
 */
export async function readSummary(
  database: ApiDatabase,
  jobId: string,
  readerId: string,
  requested?: SummaryLanguageTag,
): Promise<SummaryRead> {
  const [found] = await database
    .select({
      job: processingJobs,
      setting: projects.summaryLanguage,
      chosen: userPreferences.summaryLanguage,
    })
    .from(processingJobs)
    .innerJoin(meetings, eq(meetings.id, processingJobs.meetingId))
    .innerJoin(projects, eq(projects.id, meetings.projectId))
    .leftJoin(userPreferences, eq(userPreferences.userId, readerId))
    .where(eq(processingJobs.id, jobId));
  const sealed = await database
    .select()
    .from(meetingSummaries)
    .where(
      and(
        eq(meetingSummaries.jobId, jobId),
        isNotNull(meetingSummaries.sealedAt),
      ),
    )
    .orderBy(asc(meetingSummaries.languageTag));
  const wanted = requested ?? found?.chosen ?? projectLanguage(found?.setting);
  const stored =
    sealed.find((summary) => summary.languageTag === wanted) ??
    sealed.find((summary) => summary.isMain);
  if (!found || !stored) return { kind: 'not_ready' };
  const { job } = found;

  const entries = await database
    .select()
    .from(summaryEntries)
    .where(
      and(
        eq(summaryEntries.jobId, jobId),
        eq(summaryEntries.languageTag, stored.languageTag),
      ),
    )
    .orderBy(asc(summaryEntries.kind), asc(summaryEntries.position));
  const evidence = await database
    .select()
    .from(summaryEvidence)
    .where(
      and(
        eq(summaryEvidence.jobId, jobId),
        eq(summaryEvidence.languageTag, stored.languageTag),
      ),
    );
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
      availableLanguages: sealed.map((summary) => summary.languageTag),
    },
  };
}
