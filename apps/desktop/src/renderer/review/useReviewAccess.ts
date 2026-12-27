import { useCallback, useEffect, useRef, useState } from 'react';
import type { ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { useRealtime } from '../realtime/useRealtime';
import { alwaysReviews } from './review-model';

interface Access {
  projectId: string;
  allowed: boolean;
  /** Suggestions on the first page, or null when the count is unknown. */
  count: number | null;
  /** More suggestions wait beyond the first page. */
  more: boolean;
}

/**
 * Whether the account reviews, and how many suggestions wait (FR-015).
 * The Leader and Co-Leaders always review. A Member's review grant is known
 * only to the server, so the desktop reads the queue: a refusal hides the
 * reviewer sections of Insights. The server still decides every request.
 */
export function useReviewAccess(
  controller: AuthController,
  summary: ProjectSummary | null,
) {
  const projectId = summary?.project.id ?? null;
  const role = summary?.role ?? null;
  const [access, setAccess] = useState<Access | null>(null);
  const version = useRef(0);

  const read = useCallback(() => {
    if (!projectId) return;
    const current = ++version.current;
    void runProjectRequest(controller, (bridge) =>
      bridge.listReviewQueue(projectId, null),
    ).then((result) => {
      if (current !== version.current) return;
      setAccess(
        result.ok
          ? {
              projectId,
              allowed: true,
              count: result.value.items.length,
              more: result.value.nextCursor !== null,
            }
          : {
              projectId,
              // Only a refusal hides the queue from a Leader or Co-Leader;
              // a failed read keeps it, without a count.
              allowed: result.error.kind !== 'forbidden' && alwaysReviews(role),
              count: null,
              more: false,
            },
      );
    });
  }, [controller, projectId, role]);

  useEffect(() => {
    read();
    return () => {
      version.current += 1;
    };
  }, [read]);

  // A decision, a processed meeting or a changed role changes the answer.
  useRealtime(['reviews', 'members'], { projectId }, read);

  const known = access?.projectId === projectId ? access : null;
  return {
    shown: known ? known.allowed : alwaysReviews(role),
    count: known?.count ?? null,
    more: known?.more ?? false,
    refresh: read,
  };
}
