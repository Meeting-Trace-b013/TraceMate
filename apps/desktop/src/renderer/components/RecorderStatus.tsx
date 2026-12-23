import type { LivePauseReason, RecorderStatusKey } from '../../live-status';
import {
  pauseReasonText,
  recorderStatusLabels,
  recorderStatusNotes,
} from '../meetings/live-status-labels';

/**
 * One participant's recorder state for the panel's readers (Tasks 3.8, 3.9). The words
 * carry the meaning. The data attribute only adds colour, and the tooltip
 * repeats the legend under the table.
 *
 * A paused recorder shows its reason, "Paused · Muted", with what the Host
 * can do in the tooltip. Every other status ignores `pauseReason`, so a stale
 * value can never show next to Recording, Idle or No signal.
 */
export function RecorderStatus({
  status,
  pauseReason,
}: {
  status: RecorderStatusKey;
  pauseReason: LivePauseReason | null;
}) {
  const reason =
    status === 'paused' && pauseReason ? pauseReasonText(pauseReason) : null;
  return (
    <span
      className="recorder-status"
      data-recorder={status}
      data-pause-reason={reason ? (pauseReason ?? undefined) : undefined}
      title={reason ? reason.hint : recorderStatusNotes[status]}
    >
      {recorderStatusLabels[status]}
      {reason ? ` · ${reason.label}` : null}
    </span>
  );
}
