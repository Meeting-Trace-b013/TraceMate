import type { Meeting } from '@tracemate/contracts';
import { useCallback } from 'react';
import type { ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { canSeeLiveStatus } from '../meetings/live-status-labels';
import {
  meetingStatusLabels,
  meetingTimeLabel,
  roleLabels,
} from '../meetings/labels';
import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import { runProjectRequest } from '../projects/project-requests';
import { useProjectList } from '../projects/useProjectList';
import { Button, EmptyState, PageHeader, StatusIndicator } from '../ui';

const identify = (meeting: Meeting) => meeting.id;

export function MeetingsPage({
  controller,
  summary,
  created,
  onJoin,
  onLiveStatus,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  created?: boolean;
  onJoin: (meeting: Meeting) => void;
  onLiveStatus?: (meeting: Meeting) => void;
}) {
  const { project, role } = summary;
  const read = useCallback(
    (cursor: string | null) =>
      runProjectRequest(controller, (bridge) =>
        bridge.listMeetings(project.id, cursor),
      ),
    [controller, project.id],
  );
  const { page, pending, failure, load } = useProjectList(read, identify);

  return (
    <>
      <PageHeader
        id="meetings-title"
        title={project.name}
        description={
          role ? `Your role: ${roleLabels[role]}` : 'Your role is unavailable.'
        }
        actions={
          <Button
            variant="ghost"
            icon="refresh"
            loading={pending === 'refresh'}
            disabled={pending === 'more'}
            onClick={() => load('refresh')}
          >
            Refresh
          </Button>
        }
      />
      <section className="project-section" aria-labelledby="meeting-list-title">
        {created && (
          <StatusIndicator tone="success" announce>
            Project created.
          </StatusIndicator>
        )}
        <h2 id="meeting-list-title" className="project-section-title">
          Meetings
        </h2>
        <ProjectListFeedback
          label="meetings"
          loaded={!!page}
          pending={pending}
          failure={failure}
          onLoad={load}
          nextCursor={page?.nextCursor}
        >
          {page?.items.length === 0 && (
            <EmptyState
              title="No meetings yet"
              description="Project owners and leaders schedule meetings."
            />
          )}
          {!!page?.items.length && (
            <ul className="project-rows">
              {page.items.map((meeting) => (
                <li key={meeting.id} className="project-meeting-row">
                  <div className="project-identity">
                    <strong>
                      <bdi dir="auto">{meeting.title}</bdi>
                    </strong>
                    <span className="project-meeting-meta">
                      <StatusIndicator
                        tone={
                          meeting.status === 'in_progress'
                            ? 'success'
                            : 'neutral'
                        }
                      >
                        {meetingStatusLabels[meeting.status]}
                      </StatusIndicator>
                      <span>{meetingTimeLabel(meeting)}</span>
                    </span>
                  </div>
                  {meeting.status === 'in_progress' && (
                    <div className="project-row-actions">
                      {onLiveStatus && canSeeLiveStatus(role) && (
                        <Button
                          onClick={() => onLiveStatus(meeting)}
                          aria-label={`Live status for ${meeting.title}`}
                        >
                          Live status
                        </Button>
                      )}
                      <Button variant="primary" onClick={() => onJoin(meeting)}>
                        Join
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </ProjectListFeedback>
      </section>
    </>
  );
}
