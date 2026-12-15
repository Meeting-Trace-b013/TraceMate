import type { TranscriptSegment } from '@tracemate/contracts';
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  jobInputSessions,
  processingJobs,
  transcriptSegments,
} from '../../db/schema.js';
import { encodeCursor, pageSize } from '../projects/inputs.js';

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
