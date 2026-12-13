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
  MeetingParticipantPage,
  PauseReason,
  Project,
  ProjectAiSettings,
  ProjectMember,
  ProjectMemberPage,
  ProjectPage,
  ProjectRoleKey,
  RecorderPresence,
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

const speechLanguages = ['arabic', 'english', 'mixed', 'auto'] as const;
const summaryLanguages = ['meeting_language', 'arabic', 'english'] as const;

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
    isProjectAiSettings(value.aiSettings)
  );
}

export function isProjectPage(value: unknown): value is ProjectPage {
  return isPage(value, isProject);
}

export function isProjectAiSettings(
  value: unknown,
): value is ProjectAiSettings {
  return (
    isObject(value) &&
    isOneOf(speechLanguages, value.speechLanguage) &&
    isOneOf(summaryLanguages, value.summaryLanguage) &&
    Array.isArray(value.vocabulary) &&
    value.vocabulary.every(isString)
  );
}

export function isProjectMember(value: unknown): value is ProjectMember {
  return (
    isObject(value) &&
    isText(value.projectId) &&
    isText(value.userId) &&
    isOneOf(projectRoles, value.roleKey) &&
    isTimestamp(value.joinedAt)
  );
}

export function isProjectMemberPage(
  value: unknown,
): value is ProjectMemberPage {
  return isPage(value, isProjectMember);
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
    // Required since Task 3.8. Checked strictly only where it is shown
    // (isListedParticipant), so joining keeps working with an older API.
    (value.displayName === undefined || isString(value.displayName)) &&
    isTimestamp(value.joinedAt) &&
    isOneOf(consentStates, value.consentState) &&
    (value.conferenceApp === null || isConferenceApp(value.conferenceApp)) &&
    (value.recorderPresence === null || isObject(value.recorderPresence))
  );
}

export const pauseReasons = [
  'mute_detected',
  'mute_unavailable',
  'manual',
  'device_interrupted',
  'permission_lost',
] as const satisfies readonly PauseReason[];

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * A pause reason code: one this desktop knows, or a well-formed code a newer
 * API may add. The panel shows an unknown one as "other reason" (Task 3.9)
 * instead of treating the whole list as unreadable.
 */
function isPauseReasonCode(value: unknown): boolean {
  return (
    isOneOf(pauseReasons, value) ||
    (isString(value) && /^[a-z][a-z0-9_]{0,63}$/u.test(value))
  );
}

/** The full presence shape (ADR 028). `paused` needs a reason. */
export function isRecorderPresence(value: unknown): value is RecorderPresence {
  if (!isObject(value)) return false;
  const status = value.status;
  const reasonOk =
    status === 'paused'
      ? isPauseReasonCode(value.pauseReason)
      : value.pauseReason === null || isPauseReasonCode(value.pauseReason);
  return (
    isOneOf(['idle', 'recording', 'paused', 'no_signal'] as const, status) &&
    reasonOk &&
    (value.muteMode === null ||
      isOneOf(['default', 'strict'] as const, value.muteMode)) &&
    isCount(value.chunksSaved) &&
    isCount(value.chunksUploaded) &&
    isCount(value.chunksWaiting) &&
    isNullableTimestamp(value.lastHeartbeatAt)
  );
}

/**
 * A participant as the leader's live status panel needs it (Task 3.8): a
 * display name and a fully valid presence or null.
 */
export function isListedParticipant(
  value: unknown,
): value is MeetingParticipant {
  return (
    isMeetingParticipant(value) &&
    isText((value as unknown as Fields).displayName) &&
    (value.recorderPresence === null ||
      isRecorderPresence(value.recorderPresence))
  );
}

export function isListedParticipantPage(
  value: unknown,
): value is MeetingParticipantPage {
  return isPage(value, isListedParticipant);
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
