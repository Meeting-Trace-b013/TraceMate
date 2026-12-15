import type { Meeting, ProjectRoleKey } from '@tracemate/contracts';
import { formatDateTime } from './labels';

/**
 * A desktop limit for readable rows and headings. The API only requires a
 * trimmed, nonblank title without control characters.
 */
export const maxMeetingTitleLength = 200;

/** ADR 014: owners and leaders hold `meetings.manage`. */
export function canManageMeetings(role: ProjectRoleKey | null): boolean {
  return role === 'owner' || role === 'leader';
}

/**
 * ADR 014 `meetings.start`: only the leader starts a meeting (FIX-05). Owners
 * still schedule and end meetings. The server enforces this on every request.
 */
export function canStartMeetings(role: ProjectRoleKey | null): boolean {
  return role === 'leader';
}

export function validateMeetingTitle(value: string): string | undefined {
  const title = value.trim();
  if (!title) return 'Enter a meeting title.';
  if ([...title].length > maxMeetingTitleLength)
    return `Use ${maxMeetingTitleLength} characters or fewer.`;
  if (/[\p{Cc}\p{Surrogate}]/u.test(title))
    return 'Remove control or invalid characters from the title.';
}

const pad = (value: number) => String(value).padStart(2, '0');

function localDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function localTime(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The next half hour on this computer's clock, as form values. */
export function defaultSchedule(now = new Date()): {
  date: string;
  time: string;
} {
  const next = new Date(now);
  next.setSeconds(0, 0);
  next.setMinutes(next.getMinutes() < 30 ? 30 : 60);
  return { date: localDate(next), time: localTime(next) };
}

export type ScheduleResult =
  | { startsAt: string; error?: never }
  | { startsAt?: never; error: { field: 'date' | 'time'; message: string } };

/**
 * Converts the local date and time fields to the canonical UTC timestamp the
 * API returns (millisecond precision, uppercase separators).
 */
export function scheduledStart(date: string, time: string): ScheduleResult {
  if (!date) return { error: { field: 'date', message: 'Choose a date.' } };
  const day = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  if (!day) return { error: { field: 'date', message: 'Enter a valid date.' } };
  if (!time)
    return { error: { field: 'time', message: 'Choose a start time.' } };
  const clock = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d{1,3})?)?$/u.exec(time);
  if (!clock)
    return { error: { field: 'time', message: 'Enter a valid time.' } };
  const [year, month, dayOfMonth] = day.slice(1).map(Number) as [
    number,
    number,
    number,
  ];
  const [hours, minutes] = clock.slice(1).map(Number) as [number, number];
  if (hours > 23 || minutes > 59)
    return { error: { field: 'time', message: 'Enter a valid time.' } };
  const start = new Date(year, month - 1, dayOfMonth, hours, minutes);
  // Date rolls 30 February into March; the fields must survive unchanged.
  if (
    start.getFullYear() !== year ||
    start.getMonth() !== month - 1 ||
    start.getDate() !== dayOfMonth ||
    year < 1
  )
    return { error: { field: 'date', message: 'Enter a valid date.' } };
  // A clock change can skip a local time, such as 02:30 in spring.
  if (start.getHours() !== hours || start.getMinutes() !== minutes)
    return {
      error: {
        field: 'time',
        message: 'This time does not exist on this computer’s clock that day.',
      },
    };
  const iso = start.toISOString();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(iso))
    return { error: { field: 'date', message: 'Enter a valid date.' } };
  return { startsAt: iso };
}

export function localTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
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
