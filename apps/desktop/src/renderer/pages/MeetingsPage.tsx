import type { Meeting } from '@tracemate/contracts';
import { useEffect, useState } from 'react';
import type { ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { canSeeLiveStatus } from '../meetings/live-status-labels';
import {
  meetingStatusLabels,
  meetingTimeLabel,
  roleLabels,
} from '../meetings/labels';

type ListState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: Meeting[]; nextCursor: string | null };

export function MeetingsPage({
  controller,
  summary,
  onBack,
  onJoin,
  onLiveStatus,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  onBack: () => void;
  onJoin: (meeting: Meeting) => void;
  /** Owners and leaders only (Task 3.8). */
  onLiveStatus?: (meeting: Meeting) => void;
}) {
  const { project, role } = summary;
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let active = true;
    void controller
      .run((bridge) => bridge.listMeetings(project.id, null))
      .then((result) => {
        if (!active) return;
        setList(
          result.ok
            ? { status: 'ready', ...result.value }
            : { status: 'error', message: result.error.message },
        );
      });
    return () => {
      active = false;
    };
  }, [controller, project.id, attempt]);

  function reload(): void {
    setList({ status: 'loading' });
    setAttempt((previous) => previous + 1);
  }

  async function loadMore(cursor: string): Promise<void> {
    setLoadingMore(true);
    const result = await controller.run((bridge) =>
      bridge.listMeetings(project.id, cursor),
    );
    setLoadingMore(false);
    if (!result.ok) {
      setList({ status: 'error', message: result.error.message });
      return;
    }
    setList((previous) =>
      previous.status === 'ready'
        ? {
            status: 'ready',
            items: [...previous.items, ...result.value.items],
            nextCursor: result.value.nextCursor,
          }
        : previous,
    );
  }

  return (
    <section className="panel" aria-labelledby="meetings-title">
      <button type="button" className="link back" onClick={onBack}>
        ← All projects
      </button>
      <div className="panel-heading">
        <div>
          <h2 id="meetings-title">
            <bdi dir="auto">{project.name}</bdi>
          </h2>
          <p className="detail">
            Your role: {role ? roleLabels[role] : 'unavailable'}
          </p>
        </div>
        <button
          type="button"
          onClick={reload}
          disabled={list.status === 'loading'}
        >
          Refresh
        </button>
      </div>

      {list.status === 'loading' && (
        <p className="detail" role="status">
          Loading meetings…
        </p>
      )}
      {list.status === 'error' && (
        <div className="form-error" role="alert">
          <p>{list.message}</p>
          <button type="button" onClick={reload}>
            Try again
          </button>
        </div>
      )}
      {list.status === 'ready' && list.items.length === 0 && (
        <p className="empty">
          No meetings yet. Project owners and leaders schedule meetings.
        </p>
      )}
      {list.status === 'ready' && list.items.length > 0 && (
        <ul className="item-list">
          {list.items.map((meeting) => (
            <li key={meeting.id} className="item static">
              <span className="item-title">
                <bdi dir="auto">{meeting.title}</bdi>
              </span>
              <span className="item-meta">
                <span className="badge" data-meeting-status={meeting.status}>
                  {meetingStatusLabels[meeting.status]}
                </span>
                <span>{meetingTimeLabel(meeting)}</span>
              </span>
              {meeting.status === 'in_progress' ? (
                <span className="item-actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => onJoin(meeting)}
                  >
                    Join
                  </button>
                  {onLiveStatus && canSeeLiveStatus(role) && (
                    <button
                      type="button"
                      onClick={() => onLiveStatus(meeting)}
                      aria-label={`Live status for ${meeting.title}`}
                    >
                      Live status
                    </button>
                  )}
                </span>
              ) : (
                <span className="detail">
                  {meeting.status === 'scheduled'
                    ? 'You can join when it is live.'
                    : 'This meeting has ended.'}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.status === 'ready' && list.nextCursor && (
        <button
          type="button"
          disabled={loadingMore}
          onClick={() => void loadMore(list.nextCursor ?? '')}
        >
          {loadingMore ? 'Loading…' : 'Load more meetings'}
        </button>
      )}
    </section>
  );
}
