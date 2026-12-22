import { useRef } from 'react';
import type { MeetingTransitionTarget } from '../../bridge';
import { Button, Dialog } from '../ui';

const copy: Record<
  MeetingTransitionTarget,
  {
    title: string;
    description: string;
    confirm: string;
    busy: string;
    cancel: string;
  }
> = {
  in_progress: {
    title: 'Start this meeting?',
    description:
      'Members can join as soon as it is live. Recording starts only when you select Start recording, and only for members who agreed to recording. A live meeting cannot go back to scheduled.',
    confirm: 'Start meeting',
    busy: 'Starting…',
    cancel: 'Cancel',
  },
  ended: {
    title: 'End this meeting?',
    description:
      'Members can no longer join, and recording stops on every computer in this meeting, including this one. Audio already saved on each computer keeps uploading. An ended meeting cannot be restarted.',
    confirm: 'End meeting',
    busy: 'Ending…',
    cancel: 'Keep meeting live',
  },
};

/** Confirms a start or end. Both are one-way on the server. */
export function LifecycleDialog({
  target,
  pending,
  error,
  onConfirm,
  onDismiss,
}: {
  target: MeetingTransitionTarget | null;
  pending: boolean;
  error: string | null;
  onConfirm: (target: MeetingTransitionTarget) => void;
  onDismiss: () => void;
}) {
  // The native dialog closes without an exit transition, so the copy for a
  // closed dialog is never seen.
  const action = target ?? 'in_progress';
  const text = copy[action];
  const confirmButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  return (
    <Dialog
      open={target !== null}
      title={text.title}
      description={text.description}
      // Ending is the destructive one, so it starts on the safe choice.
      initialFocus={action === 'ended' ? cancelButton : confirmButton}
      dismissDisabled={pending}
      onDismiss={onDismiss}
    >
      {error && (
        <p className="tm-field-error meeting-dialog-error" role="alert">
          {error}
        </p>
      )}
      <div className="meeting-dialog-actions">
        <Button ref={cancelButton} disabled={pending} onClick={onDismiss}>
          {text.cancel}
        </Button>
        <Button
          ref={confirmButton}
          variant={action === 'ended' ? 'danger' : 'primary'}
          loading={pending}
          onClick={() => onConfirm(action)}
        >
          {pending ? text.busy : text.confirm}
        </Button>
      </div>
    </Dialog>
  );
}
