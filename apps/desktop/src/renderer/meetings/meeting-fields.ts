import type { Meeting } from '@tracemate/contracts';
import { formatDateTime } from './labels';

/**
 * A desktop limit for readable rows and headings. The API only requires a
 * trimmed, nonblank title without control characters.
 */
export const maxMeetingTitleLength = 200;

export function validateMeetingTitle(value: string): string | undefined {
  const title = value.trim();
  if (!title) return 'Enter a meeting title.';
  if ([...title].length > maxMeetingTitleLength)
    return `Use ${maxMeetingTitleLength} characters or fewer.`;
  if (/[\p{Cc}\p{Surrogate}]/u.test(title))
    return 'Remove control or invalid characters from the title.';
}

/** Lifecycle order. The server only moves forward: scheduled, live, ended. */
const lifecycle: Record<Meeting['status'], number> = {
  scheduled: 0,
  in_progress: 1,
  ended: 2,
};

/**
 * Keeps the most advanced meeting state. A read that started before a start
 * or end can return the earlier state; it never moves the page backwards.
 */
export function laterMeeting(current: Meeting, incoming: Meeting): Meeting {
  if (lifecycle[incoming.status] < lifecycle[current.status]) return current;
  if (lifecycle[incoming.status] > lifecycle[current.status]) return incoming;
  return {
    ...incoming,
    startedAt: incoming.startedAt ?? current.startedAt,
    endedAt: incoming.endedAt ?? current.endedAt,
  };
}

/** A state seen only through attendance (no timestamps) still advances. */
export function withStatus(
  meeting: Meeting,
  status: Meeting['status'],
): Meeting {
  return laterMeeting(meeting, { ...meeting, status });
}

const listOrder: Record<Meeting['status'], number> = {
  in_progress: 0,
  scheduled: 1,
  ended: 2,
};

const time = (value: string | null) => (value ? Date.parse(value) : 0);

/**
 * Live meetings first (latest start first), then scheduled (soonest first),
 * then ended (most recent first). The API pages by ID, so this orders the
 * rows that are loaded.
 */
export function orderMeetings(items: readonly Meeting[]): Meeting[] {
  return items.toSorted((a, b) => {
    const byStatus = listOrder[a.status] - listOrder[b.status];
    if (byStatus) return byStatus;
    const byTime =
      a.status === 'scheduled'
        ? time(a.startsAt) - time(b.startsAt)
        : a.status === 'in_progress'
          ? time(b.startedAt) - time(a.startedAt)
          : time(b.endedAt) - time(a.endedAt);
    return byTime || a.id.localeCompare(b.id);
  });
}

/**
 * The time phrase that follows the state in a meeting row and the page
 * header: "Live · Started …", "Scheduled · Starts …", "Ended · <time>".
 * Empty when the time is not known yet.
 */
export function meetingWhen(meeting: Meeting, now = Date.now()): string {
  switch (meeting.status) {
    case 'in_progress':
      return meeting.startedAt
        ? `Started ${formatDateTime(meeting.startedAt)}`
        : '';
    case 'ended':
      return formatDateTime(meeting.endedAt);
    case 'scheduled':
      return Date.parse(meeting.startsAt) < now
        ? `Was due ${formatDateTime(meeting.startsAt)}`
        : `Starts ${formatDateTime(meeting.startsAt)}`;
  }
}
