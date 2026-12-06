import type {
  ConferenceApp,
  Meeting,
  ProjectRoleKey,
} from '@tracemate/contracts';

/** Product names for the wire values (CONTRACT_NOTES wire vocabulary). */
export const meetingStatusLabels: Record<Meeting['status'], string> = {
  scheduled: 'Scheduled',
  in_progress: 'Live',
  ended: 'Ended',
};

export const roleLabels: Record<ProjectRoleKey, string> = {
  owner: 'Owner',
  leader: 'Leader',
  reviewer: 'Reviewer',
  member: 'Member',
};

export const conferenceAppOptions: readonly {
  value: ConferenceApp;
  label: string;
}[] = [
  { value: 'teams', label: 'Microsoft Teams' },
  { value: 'zoom', label: 'Zoom' },
  { value: 'google_meet', label: 'Google Meet' },
  { value: 'discord', label: 'Discord' },
  { value: 'other', label: 'Other' },
];

export function formatDateTime(value: string | null): string {
  if (!value) return '';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

/** The most relevant time for a meeting in its current state. */
export function meetingTimeLabel(meeting: Meeting): string {
  if (meeting.status === 'in_progress' && meeting.startedAt) {
    return `Started ${formatDateTime(meeting.startedAt)}`;
  }
  if (meeting.status === 'ended' && meeting.endedAt) {
    return `Ended ${formatDateTime(meeting.endedAt)}`;
  }
  return `Scheduled for ${formatDateTime(meeting.startsAt)}`;
}
