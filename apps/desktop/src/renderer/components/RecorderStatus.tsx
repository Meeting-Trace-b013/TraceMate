import type { PauseReason } from '@tracemate/contracts';
import type { RecorderStatusKey } from '../../live-status';
import {
  recorderStatusLabels,
  recorderStatusNotes,
} from '../meetings/live-status-labels';

/**
 * One participant's recorder state for the leader (Task 3.8). The word carries
 * the meaning. The data attribute only adds colour, and the tooltip repeats
 * the legend under the table for No signal and Not reported yet.
 *
 * `pauseReason` arrives typed but is deliberately not rendered here.
 * TODO(Task 3.9): show the pause reason to the leader next to "Paused".
 */
export function RecorderStatus({
  status,
}: {
  status: RecorderStatusKey;
  pauseReason: PauseReason | null;
}) {
  return (
    <span
      className="recorder-status"
      data-recorder={status}
      title={recorderStatusNotes[status]}
    >
      {recorderStatusLabels[status]}
    </span>
  );
}
