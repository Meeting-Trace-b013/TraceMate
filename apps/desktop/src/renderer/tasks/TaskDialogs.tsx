import type {
  ProjectMember,
  Task,
  TaskChange,
  TaskPriority,
  TaskStatus,
} from '@tracemate/contracts';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import type {
  DesktopError,
  DesktopResult,
  UpdateTaskInput,
} from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { textDirection } from '../language/text-direction';
import { submissionKey } from '../projects/project-fields';
import {
  deniesProjectAccess,
  runProjectRequest,
} from '../projects/project-requests';
import {
  Badge,
  Button,
  Dialog,
  FormField,
  Input,
  LoadingState,
  Select,
} from '../ui';
import {
  characterCount,
  dateFromDeadline,
  deadlineFromDate,
  describeChange,
  formatChangeTime,
  formatDeadline,
  hasForbiddenCharacters,
  maxDescriptionLength,
  maxNoteLength,
  maxTitleLength,
  ownerName,
  priorityLabels,
  statusLabels,
  taskPriorities,
  type MemberNames,
} from './task-model';

/** What a dialog reports when its request does not go through. */
export interface TaskOutcome {
  onSaved: (task: Task) => void;
  /** The task changed on the server since it was shown (409). */
  onStale: () => void;
  onAccessLost: (error: DesktopError) => void;
}

type Attempt = { body: string; key: string } | null;

/** Sends a request once per body, reusing its key on a retry. */
function useSubmission() {
  const attempt = useRef<Attempt>(null);
  return {
    key(body: unknown) {
      attempt.current = submissionKey(attempt.current, JSON.stringify(body));
      return attempt.current.key;
    },
    reset() {
      attempt.current = null;
    },
  };
}

/** Tells a caller what a refused task request means for the board. */
export function handleFailure(
  error: DesktopError,
  outcome: Omit<TaskOutcome, 'onSaved'>,
  submission: { reset(): void },
  show: (message: string) => void,
) {
  if (error.code === 'revision_conflict') {
    outcome.onStale();
    return;
  }
  if (deniesProjectAccess(error) && error.kind !== 'forbidden') {
    outcome.onAccessLost(error);
    return;
  }
  if (error.code === 'idempotency_key_conflict') submission.reset();
  show(error.message);
}

const noteHelp = `Optional. Up to ${maxNoteLength} characters, saved in the task history.`;

function noteProblem(note: string) {
  const trimmed = note.trim();
  if (characterCount(trimmed) > maxNoteLength)
    return `Use at most ${maxNoteLength} characters.`;
  if (hasForbiddenCharacters(trimmed, false))
    return 'Remove the control characters from the note.';
}

