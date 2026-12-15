import { and, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  jobInputSessions,
  participants,
  recordingSessions,
  transcriptQualityFlags,
  transcriptSegments,
  users,
  type TranscriptQualityFlag,
} from '../../db/schema.js';
import type { Transaction } from '../idempotency.js';
import { isUuid } from '../projects/authorization.js';
import {
  reject,
  withLease,
  type Lease,
  type WorkerResult,
} from './worker-store.js';

/** Limits of one transcript publish (Task 3.11). New limits, flagged for approval (ADR 033 R8). */
export const transcriptLimits = {
  lines: 5000,
  textChars: 4000,
  bodyBytes: 8 * 1024 * 1024,
} as const;

const maxMs = Number.MAX_SAFE_INTEGER;
const languagePattern = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,3}$/;

/** One timeline line as `tm-speech` writes it. Unknown fields are ignored. */
export interface PublishedLine {
  line: number;
  sessionId: string;
  startMs: number;
  endMs: number;
  uncertaintyMs: number;
  mediaStartMs: number;
  mediaEndMs: number;
  language: string | null;
  text: string;
  flags: TranscriptQualityFlag[];
  duplicateOf: number | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isMs = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value <= maxMs;

/**
 * Reads and checks the request body. Answers a message for 400, or the lines.
 * The lines must be numbered from 1 without repeats and in timeline order, and
 * every suppressed line must point at a line of the body that is not itself
 * suppressed (ADR 033 R10), so the seal can never be refused for their shape.
 */
export function readLines(
  body: unknown,
): { ok: true; lines: PublishedLine[] } | { ok: false; message: string } {
  const fail = (message: string) => ({ ok: false as const, message });
  if (!isObject(body) || !Array.isArray(body.lines))
    return fail('Send {"lines": [...]} as the speech timeline writes them.');
  if (body.lines.length > transcriptLimits.lines)
    return fail(`Send at most ${transcriptLimits.lines} lines.`);
  const lines: PublishedLine[] = [];
  for (const [index, raw] of body.lines.entries()) {
    const at = `Line ${index + 1}`;
    if (!isObject(raw)) return fail(`${at} must be an object.`);
    const { line, startMs, endMs, uncertaintyMs, mediaStartMs, mediaEndMs } =
      raw;
    if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1)
      return fail(`${at}: line must be a whole number from 1.`);
    if (!isUuid(raw.sessionId))
      return fail(`${at}: sessionId must be a session ID of the manifest.`);
    if (
      !isMs(startMs) ||
      !isMs(endMs) ||
      endMs <= startMs ||
      !isMs(mediaStartMs) ||
      !isMs(mediaEndMs) ||
      mediaEndMs <= mediaStartMs ||
      !isMs(uncertaintyMs)
    )
      return fail(
        `${at}: startMs, endMs, mediaStartMs, mediaEndMs and uncertaintyMs must be whole milliseconds, each end after its start.`,
      );
    const language = raw.language ?? null;
    if (
      language !== null &&
      (typeof language !== 'string' || !languagePattern.test(language))
    )
      return fail(`${at}: language must be a language tag or null.`);
    const text = typeof raw.text === 'string' ? raw.text.trim() : '';
    if (!text || text.length > transcriptLimits.textChars)
      return fail(
        `${at}: text must be 1 to ${transcriptLimits.textChars} characters.`,
      );
    const flags = raw.flags ?? [];
    if (
      !Array.isArray(flags) ||
      !flags.every((flag) =>
        (transcriptQualityFlags as readonly unknown[]).includes(flag),
      )
    )
      return fail(
        `${at}: flags must be among ${transcriptQualityFlags.join(', ')}.`,
      );
    const duplicateOf = raw.duplicateOf ?? null;
    if (
      duplicateOf !== null &&
      (typeof duplicateOf !== 'number' ||
        !Number.isSafeInteger(duplicateOf) ||
        duplicateOf < 1 ||
        duplicateOf === line ||
        !flags.some((flag) => flag === 'echo' || flag === 'repeat'))
    )
      return fail(
        `${at}: only a line flagged echo or repeat can be a duplicate of another line.`,
      );
    lines.push({
      line,
      sessionId: (raw.sessionId as string).toLowerCase(),
      startMs,
      endMs,
      uncertaintyMs,
      mediaStartMs,
      mediaEndMs,
      language,
      text,
      flags: [...new Set(flags as TranscriptQualityFlag[])],
      duplicateOf,
    });
  }
  const byNumber = new Map<number, PublishedLine>();
  let previous: PublishedLine | undefined;
  for (const line of [...lines].sort((a, b) => a.line - b.line)) {
    if (byNumber.has(line.line))
      return fail(`Line number ${line.line} appears twice.`);
    if (previous && line.startMs < previous.startMs)
      return fail('Number the lines in timeline order: startMs never falls.');
    byNumber.set(line.line, line);
    previous = line;
  }
  for (const line of lines) {
    if (line.duplicateOf === null) continue;
    const target = byNumber.get(line.duplicateOf);
    if (!target || target.duplicateOf !== null)
      return fail(
        `Line ${line.line}: duplicateOf must name a line of this request that is not itself a duplicate.`,
      );
  }
  return { ok: true, lines };
}

