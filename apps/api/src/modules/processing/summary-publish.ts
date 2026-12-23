import { and, eq } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  meetingSummaries,
  summaryEntries,
  summaryEvidence,
} from '../../db/schema.js';
import { findWithdrawalsSinceFreeze } from './withdrawals.js';
import {
  eligibleLines,
  reject,
  withLease,
  type Lease,
  type WorkerResult,
} from './worker-store.js';

/** Limits of one summary publish. */
export const summaryLimits = {
  overviewChars: 5000,
  entries: 50,
  titleChars: 500,
  textChars: 2000,
  evidenceLines: 50,
} as const;

/** One topic or next step, as tm-extract writes it. */
export interface PublishedEntry {
  title: string | null;
  body: string;
  evidenceLines: number[];
}

/** The summary as tm-extract writes it (summary.py, to_dict). */
export interface PublishedSummary {
  language: 'ar' | 'en';
  /** True for the summary in the meeting's main language (ADR 041). */
  isMain: boolean;
  overview: string;
  topics: PublishedEntry[];
  nextSteps: PublishedEntry[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string | false {
  if (typeof value !== 'string' || value.length > max) return false;
  return value.trim();
}

function lines(value: unknown): number[] | false {
  const list = value ?? [];
  if (
    !Array.isArray(list) ||
    list.length > summaryLimits.evidenceLines ||
    !list.every(
      (n) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 1,
    )
  )
    return false;
  return [...new Set(list as number[])].sort((a, b) => a - b);
}

/** Reads and checks the request body. Answers a message for 400, or the summary. */
export function readSummary(
  body: unknown,
): { ok: true; summary: PublishedSummary } | { ok: false; message: string } {
  const fail = (message: string) => ({ ok: false as const, message });
  if (!isObject(body)) return fail('Send the summary as tm-extract writes it.');
  const language = body.language;
  if (language !== 'ar' && language !== 'en')
    return fail('language must be ar or en.');
  // A worker that sends one summary and no isMain sends the main one.
  const isMain = body.isMain ?? true;
  if (typeof isMain !== 'boolean') return fail('isMain must be true or false.');
  const overview = text(body.overview ?? '', summaryLimits.overviewChars);
  if (overview === false)
    return fail(
      `overview must be at most ${summaryLimits.overviewChars} characters.`,
    );
  const rawTopics = body.topics ?? [];
  const rawSteps = body.nextSteps ?? [];
  if (!Array.isArray(rawTopics) || !Array.isArray(rawSteps))
    return fail('topics and nextSteps must be lists.');
  if (rawTopics.length + rawSteps.length > summaryLimits.entries)
    return fail(`Send at most ${summaryLimits.entries} topics and next steps.`);

  const topics: PublishedEntry[] = [];
  for (const [index, raw] of rawTopics.entries()) {
    const at = `Topic ${index + 1}`;
    if (!isObject(raw)) return fail(`${at} must be an object.`);
    const title = text(raw.title, summaryLimits.titleChars);
    const body = text(raw.summary ?? '', summaryLimits.textChars);
    const evidence = lines(raw.evidence);
    if (!title || body === false || !evidence)
      return fail(
        `${at}: needs a title, a short summary and evidence line numbers.`,
      );
    topics.push({ title, body, evidenceLines: evidence });
  }

  const nextSteps: PublishedEntry[] = [];
  for (const [index, raw] of rawSteps.entries()) {
    const at = `Next step ${index + 1}`;
    if (!isObject(raw)) return fail(`${at} must be an object.`);
    const body = text(raw.text, summaryLimits.textChars);
    const evidence = lines(raw.evidence);
    if (!body || !evidence)
      return fail(`${at}: needs text and evidence line numbers.`);
    nextSteps.push({ title: null, body, evidenceLines: evidence });
  }
  return {
    ok: true,
    summary: { language, isMain, overview, topics, nextSteps },
  };
}

export interface SummaryPublishResult {
  jobId: string;
  /** True when a withdrawal holds the whole summary back (ADR 033, R13). */
  withheld: boolean;
  topics: number;
  nextSteps: number;
  /** Entries left out because none of their lines is an eligible line. */
  droppedEntries: number;
}

/**
 * Stores one language of the job's staging summary (ADR 033, ADR 041). The
 * main summary comes first and starts over: it removes every summary an earlier
 * attempt left. The other language then replaces only itself, so a retry never
 * adds. Completing the summarizing stage seals both (worker-store.ts, apply).
 */
export function publishSummary(
  database: ApiDatabase,
  jobId: string,
  lease: Lease,
  now: Date,
  summary: PublishedSummary,
): Promise<WorkerResult<SummaryPublishResult>> {
  return withLease<SummaryPublishResult>(
    database,
    jobId,
    lease,
    now,
    async (tx, row) => {
      if (row.status !== 'summarizing')
        return reject(
          409,
          'stage_not_running',
          'Start the summarizing stage before publishing the summary.',
        );
      if (row.transcriptSealedAt === null)
        return reject(
          409,
          'transcript_not_sealed',
          'The transcript of this job is not sealed yet.',
        );
      const existing = await tx
        .select({
          isMain: meetingSummaries.isMain,
          languageTag: meetingSummaries.languageTag,
          publishedEpoch: meetingSummaries.publishedEpoch,
          sealedAt: meetingSummaries.sealedAt,
        })
        .from(meetingSummaries)
        .where(eq(meetingSummaries.jobId, row.id));
      if (existing.some((stored) => stored.sealedAt))
        return reject(
          409,
          'summary_sealed',
          'The summary of this job is sealed. Nothing was changed.',
        );

      // R13: after a withdrawal every language of the summary is held back.
      const withheld =
        (await findWithdrawalsSinceFreeze(tx, row.id)).length > 0;
      if (
        !withheld &&
        !summary.isMain &&
        !existing.some(
          (stored) =>
            stored.isMain &&
            stored.languageTag !== summary.language &&
            stored.publishedEpoch === row.leaseEpoch,
        )
      )
        return reject(
          409,
          'main_summary_missing',
          'Publish the summary in the main language first, with this claim.',
        );

      // Remove an earlier attempt: evidence, then entries, then the summary.
      const all = withheld || summary.isMain;
      for (const table of [summaryEvidence, summaryEntries, meetingSummaries])
        await tx
          .delete(table)
          .where(
            and(
              eq(table.jobId, row.id),
              all ? undefined : eq(table.languageTag, summary.language),
            ),
          );

      const result: SummaryPublishResult = {
        jobId: row.id,
        withheld,
        topics: 0,
        nextSteps: 0,
        droppedEntries: 0,
      };

      if (withheld) return { ok: true, status: 200, body: result };

      const { eligible } = await eligibleLines(tx, row.id);
      const segmentOf = new Map(eligible.map((l) => [l.line, l.segmentId]));

      await tx.insert(meetingSummaries).values({
        jobId: row.id,
        overview: summary.overview,
        languageTag: summary.language,
        isMain: summary.isMain,
        publishedEpoch: row.leaseEpoch,
      });

      const groups = [
        { kind: 'topic' as const, entries: summary.topics },
        { kind: 'next_step' as const, entries: summary.nextSteps },
      ];
      for (const { kind, entries } of groups) {
        let position = 0;
        for (const entry of entries) {
          const segments = entry.evidenceLines.flatMap((line) => {
            const id = segmentOf.get(line);
            return id ? [id] : [];
          });
          // The database refuses to seal an entry with no evidence.
          if (!segments.length) {
            result.droppedEntries++;
            continue;
          }
          position++;
          await tx.insert(summaryEntries).values({
            jobId: row.id,
            languageTag: summary.language,
            kind,
            position,
            title: entry.title,
            body: entry.body,
          });
          await tx.insert(summaryEvidence).values(
            segments.map((segmentId) => ({
              jobId: row.id,
              languageTag: summary.language,
              kind,
              position,
              segmentId,
            })),
          );
          if (kind === 'topic') result.topics++;
          else result.nextSteps++;
        }
      }
      return { ok: true, status: 200, body: result };
    },
  );
}
