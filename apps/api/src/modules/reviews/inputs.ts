import type { JsonValue, ReviewWrite } from '@tracemate/contracts';
import { utcTimestamp } from '../meetings/inputs.js';
import { isUuid } from '../projects/authorization.js';

function hasUnsupportedCharacters(value: string) {
  return value.includes('\0') || /\p{Surrogate}/u.test(value);
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function nonemptyText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    !hasUnsupportedCharacters(value)
  );
}

// Canonical key order makes replays independent of JSON object property order.
// Validate JSONB strings before entering a transaction. A depth limit bounds
// stack use for the free-form, currently draft details object.
function canonicalJson(value: unknown, depth = 0): JsonValue | undefined {
  if (depth > 64) return;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string')
    return hasUnsupportedCharacters(value) ? undefined : value;
  if (typeof value === 'number')
    return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const entries: JsonValue[] = [];
    for (const entry of value) {
      const parsed = canonicalJson(entry, depth + 1);
      if (parsed === undefined) return;
      entries.push(parsed);
    }
    return entries;
  }
  if (object(value)) {
    const entries: [string, JsonValue][] = [];
    for (const key of Object.keys(value).sort()) {
      if (hasUnsupportedCharacters(key)) return;
      const parsed = canonicalJson(value[key], depth + 1);
      if (parsed === undefined) return;
      entries.push([key, parsed]);
    }
    return Object.fromEntries(entries);
  }
}

export function readReviewWrite(value: unknown): ReviewWrite | undefined {
  if (!object(value)) return;
  const { action, expectedRevision, reason } = value;
  if (
    typeof expectedRevision !== 'number' ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 1 ||
    (reason !== undefined && !nonemptyText(reason))
  )
    return;
  const base = {
    expectedRevision,
    ...(reason === undefined ? {} : { reason }),
  };
  const common = ['action', 'expectedRevision', 'reason'];
  if (action === 'reject') {
    if (Object.keys(value).every((key) => common.includes(key)))
      return { action, ...base };
    return;
  }
  if (action === 'approve') {
    const { duplicate, taskStatus } = value;
    if (
      !Object.keys(value).every((key) =>
        [...common, 'duplicate', 'dueAt', 'taskStatus'].includes(key),
      )
    )
      return;
    if (
      duplicate !== undefined &&
      duplicate !== 'link' &&
      duplicate !== 'separate'
    )
      return;
    if (
      taskStatus !== undefined &&
      taskStatus !== 'apply' &&
      taskStatus !== 'keep'
    )
      return;
    const dueAt =
      value.dueAt === undefined ? undefined : utcTimestamp(value.dueAt);
    // A linked item creates no task, so it has no deadline to set.
    if (value.dueAt !== undefined && (!dueAt || duplicate === 'link')) return;
    return {
      action,
      ...base,
      ...(duplicate === undefined ? {} : { duplicate }),
      ...(dueAt === undefined ? {} : { dueAt }),
      ...(taskStatus === undefined ? {} : { taskStatus }),
    };
  }
  if (
    action !== 'edit' ||
    Object.keys(value).some(
      (key) =>
        ![...common, 'title', 'details', 'evidenceSegmentIds'].includes(key),
    ) ||
    !nonemptyText(value.title)
  )
    return;
  const details = canonicalJson(value.details);
  if (!object(details)) return;
  const edit = { action, ...base, title: value.title, details } as const;
  const evidence = value.evidenceSegmentIds;
  if (evidence === undefined) return edit;
  if (!Array.isArray(evidence) || !evidence.every(isUuid)) return;
  const evidenceSegmentIds = evidence.map((id) => id.toLowerCase());
  if (new Set(evidenceSegmentIds).size !== evidenceSegmentIds.length) return;
  return { ...edit, evidenceSegmentIds };
}
