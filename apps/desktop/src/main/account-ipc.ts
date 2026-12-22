import type { AcceptAgreements, PolicyVersions } from '@tracemate/contracts';
import {
  createProjectChannel,
  getProjectChannel,
  getProjectSummaryChannel,
  listProjectMembersChannel,
  addProjectMemberChannel,
  deleteProjectChannel,
  updateProjectMemberRoleChannel,
  updateProjectSettingsChannel,
  type AddProjectMemberInput,
  attendMeetingChannel,
  createMeetingChannel,
  transitionMeetingChannel,
  type CreateMeetingInput,
  type MeetingTransitionTarget,
  removeProjectMemberChannel,
  transferMeetingHostChannel,
  setGroupRecordingChannel,
  listMeetingParticipantsChannel,
  getMeetingChannel,
  getOwnAttendanceChannel,
  getSessionChannel,
  getRecordingConsentChannel,
  changeRecordingConsentChannel,
  getFinalizeOverviewChannel,
  getLatestProcessingJobChannel,
  requestProcessingChannel,
  type RequestProcessingInput,
  getMeetingResultsChannel,
  listTranscriptSegmentsChannel,
  type TranscriptPageInput,
  listMeetingsChannel,
  listProjectsChannel,
  acceptAgreementsChannel,
  getAgreementsChannel,
  getPoliciesChannel,
  registerChannel,
  signInChannel,
  signOutChannel,
  type CreateProjectInput,
  type DesktopResult,
  type RecordingConsentInput,
  type RegisterInput,
  type SignInInput,
} from '../bridge';
import type { AccountService } from './account-service';
import {
  isConferenceApp,
  isProjectAiSettings,
  isProjectRole,
} from './api-validation';

type Fields = Record<string, unknown>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** Matches the API's Idempotency-Key rule: 1 to 128 printable characters. */
const requestId = /^[\x21-\x7e]{1,128}$/u;
const maxCursorLength = 4096;

function fields(value: unknown, keys: readonly string[]): Fields | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Fields;
  const own = Object.keys(record);
  return own.length === keys.length && own.every((key) => keys.includes(key))
    ? record
    : undefined;
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

export function isEntityId(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

function isCursor(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' &&
      value.length > 0 &&
      value.length <= maxCursorLength)
  );
}

export function readSignInInput(value: unknown): SignInInput | undefined {
  const input = fields(value, ['email', 'password']);
  if (
    input &&
    boundedString(input.email, 320) &&
    boundedString(input.password, 1024)
  ) {
    return { email: input.email, password: input.password };
  }
}

const versionName = /^[a-z0-9][a-z0-9.-]{0,63}$/u;

function isVersionName(value: unknown): value is string {
  return typeof value === 'string' && versionName.test(value);
}

function readPolicyVersions(value: unknown): PolicyVersions | undefined {
  const input = fields(value, [
    'termsVersion',
    'privacyVersion',
    'recordingVersion',
  ]);
  if (
    input &&
    isVersionName(input.termsVersion) &&
    isVersionName(input.privacyVersion) &&
    isVersionName(input.recordingVersion)
  ) {
    return {
      termsVersion: input.termsVersion,
      privacyVersion: input.privacyVersion,
      recordingVersion: input.recordingVersion,
    };
  }
}

export function readRegisterInput(value: unknown): RegisterInput | undefined {
  const input = fields(value, [
    'email',
    'password',
    'displayName',
    'agreements',
  ]);
  const agreements = input && readPolicyVersions(input.agreements);
  if (
    input &&
    agreements &&
    boundedString(input.email, 320) &&
    boundedString(input.password, 1024) &&
    boundedString(input.displayName, 400)
  ) {
    return {
      email: input.email,
      password: input.password,
      displayName: input.displayName,
      agreements,
    };
  }
}

export function readAcceptAgreementsInput(
  value: unknown,
): AcceptAgreements | undefined {
  const input = fields(value, ['termsVersion', 'privacyVersion', 'recording']);
  const recording = input && fields(input.recording, ['version', 'decision']);
  if (
    input &&
    recording &&
    isVersionName(input.termsVersion) &&
    isVersionName(input.privacyVersion) &&
    isVersionName(recording.version) &&
    (recording.decision === 'granted' || recording.decision === 'declined')
  ) {
    return {
      termsVersion: input.termsVersion,
      privacyVersion: input.privacyVersion,
      recording: { version: recording.version, decision: recording.decision },
    };
  }
}