/** Moves a task to another state, with an optional note (FR-030). */
export function StatusDialog({
  task,
  allowed,
  controller,
  outcome,
  onDismiss,
}: {
  task: Task;
  allowed: readonly TaskStatus[];
  controller: AuthController;
  outcome: TaskOutcome;
  onDismiss: () => void;
}) {
  const [status, setStatus] = useState<TaskStatus>(task.status);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const first = useRef<HTMLInputElement>(null);
  const submission = useSubmission();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || status === task.status) return;
    const problem = noteProblem(note);
    setNoteError(problem);
    if (problem) return;
    const trimmed = note.trim();
    const body: Omit<UpdateTaskInput, 'requestId'> = {
      expectedRevision: task.revision,
      status,
      ...(trimmed ? { note: trimmed } : {}),
    };
    const requestId = submission.key(body);
    sending.current = true;
    setSaving(true);
    setError(undefined);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.updateTask(task.id, { ...body, requestId }),
    );
    sending.current = false;
    setSaving(false);
    if (result.ok) {
      submission.reset();
      outcome.onSaved(result.value);
      return;
    }
    handleFailure(result.error, outcome, submission, setError);
  }

  return (
    <Dialog
      open
      title="Change status"
      description={
        <>
          <bdi dir={textDirection(task.title)}>{task.title}</bdi> is{' '}
          {statusLabels[task.status].toLowerCase()}.
        </>
      }
      initialFocus={first}
      dismissDisabled={saving}
      onDismiss={onDismiss}
    >
      <form
        className="project-form"
        noValidate
        onSubmit={(event) => void save(event)}
      >
        <fieldset className="task-status-choices" disabled={saving}>
          <legend className="tm-label">New status</legend>
          {allowed.map((choice, index) => (
            <label key={choice} className="task-status-choice">
              <input
                ref={
                  choice === task.status ||
                  (index === 0 && !allowed.includes(task.status))
                    ? first
                    : undefined
                }
                type="radio"
                name="status"
                value={choice}
                checked={status === choice}
                onChange={() => {
                  setStatus(choice);
                  setError(undefined);
                }}
              />
              <span>
                {statusLabels[choice]}
                {choice === task.status && (
                  <span className="task-meta"> (now)</span>
                )}
              </span>
            </label>
          ))}
        </fieldset>
        <FormField
          label="Note"
          description={noteHelp}
          error={noteError && <span role="alert">{noteError}</span>}
        >
          {(field) => (
            <textarea
              {...field}
              className="tm-textarea"
              name="note"
              rows={3}
              dir="auto"
              readOnly={saving}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
                setNoteError(undefined);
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
          <Button
            type="submit"
            variant="primary"
            loading={saving}
            disabled={status === task.status}
          >
            {saving ? 'Saving…' : 'Save status'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

interface TaskForm {
  title: string;
  description: string;
  assigneeId: string;
  deadline: string;
  priority: TaskPriority | '';
}

function formOf(task: Task | null): TaskForm {
  return {
    title: task?.title ?? '',
    description: task?.description ?? '',
    assigneeId: task?.assigneeId?.toLowerCase() ?? '',
    deadline: dateFromDeadline(task?.dueAt ?? null),
    priority: task?.priority ?? '',
  };
}

type FormErrors = Partial<
  Record<'title' | 'description' | 'deadline' | 'owner', string>
>;

function validate(form: TaskForm): FormErrors {
  const errors: FormErrors = {};
  const title = form.title.trim();
  if (!title) errors.title = 'Enter a title.';
  else if (characterCount(title) > maxTitleLength)
    errors.title = `Use at most ${maxTitleLength} characters.`;
  else if (hasForbiddenCharacters(title, true))
    errors.title = 'Use one line without control characters.';
  const description = form.description.trim();
  if (characterCount(description) > maxDescriptionLength)
    errors.description = `Use at most ${maxDescriptionLength} characters.`;
  else if (hasForbiddenCharacters(description, false))
    errors.description = 'Remove the control characters.';
  if (form.deadline && !deadlineFromDate(form.deadline))
    errors.deadline = 'Choose a valid date.';
  return errors;
}

/** The fields the form would send, in the API's terms. */
function valuesOf(form: TaskForm) {
  return {
    title: form.title.trim(),
    description: form.description.trim() || null,
    assigneeId: form.assigneeId || null,
    dueAt: form.deadline ? deadlineFromDate(form.deadline) : null,
    priority: form.priority || null,
  };
}

/**
 * Creates a task or edits one (FR-016). Only the Leader and Co-Leaders see
 * it. An edit sends only the fields that changed, against the shown revision.
 */
export function TaskFormDialog({
  task,
  projectId,
  members,
  controller,
  outcome,
  onDismiss,
}: {
  task: Task | null;
  projectId: string;
  members: readonly ProjectMember[];
  controller: AuthController;
  outcome: TaskOutcome;
  onDismiss: () => void;
}) {
  const [form, setForm] = useState(() => formOf(task));
  const [errors, setErrors] = useState<FormErrors>({});
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const submission = useSubmission();
  const initial = useRef(valuesOf(formOf(task)));
  const values = valuesOf(form);
  const changed = (Object.keys(values) as (keyof typeof values)[]).filter(
    (key) => values[key] !== initial.current[key],
  );
  const ownerMissing =
    !!form.assigneeId &&
    !members.some((member) => member.userId.toLowerCase() === form.assigneeId);

  function update(next: Partial<TaskForm>) {
    setForm((previous) => ({ ...previous, ...next }));
    setError(undefined);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || (task && !changed.length)) return;
    const problems = validate(form);
    setErrors(problems);
    if (Object.keys(problems).length) {
      if (problems.title) titleInput.current?.focus();
      return;
    }
    sending.current = true;
    setSaving(true);
    setError(undefined);
    let result: DesktopResult<Task>;
    if (task) {
      const body: Omit<UpdateTaskInput, 'requestId'> = {
        expectedRevision: task.revision,
        ...Object.fromEntries(changed.map((key) => [key, values[key]])),
      };
      const requestId = submission.key(body);
      result = await runProjectRequest(controller, (bridge) =>
        bridge.updateTask(task.id, { ...body, requestId }),
      );
    } else {
      const requestId = submission.key(values);
      result = await runProjectRequest(controller, (bridge) =>
        bridge.createTask(projectId, { ...values, requestId }),
      );
    }
    sending.current = false;
    setSaving(false);
    if (result.ok) {
      submission.reset();
      outcome.onSaved(result.value);
      return;
    }
    if (result.error.code === 'invalid_task_assignee') {
      setErrors({
        owner: 'This person is no longer a member. Choose another owner.',
      });
      return;
    }
    handleFailure(result.error, outcome, submission, setError);
  }

  return (
    <Dialog
      open
      title={task ? 'Edit task' : 'New task'}
      description={
        task
          ? 'Change what the task says, who owns it and when it is due.'
          : 'Everyone in the project sees the task. Its owner can move it on.'
      }
      initialFocus={titleInput}
      dismissDisabled={saving}
      onDismiss={onDismiss}
    >
      <form
        className="project-form"
        noValidate
        onSubmit={(event) => void save(event)}
      >
        <FormField
          label="Title"
          required
          description={
            task?.titles
              ? 'New words replace the title in both languages, for everyone.'
              : undefined
          }
          error={errors.title && <span role="alert">{errors.title}</span>}
        >
          {(field) => (
            <Input
              {...field}
              ref={titleInput}
              name="title"
              autoComplete="off"
              maxLength={maxTitleLength * 2}
              readOnly={saving}
              value={form.title}
              onChange={(event) => update({ title: event.target.value })}
            />
          )}
        </FormField>
        <FormField
          label="Description"
          description="Optional."
          error={
            errors.description && <span role="alert">{errors.description}</span>
          }
        >
          {(field) => (
            <textarea
              {...field}
              className="tm-textarea"
              name="description"
              rows={3}
              dir="auto"
              readOnly={saving}
              value={form.description}
              onChange={(event) => update({ description: event.target.value })}
            />
          )}
        </FormField>
        <div className="task-form-row">
          <FormField
            label="Owner"
            error={errors.owner && <span role="alert">{errors.owner}</span>}
          >
            {(field) => (
              <Select
                {...field}
                name="owner"
                disabled={saving}
                value={form.assigneeId}
                onChange={(event) => {
                  update({ assigneeId: event.target.value });
                  setErrors((previous) => ({ ...previous, owner: undefined }));
                }}
              >
                <option value="">Unassigned</option>
                {ownerMissing && (
                  <option value={form.assigneeId}>Former member</option>
                )}
                {members.map((member) => (
                  <option
                    key={member.userId}
                    value={member.userId.toLowerCase()}
                  >
                    {member.displayName.trim() || 'Unnamed member'}
                  </option>
                ))}
              </Select>
            )}
          </FormField>
          <FormField
            label="Deadline"
            error={
              errors.deadline && <span role="alert">{errors.deadline}</span>
            }
          >
            {(field) => (
              <Input
                {...field}
                name="deadline"
                type="date"
                dir="ltr"
                readOnly={saving}
                value={form.deadline}
                onChange={(event) => {
                  update({ deadline: event.target.value });
                  setErrors((previous) => ({
                    ...previous,
                    deadline: undefined,
                  }));
                }}
              />
            )}
          </FormField>
          <FormField label="Priority">
            {(field) => (
              <Select
                {...field}
                name="priority"
                disabled={saving}
                value={form.priority}
                onChange={(event) => {
                  const next = taskPriorities.find(
                    (priority) => priority === event.target.value,
                  );
                  update({ priority: next ?? '' });
                }}
              >
                <option value="">None</option>
                {taskPriorities.map((priority) => (
                  <option key={priority} value={priority}>
                    {priorityLabels[priority]}
                  </option>
                ))}
              </Select>
            )}
          </FormField>
        </div>
        {error && (
          <p className="tm-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="project-form-actions">
          <Button disabled={saving} onClick={onDismiss}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={saving}
            disabled={!!task && !changed.length}
          >
            {saving ? 'Saving…' : task ? 'Save changes' : 'Create task'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A task's facts and its history of changes, oldest first (FR-030). */
export function TaskDetailsDialog({
  task,
  names,
  meetingTitle,
  controller,
  canEdit,
  onEdit,
  onAccessLost,
  onDismiss,
}: {
  task: Task;
  names: MemberNames;
  meetingTitle: string | null;
  controller: AuthController;
  canEdit: boolean;
  onEdit: () => void;
  onAccessLost: (error: DesktopError) => void;
  onDismiss: () => void;
}) {
  const [entries, setEntries] = useState<TaskChange[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const editButton = useRef<HTMLButtonElement>(null);

  const read = useCallback(
    async (after: string | null) => {
      setLoading(true);
      setError(undefined);
      const result = await runProjectRequest(controller, (bridge) =>
        bridge.listTaskHistory(task.id, after),
      );
      setLoading(false);
      if (!result.ok) {
        if (deniesProjectAccess(result.error)) onAccessLost(result.error);
        else setError(result.error.message);
        return;
      }
      setEntries((previous) =>
        after && previous
          ? [...previous, ...result.value.items]
          : result.value.items,
      );
      setCursor(result.value.nextCursor);
    },
    [controller, onAccessLost, task.id],
  );

  useEffect(() => {
    void read(null);
    // The history is read again when the task's revision changes.
  }, [read, task.revision]);

  return (
    <Dialog
      open
      title={<bdi dir={textDirection(task.title)}>{task.title}</bdi>}
      initialFocus={canEdit ? editButton : undefined}
      onDismiss={onDismiss}
    >
      <dl className="task-facts">
        <div>
          <dt>Status</dt>
          <dd>{statusLabels[task.status]}</dd>
        </div>
        <div>
          <dt>Owner</dt>
          <dd>
            <bdi dir="auto">{ownerName(task.assigneeId, names)}</bdi>
          </dd>
        </div>
        <div>
          <dt>Deadline</dt>
          <dd>
            {task.dueAt ? formatDeadline(task.dueAt) : 'None'}
            {task.overdue && (
              <>
                {' '}
                <Badge tone="danger">Overdue</Badge>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>Priority</dt>
          <dd>{task.priority ? priorityLabels[task.priority] : 'None'}</dd>
        </div>
        {task.sourceMeetingId && (
          <div>
            <dt>Source</dt>
            <dd>
              Approved AI suggestion
              {meetingTitle && (
                <>
                  {' '}
                  from <bdi dir="auto">{meetingTitle}</bdi>
                </>
              )}
            </dd>
          </div>
        )}
        {!task.sourceMeetingId && task.sourceMeetingDeletedAt && (
          <div>
            <dt>Source</dt>
            <dd>
              Approved AI suggestion. Source meeting deleted, so its transcript
              lines are no longer available.
            </dd>
          </div>
        )}
      </dl>
      {task.description && (
        <p className="task-description" dir="auto">
          {task.description}
        </p>
      )}
      {canEdit && (
        <div className="project-form-actions">
          <Button ref={editButton} onClick={onEdit}>
            Edit task
          </Button>
        </div>
      )}
      <section className="task-history" aria-labelledby="task-history-title">
        <h2 id="task-history-title" className="task-history-title">
          History
        </h2>
        {loading && !entries && <LoadingState title="Loading history…" />}
        {error && (
          <p className="tm-field-error" role="alert">
            {error}{' '}
            <Button variant="ghost" onClick={() => void read(null)}>
              Try again
            </Button>
          </p>
        )}
        {entries && (
          <ol className="task-history-list">
            {entries.map((entry) => (
              <li key={entry.id}>
                <p className="task-meta">
                  <bdi dir="auto">
                    {entry.actorName.trim() || 'Unnamed member'}
                  </bdi>{' '}
                  ·{' '}
                  <time dateTime={entry.recordedAt}>
                    {formatChangeTime(entry.recordedAt)}
                  </time>
                </p>
                <ul className="task-history-changes">
                  {describeChange(entry, names).map((line) => (
                    <li key={line.field}>
                      {line.from === undefined ? (
                        line.text
                      ) : (
                        <>
                          {line.text}: <bdi dir="auto">{line.from}</bdi> →{' '}
                          <bdi dir="auto">{line.to}</bdi>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
                {entry.note && (
                  <blockquote className="task-history-note" dir="auto">
                    {entry.note}
                  </blockquote>
                )}
              </li>
            ))}
          </ol>
        )}
        {cursor && (
          <Button loading={loading} onClick={() => void read(cursor)}>
            {loading ? 'Loading…' : 'Show more history'}
          </Button>
        )}
      </section>
    </Dialog>
  );
}
