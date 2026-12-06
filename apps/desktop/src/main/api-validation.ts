import type {
  AccountUser,
  APIError,
  AuthSession,
  ConferenceApp,
  ConsentNotice,
  ConsentRecord,
  Meeting,
  MeetingPage,
  MeetingParticipant,
  Project,
  ProjectMemberPage,
  ProjectPage,
  ProjectRoleKey,
} from '@tracemate/contracts';

/**
 * Runtime checks for the API responses the desktop reads. Main validates every
 * body before it reaches the renderer, so a wrong or hostile server cannot pass
 * unexpected shapes through the bridge.
 */

type Fields = Record<string, unknown>;

export const conferenceApps = [
  'teams',
  'zoom',
  'google_meet',
  'discord',
  'other',
] as const satisfies readonly ConferenceApp[];

export const projectRoles = [
  'owner',
  'leader',
  'reviewer',
  'member',
] as const satisfies readonly ProjectRoleKey[];

const meetingStatuses = ['scheduled', 'in_progress', 'ended'] as const;
const consentDecisions = ['granted', 'declined', 'withdrawn'] as const;
const consentStates = ['pending', ...consentDecisions] as const;

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isText(value: unknown): value is string {
  return isString(value) && value.length > 0;
}

function isTimestamp(value: unknown): value is string {
  return isString(value) && !Number.isNaN(Date.parse(value));
}

function isNullableTimestamp(value: unknown): value is string | null {
  return value === null || isTimestamp(value);
}

function isOneOf<T extends string>(
  values: readonly T[],
  value: unknown,
): value is T {
  return isString(value) && (values as readonly string[]).includes(value);
}

function isPage<T>(
  value: unknown,
  isItem: (item: unknown) => item is T,
): value is { items: T[]; nextCursor: string | null } {
  return (
    isObject(value) &&
    Array.isArray(value.items) &&
    value.items.every(isItem) &&
    (value.nextCursor === null || isText(value.nextCursor))
  );
}

export function isConferenceApp(value: unknown): value is ConferenceApp {
  return isOneOf(conferenceApps, value);
}

export function isAccountUser(value: unknown): value is AccountUser {
  return (
    isObject(value) &&
    isText(value.id) &&
    isText(value.displayName) &&
    isText(value.email)
  );
}

export function isAuthSession(value: unknown): value is AuthSession {
  return (
    isObject(value) &&
    isText(value.accessToken) &&
    isTimestamp(value.expiresAt) &&
    isAccountUser(value.user)
  );
}

export function isProject(value: unknown): value is Project {
  return (
    isObject(value) &&
    isText(value.id) &&
    isText(value.name) &&
    isTimestamp(value.createdAt) &&
    isObject(value.aiSettings)
  );
}

export function isProjectPage(value: unknown): value is ProjectPage {
  return isPage(value, isProject);
}

export function isProjectMemberPage(
  value: unknown,
): value is ProjectMemberPage {
  return isPage(
    value,
    (item): item is ProjectMemberPage['items'][number] =>
      isObject(item) &&
      isText(item.projectId) &&
      isText(item.userId) &&
      isOneOf(projectRoles, item.roleKey) &&
      isTimestamp(item.joinedAt),
  );
}

export function isMeeting(value: unknown): value is Meeting {
  return (
    isObject(value) &&
    isText(value.id) &&
    isText(value.projectId) &&
    isText(value.title) &&
    isOneOf(meetingStatuses, value.status) &&
    isTimestamp(value.startsAt) &&
    isNullableTimestamp(value.startedAt) &&
    isNullableTimestamp(value.endedAt)
  );
}

export function isMeetingPage(value: unknown): value is MeetingPage {
  return isPage(value, isMeeting);
}

export function isConsentNotice(value: unknown): value is ConsentNotice {
  return isObject(value) && isText(value.version) && isText(value.text);
}

export function isMeetingParticipant(
  value: unknown,
): value is MeetingParticipant {
  return (
    isObject(value) &&
    isText(value.id) &&
    isText(value.meetingId) &&
    isText(value.userId) &&
    isTimestamp(value.joinedAt) &&
    isOneOf(consentStates, value.consentState) &&
    (value.conferenceApp === null || isConferenceApp(value.conferenceApp)) &&
    (value.recorderPresence === null || isObject(value.recorderPresence))
  );
}

export function isConsentRecord(value: unknown): value is ConsentRecord {
  return (
    isObject(value) &&
    isText(value.id) &&
    isText(value.participantId) &&
    isOneOf(consentDecisions, value.decision) &&
    isText(value.noticeVersion) &&
    isTimestamp(value.recordedAt)
  );
}

export function isApiError(value: unknown): value is APIError {
  return (
    isObject(value) &&
    isString(value.error) &&
    isString(value.message) &&
    isText(value.code)
  );
}