export function readCreateProjectInput(
  value: unknown,
): CreateProjectInput | undefined {
  const input = fields(value, ['name', 'requestId']);
  if (
    input &&
    boundedString(input.name, 400) &&
    typeof input.requestId === 'string' &&
    requestId.test(input.requestId)
  ) {
    return { name: input.name, requestId: input.requestId };
  }
}

function readAddMemberInput(value: unknown): AddProjectMemberInput | undefined {
  const input = fields(value, ['email', 'requestId']);
  if (
    input &&
    boundedString(input.email, 254) &&
    typeof input.requestId === 'string' &&
    requestId.test(input.requestId)
  ) {
    return {
      email: input.email,
      requestId: input.requestId,
    };
  }
}

/**
 * The renderer limits titles to 200 characters. This bound keeps any request
 * well inside the API's 4 KiB meeting body limit.
 */
const maxMeetingTitleLength = 400;
const canonicalUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

/** Mirrors the API: trimmed, nonblank, no control or unpaired surrogates. */
function isMeetingTitle(value: unknown): value is string {
  return (
    boundedString(value, maxMeetingTitleLength) &&
    value.trim() === value &&
    value.length > 0 &&
    !/[\p{Cc}\p{Surrogate}]/u.test(value)
  );
}

function isCanonicalUtc(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    canonicalUtc.test(value) &&
    !value.startsWith('0000') &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

export function readCreateMeetingInput(
  value: unknown,
): CreateMeetingInput | undefined {
  const input = fields(value, ['title', 'startsAt', 'requestId']);
  if (
    input &&
    isMeetingTitle(input.title) &&
    isCanonicalUtc(input.startsAt) &&
    typeof input.requestId === 'string' &&
    requestId.test(input.requestId)
  ) {
    return {
      title: input.title,
      startsAt: input.startsAt,
      requestId: input.requestId,
    };
  }
}

function isTransitionTarget(value: unknown): value is MeetingTransitionTarget {
  return value === 'in_progress' || value === 'ended';
}

/** A change made in Settings → Privacy & Recording (ADR 037). */
export function readRecordingConsentInput(
  value: unknown,
): RecordingConsentInput | undefined {
  const grant = fields(value, ['decision', 'noticeVersion', 'requestId']);
  if (
    grant &&
    grant.decision === 'granted' &&
    typeof grant.noticeVersion === 'string' &&
    grant.noticeVersion.length > 0 &&
    grant.noticeVersion.length <= 64 &&
    typeof grant.requestId === 'string' &&
    requestId.test(grant.requestId)
  )
    return {
      decision: 'granted',
      noticeVersion: grant.noticeVersion,
      requestId: grant.requestId,
    };
  const withdrawal = fields(value, ['decision', 'requestId']);
  if (
    withdrawal &&
    withdrawal.decision === 'withdrawn' &&
    typeof withdrawal.requestId === 'string' &&
    requestId.test(withdrawal.requestId)
  )
    return { decision: 'withdrawn', requestId: withdrawal.requestId };
}

function invalidInput(): DesktopResult<never> {
  return {
    ok: false,
    error: { kind: 'invalid-input', message: 'The request is invalid.' },
  };
}

export type IpcHandler = (...args: unknown[]) => Promise<unknown>;

/**
 * Maps each account channel to a handler that validates the renderer's
 * arguments before calling the service. Invalid arguments never reach the API.
 */
export function createAccountHandlers(
  service: AccountService,
): Record<string, IpcHandler> {
  return {
    [getSessionChannel]: () => service.getSession(),
    [signInChannel]: async (value) => {
      const input = readSignInInput(value);
      return input ? service.signIn(input) : invalidInput();
    },
    [registerChannel]: async (value) => {
      const input = readRegisterInput(value);
      return input ? service.register(input) : invalidInput();
    },
    [getPoliciesChannel]: () => service.getPolicies(),
    [getAgreementsChannel]: () => service.getAgreements(),
    [acceptAgreementsChannel]: async (value) => {
      const input = readAcceptAgreementsInput(value);
      return input ? service.acceptAgreements(input) : invalidInput();
    },
    [signOutChannel]: () => service.signOut(),
    [listProjectsChannel]: async (cursor) =>
      isCursor(cursor) ? service.listProjects(cursor) : invalidInput(),
    [createProjectChannel]: async (value) => {
      const input = readCreateProjectInput(value);
      return input ? service.createProject(input) : invalidInput();
    },
    [getProjectChannel]: async (projectId) =>
      isEntityId(projectId) ? service.getProject(projectId) : invalidInput(),
    [getProjectSummaryChannel]: async (...args) => {
      const [projectId] = args;
      return args.length === 1 && isEntityId(projectId)
        ? service.getProjectSummary(projectId)
        : invalidInput();
    },
    [listProjectMembersChannel]: async (projectId, cursor) =>
      isEntityId(projectId) && isCursor(cursor)
        ? service.listProjectMembers(projectId, cursor)
        : invalidInput(),
    [addProjectMemberChannel]: async (projectId, value) => {
      const input = readAddMemberInput(value);
      return isEntityId(projectId) && input
        ? service.addProjectMember(projectId, input)
        : invalidInput();
    },
    [updateProjectMemberRoleChannel]: async (projectId, userId, roleKey) =>
      isEntityId(projectId) && isEntityId(userId) && isProjectRole(roleKey)
        ? service.updateProjectMemberRole(projectId, userId, roleKey)
        : invalidInput(),
    [deleteProjectChannel]: async (...args) => {
      const [projectId] = args;
      return args.length === 1 && isEntityId(projectId)
        ? service.deleteProject(projectId)
        : invalidInput();
    },
    [updateProjectSettingsChannel]: async (projectId, value) => {
      const settings = fields(value, [
        'speechLanguage',
        'summaryLanguage',
        'vocabulary',
      ]);
      return isEntityId(projectId) &&
        settings &&
        Array.isArray(settings.vocabulary) &&
        settings.vocabulary.length <= 200 &&
        settings.vocabulary.every((entry: unknown) =>
          boundedString(entry, 200),
        ) &&
        isProjectAiSettings(settings)
        ? service.updateProjectSettings(projectId, settings)
        : invalidInput();
    },
    [listMeetingsChannel]: async (projectId, cursor) =>
      isEntityId(projectId) && isCursor(cursor)
        ? service.listMeetings(projectId, cursor)
        : invalidInput(),
    [createMeetingChannel]: async (projectId, value) => {
      const input = readCreateMeetingInput(value);
      return isEntityId(projectId) && input
        ? service.createMeeting(projectId, input)
        : invalidInput();
    },
    [transitionMeetingChannel]: async (meetingId, status) =>
      isEntityId(meetingId) && isTransitionTarget(status)
        ? service.transitionMeeting(meetingId, status)
        : invalidInput(),
    [removeProjectMemberChannel]: async (projectId, userId) =>
      isEntityId(projectId) && isEntityId(userId)
        ? service.removeProjectMember(projectId, userId)
        : invalidInput(),
    [transferMeetingHostChannel]: async (meetingId, userId) =>
      isEntityId(meetingId) && isEntityId(userId)
        ? service.transferMeetingHost(meetingId, userId)
        : invalidInput(),
    [setGroupRecordingChannel]: async (meetingId, recording) =>
      isEntityId(meetingId) && typeof recording === 'boolean'
        ? service.setGroupRecording(meetingId, recording)
        : invalidInput(),
    [listMeetingParticipantsChannel]: async (meetingId, cursor) =>
      isEntityId(meetingId) &&
      (cursor === null || (typeof cursor === 'string' && cursor.length <= 512))
        ? service.listMeetingParticipants(meetingId, cursor)
        : invalidInput(),
    [getMeetingChannel]: async (meetingId) =>
      isEntityId(meetingId) ? service.getMeeting(meetingId) : invalidInput(),
    [getOwnAttendanceChannel]: async (meetingId) =>
      isEntityId(meetingId)
        ? service.getOwnAttendance(meetingId)
        : invalidInput(),
    [attendMeetingChannel]: async (meetingId, conferenceApp) =>
      isEntityId(meetingId) && isConferenceApp(conferenceApp)
        ? service.attendMeeting(meetingId, conferenceApp)
        : invalidInput(),
    [getRecordingConsentChannel]: () => service.getRecordingConsent(),
    [changeRecordingConsentChannel]: async (value) => {
      const input = readRecordingConsentInput(value);
      return input ? service.changeRecordingConsent(input) : invalidInput();
    },
    [getFinalizeOverviewChannel]: async (meetingId) =>
      isEntityId(meetingId)
        ? service.getFinalizeOverview(meetingId)
        : invalidInput(),
    [getLatestProcessingJobChannel]: async (meetingId) =>
      isEntityId(meetingId)
        ? service.getLatestProcessingJob(meetingId)
        : invalidInput(),
    [requestProcessingChannel]: async (value) => {
      const input = readRequestProcessingInput(value);
      return input ? service.requestProcessing(input) : invalidInput();
    },
    [getMeetingResultsChannel]: async (meetingId) =>
      isEntityId(meetingId)
        ? service.getMeetingResults(meetingId)
        : invalidInput(),
    [listTranscriptSegmentsChannel]: async (value) => {
      const input = readTranscriptPageInput(value);
      return input ? service.listTranscriptSegments(input) : invalidInput();
    },
  };
}

/**
 * A later transcript page: the meeting and job it belongs to and the cursor
 * the previous page gave. Main checks every segment against both IDs.
 */
export function readTranscriptPageInput(
  value: unknown,
): TranscriptPageInput | undefined {
  const input = fields(value, ['meetingId', 'jobId', 'cursor']);
  if (!input || !isEntityId(input.meetingId) || !isEntityId(input.jobId))
    return undefined;
  const { cursor } = input;
  return typeof cursor === 'string' && isCursor(cursor)
    ? { meetingId: input.meetingId, jobId: input.jobId, cursor }
    : undefined;
}

/** The API's limit on the participants in each list of one Finalize request. */
export const maxOmittedParticipants = 50;

/** Up to 50 participant IDs, or undefined for anything else. */
function participantList(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length > maxOmittedParticipants) return;
  const ids: unknown[] = value;
  return ids.every(isEntityId) ? [...ids] : undefined;
}

