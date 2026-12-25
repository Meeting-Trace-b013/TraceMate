import type { Meeting } from '@tracemate/contracts';
import { useRef, useState } from 'react';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { Button, Dialog } from '../ui';

/**
 * Confirms deleting a scheduled or ended meeting (FR-048). Only the project
 * Leader sees it. It says what goes for everyone and what stays, and starts
 * on the safe choice, keeping the meeting.
 */
export function DeleteMeetingDialog({
  meeting,
  controller,
  onDeleted,
  onDismiss,
}: {
  meeting: Meeting;
  controller: AuthController;
  onDeleted: (meeting: Meeting) => void;
  onDismiss: () => void;
}) {
  const keepButton = useRef<HTMLButtonElement>(null);
  const sending = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scheduled = meeting.status === 'scheduled';

  async function remove() {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setError(null);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.deleteMeeting(meeting.id),
    );
    sending.current = false;
    setPending(false);
    // Already gone counts as done: someone deleted it a moment earlier.
    if (result.ok || result.error.kind === 'gone') onDeleted(meeting);
    else setError(result.error.message);
  }

  return (
    <Dialog
      open
      title="Delete this meeting?"
      description={
        scheduled
          ? 'The meeting is removed for everyone in the project. This cannot be undone.'
          : 'This permanently removes, for everyone in the project, its recordings, transcript, summary and the suggestions still waiting for review. Tasks already approved from it stay. This cannot be undone.'
      }
      initialFocus={keepButton}
      dismissDisabled={pending}
      onDismiss={onDismiss}
    >
      <p className="meeting-dialog-subject">
        <bdi dir="auto">{meeting.title}</bdi>
      </p>
      {error && (
        <p className="tm-field-error meeting-dialog-error" role="alert">
          {error}
        </p>
      )}
      <div className="meeting-dialog-actions">
        <Button ref={keepButton} disabled={pending} onClick={onDismiss}>
          Keep meeting
        </Button>
        <Button
          variant="danger"
          loading={pending}
          onClick={() => void remove()}
        >
          {pending ? 'Deleting…' : 'Delete meeting'}
        </Button>
      </div>
    </Dialog>
  );
}
