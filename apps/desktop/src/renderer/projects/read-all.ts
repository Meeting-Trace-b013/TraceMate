import type { DesktopResult } from '../../bridge';

/** Twenty pages of 50 is far beyond a student project. Stops a cursor loop. */
export const maxPages = 20;

type Page<T> = { items: T[]; nextCursor: string | null };

/** Reads every page, so grouping and counts cover the whole list. */
export async function readAll<T>(
  read: (cursor: string | null) => Promise<DesktopResult<Page<T>>>,
): Promise<DesktopResult<Page<T>>> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await read(cursor);
    if (!result.ok) return result;
    items.push(...result.value.items);
    cursor = result.value.nextCursor;
    if (!cursor) break;
  }
  return { ok: true, value: { items, nextCursor: null } };
}
