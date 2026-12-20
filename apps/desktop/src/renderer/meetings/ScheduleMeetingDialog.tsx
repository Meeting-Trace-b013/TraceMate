import type { Meeting } from '@tracemate/contracts';
import { useRef, useState, type FormEvent } from 'react';
import type { AuthController } from '../auth/auth-controller';
import { submissionKey } from '../projects/project-fields';
import { runProjectRequest } from '../projects/project-requests';
import { Button, Dialog, FormField, Input } from '../ui';
import {
  defaultSchedule,
  localTimeZone,
  scheduledStart,
  validateMeetingTitle,
} from './meeting-fields';

type FieldErrors = Partial<Record<'title' | 'date' | 'time', string>>;

/**
 * Schedules a meeting (Leaders and Co-Leaders). Mount it with a new key for each
 * opening so it starts from a fresh form.
 */
export function ScheduleMeetingDialog({
  open,
  projectId,
  controller,
  onDismiss,
  onScheduled,
}: {
  open: boolean;
  projectId: string;
  controller: AuthController;
  onDismiss: () => void;
  onScheduled: (meeting: Meeting) => void;
}) {
  const titleInput = useRef<HTMLInputElement>(null);
  const dateInput = useRef<HTMLInputElement>(null);
  const timeInput = useRef<HTMLInputElement>(null);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const sending = useRef(false);
  const [initial] = useState(() => defaultSchedule());
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [timeZone] = useState(localTimeZone);

  async function schedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current) return;
    setError(undefined);
    const titleError = validateMeetingTitle(title);
    const start = scheduledStart(date, time);
    const next: FieldErrors = {
      title: titleError,
      [start.error?.field ?? 'date']: start.error?.message,
    };
    setErrors(next);
    if (titleError) return titleInput.current?.focus();
    if (start.error)
      return (
        start.error.field === 'date' ? dateInput : timeInput
      ).current?.focus();

    const body = { title: title.trim(), startsAt: start.startsAt };
    attempt.current = submissionKey(attempt.current, JSON.stringify(body));
    const requestId = attempt.current.key;
    sending.current = true;
    setSaving(true);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.createMeeting(projectId, { ...body, requestId }),
    );
    sending.current = false;
    setSaving(false);
    if (result.ok) {
      onScheduled(result.value);
      return;
    }
    if (result.error.code === 'idempotency_key_conflict')
      attempt.current = null;
    setError(
      result.error.kind === 'forbidden'
        ? 'Your project role no longer allows scheduling meetings.'
        : result.error.message,
    );
  }

  const clear = (field: keyof FieldErrors) => {
    setErrors((current) => ({ ...current, [field]: undefined }));
    setError(undefined);
  };

  return (
    <Dialog
      open={open}
      title="Schedule meeting"
      description="Members see it in the project. You start it when the team is ready."
      initialFocus={titleInput}
      dismissDisabled={saving}
      onDismiss={onDismiss}
    >
      <form
        className="project-form"
        noValidate
        onSubmit={(event) => void schedule(event)}
      >
        <FormField
          label="Title"
          error={errors.title && <span role="alert">{errors.title}</span>}
          required
        >
          {(field) => (
            <Input
              {...field}
              ref={titleInput}
              name="title"
              autoComplete="off"
              value={title}
              readOnly={saving}
              onChange={(event) => {
                setTitle(event.target.value);
                clear('title');
              }}
            />
          )}
        </FormField>
        <div className="meeting-schedule-when">
          <FormField
            label="Date"
            error={errors.date && <span role="alert">{errors.date}</span>}
            required
          >
            {(field) => (
              <Input
                {...field}
                ref={dateInput}
                type="date"
                name="date"
                dir="ltr"
                value={date}
                readOnly={saving}
                onChange={(event) => {
                  setDate(event.target.value);
                  clear('date');
                }}
              />
            )}
          </FormField>
          <FormField
            label="Start time"
            error={errors.time && <span role="alert">{errors.time}</span>}
            required
          >
            {(field) => (
              <Input
                {...field}
                ref={timeInput}
                type="time"
                name="time"
                dir="ltr"
                value={time}
                readOnly={saving}
                onChange={(event) => {
                  setTime(event.target.value);
                  clear('time');
                }}
              />
            )}
          </FormField>
        </div>
        <p className="tm-field-description">
          {timeZone
            ? `Uses this computer’s time zone (${timeZone}).`
            : 'Uses this computer’s time zone.'}
        </p>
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
            {saving ? 'Scheduling…' : 'Schedule meeting'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
