import type { Meeting } from '@tracemate/contracts';
import { useCallback, useState } from 'react';
import type { ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { useCompanionAnchors } from '../companion';
import { roleLabels } from '../meetings/labels';
import { orderMeetings } from '../meetings/meeting-fields';
import { isMeetingHost } from '../meetings/useMeetingHost';
import { DeleteMeetingDialog } from '../meetings/DeleteMeetingDialog';
import { MeetingState } from '../meetings/MeetingState';
import { StartMeetingDialog } from '../meetings/StartMeetingDialog';
import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import { runProjectRequest } from '../projects/project-requests';
import { useProjectList } from '../projects/useProjectList';
import { useRealtime } from '../realtime/useRealtime';
import { PageStrip } from '../shell/PageStrip';
import { Button, EmptyState, Icon, PageHeader, StatusIndicator } from '../ui';
import '../meetings/meetings.css';

const identify = (meeting: Meeting) => meeting.id;

export function MeetingsPage({
  controller,
  summary,
  created,
  notice,
  onOpen,
  onFinalize,
  onResults,
}: {
  controller: AuthController;
  summary: ProjectSummary;
  created?: boolean;
  /** Why the person was brought back here, such as a deleted meeting. */
  notice?: string;
  /** Opens the meeting room for a meeting in any state. */
  onOpen: (meeting: Meeting) => void;
  /** Hosts check recordings and start processing. */
  onFinalize?: (meeting: Meeting) => void;
  /** Every member reads an ended meeting's transcript and summary. */
  onResults?: (meeting: Meeting) => void;
}) {
  const { project, role } = summary;

  const read = useCallback(
    (cursor: string | null) =>
      runProjectRequest(controller, (bridge) =>
        bridge.listMeetings(project.id, cursor),
      ),
    [controller, project.id],
  );
  const { page, pending, failure, load, reload, upsert, remove } =
    useProjectList(read, identify);
  // A meeting that is created, started or ended shows at once (ADR 038).
  useRealtime(['meetings'], { projectId: project.id }, reload);
  const [starting, setStarting] = useState(false);
  // Only the Leader deletes a meeting, and never a live one (FR-048).
  const [deleting, setDeleting] = useState<Meeting | null>(null);
  const [deleted, setDeleted] = useState<string | null>(null);
  // An archived project is read-only (FR-050): no new, deleted or finalized
  // meetings.
  const archived = project.archivedAt !== null;
  const leader = role === 'leader' && !archived;
  const [openings, setOpenings] = useState(0);
  const meetings = page && orderMeetings(page.items);
  const companionAnchor = useCompanionAnchors();

  function openStart() {
    setOpenings((count) => count + 1);
    setStarting(true);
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
            {!archived && (
              <Button variant="primary" icon="plus" onClick={openStart}>
                New meeting
              </Button>
            )}
          </>
        }
      />
      <PageStrip
        actions={[
          ...(archived
            ? []
            : [
                {
                  icon: 'plus' as const,
                  label: 'New meeting',
                  primary: true,
                  onSelect: openStart,
                },
              ]),
          {
            icon: 'refresh',
            label: 'Refresh',
            loading: pending === 'refresh',
            disabled: pending === 'more',
            onSelect: () => load('refresh'),
          },
        ]}
      />
      <section className="project-section" aria-labelledby="meeting-list-title">
        <div role="status" className="meeting-live-region">
          {created && (
            <StatusIndicator tone="success">Project created.</StatusIndicator>
          )}
          {notice && !deleted && (
            <StatusIndicator tone="warning">{notice}</StatusIndicator>
          )}
          {deleted && (
            <StatusIndicator tone="success">
              Deleted <bdi dir="auto">{deleted}</bdi>.
            </StatusIndicator>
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
                archived
                  ? 'This project has no meetings.'
                  : 'Start the first meeting when the team is ready.'
              }
              action={
                archived ? undefined : (
                  <Button onClick={openStart}>New meeting</Button>
                )
              }
            />
          )}
          {!!meetings?.length && (
            <ul className="project-rows meeting-rows">
              {meetings.map((meeting) => {
                const host = isMeetingHost(controller, meeting);
                // Finalizing starts processing, a change an archived project refuses.
                const finalize = host && !archived ? onFinalize : undefined;
                const deletable = leader && meeting.status !== 'in_progress';
                const deleteButton = deletable && (
                  <Button
                    variant="ghost"
                    onClick={() => setDeleting(meeting)}
                    aria-label={`Delete ${meeting.title}`}
                  >
                    Delete
                  </Button>
                );
                return (
                  <li
                    key={meeting.id}
                    ref={companionAnchor(`card:meeting:${meeting.id}`)}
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
                        <span className="project-role">
                          {host ? 'Host' : 'Participant'}
                        </span>
                      </span>
                      <Icon name="chevron-right" />
                    </button>
                    {meeting.status === 'scheduled' && deleteButton && (
                      <div className="project-row-actions">{deleteButton}</div>
                    )}
                    {meeting.status === 'ended' &&
                      (onResults || finalize || deleteButton) && (
                        <div className="project-row-actions">
                          {onResults && (
                            <Button
                              onClick={() => onResults(meeting)}
                              aria-label={`Results of ${meeting.title}`}
                            >
                              Results
                            </Button>
                          )}
                          {finalize && (
                            <Button
                              onClick={() => finalize(meeting)}
                              aria-label={`Finalize & process ${meeting.title}`}
                            >
                              Finalize & process
                            </Button>
                          )}
                          {deleteButton}
                        </div>
                      )}
                    {meeting.status === 'in_progress' && (
                      <div className="project-row-actions">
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
                );
              })}
            </ul>
          )}
        </ProjectListFeedback>
      </section>
      {deleting && (
        <DeleteMeetingDialog
          meeting={deleting}
          controller={controller}
          onDismiss={() => setDeleting(null)}
          onDeleted={(gone) => {
            setDeleting(null);
            remove(gone.id);
            setDeleted(gone.title);
          }}
        />
      )}
      <StartMeetingDialog
        key={openings}
        open={starting}
        projectId={project.id}
        controller={controller}
        onDismiss={() => setStarting(false)}
        onStarted={(meeting) => {
          upsert(meeting);
          setStarting(false);
          onOpen(meeting);
        }}
      />
    </>
  );
}
