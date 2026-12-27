import { and, eq, isNotNull, sql } from 'drizzle-orm';
import {
  extractedItems,
  itemEvidence,
  meetingSummaries,
  processingJobs,
  summaryEntries,
  summaryEvidence,
  transcriptSegments,
} from '../../db/schema.js';
import type { Transaction } from '../idempotency.js';
import type { ProcessingStage } from '@tracemate/contracts';

/**
 * Copies the stored results of the carried stages into a rerun (ADR 033), so
 * its worker continues from them. The new job must have its frozen sessions
 * and no results yet. The replaced job's rows stay as they are.
 */
export async function carryResults(
  tx: Transaction,
  previous: typeof processingJobs.$inferSelect,
  jobId: string,
  carried: readonly ProcessingStage[],
  now: Date,
): Promise<void> {
  if (!carried.includes('synchronizing')) return;
  await copyTranscript(tx, previous, jobId, now);
  if (!carried.includes('extracting')) return;
  await copyPendingItems(tx, previous.id, jobId, now);
  if (!carried.includes('summarizing')) return;
  await copySummaries(tx, previous.id, jobId, now);
}

/**
 * Every line is copied, also one that a later withdrawal hides: the count and
 * the duplicate links stay whole, and each read applies the withdrawal rules.
 */
async function copyTranscript(
  tx: Transaction,
  previous: typeof processingJobs.$inferSelect,
  jobId: string,
  now: Date,
) {
  await tx.execute(sql`
    INSERT INTO transcript_segments (job_id, session_id, line_number, start_ms,
      end_ms, clock_uncertainty_ms, media_start_ms, media_end_ms, speaker_name,
      language_tag, original_text, text, revision, quality_flags,
      duplicate_of_line, source_segment_id)
    SELECT ${jobId}::uuid, session_id, line_number, start_ms, end_ms,
      clock_uncertainty_ms, media_start_ms, media_end_ms, speaker_name,
      language_tag, original_text, text, revision, quality_flags,
      duplicate_of_line, id
    FROM transcript_segments WHERE job_id = ${previous.id}
    ORDER BY line_number
  `);
  await tx
    .update(processingJobs)
    .set({
      transcriptSealedAt: now,
      transcriptLineCount: previous.transcriptLineCount,
    })
    .where(eq(processingJobs.id, jobId));
}

/**
 * Only undecided suggestions move on, with the reviewer's edits so far. An
 * approved or rejected one stays decided in the replaced job, with its task.
 */
async function copyPendingItems(
  tx: Transaction,
  previousId: string,
  jobId: string,
  now: Date,
) {
  const pending = await tx
    .select()
    .from(extractedItems)
    .where(
      and(
        eq(extractedItems.jobId, previousId),
        eq(extractedItems.reviewStatus, 'pending'),
      ),
    )
    .orderBy(extractedItems.position, extractedItems.id);
  if (pending.length) {
    const lines = await tx
      .select({
        id: transcriptSegments.id,
        source: transcriptSegments.sourceSegmentId,
      })
      .from(transcriptSegments)
      .where(eq(transcriptSegments.jobId, jobId));
    const copyOf = new Map(lines.map((line) => [line.source, line.id]));
    await tx.insert(extractedItems).values(
      pending.map((item) => ({
        jobId,
        typeKey: item.typeKey,
        title: item.title,
        titles: item.titles,
        details: item.details,
        original: {
          ...item.original,
          evidenceSegmentIds: item.original.evidenceSegmentIds.flatMap(
            (id) => copyOf.get(id) ?? [],
          ),
        },
        warnings: item.warnings,
        position: item.position,
        duplicateOfTaskId: item.duplicateOfTaskId,
        progressOfTaskId: item.progressOfTaskId,
        suggestedTaskStatus: item.suggestedTaskStatus,
        sourceItemId: item.id,
      })),
    );
    await tx.insert(itemEvidence).select(
      tx
        .select({
          itemId: extractedItems.id,
          segmentId: transcriptSegments.id,
          jobId: extractedItems.jobId,
        })
        .from(extractedItems)
        .innerJoin(
          itemEvidence,
          eq(itemEvidence.itemId, extractedItems.sourceItemId),
        )
        .innerJoin(
          transcriptSegments,
          and(
            eq(transcriptSegments.jobId, extractedItems.jobId),
            eq(transcriptSegments.sourceSegmentId, itemEvidence.segmentId),
          ),
        )
        .where(eq(extractedItems.jobId, jobId)),
    );
  }
  await tx
    .update(processingJobs)
    .set({ itemsSealedAt: now })
    .where(eq(processingJobs.id, jobId));
}

/** None is stored when the summary was withheld after a withdrawal (R13). */
async function copySummaries(
  tx: Transaction,
  previousId: string,
  jobId: string,
  now: Date,
) {
  await tx.insert(meetingSummaries).select(
    tx
      .select({
        jobId: sql<string>`${jobId}::uuid`.as('job_id'),
        overview: meetingSummaries.overview,
        languageTag: meetingSummaries.languageTag,
        isMain: meetingSummaries.isMain,
        publishedEpoch: sql<null>`NULL::bigint`.as('published_epoch'),
        sourceJobId: sql<string>`${previousId}::uuid`.as('source_job_id'),
        createdAt: sql<Date>`clock_timestamp()`.as('created_at'),
        sealedAt: sql<null>`NULL::timestamptz`.as('sealed_at'),
      })
      .from(meetingSummaries)
      .where(
        and(
          eq(meetingSummaries.jobId, previousId),
          isNotNull(meetingSummaries.sealedAt),
        ),
      ),
  );
  await tx.execute(sql`
    INSERT INTO ${summaryEntries} (job_id, language_tag, kind, position, title, body)
    SELECT ${jobId}::uuid, e.language_tag, e.kind, e.position, e.title, e.body
    FROM summary_entries e
      JOIN meeting_summaries s ON s.job_id = ${jobId} AND s.language_tag = e.language_tag
    WHERE e.job_id = ${previousId}
  `);
  await tx.execute(sql`
    INSERT INTO ${summaryEvidence} (job_id, language_tag, kind, position, segment_id)
    SELECT ${jobId}::uuid, v.language_tag, v.kind, v.position, t.id
    FROM summary_evidence v
      JOIN meeting_summaries s ON s.job_id = ${jobId} AND s.language_tag = v.language_tag
      JOIN transcript_segments t ON t.job_id = ${jobId} AND t.source_segment_id = v.segment_id
    WHERE v.job_id = ${previousId}
  `);
  await tx
    .update(meetingSummaries)
    .set({ sealedAt: now })
    .where(eq(meetingSummaries.jobId, jobId));
}
