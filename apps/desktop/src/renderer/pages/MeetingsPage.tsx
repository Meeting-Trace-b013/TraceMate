import type { Meeting } from '@tracemate/contracts';
import { useCallback, useState } from 'react';
import type { ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { canSeeLiveStatus } from '../meetings/live-status-labels';
import { roleLabels } from '../meetings/labels';
import { canManageMeetings, orderMeetings } from '../meetings/meeting-fields';
import { MeetingState } from '../meetings/MeetingState';
import { ScheduleMeetingDialog } from '../meetings/ScheduleMeetingDialog';
import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import { runProjectRequest } from '../projects/project-requests';
import { useProjectList } from '../projects/useProjectList';
import { useRealtime } from '../realtime/useRealtime';
import { Button, EmptyState, Icon, PageHeader, StatusIndicator } from '../ui';
import '../meetings/meetings.css';

const identify = (meeting: Meeting) => meeting.id;

export function MeetingsPage({
  controller,
  summary,
  created,
  onOpen,
  onLiveStatus,
  onFinalize,
  onResults,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  created?: boolean;
  /** Opens the meeting room for a meeting in any state. */
  onOpen: (meeting: Meeting) => void;
  onLiveStatus?: (meeting: Meeting) => void;
  /** Owners and leaders check recordings and start processing (Task 3.21). */
  onFinalize?: (meeting: Meeting) => void;
  /** Every member reads an ended meeting's transcript and summary. */
  onResults?: (meeting: Meeting) => void;
}) {
  const { project, role } = summary;
  const manage = canManageMeetings(role);
  const read = useCallback(
    (cursor: string | null) =>
      runProjectRequest(controller, (bridge) =>
        bridge.listMeetings(project.id, cursor),
      ),
    [controller, project.id],
  );
  const { page, pending, failure, load, reload, upsert } = useProjectList(
    read,
    identify,
  );
  // A meeting that is scheduled, started or ended shows at once (ADR 038).
  useRealtime(['meetings'], { projectId: project.id }, reload);
  const [scheduling, setScheduling] = useState(false);
  const [openings, setOpenings] = useState(0);
  const [scheduled, setScheduled] = useState(false);
  const meetings = page && orderMeetings(page.items);

  function openSchedule() {
    setOpenings((count) => count + 1);
    setScheduled(false);
    setScheduling(true);
  }

  return (
    <>
      <PageHeader
        id="meetings-title"
        title={project.name}
        description={
          role ? `Your role: ${roleLabels[role]}` : 'Your role is unavailable.'
        }
        actions={
          <>
            <Button
              variant="ghost"
              icon="refresh"
              loading={pending === 'refresh'}
              disabled={pending === 'more'}
              onClick={() => load('refresh')}
            >
              Refresh
            </Button>
            {manage && (
              <Button variant="primary" icon="plus" onClick={openSchedule}>
                New meeting
              </Button>
            )}
          </>
        }
      />
      <section className="project-section" aria-labelledby="meeting-list-title">
        <div role="status" className="meeting-live-region">
          {created && !scheduled && (
            <StatusIndicator tone="success">Project created.</StatusIndicator>
          )}
          {scheduled && (
            <StatusIndicator tone="success">Meeting scheduled.</StatusIndicator>
          )}
        </div>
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
          {meetings?.length === 0 && !page?.nextCursor && (
            <EmptyState
              title="No meetings yet"
              description={
                role === 'leader'
                  ? 'Schedule the first meeting, then start it when the team is ready.'
                  : manage
                    ? 'Schedule the first meeting. The project leader starts it when the team is ready.'
                    : 'Owners and leaders schedule meetings. They appear here when they do.'
              }
              action={
                manage && <Button onClick={openSchedule}>New meeting</Button>
              }
            />
          )}
          {!!meetings?.length && (
            <ul className="project-rows meeting-rows">
              {meetings.map((meeting) => (
                <li
                  key={meeting.id}
                  className="meeting-row"
                  data-status={meeting.status}
                >
                  <button
                    type="button"
                    className="meeting-open"
                    onClick={() => onOpen(meeting)}
                  >
                    <span className="meeting-open-text">
                      <strong className="meeting-title">
                        <bdi dir="auto">{meeting.title}</bdi>
                      </strong>
                      <MeetingState meeting={meeting} />
                    </span>
                    <Icon name="chevron-right" />
                  </button>
                  {meeting.status === 'ended' &&
                    (onResults || (manage && onFinalize)) && (
                      <div className="project-row-actions">
                        {onResults && (
                          <Button
                            onClick={() => onResults(meeting)}
                            aria-label={`Results of ${meeting.title}`}
                          >
                            Results
                          </Button>
                        )}
                        {manage && onFinalize && (
                          <Button
                            onClick={() => onFinalize(meeting)}
                            aria-label={`Finalize & process ${meeting.title}`}
                          >
                            Finalize & process
                          </Button>
                        )}
                      </div>
                    )}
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
                      <Button
                        variant="primary"
                        onClick={() => onOpen(meeting)}
                        aria-label={`Join ${meeting.title}`}
                      >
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
      {manage && (
        <ScheduleMeetingDialog
          key={openings}
          open={scheduling}
          projectId={project.id}
          controller={controller}
          onDismiss={() => setScheduling(false)}
          onScheduled={(meeting) => {
            upsert(meeting);
            setScheduled(true);
            setScheduling(false);
          }}
        />
      )}
    </>
  );
}
