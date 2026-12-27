import type {
  ExtractionTypeKey,
  TaskCreate,
  TaskPriority,
  TaskStatus,
  TaskUpdate,
} from '@tracemate/contracts';
import { utcTimestamp } from '../meetings/inputs.js';
import { isUuid } from '../projects/authorization.js';
import { nonemptyText } from '../reviews/inputs.js';

export const maxTaskTitleLength = 200;
export const maxTaskDescriptionLength = 4000;
export const maxTaskNoteLength = 1000;

export const taskStatuses: readonly TaskStatus[] = [
  'todo',
  'in_progress',
  'blocked',
  'done',
  'cancelled',
];
export const taskPriorities: readonly TaskPriority[] = [
  'low',
  'medium',
  'high',
];

const extractionTypes: readonly ExtractionTypeKey[] = [
  'task',
  'decision',
  'agreement',
  'problem',
  'question',
  'progress',
];

/**
 * Reads `types=decision,question`. Null means every type (no parameter), and
 * undefined an invalid list.
 */
export function readItemTypes(
  value: unknown,
): ExtractionTypeKey[] | null | undefined {
  if (value === undefined) return null;
  if (typeof value !== 'string') return undefined;
  const types = value.split(',') as ExtractionTypeKey[];
  return types.every((type) => extractionTypes.includes(type)) &&
    new Set(types).size === types.length
    ? types
    : undefined;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function only(value: Record<string, unknown>, keys: readonly string[]) {
  return Object.keys(value).every((key) => keys.includes(key));
}

/** Trimmed text within a limit, counted in characters, or undefined. */
function text(value: unknown, limit: number): string | undefined {
  if (!nonemptyText(value)) return;
  const trimmed = value.trim();
  // Control characters other than line breaks and tabs, and lone surrogates,
  // never belong in task text. A title is also one line (see below).
  if (/(?![\t\n\r])[\p{Cc}\p{Surrogate}]/u.test(trimmed)) return;
  return [...trimmed].length <= limit ? trimmed : undefined;
}

function title(value: unknown): string | undefined {
  const read = text(value, maxTaskTitleLength);
  return read && !/[\n\r\t]/u.test(read) ? read : undefined;
}

/** `undefined` means invalid; `null` clears the field. */
function nullable<T>(
  value: unknown,
  read: (value: unknown) => T | undefined,
): T | null | undefined {
  return value === null ? null : read(value);
}

const description = (value: unknown) =>
  nullable(value, (entry) => text(entry, maxTaskDescriptionLength));
const assignee = (value: unknown) =>
  nullable(value, (entry) => (isUuid(entry) ? entry.toLowerCase() : undefined));
const deadline = (value: unknown) => nullable(value, utcTimestamp);
const priority = (value: unknown) =>
  nullable(value, (entry) =>
    taskPriorities.includes(entry as TaskPriority)
      ? (entry as TaskPriority)
      : undefined,
  );

const optionalFields = [
  'description',
  'assigneeId',
  'dueAt',
  'priority',
] as const;

/**
 * Reads the optional task fields present in `value`. Returns undefined when
 * any present field is invalid, so a bad value is never silently dropped.
 */
function readOptional(value: Record<string, unknown>) {
  const readers = {
    description,
    assigneeId: assignee,
    dueAt: deadline,
    priority,
  };
  const fields: Partial<Pick<TaskCreate, (typeof optionalFields)[number]>> = {};
  for (const key of optionalFields) {
    if (!(key in value)) continue;
    const read = readers[key](value[key]);
    if (read === undefined) return;
    Object.assign(fields, { [key]: read });
  }
  return fields;
}

export function readTaskCreate(value: unknown): TaskCreate | undefined {
  if (!object(value) || !only(value, ['title', ...optionalFields])) return;
  const name = title(value.title);
  if (!name) return;
  const fields = readOptional(value);
  if (!fields) return;
  return { title: name, ...fields };
}

export function readTaskUpdate(value: unknown): TaskUpdate | undefined {
  if (
    !object(value) ||
    !only(value, [
      'expectedRevision',
      'status',
      'title',
      'note',
      ...optionalFields,
    ])
  )
    return;
  const { expectedRevision } = value;
  if (
    typeof expectedRevision !== 'number' ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 1
  )
    return;
  const update: TaskUpdate = { expectedRevision };
  if ('status' in value) {
    if (!taskStatuses.includes(value.status as TaskStatus)) return;
    update.status = value.status as TaskStatus;
  }
  if ('title' in value) {
    const name = title(value.title);
    if (!name) return;
    update.title = name;
  }
  if ('note' in value) {
    const note = text(value.note, maxTaskNoteLength);
    if (!note) return;
    update.note = note;
  }
  const fields = readOptional(value);
  if (!fields) return;
  Object.assign(update, fields);
  // A note alone changes nothing, so it is not an update.
  const changes = Object.keys(update).filter(
    (key) => key !== 'expectedRevision' && key !== 'note',
  );
  return changes.length ? update : undefined;
}

/** `?mine=true&includeCancelled=true`. Anything other than the words is refused. */
export function readFlag(value: unknown): boolean | undefined {
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
}
