import type {
  ExtractedItem,
  ExtractionTypeKey,
  ItemWarning,
  JsonValue,
  ProjectRoleKey,
  TaskPriority,
} from '@tracemate/contracts';
import { deadlineFromDate, taskPriorities } from '../tasks/task-model';

/** The six extraction types (FR-014), as a reviewer reads them. */
export const typeLabels: Record<ExtractionTypeKey, string> = {
  task: 'Task',
  decision: 'Decision',
  agreement: 'Agreement',
  problem: 'Problem',
  question: 'Question',
  progress: 'Progress',
};

export const warningLabels: Record<ItemWarning, string> = {
  missing_evidence: 'No evidence',
  unclear_owner: 'Owner unclear',
};

/** The API allows an AI title of up to 500 characters (FR-014). */
export const maxSuggestionTitleLength = 500;
export const maxReasonLength = 1000;
/** The API cites at most 50 lines for one item. */
export const maxEvidenceLines = 50;

/**
 * The Leader and Co-Leaders always review (ADR 040). A Member reviews only
 * with a grant, which the server alone knows, so the desktop asks it.
 */
export function alwaysReviews(role: ProjectRoleKey | null | undefined) {
  return role === 'leader' || role === 'co_leader';
}

function text(value: JsonValue | undefined): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** A plain YYYY-MM-DD date that exists in the calendar. */
function calendarDate(value: JsonValue | undefined): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number) as [
    number,
    number,
    number,
  ];
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
    ? value
    : null;
}

/** What a task suggestion carries in its details, read defensively. */
export interface TaskSuggestion {
  description: string | null;
  assigneeId: string | null;
  /** The deadline the approved task will get (a UTC instant). */
  dueAt: string | null;
  priority: TaskPriority | null;
  /**
   * The day the model resolved from the meeting. Approving makes it the
   * deadline (ADR 035). Null once a reviewer cleared it.
   */
  suggestedDate: string | null;
  /** The words the speaker used, such as "by Friday". */
  deadlineText: string | null;
  /** The name the speaker used when no member matched it. */
  ownerMention: string | null;
}

export function taskSuggestion(item: ExtractedItem): TaskSuggestion {
  const { details } = item;
  const dueAt =
    typeof details.dueAt === 'string' &&
    !Number.isNaN(Date.parse(details.dueAt))
      ? details.dueAt
      : null;
  const priority = taskPriorities.find((choice) => choice === details.priority);
  return {
    description: text(details.description),
    assigneeId: text(details.assigneeId)?.toLowerCase() ?? null,
    dueAt,
    priority: priority ?? null,
    // The worker never sets dueAt, so a null is a reviewer's "no deadline".
    suggestedDate:
      details.dueAt === null ? null : calendarDate(details.deadline),
    deadlineText: text(details.deadlineText),
    ownerMention: text(details.ownerMention),
  };
}

/**
 * The deadline an approval sends: the end of the meeting's day in the
 * reviewer's time zone, as Edit saves it. Nothing when the item has its own.
 */
export function approvalDeadline(item: ExtractedItem): { dueAt?: string } {
  if (item.typeKey !== 'task') return {};
  const { dueAt, suggestedDate } = taskSuggestion(item);
  const resolved =
    !dueAt && suggestedDate ? deadlineFromDate(suggestedDate) : null;
  return resolved ? { dueAt: resolved } : {};
}

/** A problem's severity, when the model gave one. */
export function severityOf(
  item: Pick<ExtractedItem, 'details'>,
): string | null {
  return text(item.details.severity);
}

/** A YYYY-MM-DD day in the reader's own words, with no time-zone shift. */
export function formatDay(day: string) {
  const [year, month, date] = day.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(
    new Date(year, month - 1, date),
  );
}

type MeetingEntry = { item: { meetingId: string }; meetingTitle: string };

export interface MeetingGroup<T> {
  meetingId: string;
  meetingTitle: string;
  entries: T[];
}

/** Groups items by meeting, keeping the server's order (newest first). */
export function groupByMeeting<T extends MeetingEntry>(
  entries: readonly T[],
): MeetingGroup<T>[] {
  const groups = new Map<string, MeetingGroup<T>>();
  for (const entry of entries) {
    const id = entry.item.meetingId.toLowerCase();
    let group = groups.get(id);
    if (!group) {
      group = {
        meetingId: id,
        meetingTitle: entry.meetingTitle,
        entries: [],
      };
      groups.set(id, group);
    }
    group.entries.push(entry);
  }
  return [...groups.values()];
}

/** Approval needs at least one line of evidence (FR-014). */
export function canApprove(item: ExtractedItem) {
  return item.evidenceSegmentIds.length > 0;
}
