import type { Meeting } from '@tracemate/contracts';
import { StatusIndicator } from '../ui';
import { meetingStatusLabels } from './labels';
import { meetingWhen } from './meeting-fields';

/**
 * The compact meeting-state line from the design system: a plain-language
 * state and its time. It reads the same in a row and on the meeting page.
 */
export function MeetingState({ meeting }: { meeting: Meeting }) {
  const when = meetingWhen(meeting);
  return (
    <span className="meeting-state">
      <StatusIndicator
        tone={meeting.status === 'in_progress' ? 'success' : 'neutral'}
      >
        {meetingStatusLabels[meeting.status]}
      </StatusIndicator>
      {when && <span className="meeting-state-time">{when}</span>}
    </span>
  );
}