export interface TranscriptPublishSummary {
  jobId: string;
  /** Lines stored for this claim. */
  lineCount: number;
  /** Lines left out because their participant's consent is not granted now or the session is quarantined. Never which. */
  withheldLineCount: number;
}

/**
 * The job's input sessions with the speaker name to publish and whether their
 * text may be published now. The participants are read FOR SHARE after the job
 * row lock, the order the R12 trigger uses, so a withdrawal either commits
 * first and the lines are withheld, or waits for this transaction.
 */
async function inputSessions(tx: Transaction, jobId: string) {
  const rows = await tx
    .select({
      sessionId: jobInputSessions.sessionId,
      participantId: jobInputSessions.participantId,
      name: users.displayName,
      consent: participants.consentState,
      status: recordingSessions.status,
    })
    .from(jobInputSessions)
    .innerJoin(
      participants,
      eq(participants.id, jobInputSessions.participantId),
    )
    .innerJoin(users, eq(users.id, participants.userId))
    .leftJoin(
      recordingSessions,
      eq(recordingSessions.id, jobInputSessions.sessionId),
    )
    .where(eq(jobInputSessions.jobId, jobId))
    .for('share', { of: participants });
  return new Map(
    rows.map((row) => [
      row.sessionId,
      {
        name: row.name,
        eligible:
          row.consent === 'granted' &&
          row.status !== null &&
          row.status !== 'quarantined',
      },
    ]),
  );
}

/**
 * A line may touch a missing interval by this much, for rounding at the
 * boundary of the chunk before or after it (FIX-04).
 */
export const missingAudioToleranceMs = 20;

/**
 * The first line, by number, whose media range overlaps one of its session's
 * frozen missing intervals by more than the tolerance (FIX-04).
 */
export async function linesCrossingMissingAudio(
  tx: Transaction,
  jobId: string,
  lines: readonly PublishedLine[],
): Promise<number | undefined> {
  const rows = await tx
    .select({
      sessionId: jobInputSessions.sessionId,
      intervals: jobInputSessions.missingIntervals,
    })
    .from(jobInputSessions)
    .where(
      and(
        eq(jobInputSessions.jobId, jobId),
        ne(jobInputSessions.missingIntervals, sql`'[]'::jsonb`),
      ),
    );
  if (rows.length === 0) return undefined;
  const gaps = new Map(rows.map((row) => [row.sessionId, row.intervals]));
  const crossing = lines
    .filter((line) =>
      (gaps.get(line.sessionId) ?? []).some(
        ({ startOffsetMs, endOffsetMs }) =>
          Math.min(line.mediaEndMs, endOffsetMs ?? Number.POSITIVE_INFINITY) -
            Math.max(line.mediaStartMs, startOffsetMs) >
          missingAudioToleranceMs,
      ),
    )
    .map((line) => line.line);
  return crossing.length ? Math.min(...crossing) : undefined;
}

/**
 * Replaces the job's staging transcript lines (Task 3.11, ADR 033). The job row
 * is locked FOR UPDATE by the lease check before any line. Every line written
 * by an earlier publish, of this claim or an earlier one, is removed first, so
 * a retry replaces rather than adds. The synchronizing stage must be running,
 * and completing it seals the lines.
 *
 * A line of a participant whose consent is not granted now, or of a quarantined
 * session, is withheld and leaves a gap in the numbering (R2, R12). So is a
 * suppressed line whose canonical line was withheld, which keeps every stored
 * duplicate pointing at a stored line (R10). The speaker name is the account
 * name of the frozen session's participant, never the worker's (R5).
 */
