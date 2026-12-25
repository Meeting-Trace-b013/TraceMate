import type { Project } from '@tracemate/contracts';
import { useCallback, useRef, useState } from 'react';
import type { ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { formatProjectDate } from '../projects/project-fields';
import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import { runProjectRequest } from '../projects/project-requests';
import { useProjectList } from '../projects/useProjectList';
import { useRealtime } from '../realtime/useRealtime';
import { PageStrip } from '../shell/PageStrip';
import { Button, EmptyState, Icon, PageHeader, StatusIndicator } from '../ui';
import '../projects/projects.css';

const identify = (item: ProjectSummary) => item.project.id;

/**
 * The archived projects the account leads (FR-050). Only their Leader sees
 * them. Each opens read-only, or is reopened for all its members.
 */
export function ArchivedProjectsPage({
  controller,
  onOpen,
  onReopened,
}: {
  controller: AuthController;
  onOpen: (project: ProjectSummary) => void;
  onReopened: (project: ProjectSummary) => void;
}) {
  const read = useCallback(
    (cursor: string | null) =>
      runProjectRequest(controller, (bridge) =>
        bridge.listArchivedProjects(cursor),
      ),
    [controller],
  );
  const { page, pending, failure, load, reload, remove } = useProjectList(
    read,
    identify,
  );
  useRealtime(['projects', 'members'], {}, reload);
  const [reopening, setReopening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const projects = page?.items.toSorted(
    (a, b) =>
      Date.parse(b.project.archivedAt ?? b.project.createdAt) -
      Date.parse(a.project.archivedAt ?? a.project.createdAt),
  );

  async function reopen({ project, role }: ProjectSummary) {
    if (sending.current) return;
    sending.current = true;
    setReopening(project.id);
    setError(null);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.reopenProject(project.id),
    );
    sending.current = false;
    setReopening(null);
    if (result.ok) {
      remove(project.id);
      onReopened({ project: result.value, role });
    } else setError(result.error.message);
  }

  return (
    <>
      <PageHeader
        id="archived-projects-title"
        title="Archived projects"
        description="Only you see these, as their Leader. They are read-only until you reopen them."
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
      <PageStrip
        actions={[
          {
            icon: 'refresh',
            label: 'Refresh',
            loading: pending === 'refresh',
            disabled: pending === 'more',
            onSelect: () => load('refresh'),
          },
        ]}
      />
      <section
        className="project-section"
        aria-labelledby="archived-projects-title"
      >
        {error && (
          <StatusIndicator tone="danger" announce>
            {error}
          </StatusIndicator>
        )}
        <ProjectListFeedback
          label="projects"
          loaded={!!page}
          pending={pending}
          failure={failure}
          onLoad={load}
          nextCursor={page?.nextCursor}
        >
          {projects?.length === 0 && !page?.nextCursor && (
            <EmptyState
              title="No archived projects"
              description="A project you archive from its Settings shows here."
            />
          )}
          {projects && projects.length > 0 && (
            <ul className="project-rows">
              {projects.map((summary) => (
                <ArchivedRow
                  key={summary.project.id}
                  project={summary.project}
                  reopening={reopening === summary.project.id}
                  busy={reopening !== null}
                  onOpen={() => onOpen(summary)}
                  onReopen={() => void reopen(summary)}
                />
              ))}
            </ul>
          )}
        </ProjectListFeedback>
      </section>
    </>
  );
}

function ArchivedRow({
  project,
  reopening,
  busy,
  onOpen,
  onReopen,
}: {
  project: Project;
  reopening: boolean;
  busy: boolean;
  onOpen: () => void;
  onReopen: () => void;
}) {
  return (
    <li className="project-archived-row">
      <button type="button" className="project-open" onClick={onOpen}>
        <span className="project-glyph">
          <Icon name="projects" />
        </span>
        <span className="project-identity">
          <strong className="item-title">
            <bdi dir="auto">{project.name}</bdi>
          </strong>
          {project.archivedAt && (
            <time dateTime={project.archivedAt}>
              Archived {formatProjectDate(project.archivedAt)}
            </time>
          )}
        </span>
        <span className="project-role">Read-only</span>
        <Icon name="chevron-right" />
      </button>
      <Button
        loading={reopening}
        disabled={busy && !reopening}
        onClick={onReopen}
      >
        {reopening ? 'Reopening…' : 'Reopen'}
      </Button>
    </li>
  );
}
