import { useEffect, useState, type FormEvent } from 'react';
import type { ProjectSummary } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { validateProjectName } from '../auth/validation';
import { formatDateTime, roleLabels } from '../meetings/labels';
import { newRequestId } from '../services/request-id';
import { PageHeader } from '../ui';

type ListState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; items: ProjectSummary[]; nextCursor: string | null };

export function ProjectsPage({
  controller,
  onOpen,
}: {
  controller: AuthController;
  onOpen: (project: ProjectSummary) => void;
}) {
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // One key per submission so a retry after a lost response cannot duplicate.
  const [requestId, setRequestId] = useState(newRequestId);

  useEffect(() => {
    let active = true;
    void controller
      .run((bridge) => bridge.listProjects(null))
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
  }, [controller, attempt]);

  function reload(): void {
    setList({ status: 'loading' });
    setAttempt((previous) => previous + 1);
  }

  async function loadMore(cursor: string): Promise<void> {
    setLoadingMore(true);
    const result = await controller.run((bridge) =>
      bridge.listProjects(cursor),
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

  async function create(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const problem = validateProjectName(name);
    setNameError(problem ?? null);
    setCreateError(null);
    if (problem) return;

    setCreating(true);
    const result = await controller.run((bridge) =>
      bridge.createProject({ name: name.trim(), requestId }),
    );
    setCreating(false);
    if (!result.ok) {
      setCreateError(result.error.message);
      return;
    }
    setName('');
    setRequestId(newRequestId());
    setList((previous) =>
      previous.status === 'ready'
        ? {
            ...previous,
            items: [
              result.value,
              ...previous.items.filter(
                (item) => item.project.id !== result.value.project.id,
              ),
            ],
          }
        : previous,
    );
  }

  return (
    <>
      <PageHeader
        id="projects-title"
        title="Projects"
        description="Open a project to see its meetings."
        actions={
          <button
            type="button"
            onClick={reload}
            disabled={list.status === 'loading'}
          >
            Refresh
          </button>
        }
      />
      <section className="panel" aria-labelledby="projects-title">
        {list.status === 'loading' && (
          <p className="detail" role="status">
            Loading projects…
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
            You are not in any projects yet. Create one below, or ask a project
            owner to add your email.
          </p>
        )}
        {list.status === 'ready' && list.items.length > 0 && (
          <ul className="item-list">
            {list.items.map(({ project, role }) => (
              <li key={project.id}>
                <button
                  type="button"
                  className="item"
                  onClick={() => onOpen({ project, role })}
                >
                  <span className="item-title">
                    <bdi dir="auto">{project.name}</bdi>
                  </span>
                  <span className="item-meta">
                    <span className="badge" data-role={role ?? 'unknown'}>
                      {role ? roleLabels[role] : 'Role unavailable'}
                    </span>
                    <span>Created {formatDateTime(project.createdAt)}</span>
                  </span>
                </button>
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
            {loadingMore ? 'Loading…' : 'Load more projects'}
          </button>
        )}
      </section>

      <section className="panel" aria-labelledby="create-project-title">
        <h2 id="create-project-title">Create a project</h2>
        <form
          className="form inline-form"
          onSubmit={(event) => void create(event)}
          noValidate
        >
          <label className="field">
            <span>Project name</span>
            <input
              type="text"
              value={name}
              maxLength={100}
              onChange={(event) => {
                setName(event.target.value);
                setRequestId(newRequestId());
              }}
              aria-invalid={Boolean(nameError)}
              aria-describedby={nameError ? 'project-name-error' : undefined}
            />
            {nameError && (
              <p className="field-error" id="project-name-error">
                {nameError}
              </p>
            )}
          </label>
          <button type="submit" className="primary" disabled={creating}>
            {creating ? 'Creating…' : 'Create project'}
          </button>
        </form>
        {createError && (
          <p className="form-error" role="alert">
            {createError}
          </p>
        )}
        <p className="detail">You become the owner of projects you create.</p>
      </section>
    </>
  );
}
