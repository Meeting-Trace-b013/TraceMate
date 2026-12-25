import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopError, DesktopResult } from '../../bridge';
import { deniesProjectAccess } from './project-requests';

type Page<T> = { items: T[]; nextCursor: string | null };
type Load = 'refresh' | 'more';

function mergeRows<T>(
  existing: T[],
  incoming: T[],
  identify: (item: T) => string,
): T[] {
  const rows = new Map(existing.map((item) => [identify(item), item]));
  for (const item of incoming) rows.set(identify(item), item);
  return [...rows.values()];
}

/** Mount each list under its project and account keys before requesting pages. */
export function useProjectList<T>(
  read: (cursor: string | null) => Promise<DesktopResult<Page<T>>>,
  identify: (item: T) => string,
) {
  const [page, setPage] = useState<Page<T> | null>(null);
  const [pending, setPending] = useState<Load | null>('refresh');
  const [failure, setFailure] = useState<{
    error: DesktopError;
    action: Load;
  } | null>(null);
  const active = useRef<object | null>(null);
  /** A change was announced while a read was running. Read again when it ends. */
  const again = useRef(false);
  const shown = useRef<Page<T> | null>(null);
  shown.current = page;

  const readPage = useCallback(
    async (action: Load, cursor: string | null, quiet = false) => {
      if (active.current) return;
      const request = {};
      active.current = request;
      const result = await read(cursor);
      if (active.current !== request) return;
      active.current = null;
      setPending(null);
      if (!result.ok) {
        const accessLost =
          deniesProjectAccess(result.error) ||
          result.error.kind === 'not-found';
        // A read the user did not ask for keeps what is on screen when it
        // fails. The next signal, or the Refresh button, tries again.
        if (quiet && !accessLost && shown.current) {
          if (again.current) {
            again.current = false;
            void readPage('refresh', null, true);
          }
          return;
        }
        if (accessLost) setPage(null);
        setFailure({
          error: result.error,
          action: accessLost ? 'refresh' : action,
        });
        return;
      }
      setFailure(null);
      setPage((previous) =>
        action === 'more' && previous
          ? {
              ...result.value,
              items: mergeRows(previous.items, result.value.items, identify),
            }
          : result.value,
      );
      if (again.current) {
        again.current = false;
        void readPage('refresh', null, true);
      }
    },
    [identify, read],
  );

  useEffect(() => {
    void readPage('refresh', null);
    return () => {
      active.current = null;
      again.current = false;
    };
  }, [readPage]);

  function load(action: Load): void {
    if (active.current) return;
    const cursor = action === 'more' ? page?.nextCursor : null;
    if (action === 'more' && !cursor) return;
    setPending(action);
    setFailure(null);
    void readPage(action, cursor ?? null);
  }

  /**
   * Reads the first page again without a spinner or an error banner, because a
   * realtime signal said the list changed (ADR 038). A change that arrives
   * while a read is running makes one more read after it.
   */
  const reload = useCallback(() => {
    if (active.current) {
      again.current = true;
      return;
    }
    void readPage('refresh', null, true);
  }, [readPage]);

  return {
    page,
    pending,
    failure,
    load,
    reload,
    upsert(item: T) {
      setPage(
        (previous) =>
          previous && {
            ...previous,
            items: mergeRows(previous.items, [item], identify),
          },
      );
    },
    /** Drops a row that no longer exists, such as a deleted meeting. */
    remove(id: string) {
      setPage(
        (previous) =>
          previous && {
            ...previous,
            items: previous.items.filter((item) => identify(item) !== id),
          },
      );
    },
    discard(error: DesktopError) {
      setPage(null);
      setFailure({ error, action: 'refresh' });
    },
  };
}
