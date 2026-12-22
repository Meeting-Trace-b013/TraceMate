import type { Meeting } from '@tracemate/contracts';
import { useRef, useState, type FormEvent } from 'react';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { newRequestId } from '../services/request-id';
import { Button, Dialog, FormField, Input } from '../ui';
import { validateMeetingTitle } from './meeting-fields';

/**
 * Starts a meeting at once (FR-005): any project member creates it, becomes
 * its Host and it goes live. Group recording stays a separate Host press in
 * the meeting room (ADR 040). Mount it with a new key for each opening so it
 * starts from a fresh form.
 *
 * Creating and starting are two requests. A retry with the same title resends
 * the same create, time and key, so the server replays it instead of making a
 * second meeting. Once the meeting exists, a retry only starts it.
 */
export function StartMeetingDialog({
  open,
  projectId,
  controller,
  onDismiss,
  onStarted,
}: {
  open: boolean;
  projectId: string;
  controller: AuthController;
  onDismiss: () => void;
  /** The new meeting, live, or as the server left it if the start was refused. */
  onStarted: (meeting: Meeting) => void;
}) {
  const titleInput = useRef<HTMLInputElement>(null);
  const attempt = useRef<{
    title: string;
    startsAt: string;
    key: string;
  } | null>(null);
  const created = useRef<Meeting | null>(null);
  const sending = useRef(false);
  const [title, setTitle] = useState('');
  const [titleError, setTitleError] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [made, setMade] = useState(false);

  async function create(name: string): Promise<Meeting | null> {
    if (attempt.current?.title !== name)
      attempt.current = {
        title: name,
        startsAt: new Date().toISOString(),
        key: newRequestId(),
      };
    const { startsAt, key } = attempt.current;
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.createMeeting(projectId, {
        title: name,
        startsAt,
        requestId: key,
      }),
    );
    if (result.ok) return result.value;
    if (result.error.code === 'idempotency_key_conflict')
      attempt.current = null;
    setError(
      result.error.kind === 'forbidden'
        ? 'Your project role no longer allows starting meetings.'
        : result.error.message,
    );
    return null;
  }

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    setError(undefined);
    const invalid = created.current ? undefined : validateMeetingTitle(title);
    setTitleError(invalid);
    if (invalid) return titleInput.current?.focus();

    sending.current = true;
    setSaving(true);
    const meeting = created.current ?? (await create(title.trim()));
    if (!meeting) {
      sending.current = false;
      setSaving(false);
      return;
    }
    created.current = meeting;
    setMade(true);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.transitionMeeting(meeting.id, 'in_progress'),
    );
    sending.current = false;
    setSaving(false);
    if (result.ok) return onStarted(result.value);
    const { kind } = result.error;
    // The meeting exists but the server would not start it from here. Its
    // room shows where it is now, with Start meeting if it is still waiting.
    if (kind === 'conflict' || kind === 'forbidden') return onStarted(meeting);
    if (kind === 'not-found') {
      created.current = null;
      attempt.current = null;
      setMade(false);
      setError(result.error.message);
      return;
    }
    setError(
      `The meeting was created but has not started. ${result.error.message}`,
    );
  }

  return (
    <Dialog
      open={open}
      title="Start a meeting"
      description="It goes live now and you are its Host. Members can join at once. You start group recording in the meeting room."
      initialFocus={titleInput}
      dismissDisabled={saving}
      onDismiss={onDismiss}
    >
      <form
        className="project-form"
        noValidate
        onSubmit={(event) => void start(event)}
      >
        <FormField
          label="Title"
          error={titleError && <span role="alert">{titleError}</span>}
          required
        >
          {(field) => (
            <Input
              {...field}
              ref={titleInput}
              name="title"
              autoComplete="off"
              value={title}
              // Once the meeting exists, a retry only starts it.
              readOnly={saving || made}
              onChange={(event) => {
                setTitle(event.target.value);
                setTitleError(undefined);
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
            {saving ? 'Starting…' : made ? 'Try again' : 'Start meeting'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
