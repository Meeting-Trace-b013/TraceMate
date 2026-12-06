import type {
  MemberAddByEmail,
  MemberUpsert,
  ProjectAiSettings,
  ProjectCreate,
} from '@tracemate/contracts';
import { normalizeEmail } from '../auth/inputs.js';
import { isUuid } from './authorization.js';
import { isProjectRole } from './capabilities.js';

export const pageSize = 50;
export const maxVocabularyEntries = 200;
export const maxVocabularyLength = 100;
export const maxProjectNameLength = 100;

const speechLanguages = ['arabic', 'english', 'mixed', 'auto'] as const;
const summaryLanguages = ['meeting_language', 'arabic', 'english'] as const;
const controlCharacters = /\p{Cc}/u;
const unpairedSurrogate = /\p{Surrogate}/u;
const idempotencyKeyFormat = /^[ -~]{1,128}$/u;

function asObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

function hasExactly(fields: Record<string, unknown>, names: string[]) {
  const keys = Object.keys(fields);
  return keys.length === names.length && names.every((n) => n in fields);
}

function isText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    [...value].length <= maxLength &&
    !controlCharacters.test(value)
  );
}

export function readIdempotencyKey(value: unknown): string | undefined {
  return typeof value === 'string' && idempotencyKeyFormat.test(value)
    ? value
    : undefined;
}

export function readProjectCreate(value: unknown): ProjectCreate | undefined {
  const fields = asObject(value);
  if (!fields || !hasExactly(fields, ['name'])) return;
  const name = typeof fields.name === 'string' ? fields.name.trim() : '';
  if (isText(name, maxProjectNameLength)) return { name };
}

export function readMemberAdd(value: unknown): MemberAddByEmail | undefined {
  const fields = asObject(value);
  if (!fields || !hasExactly(fields, ['email', 'roleKey'])) return;
  const email = normalizeEmail(fields.email);
  if (email && isProjectRole(fields.roleKey)) {
    return { email, roleKey: fields.roleKey };
  }
}

export function readMemberUpsert(value: unknown): MemberUpsert | undefined {
  const fields = asObject(value);
  if (!fields || !hasExactly(fields, ['roleKey'])) return;
  if (isProjectRole(fields.roleKey)) return { roleKey: fields.roleKey };
}

export type AiSettingsResult =
  | { kind: 'valid'; settings: ProjectAiSettings }
  | { kind: 'malformed' }
  | { kind: 'invalid_vocabulary' };

export function readAiSettings(value: unknown): AiSettingsResult {
  const fields = asObject(value);
  if (
    !fields ||
    !hasExactly(fields, ['speechLanguage', 'summaryLanguage', 'vocabulary'])
  ) {
    return { kind: 'malformed' };
  }
  const { speechLanguage, summaryLanguage, vocabulary } = fields;
  if (
    !speechLanguages.some((language) => language === speechLanguage) ||
    !summaryLanguages.some((language) => language === summaryLanguage) ||
    !Array.isArray(vocabulary) ||
    vocabulary.some((entry) => typeof entry !== 'string')
  ) {
    return { kind: 'malformed' };
  }

  const entries = (vocabulary as string[]).map((entry) => entry.trim());
  if (
    entries.length > maxVocabularyEntries ||
    entries.some(
      (entry) =>
        unpairedSurrogate.test(entry) || !isText(entry, maxVocabularyLength),
    ) ||
    new Set(entries).size !== entries.length
  ) {
    return { kind: 'invalid_vocabulary' };
  }
  return {
    kind: 'valid',
    settings: {
      speechLanguage: speechLanguage as ProjectAiSettings['speechLanguage'],
      summaryLanguage: summaryLanguage as ProjectAiSettings['summaryLanguage'],
      vocabulary: entries,
    },
  };
}

/** The cursor is the last ID of the previous page. The query supplies scope. */
export function encodeCursor(id: string): string {
  return Buffer.from(id, 'utf8').toString('base64url');
}

export function decodeCursor(value: unknown): string | null | undefined {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const id = Buffer.from(value, 'base64url').toString('utf8');
  return isUuid(id) && encodeCursor(id) === value ? id : undefined;
}
