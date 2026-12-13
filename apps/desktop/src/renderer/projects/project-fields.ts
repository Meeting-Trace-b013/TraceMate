import type { AssignableProjectRole } from '../../bridge';
import { newRequestId } from '../services/request-id';

export const assignableRoles: readonly AssignableProjectRole[] = [
  'member',
  'leader',
  'reviewer',
];

export function normalizeMemberEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function validateMemberEmail(email: string): string | undefined {
  if (!email) return 'Enter the email address of a registered account.';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
    return 'Enter a valid email address, such as name@example.com.';
  }
}

export function parseVocabulary(
  text: string,
): { entries: string[]; error?: never } | { error: string; entries?: never } {
  const entries = text
    .split(/\r?\n/u)
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length > 200)
    return { error: 'Use up to 200 vocabulary entries.' };
  const seen = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    const position = index + 1;
    if ([...entry].length > 100) {
      return { error: `Entry ${position} must be 100 characters or fewer.` };
    }
    if (/[\p{Cc}\p{Surrogate}]/u.test(entry)) {
      return {
        error: `Remove control or invalid characters from entry ${position}.`,
      };
    }
    if (seen.has(entry))
      return {
        error: `Entry ${position} is a duplicate. Remove it and try again.`,
      };
    seen.add(entry);
  }
  return { entries };
}

/** Keep the same key while retrying the same normalized submission. */
export function submissionKey(
  attempt: { body: string; key: string } | null,
  body: string,
) {
  return attempt?.body === body ? attempt : { body, key: newRequestId() };
}

export function formatProjectDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(
    new Date(value),
  );
}
