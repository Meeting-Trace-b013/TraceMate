import type { Meeting, MeetingParticipant } from '@tracemate/contracts';
import { useCallback, useState, type FormEvent } from 'react';
import type { AuthController } from '../auth/auth-controller';
import { runProjectRequest } from '../projects/project-requests';
import { useProjectList } from '../projects/useProjectList';
import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import { Button, Dialog, FormField, Select } from '../ui';
import { formatDateTime } from './labels';

const identify = (participant: MeetingParticipant) => participant.id;

export function TransferHostDialog({
  controller,
  meeting,
  onDismiss,
  onTransferred,
}: {
  controller: AuthController;
  meeting: Meeting;
  onDismiss: () => void;
  onTransferred: (meeting: Meeting) => void;
}) {
  const read = useCallback(
    (cursor: string | null) =>
      runProjectRequest(controller, (bridge) =>
        bridge.listMeetingParticipants(meeting.id, cursor),
      ),
    [controller, meeting.id],
  );
  const { page, pending, failure, load } = useProjectList(read, identify);
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const candidates =
    page?.items.filter(
      (participant) => participant.userId !== meeting.hostUserId,
    ) ?? [];

  async function transfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || saving) return;
    setSaving(true);
    setError(undefined);
    const result = await runProjectRequest(controller, (bridge) =>
      bridge.transferMeetingHost(meeting.id, selected),
    );
    setSaving(false);
    if (result.ok) onTransferred(result.value);
    else setError(result.error.message);
  }

  return (
    <Dialog
      open
      title="Transfer hosting"
      onDismiss={() => {
        if (!saving) onDismiss();
      }}
    >
      <form onSubmit={(event) => void transfer(event)}>
        <p>
          The participant you choose will control this meeting and its group
          recording.
        </p>
        <ProjectListFeedback
          label="participants"
          loaded={!!page}
          pending={pending}
          failure={failure}
          onLoad={load}
          nextCursor={page?.nextCursor}
        >
          {candidates.length > 0 ? (
            <FormField label="New Meeting Host" error={error}>
              {(props) => (
                <Select
                  {...props}
                  value={selected}
                  onChange={(event) => setSelected(event.target.value)}
                  disabled={saving}
                >
                  <option value="">Choose a participant</option>
                  {candidates.map((candidate) => (
                    <option key={candidate.id} value={candidate.userId}>
                      {candidate.displayName || 'Unnamed participant'} ·{' '}
                      {formatDateTime(candidate.joinedAt)}
                    </option>
                  ))}
                </Select>
              )}
            </FormField>
          ) : page && !page.nextCursor ? (
            <p>No other participants have joined this meeting.</p>
          ) : null}
        </ProjectListFeedback>
        <div className="meeting-dialog-actions">
          <Button onClick={onDismiss} disabled={saving}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={saving}
            disabled={!selected}
          >
            Transfer hosting
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