/**
 * Finalize & process input (Task 3.21, FIX-04). The API rejects a list longer
 * than 50, a duplicate in any letter case, and a participant in both lists, so
 * main refuses them first.
 */
export function readRequestProcessingInput(
  value: unknown,
): RequestProcessingInput | undefined {
  const input = fields(value, [
    'meetingId',
    'omitParticipantIds',
    'processAvailableParticipantIds',
    'requestId',
  ]);
  if (
    !input ||
    !isEntityId(input.meetingId) ||
    typeof input.requestId !== 'string' ||
    !requestId.test(input.requestId)
  )
    return undefined;
  const omitted = participantList(input.omitParticipantIds);
  const available = participantList(input.processAvailableParticipantIds);
  if (!omitted || !available) return undefined;
  const all = [...omitted, ...available];
  if (new Set(all.map((id) => id.toLowerCase())).size !== all.length)
    return undefined;
  return {
    meetingId: input.meetingId,
    omitParticipantIds: omitted,
    processAvailableParticipantIds: available,
    requestId: input.requestId,
  };
}

export interface IpcRegistry<Event> {
  handle(
    channel: string,
    listener: (event: Event, ...args: unknown[]) => unknown,
  ): void;
}

/**
 * Registers handlers behind a sender check. An untrusted sender is refused
 * before the handler, its arguments or the session are touched.
 */
export function registerTrustedHandlers<Event>(
  ipc: IpcRegistry<Event>,
  handlers: Record<string, IpcHandler>,
  assertTrusted: (event: Event, action: string) => void,
): void {
  for (const [channel, handler] of Object.entries(handlers)) {
    ipc.handle(channel, (event, ...args) => {
      assertTrusted(event, `use ${channel}`);
      return handler(...args);
    });
  }
}