export function publishTranscript(
  database: ApiDatabase,
  jobId: string,
  lease: Lease,
  now: Date,
  lines: PublishedLine[],
): Promise<WorkerResult<TranscriptPublishSummary>> {
  return withLease<TranscriptPublishSummary>(
    database,
    jobId,
    lease,
    now,
    async (tx, row) => {
      if (row.transcriptSealedAt !== null)
        return reject(
          409,
          'transcript_sealed',
          'The transcript of this job is sealed. Nothing was changed.',
        );
      if (row.status !== 'synchronizing')
        return reject(
          409,
          'stage_not_running',
          'Start the synchronizing stage before publishing transcript lines.',
        );
      const sessions = await inputSessions(tx, row.id);
      if (lines.some((line) => !sessions.has(line.sessionId)))
        return reject(
          409,
          'unknown_session',
          'Every line must come from a session of this job. Nothing was changed.',
        );

      // FIX-04: a line may not cross a stretch the job has no audio for.
      // Such a line can only come from audio joined across the gap.
      const crossing = await linesCrossingMissingAudio(tx, row.id, lines);
      if (crossing !== undefined)
        return reject(
          409,
          'line_spans_missing_audio',
          `Line ${crossing} crosses a stretch of its session that has no audio in this job. Transcribe the audio on each side of a missing interval separately. Nothing was changed.`,
        );

      // Rerun copies keep their numbers. A worker line cannot take one.
      const copies = await tx
        .select({ line: transcriptSegments.lineNumber })
        .from(transcriptSegments)
        .where(
          and(
            eq(transcriptSegments.jobId, row.id),
            isNotNull(transcriptSegments.sourceSegmentId),
          ),
        );
      const taken = new Set(copies.map((copy) => copy.line));
      if (lines.some((line) => taken.has(line.line)))
        return reject(
          409,
          'transcript_line_taken',
          'A line number is already held by a copied line. Nothing was changed.',
        );

      await tx
        .delete(transcriptSegments)
        .where(
          and(
            eq(transcriptSegments.jobId, row.id),
            isNull(transcriptSegments.sourceSegmentId),
          ),
        );

      const withheld = new Set(
        lines
          .filter((line) => !sessions.get(line.sessionId)!.eligible)
          .map((line) => line.line),
      );
      for (const line of lines)
        if (line.duplicateOf !== null && withheld.has(line.duplicateOf))
          withheld.add(line.line);
      const kept = lines.filter((line) => !withheld.has(line.line));

      // Inserted in slices, to stay well under the parameter limit of one statement.
      for (let start = 0; start < kept.length; start += 500)
        await tx.insert(transcriptSegments).values(
          kept.slice(start, start + 500).map((line) => ({
            jobId: row.id,
            sessionId: line.sessionId,
            lineNumber: line.line,
            startMs: line.startMs,
            endMs: line.endMs,
            clockUncertaintyMs: line.uncertaintyMs,
            mediaStartMs: line.mediaStartMs,
            mediaEndMs: line.mediaEndMs,
            speakerName: sessions.get(line.sessionId)!.name,
            languageTag: line.language,
            originalText: line.text,
            text: line.text,
            qualityFlags: line.flags,
            duplicateOfLine: line.duplicateOf,
            publishedEpoch: row.leaseEpoch,
          })),
        );
      return {
        ok: true,
        status: 200,
        body: {
          jobId: row.id,
          lineCount: kept.length,
          withheldLineCount: withheld.size,
        },
      };
    },
  );
}

/**
 * What sealing the transcript at the end of the synchronizing stage needs
 * (ADR 033 R3): the number of stored lines, or a refusal when lines of an
 * earlier claim are still staged, since the seal accepts only the current
 * claim's lines. A worker that resumes must publish again first.
 */
export async function transcriptSealCount(
  tx: Transaction,
  jobId: string,
  fencingToken: number,
): Promise<{ ok: true; count: number } | { ok: false }> {
  const [stale] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(transcriptSegments)
    .where(
      and(
        eq(transcriptSegments.jobId, jobId),
        isNull(transcriptSegments.sourceSegmentId),
        ne(transcriptSegments.publishedEpoch, fencingToken),
      ),
    );
  if ((stale?.count ?? 0) > 0) return { ok: false };
  const [stored] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(transcriptSegments)
    .where(eq(transcriptSegments.jobId, jobId));
  return { ok: true, count: stored?.count ?? 0 };
}
