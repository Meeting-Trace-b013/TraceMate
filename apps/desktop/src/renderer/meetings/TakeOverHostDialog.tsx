import type { Meeting } from '@tracemate/contracts';
import { useState } from 'react';
import type { DesktopError } from '../../bridge';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { Button, Dialog } from '../ui';

/**
 * Confirms an emergency Host takeover (FEAT-08). Only the Host changes: the
 * group recording, every member's consent and the meeting history stay as
 * they are. The server refuses it while the Host's TraceMate is running.
 */
export function TakeOverHostDialog({
  controller,
  meeting,
  userId,
  hostName,
  onDismiss,
  onTakenOver,
  onRefused,
}: {
  controller: AuthController;
  meeting: Meeting;
  /** The signed-in account, who becomes the Host. */
  userId: string;
  hostName: string;
  onDismiss: () => void;
  onTakenOver: (meeting: Meeting) => void;
  /** The takeover is no longer possible, so the dialog closes. */
  onRefused: (error: DesktopError) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function takeOver() {
    if (saving) return;
    setSaving(true);
    setError(null);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.transferMeetingHost(meeting.id, userId),
    );
    setSaving(false);
    if (result.ok) onTakenOver(result.value);
    else if (
      result.error.kind === 'conflict' ||
      result.error.kind === 'forbidden' ||
      result.error.kind === 'not-found'
    )
      onRefused(result.error);
    // Recoverable: keep the dialog so the same action can be retried.
    else setError(result.error.message);
  }

  return (
    <Dialog
      open
      title="Take over hosting"
      dismissDisabled={saving}
      onDismiss={() => {
        if (!saving) onDismiss();
      }}
    >
      <p>
        You become the Meeting Host and control this meeting and its group
        recording. Recording continues as it is, nobody’s consent changes, and{' '}
        <bdi dir="auto">{hostName}</bdi> joins as a participant if they come
        back.
      </p>
      {error && (
        <p className="meeting-step-alert" role="alert">
          {error}
        </p>
      )}
      <div className="meeting-dialog-actions">
        <Button onClick={onDismiss} disabled={saving}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={saving}
          onClick={() => void takeOver()}
        >
          Take over hosting
        </Button>
      </div>
    </Dialog>
  );
}
