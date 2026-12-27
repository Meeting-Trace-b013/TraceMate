import type { ItemTitles } from '@tracemate/contracts';
import { and, eq, isNotNull, notInArray } from 'drizzle-orm';
import { tasks } from '../../db/schema.js';
import type { Transaction } from '../idempotency.js';

/**
 * The "same task" rule of ADR 035 (E5, Task 3.17). Titles are normalized as
 * `tm-extract` does (services/extraction-worker text.py): case folded, Arabic
 * diacritics and tatweel removed, Arabic letter variants and digits unified,
 * punctuation turned into spaces.
 */
const diacritics = /[ً-ْٰـ]/g;
const letters: Record<string, string> = {
  أ: 'ا',
  إ: 'ا',
  آ: 'ا',
  ٱ: 'ا',
  ة: 'ه',
  ى: 'ي',
  ؤ: 'و',
  ئ: 'ي',
};
const digits = '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹';

export function normalizeTitle(text: string): string {
  return text
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(diacritics, '')
    .replace(/[أإآٱةىؤئ]/g, (c) => letters[c] ?? c)
    .replace(/[٠-٩۰-۹]/g, (c) => String(digits.indexOf(c) % 10))
    .replace(/[^\p{L}\p{N}\s/_-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Shared tokens divided by the larger token count, from 0 to 1. */
export function titleOverlap(a: string, b: string): number {
  const left = new Set(normalizeTitle(a).split(' ').filter(Boolean));
  const right = new Set(normalizeTitle(b).split(' ').filter(Boolean));
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared++;
  return shared / Math.max(left.size, right.size);
}

/** The prototype threshold (ADR 035, E5). Task 4.23 measures it on real meetings. */
export const sameTaskOverlap = 0.8;

interface Titled {
  title: string;
  titles?: ItemTitles | null;
}

/** 2 for an equal title, otherwise the overlap from 0 to 1. */
function titleScore(a: string, b: string): number {
  return normalizeTitle(a) === normalizeTitle(b) ? 2 : titleOverlap(a, b);
}

/**
 * The best score of two titles, also compared language by language (ADR 041),
 * so the same work from an Arabic and an English meeting is still found.
 */
function sameWorkScore(a: Titled, b: Titled): number {
  const pairs: [string, string][] = [[a.title, b.title]];
  for (const language of ['ar', 'en'] as const)
    // A side with one title is compared as it is.
    if (a.titles || b.titles)
      pairs.push([
        a.titles?.[language] ?? a.title,
        b.titles?.[language] ?? b.title,
      ]);
  return Math.max(...pairs.map(([left, right]) => titleScore(left, right)));
}

export interface OpenTask extends Titled {
  id: string;
  assigneeId: string;
  status: string;
}

/** The project's tasks that are still open and have an owner. */
export function openTasks(
  tx: Transaction,
  projectId: string,
): Promise<OpenTask[]> {
  return tx
    .select({
      id: tasks.id,
      title: tasks.title,
      titles: tasks.titles,
      assigneeId: tasks.assigneeId,
      status: tasks.status,
    })
    .from(tasks)
    .where(
      and(
        eq(tasks.projectId, projectId),
        isNotNull(tasks.assigneeId),
        notInArray(tasks.status, ['done', 'cancelled']),
      ),
    )
    .orderBy(tasks.id) as Promise<OpenTask[]>;
}

/**
 * The open task this item seems to repeat, or null. Only a task item with a
 * resolved owner is compared, and only with tasks of the same owner, so the
 * same work for two people stays two tasks (FR-029). An equal title wins, then
 * the highest overlap; a tie goes to the lowest task ID, so the answer is
 * stable.
 */
export function findDuplicate(
  item: Titled & { type: string; assigneeId: string | null },
  candidates: OpenTask[],
): string | null {
  if (item.type !== 'task' || !item.assigneeId) return null;
  let best: { id: string; score: number } | null = null;
  for (const task of candidates) {
    if (task.assigneeId !== item.assigneeId) continue;
    const score = sameWorkScore(item, task);
    if (score < sameTaskOverlap) continue;
    if (!best || score > best.score) best = { id: task.id, score };
  }
  return best?.id ?? null;
}

/** The task statuses a progress report can suggest (FR-029). */
export const suggestedTaskStatuses = [
  'in_progress',
  'blocked',
  'done',
] as const;
export type SuggestedTaskStatus = (typeof suggestedTaskStatuses)[number];

/**
 * A progress report rarely repeats its task's words ("I finished the login
 * page" for "Build the login page"), so its prototype threshold is lower than
 * the same-task rule. Task 4.23 measures both on real meetings.
 */
export const progressTaskOverlap = 0.5;

/**
 * The open task a progress item reports on, with the status it implies, or
 * null (FR-029). Only a progress item with a resolved owner and a reported
 * status is compared, and only with that owner's open tasks. A task already in
 * the reported status gets no suggestion. An equal title wins, then the
 * highest overlap; a tie goes to the lowest task ID.
 */
export function findProgressTask(
  item: Titled & {
    type: string;
    assigneeId: string | null;
    progressStatus: SuggestedTaskStatus | null;
  },
  candidates: OpenTask[],
): { taskId: string; status: SuggestedTaskStatus } | null {
  if (item.type !== 'progress' || !item.assigneeId || !item.progressStatus)
    return null;
  let best: { id: string; score: number } | null = null;
  for (const task of candidates) {
    if (task.assigneeId !== item.assigneeId) continue;
    if (task.status === item.progressStatus) continue;
    const score = sameWorkScore(item, task);
    if (score < progressTaskOverlap) continue;
    if (!best || score > best.score) best = { id: task.id, score };
  }
  return best ? { taskId: best.id, status: item.progressStatus } : null;
}
