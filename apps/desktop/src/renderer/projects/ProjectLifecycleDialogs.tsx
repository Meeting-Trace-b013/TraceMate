import type { Project } from '@tracemate/contracts';
import { useRef, useState } from 'react';
import type { AuthController } from '../auth/auth-controller';
import { Button, Dialog, FormField, Input } from '../ui';
import { runProjectRequest } from './project-requests';

/**
 * Confirms archiving a project (FR-050). Nothing is lost: the project keeps
 * its history, becomes read-only and only its Leader sees it. It starts on
 * the safe choice, keeping the project open.
 */
export function ArchiveProjectDialog({
  project,
  controller,
  onArchived,
  onDismiss,
}: {
  project: Project;
  controller: AuthController;
  onArchived: (project: Project) => void;
  onDismiss: () => void;
}) {
  const keepButton = useRef<HTMLButtonElement>(null);
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function archive() {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setError(null);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.archiveProject(project.id),
    );
    sending.current = false;
    setPending(false);
    if (result.ok) onArchived(result.value);
    else setError(result.error.message);
  }

  return (
    <Dialog
      open
      title="Archive this project?"
      description="Every meeting, recording, transcript and task is kept. The project becomes read-only and members no longer see it. Only you can open it, under Archived projects, and reopen it."
      initialFocus={keepButton}
      dismissDisabled={pending}
      onDismiss={onDismiss}
    >
      <p className="project-dialog-subject">
        <bdi dir="auto">{project.name}</bdi>
      </p>
      {error && (
        <p className="tm-field-error project-dialog-error" role="alert">
          {error}
        </p>
      )}
      <div className="project-dialog-actions">
        <Button ref={keepButton} disabled={pending} onClick={onDismiss}>
          Keep open
        </Button>
        <Button
          variant="primary"
          loading={pending}
          onClick={() => void archive()}
        >
          {pending ? 'Archiving…' : 'Archive project'}
        </Button>
      </div>
    </Dialog>
  );
}

/**
 * Confirms deleting a project with everything in it (FR-050). The Leader
 * types the project's name first, because nothing can bring it back.
 */
export function DeleteProjectDialog({
  project,
  controller,
  onDeleted,
  onDismiss,
}: {
  project: Project;
  controller: AuthController;
  onDeleted: (project: Project) => void;
  onDismiss: () => void;
}) {
  const nameInput = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const [typed, setTyped] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The exact name, as the list shows it. Spaces around it do not count.
  const confirmed = typed.trim() === project.name;

  async function remove() {
    if (!confirmed || sending.current) return;
    sending.current = true;
    setPending(true);
    setError(null);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.deleteProject(project.id),
    );
    sending.current = false;
    setPending(false);
    // Already gone counts as done: it was deleted a moment earlier.
    if (result.ok || result.error.kind === 'gone') onDeleted(project);
    else setError(result.error.message);
  }

  return (
    <Dialog
      open
      title="Delete this project?"
      description="This permanently deletes, for everyone, every meeting with its recordings, transcript and summary, every task and the member list. It cannot be undone."
      initialFocus={nameInput}
      dismissDisabled={pending}
      onDismiss={onDismiss}
    >
      <form
        className="project-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void remove();
        }}
      >
        <FormField
          label={
            <>
              Type <bdi dir="auto">{project.name}</bdi> to confirm
            </>
          }
          error={
            error && (
              <span role="alert" className="project-dialog-error">
                {error}
              </span>
            )
          }
        >
          {(field) => (
            <Input
              {...field}
              ref={nameInput}
              name="confirmName"
              dir="auto"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              readOnly={pending}
              onChange={(event) => {
                setTyped(event.target.value);
                setError(null);
              }}
            />
          )}
        </FormField>
        <div className="project-dialog-actions">
          <Button disabled={pending} onClick={onDismiss}>
            Keep project
          </Button>
          <Button
            type="submit"
            variant="danger"
            disabled={!confirmed}
            loading={pending}
          >
            {pending ? 'Deleting…' : 'Delete project'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
