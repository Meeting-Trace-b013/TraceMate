import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import type { ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { validateProjectName } from '../auth/validation';
import { roleLabels } from '../meetings/labels';
import { formatProjectDate, submissionKey } from '../projects/project-fields';
import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import { runProjectRequest } from '../projects/project-requests';
import { useProjectList } from '../projects/useProjectList';
import { useRealtime } from '../realtime/useRealtime';
import { PageStrip } from '../shell/PageStrip';
import {
  Button,
  Dialog,
  EmptyState,
  FormField,
  Icon,
  Input,
  PageHeader,
  StatusIndicator,
} from '../ui';
import '../projects/projects.css';

const identify = (item: ProjectSummary) => item.project.id;

export function ProjectsPage({
  controller,
  notice,
  onOpen,
  onCreated,
  onOpenArchived,
}: {
  controller: AuthController;
  /** Why the open project was closed, when it was. */
  notice?: string | null;
  onOpen: (project: ProjectSummary) => void;
  onCreated: (project: ProjectSummary) => void;
  /** Opens the archived projects the account leads (FR-050). */
  onOpenArchived: () => void;
}) {
  const read = useCallback(
    (cursor: string | null) =>
      runProjectRequest(controller, (bridge) => bridge.listProjects(cursor)),
    [controller],
  );
  const { page, pending, failure, load, reload } = useProjectList(
    read,
    identify,
  );
  // A project you are added to, or a role that changes, shows at once. So does
  // a project that is created on another of your devices (ADR 038).
  const archived = useLeadsArchived(controller);
  useRealtime(['projects', 'members'], {}, () => {
    reload();
    archived.recheck();
  });
  const [open, setOpen] = useState(false);
  const projects = page?.items.toSorted(
    (a, b) => Date.parse(b.project.createdAt) - Date.parse(a.project.createdAt),
  );

  return (
    <>
      <PageHeader
        id="projects-title"
        title="Projects"
        description={
          notice ? (
            <StatusIndicator tone="warning" announce>
              {notice}
            </StatusIndicator>
          ) : undefined
        }
        actions={
          <>
            {archived.shown && (
              <Button variant="ghost" icon="archive" onClick={onOpenArchived}>
                Archived projects
              </Button>
            )}
            <Button
              variant="ghost"
              icon="refresh"
              loading={pending === 'refresh'}
              disabled={pending === 'more'}
              onClick={() => load('refresh')}
            >
              Refresh
            </Button>
            <Button variant="primary" icon="plus" onClick={() => setOpen(true)}>
              New project
            </Button>
          </>
        }
      />
      <PageStrip
        actions={[
          {
            icon: 'plus',
            label: 'New project',
            primary: true,
            onSelect: () => setOpen(true),
          },
          {
            icon: 'refresh',
            label: 'Refresh',
            loading: pending === 'refresh',
            disabled: pending === 'more',
            onSelect: () => load('refresh'),
          },
          ...(archived.shown
            ? [
                {
                  icon: 'archive' as const,
                  label: 'Archived projects',
                  onSelect: onOpenArchived,
                },
              ]
            : []),
        ]}
      />
      <section className="project-section" aria-labelledby="projects-title">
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
              title="No projects yet"
              description="Create a project or ask a Leader or Co-Leader to add your registered email."
            />
          )}
          {projects && projects.length > 0 && (
            <ul className="project-rows">
              {projects.map(({ project, role }) => (
                <li key={project.id}>
                  <button
                    type="button"
                    className="project-open"
                    onClick={() => onOpen({ project, role })}
                  >
                    <span className="project-glyph">
                      <Icon name="projects" />
                    </span>
                    <span className="project-identity">
                      <strong className="item-title">
                        <bdi dir="auto">{project.name}</bdi>
                      </strong>
                      <time dateTime={project.createdAt}>
                        Created {formatProjectDate(project.createdAt)}
                      </time>
                    </span>
                    <span
                      className="project-role"
                      data-role={role ?? undefined}
                    >
                      {role ? roleLabels[role] : 'Role unavailable'}
                    </span>
                    <Icon name="chevron-right" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </ProjectListFeedback>
      </section>
      <CreateProjectDialog
        open={open}
        onDismiss={() => setOpen(false)}
        controller={controller}
        onCreated={onCreated}
      />
    </>
  );
}

/**
 * Whether the account leads any archived project, so the link to them shows
 * only when there is something behind it (FR-050). A failed read hides it.
 */
function useLeadsArchived(controller: AuthController) {
  const [shown, setShown] = useState(false);
  const [check, setCheck] = useState(0);
  useEffect(() => {
    let current = true;
    void runProjectRequest(controller, (bridge) =>
      bridge.listArchivedProjects(null),
    ).then((result) => {
      if (current) setShown(result.ok && result.value.items.length > 0);
    });
    return () => {
      current = false;
    };
  }, [controller, check]);
  const recheck = useCallback(() => setCheck((count) => count + 1), []);
  return { shown, recheck };
}

function CreateProjectDialog({
  open,
  onDismiss,
  controller,
  onCreated,
}: {
  open: boolean;
  onDismiss: () => void;
  controller: AuthController;
  onCreated: (summary: ProjectSummary) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const sending = useRef(false);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    setError(undefined);
    const problem = validateProjectName(name);
    setNameError(problem);
    if (problem) {
      input.current?.focus();
      return;
    }

    const normalized = name.trim();
    attempt.current = submissionKey(attempt.current, normalized);
    const requestId = attempt.current.key;
    sending.current = true;
    setSaving(true);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.createProject({ name: normalized, requestId }),
    );
    sending.current = false;
    setSaving(false);
    if (result.ok) {
      onCreated(result.value);
    } else if (result.error.kind === 'invalid-input') {
      setNameError(result.error.message);
      input.current?.focus();
    } else {
      if (result.error.code === 'idempotency_key_conflict')
        attempt.current = null;
      setError(result.error.message);
    }
  }

  return (
    <Dialog
      open={open}
      title="Create project"
      description="You’ll be the Leader and can add team members."
      initialFocus={input}
      dismissDisabled={saving}
      onDismiss={onDismiss}
    >
      <form
        className="project-form"
        noValidate
        onSubmit={(event) => void create(event)}
      >
        <FormField
          label="Project name"
          error={nameError && <span role="alert">{nameError}</span>}
          required
        >
          {(field) => (
            <Input
              {...field}
              ref={input}
              name="name"
              autoComplete="off"
              value={name}
              readOnly={saving}
              onChange={(event) => {
                setName(event.target.value);
                setNameError(undefined);
                setError(undefined);
              }}
            />
          )}
        </FormField>
        {error && (
          <p className="tm-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="project-form-actions">
          <Button disabled={saving} onClick={onDismiss}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            {saving ? 'Creating…' : 'Create project'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
