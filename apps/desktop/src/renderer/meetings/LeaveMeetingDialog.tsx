import { useRef } from 'react';
import { Button, Dialog } from '../ui';

/**
 * Confirms leaving a live meeting (FEAT-09). A member leaves at once. The
 * current Meeting Host cannot leave while hosting, so their dialog offers
 * the two ways out instead: hand hosting to someone in the meeting and then
 * leave, or end the meeting for everyone. Every version starts on the safe
 * choice, staying.
 */
export function LeaveMeetingDialog({
  open,
  host,
  pending,
  error,
  onLeave,
  onTransfer,
  onEnd,
  onDismiss,
}: {
  open: boolean;
  /** The caller is the current Meeting Host. */
  host: boolean;
  pending: boolean;
  error: string | null;
  onLeave: () => void;
  onTransfer: () => void;
  onEnd: () => void;
  onDismiss: () => void;
}) {
  const stayButton = useRef<HTMLButtonElement>(null);

  return (
    <Dialog
      open={open}
      title="Leave this meeting?"
      description={
        host
          ? 'You are the Meeting Host. Before you leave, give hosting to someone in the meeting, or end the meeting for everyone.'
          : 'Recording stops on this computer. Audio already saved keeps uploading. You can join again while the meeting is live.'
      }
      initialFocus={stayButton}
      dismissDisabled={pending}
      onDismiss={onDismiss}
    >
      {error && (
        <p className="tm-field-error meeting-dialog-error" role="alert">
          {error}
        </p>
      )}
      <div className="meeting-dialog-actions">
        <Button ref={stayButton} disabled={pending} onClick={onDismiss}>
          Stay in meeting
        </Button>
        {host ? (
          <>
            <Button variant="danger" onClick={onEnd}>
              End meeting for everyone
            </Button>
            <Button variant="primary" onClick={onTransfer}>
              Transfer hosting and leave
            </Button>
          </>
        ) : (
          <Button variant="primary" loading={pending} onClick={onLeave}>
            {pending ? 'Leaving…' : 'Leave meeting'}
          </Button>
        )}
      </div>
    </Dialog>
  );
}
