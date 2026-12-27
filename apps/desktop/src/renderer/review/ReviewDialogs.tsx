import type {
  ExtractedItem,
  JsonValue,
  ProjectMember,
  ReviewResult,
  ReviewWrite,
  SuggestedTaskStatus,
  Task,
  TaskPriority,
  TranscriptSegment,
} from '@tracemate/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { DesktopError } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { textDirection } from '../language/text-direction';
import { formatOffset, offsetWords } from '../meetings/results-model';
import { submissionKey } from '../projects/project-fields';
import {
  deniesProjectAccess,
  runProjectRequest,
} from '../projects/project-requests';
import {
  characterCount,
  dateFromDeadline,
  deadlineFromDate,
  hasForbiddenCharacters,
  maxDescriptionLength,
  priorityLabels,
  statusLabels,
  taskPriorities,
} from '../tasks/task-model';
import { Button, Dialog, FormField, Input, LoadingState, Select } from '../ui';
import {
  approvalDeadline,
  maxEvidenceLines,
  maxReasonLength,
  maxSuggestionTitleLength,
  taskSuggestion,
  typeLabels,
} from './review-model';

/** What a review dialog reports back to the page. */
export interface ReviewOutcome {
  onDone: (result: ReviewResult) => void;
  /** The item changed or was decided since it was shown; the page refreshes. */
  onStale: (message: string) => void;
  onAccessLost: (error: DesktopError) => void;
}

/** The review without its key; the key is added per attempt. */
type Body = ReviewWrite;

/** Sends a review once per body, reusing its key on a retry. */
export function useReviewSubmission(
  item: ExtractedItem,
  controller: AuthController,
  outcome: ReviewOutcome,
) {
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const sending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  async function send(body: Body): Promise<DesktopError | null> {
    if (sending.current) return null;
    attempt.current = submissionKey(attempt.current, JSON.stringify(body));
    const requestId = attempt.current.key;
    sending.current = true;
    setSaving(true);
    setError(undefined);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.reviewItem(item.id, { ...body, requestId }),
    );
    sending.current = false;
    setSaving(false);
    if (result.ok) {
      attempt.current = null;
      outcome.onDone(result.value);
      return null;
    }
    const failure = result.error;
    const stale = staleMessage(failure);
    if (stale) {
      outcome.onStale(stale);
      return null;
    }
    if (deniesProjectAccess(failure)) {
      outcome.onAccessLost(failure);
      return null;
    }
    if (failure.code === 'idempotency_key_conflict') attempt.current = null;
    setError(reviewFailureText(failure));
    return failure;
  }

  return { send, saving, error, setError };
}

function staleMessage(error: DesktopError): string | null {
  if (error.code === 'revision_conflict')
    return 'This suggestion changed. TraceMate refreshed it. Check it and try again.';
  if (error.code === 'review_already_decided')
    return 'Someone already decided this suggestion. TraceMate refreshed the list.';
  if (error.code === 'job_superseded')
    return 'This meeting was processed again. TraceMate refreshed the list.';
  if (error.code === 'duplicate_choice_required')
    return 'This suggestion may repeat a task now. TraceMate refreshed it. Check it and try again.';
  if (error.code === 'task_status_choice_required')
    return 'This suggestion may update a task now. TraceMate refreshed it. Check it and try again.';
  return null;
}

/** The API's review refusals in words a reviewer can act on. */
export function reviewFailureText(error: DesktopError): string {
  switch (error.code) {
    case 'missing_evidence':
      return 'Add at least one line of evidence before approving.';
    case 'invalid_evidence':
      return 'One of the chosen lines can no longer be cited. Choose other lines.';
    case 'duplicate_task_closed':
      return 'The task it repeats is now closed. Create a separate task instead.';
    case 'no_duplicate_suggestion':
      return 'This suggestion no longer repeats a task. Approve it as a new task.';
    case 'progress_task_closed':
      return 'That task is now closed. Leave the task as it is instead.';
    case 'no_task_status_suggestion':
      return 'This suggestion no longer updates a task. Close this and approve it again.';
    case 'rerun_publication_pending':
      return 'This meeting is being processed again. Try again when it finishes.';
    case 'invalid_task_assignee':
      return 'The owner is no longer a member. Choose another owner.';
    default:
      return error.message;
  }
}

