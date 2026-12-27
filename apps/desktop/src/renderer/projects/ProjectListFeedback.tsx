import type { ReactNode } from 'react';
import type { DesktopError } from '../../bridge';
import { Button, ErrorState, LoadingState } from '../ui';

export function ProjectListFeedback({
  label,
  loaded,
  pending,
  failure,
  onLoad,
  nextCursor,
  children,
}: {
  label:
    | 'projects'
    | 'members'
    | 'meetings'
    | 'participants'
    | 'tasks'
    | 'suggestions'
    | 'decisions and questions'
    | 'issues'
    | 'rejected items';
  loaded: boolean;
  pending: 'refresh' | 'more' | null;
  failure: { error: DesktopError; action: 'refresh' | 'more' } | null;
  onLoad: (action: 'refresh' | 'more') => void;
  nextCursor?: string | null;
  children: ReactNode;
}) {
  const failedMore = failure?.action === 'more';
  const invalidCursor = failedMore && failure.error.kind === 'invalid-input';

  return (
    <>
      {!loaded && pending && <LoadingState title={`Loading ${label}…`} />}
      {failure && !failedMore && (
        <ErrorState
          title={`Could not refresh ${label}`}
          description={failure.error.message}
          action={<Button onClick={() => onLoad('refresh')}>Try again</Button>}
        />
      )}
      {children}
      {failure && failedMore && (
        <ErrorState
          title={`Could not load more ${label}`}
          description={failure.error.message}
        />
      )}
      {nextCursor && (
        <div className="project-list-footer">
          <Button
            loading={pending === 'more'}
            disabled={pending === 'refresh'}
            onClick={() => onLoad(invalidCursor ? 'refresh' : 'more')}
          >
            {pending === 'more'
              ? `Loading ${label}…`
              : invalidCursor
                ? 'Refresh list'
                : failedMore
                  ? 'Try again'
                  : `Load more ${label}`}
          </Button>
        </div>
      )}
    </>
  );
}
