import type {
  ProjectMember,
  ProjectRoleKey,
  Task,
  TaskChange,
  TaskPriority,
  TaskStatus,
} from '@tracemate/contracts';

/** The five task states in board order (FR-030). */
export const taskStatuses: readonly TaskStatus[] = [
  'todo',
  'in_progress',
  'blocked',
  'done',
  'cancelled',
];

export const statusLabels: Record<TaskStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  blocked: 'Blocked',
  done: 'Completed',
  cancelled: 'Cancelled',
};

export const taskPriorities: readonly TaskPriority[] = [
  'low',
  'medium',
  'high',
];

export const priorityLabels: Record<TaskPriority, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
};

/** The API's limits, in characters. */
export const maxTitleLength = 200;
export const maxDescriptionLength = 4000;
export const maxNoteLength = 1000;

export function managesTasks(role: ProjectRoleKey | null | undefined) {
  return role === 'leader' || role === 'co_leader';
}

function sameId(a: string | null, b: string | null) {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

export function isOwnTask(task: Task, userId: string) {
  return sameId(task.assigneeId, userId);
}

/**
 * The states this person may move a task to (ADR 039). The Leader and
 * Co-Leaders choose any state. The owning Member chooses among the four that
 * are not Cancelled, and not at all once the task is cancelled. Anyone else
 * changes nothing. The server decides every request.
 */
export function allowedStatuses(
  task: Task,
  role: ProjectRoleKey | null | undefined,
  userId: string,
): readonly TaskStatus[] {
  if (managesTasks(role)) return taskStatuses;
  if (isOwnTask(task, userId) && task.status !== 'cancelled')
    return taskStatuses.filter((status) => status !== 'cancelled');
  return [];
}

/** Characters as the API counts them, not UTF-16 units. */
export function characterCount(value: string) {
  return [...value].length;
}

/** The text the API would refuse: control characters and lone surrogates. */
export function hasForbiddenCharacters(value: string, singleLine: boolean) {
  return (
    /(?![\t\n\r])[\p{Cc}\p{Surrogate}]/u.test(value) ||
    (singleLine && /[\t\n\r]/u.test(value))
  );
}

/**
 * A deadline is a day. It is stored as the last millisecond of that day in
 * this computer's time zone, so a task is overdue only once the day is over.
 */
export function deadlineFromDate(day: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day);
  if (!match) return null;
  const [, year, month, date] = match.map(Number) as [
    number,
    number,
    number,
    number,
  ];
  const end = new Date(year, month - 1, date, 23, 59, 59, 999);
  if (
    end.getFullYear() !== year ||
    end.getMonth() !== month - 1 ||
    end.getDate() !== date
  )
    return null;
  return end.toISOString();
}

/** The local day of a stored deadline, as a date field expects it. */
export function dateFromDeadline(dueAt: string | null): string {
  if (!dueAt) return '';
  const value = new Date(dueAt);
  if (Number.isNaN(value.getTime())) return '';
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

export function formatDeadline(dueAt: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(
    new Date(dueAt),
  );
}

export function formatChangeTime(recordedAt: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(recordedAt));
}

/** Overdue first, then the nearest deadline, then tasks without one. */
export function byUrgency(a: Task, b: Task) {
  if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
  if (a.dueAt && b.dueAt) return Date.parse(a.dueAt) - Date.parse(b.dueAt);
  if (a.dueAt) return -1;
  if (b.dueAt) return 1;
  return 0;
}

export function groupByStatus(tasks: readonly Task[]) {
  const groups = new Map<TaskStatus, Task[]>(
    taskStatuses.map((status) => [status, []]),
  );
  for (const task of tasks) groups.get(task.status)?.push(task);
  for (const list of groups.values()) list.sort(byUrgency);
  return groups;
}

export type MemberNames = ReadonlyMap<string, string>;

export function memberNames(members: readonly ProjectMember[]): MemberNames {
  return new Map(
    members.map((member) => [
      member.userId.toLowerCase(),
      member.displayName.trim() || 'Unnamed member',
    ]),
  );
}

/** A removed owner keeps the task; the board says so instead of a name. */
export function ownerName(assigneeId: string | null, names: MemberNames) {
  if (!assigneeId) return 'Unassigned';
  return names.get(assigneeId.toLowerCase()) ?? 'Former member';
}

function describeValue(
  field: string,
  value: unknown,
  names: MemberNames,
): string {
  if (value === null || value === undefined || value === '')
    return field === 'assigneeId' ? 'Unassigned' : 'None';
  if (field === 'status' && typeof value === 'string' && value in statusLabels)
    return statusLabels[value as TaskStatus];
  if (
    field === 'priority' &&
    typeof value === 'string' &&
    value in priorityLabels
  )
    return priorityLabels[value as TaskPriority];
  if (field === 'assigneeId' && typeof value === 'string')
    return ownerName(value, names);
  if (field === 'dueAt' && typeof value === 'string')
    return formatDeadline(value);
  return typeof value === 'string' ? value : JSON.stringify(value);
}

const fieldLabels: Record<string, string> = {
  status: 'Status',
  title: 'Title',
  description: 'Description',
  assigneeId: 'Owner',
  dueAt: 'Deadline',
  priority: 'Priority',
};

/** One line per changed field, in a fixed order, in words. */
export function describeChange(change: TaskChange, names: MemberNames) {
  const lines: { field: string; text: string; from?: string; to?: string }[] =
    [];
  if (change.changes.created) {
    lines.push({
      field: 'created',
      text: 'Created the task',
    });
    return lines;
  }
  for (const field of Object.keys(fieldLabels)) {
    const entry = change.changes[field as keyof typeof change.changes];
    if (!entry) continue;
    if (field === 'description') {
      lines.push({ field, text: 'Changed the description' });
      continue;
    }
    lines.push({
      field,
      text: fieldLabels[field]!,
      from: describeValue(field, entry.from, names),
      to: describeValue(field, entry.to, names),
    });
  }
  return lines;
}