function reasonProblem(reason: string) {
  const trimmed = reason.trim();
  if (characterCount(trimmed) > maxReasonLength)
    return `Use at most ${maxReasonLength} characters.`;
  if (hasForbiddenCharacters(trimmed, false))
    return 'Remove the control characters.';
}

function ReasonField({
  label,
  help,
  value,
  error,
  readOnly,
  onChange,
}: {
  label: string;
  help: string;
  value: string;
  error?: string;
  readOnly: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <FormField
      label={label}
      description={help}
      error={error && <span role="alert">{error}</span>}
    >
      {(field) => (
        <textarea
          {...field}
          className="tm-textarea"
          name="reason"
          rows={3}
          dir="auto"
          readOnly={readOnly}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </FormField>
  );
}

function FormError({ text }: { text?: string }) {
  return text ? (
    <p className="tm-field-error" role="alert">
      {text}
    </p>
  ) : null;
}

/** Rejects a suggestion, with an optional reason kept in its review history. */
export function RejectDialog({
  item,
  controller,
  outcome,
  onDismiss,
}: {
  item: ExtractedItem;
  controller: AuthController;
  outcome: ReviewOutcome;
  onDismiss: () => void;
}) {
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string>();
  const field = useRef<HTMLButtonElement>(null);
  const { send, saving, error } = useReviewSubmission(
    item,
    controller,
    outcome,
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = reasonProblem(reason);
    setReasonError(problem);
    if (problem) return;
    const trimmed = reason.trim();
    await send({
      action: 'reject',
      expectedRevision: item.revision,
      ...(trimmed ? { reason: trimmed } : {}),
    });
  }

  return (
    <Dialog
      open
      title="Reject suggestion"
      description={
        <>
          “<bdi dir={textDirection(item.title)}>{item.title}</bdi>” will not
          become {item.typeKey === 'task' ? 'a task' : 'an approved item'}. You
          cannot undo this.
        </>
      }
      initialFocus={field}
      dismissDisabled={saving}
      onDismiss={onDismiss}
    >
      <form
        className="project-form"
        noValidate
        onSubmit={(event) => void submit(event)}
      >
        <ReasonField
          label="Reason"
          help={`Optional. Up to ${maxReasonLength} characters, kept with the review.`}
          value={reason}
          error={reasonError}
          readOnly={saving}
          onChange={(value) => {
            setReason(value);
            setReasonError(undefined);
          }}
        />
        <FormError text={error} />
        <div className="project-form-actions">
          <Button ref={field} disabled={saving} onClick={onDismiss}>
            Keep it
          </Button>
          <Button type="submit" variant="danger" loading={saving}>
            {saving ? 'Rejecting…' : 'Reject suggestion'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Approves a task that may repeat an open task (ADR 035, E6). The reviewer
 * chooses: add this meeting's evidence to that task, or create a new one.
 */
export function DuplicateDialog({
  item,
  taskTitle,
  controller,
  outcome,
  onDismiss,
}: {
  item: ExtractedItem;
  taskTitle: string | null;
  controller: AuthController;
  outcome: ReviewOutcome;
  onDismiss: () => void;
}) {
  const [choice, setChoice] = useState<'link' | 'separate'>('link');
  const first = useRef<HTMLInputElement>(null);
  const { send, saving, error } = useReviewSubmission(
    item,
    controller,
    outcome,
  );
  const existing = taskTitle ? (
    <>
      “<bdi dir={textDirection(taskTitle)}>{taskTitle}</bdi>”
    </>
  ) : (
    'the existing task'
  );

  return (
    <Dialog
      open
      title="Approve a possible repeat"
      description={
        <>
          “<bdi dir={textDirection(item.title)}>{item.title}</bdi>” may be the
          same as the open task {existing}.
        </>
      }
      initialFocus={first}
      dismissDisabled={saving}
      onDismiss={onDismiss}
    >
      <form
        className="project-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void send({
            action: 'approve',
            expectedRevision: item.revision,
            duplicate: choice,
            ...(choice === 'separate' ? approvalDeadline(item) : {}),
          });
        }}
      >
        <fieldset className="task-status-choices" disabled={saving}>
          <legend className="tm-label">Approve as</legend>
          <label className="task-status-choice">
            <input
              ref={first}
              type="radio"
              name="duplicate"
              value="link"
              checked={choice === 'link'}
              onChange={() => setChoice('link')}
            />
            <span>
              Add to {existing}
              <span className="review-choice-help">
                Its evidence from this meeting joins that task.
              </span>
            </span>
          </label>
          <label className="task-status-choice">
            <input
              type="radio"
              name="duplicate"
              value="separate"
              checked={choice === 'separate'}
              onChange={() => setChoice('separate')}
            />
            <span>
              Create a separate task
              <span className="review-choice-help">
                Both tasks stay on the board.
              </span>
            </span>
          </label>
        </fieldset>
        <FormError text={error} />
        <div className="project-form-actions">
          <Button disabled={saving} onClick={onDismiss}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            {saving ? 'Approving…' : 'Approve'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Approves a progress report that suggests a task's new status (FR-029). The
 * reviewer chooses: change the task, or leave it as it is.
 */
export function StatusDialog({
  item,
  status,
  task,
  controller,
  outcome,
  onDismiss,
}: {
  item: ExtractedItem;
  status: SuggestedTaskStatus;
  task: Task | null;
  controller: AuthController;
  outcome: ReviewOutcome;
  onDismiss: () => void;
}) {
  const [choice, setChoice] = useState<'apply' | 'keep'>('apply');
  const first = useRef<HTMLInputElement>(null);
  const { send, saving, error } = useReviewSubmission(
    item,
    controller,
    outcome,
  );

  return (
    <Dialog
      open
      title="Approve a progress report"
      description={
        <>
          “<bdi dir={textDirection(item.title)}>{item.title}</bdi>” may update{' '}
          {task ? (
            <>
              the task “<bdi dir={textDirection(task.title)}>{task.title}</bdi>”
            </>
          ) : (
            'a task on the board'
          )}
          .
        </>
      }
      initialFocus={first}
      dismissDisabled={saving}
      onDismiss={onDismiss}
    >
      <form
        className="project-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void send({
            action: 'approve',
            expectedRevision: item.revision,
            taskStatus: choice,
          });
        }}
      >
        <fieldset className="task-status-choices" disabled={saving}>
          <legend className="tm-label">Task status</legend>
          <label className="task-status-choice">
            <input
              ref={first}
              type="radio"
              name="task-status"
              value="apply"
              checked={choice === 'apply'}
              onChange={() => setChoice('apply')}
            />
            <span>
              Change it to {statusLabels[status]}
              {task && (
                <span className="review-choice-help">
                  It is {statusLabels[task.status]} now.
                </span>
              )}
            </span>
          </label>
          <label className="task-status-choice">
            <input
              type="radio"
              name="task-status"
              value="keep"
              checked={choice === 'keep'}
              onChange={() => setChoice('keep')}
            />
            <span>
              Leave the task as it is
              <span className="review-choice-help">
                Only the progress report is approved.
              </span>
            </span>
          </label>
        </fieldset>
        <FormError text={error} />
        <div className="project-form-actions">
          <Button disabled={saving} onClick={onDismiss}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            {saving ? 'Approving…' : 'Approve'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

interface TranscriptState {
  lines: TranscriptSegment[];
  cursor: string | null;
  loading: boolean;
  error: string | null;
}

/**
 * The item's job transcript, page by page, so a reviewer can choose the
 * lines that support it. Only lines the reader may see are listed.
 */
function useTranscript(item: ExtractedItem, controller: AuthController) {
  const [state, setState] = useState<TranscriptState>({
    lines: [],
    cursor: null,
    loading: true,
    error: null,
  });

  useEffect(() => {
    let current = true;
    void runProjectRequest(controller, (bridge) =>
      bridge.getMeetingResults(item.meetingId),
    ).then((result) => {
      if (!current) return;
      const transcript = result.ok ? result.value.transcript : null;
      const sameJob =
        result.ok &&
        result.value.job?.id.toLowerCase() ===
          item.processingJobId.toLowerCase();
      if (!sameJob || transcript?.status !== 'ready')
        setState({
          lines: [],
          cursor: null,
          loading: false,
          error: result.ok
            ? 'This meeting was processed again, so its transcript no longer matches this suggestion.'
            : result.error.message,
        });
      else
        setState({
          lines: transcript.value.items,
          cursor: transcript.value.nextCursor,
          loading: false,
          error: null,
        });
    });
    return () => {
      current = false;
    };
  }, [controller, item.meetingId, item.processingJobId]);

  async function more() {
    const cursor = state.cursor;
    if (!cursor || state.loading) return;
    setState((previous) => ({ ...previous, loading: true, error: null }));
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.listTranscriptSegments({
        meetingId: item.meetingId,
        jobId: item.processingJobId,
        cursor,
      }),
    );
    setState((previous) =>
      result.ok
        ? {
            lines: [
              ...previous.lines,
              ...result.value.items.filter(
                (line) => !previous.lines.some((shown) => shown.id === line.id),
              ),
            ],
            cursor: result.value.nextCursor,
            loading: false,
            error: null,
          }
        : { ...previous, loading: false, error: result.error.message },
    );
  }

  return { ...state, more };
}

interface SuggestionForm {
  title: string;
  description: string;
  assigneeId: string;
  deadline: string;
  priority: TaskPriority | '';
}

type FormErrors = Partial<
  Record<'title' | 'description' | 'deadline' | 'owner' | 'evidence', string>
>;

/** Lowercase IDs, sorted, so a selection compares without regard to order. */
function idSet(ids: Iterable<string>) {
  return [...new Set([...ids].map((id) => id.toLowerCase()))].sort();
}

/**
 * Edits a suggestion before it is decided (FR-015): its title, its evidence
 * and, for a task, the fields the task will get. The item stays pending.
 */
export function EditSuggestionDialog({
  item,
  members,
  controller,
  outcome,
  onDismiss,
}: {
  item: ExtractedItem;
  members: readonly ProjectMember[];
  controller: AuthController;
  outcome: ReviewOutcome;
  onDismiss: () => void;
}) {
  const isTask = item.typeKey === 'task';
  const suggestion = taskSuggestion(item);
  const [initial] = useState<SuggestionForm>(() => ({
    title: item.title,
    description: suggestion.description ?? '',
    assigneeId: suggestion.assigneeId ?? '',
    deadline: dateFromDeadline(suggestion.dueAt),
    priority: suggestion.priority ?? '',
  }));
  // The day the meeting mentioned is offered as the deadline (ADR 035).
  const offeredDay =
    isTask && !suggestion.dueAt ? suggestion.suggestedDate : null;
  const [form, setForm] = useState<SuggestionForm>(() => ({
    ...initial,
    deadline: initial.deadline || offeredDay || '',
  }));
  const cited = useRef(idSet(item.evidenceSegmentIds));
  const [chosen, setChosen] = useState<string[]>(cited.current);
  const [errors, setErrors] = useState<FormErrors>({});
  const titleInput = useRef<HTMLInputElement>(null);
  const transcript = useTranscript(item, controller);
  const { send, saving, error, setError } = useReviewSubmission(
    item,
    controller,
    outcome,
  );

  const title = form.title.trim();
  const description = form.description.trim();
  const fields: Record<string, JsonValue> = {};
  if (isTask) {
    if (description !== initial.description.trim())
      fields.description = description || null;
    if (form.assigneeId !== initial.assigneeId)
      fields.assigneeId = form.assigneeId || null;
    // Clearing the offered day is saved, so approving does not bring it back.
    if (form.deadline !== initial.deadline || (offeredDay && !form.deadline))
      fields.dueAt = form.deadline ? deadlineFromDate(form.deadline) : null;
    if (form.priority !== initial.priority)
      fields.priority = form.priority || null;
  }
  const evidenceChanged = chosen.join() !== cited.current.join();
  const changed =
    title !== item.title || Object.keys(fields).length > 0 || evidenceChanged;
  const ownerMissing =
    !!form.assigneeId &&
    !members.some((member) => member.userId.toLowerCase() === form.assigneeId);

  function update(next: Partial<SuggestionForm>) {
    setForm((previous) => ({ ...previous, ...next }));
    setError(undefined);
  }

  function toggle(id: string, on: boolean) {
    const key = id.toLowerCase();
    setChosen((previous) =>
      idSet(on ? [...previous, key] : previous.filter((one) => one !== key)),
    );
    setErrors((previous) => ({ ...previous, evidence: undefined }));
    setError(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed) return;
    const problems: FormErrors = {};
    if (!title) problems.title = 'Enter a title.';
    else if (characterCount(title) > maxSuggestionTitleLength)
      problems.title = `Use at most ${maxSuggestionTitleLength} characters.`;
    else if (hasForbiddenCharacters(title, true))
      problems.title = 'Use one line without control characters.';
    if (characterCount(description) > maxDescriptionLength)
      problems.description = `Use at most ${maxDescriptionLength} characters.`;
    else if (hasForbiddenCharacters(description, false))
      problems.description = 'Remove the control characters.';
    if (form.deadline && !deadlineFromDate(form.deadline))
      problems.deadline = 'Choose a valid date.';
    if (chosen.length > maxEvidenceLines)
      problems.evidence = `Choose at most ${maxEvidenceLines} lines.`;
    setErrors(problems);
    if (Object.keys(problems).length) {
      if (problems.title) titleInput.current?.focus();
      return;
    }
    const failure = await send({
      action: 'edit',
      expectedRevision: item.revision,
      title,
      details: { ...item.details, ...fields },
      ...(evidenceChanged ? { evidenceSegmentIds: chosen } : {}),
    });
    if (failure?.code === 'invalid_task_assignee') {
      setError(undefined);
      setErrors({ owner: reviewFailureText(failure) });
    } else if (failure?.code === 'invalid_evidence') {
      setError(undefined);
      setErrors({ evidence: reviewFailureText(failure) });
    }
  }

  return (
    <Dialog
      open
      title={`Edit ${typeLabels[item.typeKey].toLowerCase()} suggestion`}
      description="Correct it before you decide. It stays waiting for review."
      initialFocus={titleInput}
      dismissDisabled={saving}
      onDismiss={onDismiss}
    >
      <form
        className="project-form"
        noValidate
        onSubmit={(event) => void submit(event)}
      >
        <FormField
          label="Title"
          required
          description={
            item.titles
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
              maxLength={maxSuggestionTitleLength * 2}
              readOnly={saving}
              value={form.title}
              onChange={(event) => update({ title: event.target.value })}
            />
          )}
        </FormField>
        {isTask && (
          <>
            <FormField
              label="Description"
              description="Optional."
              error={
                errors.description && (
                  <span role="alert">{errors.description}</span>
                )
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
                  onChange={(event) =>
                    update({ description: event.target.value })
                  }
                />
              )}
            </FormField>
            <div className="task-form-row">
              <FormField
                label="Owner"
                description={
                  suggestion.ownerMention && !suggestion.assigneeId ? (
                    <>
                      The meeting said “
                      <bdi dir="auto">{suggestion.ownerMention}</bdi>”.
                    </>
                  ) : undefined
                }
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
                      setErrors((previous) => ({
                        ...previous,
                        owner: undefined,
                      }));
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
                description={
                  offeredDay && form.deadline === offeredDay ? (
                    <>
                      From the meeting
                      {suggestion.deadlineText && (
                        <>
                          {' '}
                          (“<bdi dir="auto">{suggestion.deadlineText}</bdi>”)
                        </>
                      )}
                      . Saving sets it.
                    </>
                  ) : undefined
                }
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
          </>
        )}
        <fieldset className="review-evidence-picker" disabled={saving}>
          <legend className="tm-label">Evidence</legend>
          <p className="task-meta">
            Choose the transcript lines that support it. Approval needs at least
            one. {chosen.length} chosen.
          </p>
          {errors.evidence && (
            <p className="tm-field-error" role="alert">
              {errors.evidence}
            </p>
          )}
          {transcript.loading && !transcript.lines.length && (
            <LoadingState title="Loading the transcript…" />
          )}
          {transcript.error && (
            <p className="tm-field-error" role="alert">
              {transcript.error}
            </p>
          )}
          {transcript.lines.length > 0 && (
            <ol className="review-evidence-options">
              {transcript.lines.map((line) => (
                <li key={line.id}>
                  <label className="review-evidence-option">
                    <input
                      type="checkbox"
                      checked={chosen.includes(line.id.toLowerCase())}
                      aria-label={`${line.speakerName} at ${offsetWords(line.startMs)}: ${line.text}`}
                      onChange={(event) =>
                        toggle(line.id, event.target.checked)
                      }
                    />
                    <span className="review-evidence-meta">
                      <time className="review-time">
                        {formatOffset(line.startMs)}
                      </time>{' '}
                      <bdi dir="auto">{line.speakerName}</bdi>
                    </span>
                    <span
                      className="review-evidence-text"
                      dir={textDirection(line.text)}
                    >
                      {line.text}
                    </span>
                  </label>
                </li>
              ))}
            </ol>
          )}
          {transcript.cursor && (
            <Button
              loading={transcript.loading}
              onClick={() => void transcript.more()}
            >
              {transcript.loading ? 'Loading…' : 'Show more lines'}
            </Button>
          )}
        </fieldset>
        <FormError text={error} />
        <div className="project-form-actions">
          <Button disabled={saving} onClick={onDismiss}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={saving}
            disabled={!changed}
          >
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
