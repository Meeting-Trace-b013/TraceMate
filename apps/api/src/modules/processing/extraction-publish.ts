import type {
  ExtractionTypeKey,
  ItemTitles,
  ItemWarning,
} from '@tracemate/contracts';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  extractedItems,
  itemEvidence,
  jobInputSessions,
  meetings,
  participants,
  users,
} from '../../db/schema.js';
import type { JsonValue } from '@tracemate/contracts';
import type { Transaction } from '../idempotency.js';
import {
  findDuplicate,
  findProgressTask,
  openTasks,
  suggestedTaskStatuses,
  type SuggestedTaskStatus,
} from './duplicates.js';
import {
  eligibleLines,
  reject,
  withLease,
  type Lease,
  type WorkerResult,
} from './worker-store.js';

/** Limits of one publish (ADR 035). New limits, flagged for approval (ADR 033 R8). */
export const publishLimits = {
  items: 200,
  evidenceLines: 50,
  titleChars: 500,
  textChars: 500,
  flags: 20,
} as const;

const itemTypes: readonly ExtractionTypeKey[] = [
  'task',
  'decision',
  'agreement',
  'problem',
  'question',
  'progress',
];
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const flagPattern = /^[a-z][a-z0-9_]{0,63}$/;

/** One item as `tm-extract` writes it. Unknown fields are ignored. */
export interface PublishedItem {
  type: ExtractionTypeKey;
  title: string;
  /** The title in both languages, or null when the worker has only one (ADR 041). */
  titles: ItemTitles | null;
  owner: string | null;
  ownerMention: string | null;
  deadline: string | null;
  deadlineText: string | null;
  severity: string | null;
  confidence: number | null;
  evidenceLines: number[];
  flags: string[];
  /** Progress items only: done, in_progress or blocked (FR-029). */
  progressStatus: SuggestedTaskStatus | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalText(value: unknown, max: number): string | null | false {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > max) return false;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

/** Both titles, null when there is one only, or false when they are malformed. */
function readTitles(value: unknown, title: string): ItemTitles | null | false {
  if (value === undefined || value === null) return null;
  if (!isObject(value)) return false;
  const ar = optionalText(value.ar, publishLimits.titleChars);
  const en = optionalText(value.en, publishLimits.titleChars);
  return ar && en && (title === ar || title === en) ? { ar, en } : false;
}

/** Reads and checks the request body. Answers a message for 400, or the items. */
export function readItems(
  body: unknown,
): { ok: true; items: PublishedItem[] } | { ok: false; message: string } {
  const fail = (message: string) => ({ ok: false as const, message });
  if (!isObject(body) || !Array.isArray(body.items))
    return fail('Send {"items": [...]} as tm-extract writes them.');
  if (body.items.length > publishLimits.items)
    return fail(`Send at most ${publishLimits.items} items.`);
  const items: PublishedItem[] = [];
  for (const [index, raw] of body.items.entries()) {
    const at = `Item ${index + 1}`;
    if (!isObject(raw)) return fail(`${at} must be an object.`);
    if (!itemTypes.includes(raw.type as ExtractionTypeKey))
      return fail(`${at}: type must be one of ${itemTypes.join(', ')}.`);
    const title = optionalText(raw.title, publishLimits.titleChars);
    if (!title)
      return fail(
        `${at}: title must be 1 to ${publishLimits.titleChars} characters.`,
      );
    const titles = readTitles(raw.titles, title);
    if (titles === false)
      return fail(
        `${at}: titles must hold the title in ar and en, one of them equal to title.`,
      );
    const owner = optionalText(raw.owner, publishLimits.textChars);
    const ownerMention = optionalText(
      raw.ownerMention,
      publishLimits.textChars,
    );
    const deadlineText = optionalText(
      raw.deadlineText,
      publishLimits.textChars,
    );
    const severity = optionalText(raw.severity, 50);
    if (
      owner === false ||
      ownerMention === false ||
      deadlineText === false ||
      severity === false
    )
      return fail(`${at}: a text field is too long or not text.`);
    const deadline = raw.deadline ?? null;
    if (
      deadline !== null &&
      (typeof deadline !== 'string' ||
        !datePattern.test(deadline) ||
        Number.isNaN(Date.parse(`${deadline}T00:00:00Z`)))
    )
      return fail(`${at}: deadline must be a YYYY-MM-DD date or null.`);
    const confidence = raw.confidence ?? null;
    if (
      confidence !== null &&
      (typeof confidence !== 'number' ||
        !Number.isFinite(confidence) ||
        confidence < 0 ||
        confidence > 1)
    )
      return fail(`${at}: confidence must be a number from 0 to 1 or null.`);
    const lines = raw.evidenceLines ?? [];
    if (
      !Array.isArray(lines) ||
      lines.length > publishLimits.evidenceLines ||
      !lines.every(
        (line) =>
          typeof line === 'number' && Number.isSafeInteger(line) && line >= 1,
      )
    )
      return fail(
        `${at}: evidenceLines must hold at most ${publishLimits.evidenceLines} line numbers.`,
      );
    const flags = raw.flags ?? [];
    if (
      !Array.isArray(flags) ||
      flags.length > publishLimits.flags ||
      !flags.every((flag) => typeof flag === 'string' && flagPattern.test(flag))
    )
      return fail(`${at}: flags must be a short list of lower-case codes.`);
    const progressStatus = raw.progressStatus ?? null;
    if (
      progressStatus !== null &&
      !(suggestedTaskStatuses as readonly unknown[]).includes(progressStatus)
    )
      return fail(
        `${at}: progressStatus must be one of ${suggestedTaskStatuses.join(', ')} or null.`,
      );
    items.push({
      type: raw.type as ExtractionTypeKey,
      title,
      titles,
      owner,
      ownerMention,
      deadline,
      deadlineText,
      severity,
      confidence,
      evidenceLines: [...new Set(lines as number[])].sort((a, b) => a - b),
      flags: [...new Set(flags as string[])],
      progressStatus:
        raw.type === 'progress'
          ? (progressStatus as SuggestedTaskStatus | null)
          : null,
    });
  }
  return { ok: true, items };
}

/** Case and space folding for names. Arabic names arrive as the speaker wrote them. */
const foldName = (name: string) =>
  name.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();

/**
 * The people an owner name can resolve to: the participants of the job's
 * frozen sessions, by account name and by the speaker names of their lines.
 * A name that fits more than one person resolves to nobody.
 */
async function ownerResolver(
  tx: Transaction,
  jobId: string,
  speakers: { speaker: string; userId: string | null }[],
) {
  const people = await tx
    .select({ userId: participants.userId, name: users.displayName })
    .from(jobInputSessions)
    .innerJoin(
      participants,
      eq(participants.id, jobInputSessions.participantId),
    )
    .innerJoin(users, eq(users.id, participants.userId))
    .where(eq(jobInputSessions.jobId, jobId));
  const byName = new Map<string, Set<string>>();
  const add = (name: string, userId: string) => {
    const key = foldName(name);
    if (!key) return;
    byName.set(key, (byName.get(key) ?? new Set()).add(userId));
  };
  for (const person of people) add(person.name, person.userId);
  for (const s of speakers) if (s.userId) add(s.speaker, s.userId);
  return (name: string | null) => {
    if (!name) return null;
    const found = byName.get(foldName(name));
    return found?.size === 1 ? [...found][0]! : null;
  };
}

export interface PublishSummary {
  jobId: string;
  itemCount: number;
  itemsWithoutEvidence: number;
  droppedEvidenceLines: number;
  unresolvedOwners: number;
  /** Task items linked to an open task as a suggested duplicate (E6). */
  linkedDuplicates: number;
  /** Progress items that suggest a status for an open task (FR-029). */
  statusSuggestions: number;
}

/**
 * Replaces the job's staging items (ADR 035, E2 to E4). The job row is locked
 * FOR UPDATE by the lease check before any item row. Every earlier published
 * item of the job, from this claim or an earlier one, is removed first, so a
 * retry replaces rather than adds. Fixture rows with no token are left alone.
 */
export function publishItems(
  database: ApiDatabase,
  jobId: string,
  lease: Lease,
  now: Date,
  items: PublishedItem[],
): Promise<WorkerResult<PublishSummary>> {
  return withLease<PublishSummary>(
    database,
    jobId,
    lease,
    now,
    async (tx, row) => {
      if (row.itemsSealedAt !== null)
        return reject(
          409,
          'items_sealed',
          'The items of this job are sealed. Nothing was changed.',
        );
      if (row.status !== 'extracting')
        return reject(
          409,
          'stage_not_running',
          'Start the extracting stage before publishing items.',
        );
      if (row.transcriptSealedAt === null)
        return reject(
          409,
          'transcript_not_sealed',
          'The transcript of this job is not sealed yet.',
        );

      const { eligible } = await eligibleLines(tx, row.id);
      const segmentOf = new Map(eligible.map((l) => [l.line, l.segmentId]));
      const resolveOwner = await ownerResolver(tx, row.id, eligible);
      const [meeting] = await tx
        .select({ projectId: meetings.projectId })
        .from(meetings)
        .where(eq(meetings.id, row.meetingId));
      if (!meeting) throw new Error('The job has no meeting.');
      const candidates = await openTasks(tx, meeting.projectId);

      const staged = await tx
        .select({ id: extractedItems.id })
        .from(extractedItems)
        .where(
          and(
            eq(extractedItems.jobId, row.id),
            isNotNull(extractedItems.publishedEpoch),
          ),
        );
      if (staged.length) {
        const ids = staged.map((item) => item.id);
        await tx.delete(itemEvidence).where(inArray(itemEvidence.itemId, ids));
        await tx.delete(extractedItems).where(inArray(extractedItems.id, ids));
      }

      const summary: PublishSummary = {
        jobId: row.id,
        itemCount: items.length,
        itemsWithoutEvidence: 0,
        droppedEvidenceLines: 0,
        unresolvedOwners: 0,
        linkedDuplicates: 0,
        statusSuggestions: 0,
      };
      for (const [index, item] of items.entries()) {
        const segments = item.evidenceLines.flatMap((line) => {
          const id = segmentOf.get(line);
          return id ? [id] : [];
        });
        summary.droppedEvidenceLines +=
          item.evidenceLines.length - segments.length;
        const assigneeId = resolveOwner(item.owner);
        const ownerNamed = item.owner !== null || item.ownerMention !== null;
        const warnings: ItemWarning[] = [];
        if (!segments.length) {
          warnings.push('missing_evidence');
          summary.itemsWithoutEvidence++;
        }
        if (item.type === 'task' && !assigneeId) {
          warnings.push('unclear_owner');
          summary.unresolvedOwners++;
        } else if (ownerNamed && !assigneeId) {
          summary.unresolvedOwners++;
        }
        const duplicateOfTaskId = findDuplicate(
          {
            type: item.type,
            title: item.title,
            titles: item.titles,
            assigneeId,
          },
          candidates,
        );
        if (duplicateOfTaskId) summary.linkedDuplicates++;
        const progress = findProgressTask(
          {
            type: item.type,
            title: item.title,
            titles: item.titles,
            assigneeId,
            progressStatus: item.progressStatus,
          },
          candidates,
        );
        if (progress) summary.statusSuggestions++;
        const details: Record<string, JsonValue> = {
          ...(assigneeId ? { assigneeId } : {}),
          ...(item.ownerMention || (item.owner && !assigneeId)
            ? { ownerMention: item.ownerMention ?? item.owner }
            : {}),
          ...(item.deadline ? { deadline: item.deadline } : {}),
          ...(item.deadlineText ? { deadlineText: item.deadlineText } : {}),
          ...(item.severity ? { severity: item.severity } : {}),
          ...(item.confidence !== null ? { confidence: item.confidence } : {}),
          ...(item.flags.length ? { checkFlags: item.flags } : {}),
          ...(item.progressStatus
            ? { progressStatus: item.progressStatus }
            : {}),
        };
        const [stored] = await tx
          .insert(extractedItems)
          .values({
            jobId: row.id,
            typeKey: item.type,
            title: item.title,
            titles: item.titles,
            details,
            original: {
              title: item.title,
              details,
              evidenceSegmentIds: segments,
            },
            warnings,
            position: index + 1,
            publishedEpoch: row.leaseEpoch,
            duplicateOfTaskId,
            progressOfTaskId: progress?.taskId ?? null,
            suggestedTaskStatus: progress?.status ?? null,
          })
          .returning({ id: extractedItems.id });
        if (!stored) throw new Error('Item insert returned no row.');
        if (segments.length)
          await tx.insert(itemEvidence).values(
            segments.map((segmentId) => ({
              itemId: stored.id,
              jobId: row.id,
              segmentId,
            })),
          );
      }
      return { ok: true, status: 200, body: summary };
    },
  );
}
