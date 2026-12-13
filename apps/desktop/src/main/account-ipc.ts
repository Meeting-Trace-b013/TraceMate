import {
  createProjectChannel,
  getProjectChannel,
  listProjectMembersChannel,
  addProjectMemberChannel,
  updateProjectMemberRoleChannel,
  updateProjectSettingsChannel,
  type AddProjectMemberInput,
  type AssignableProjectRole,
  getConsentNoticeChannel,
  getMeetingChannel,
  getOwnAttendanceChannel,
  getSessionChannel,
  joinMeetingChannel,
  listMeetingsChannel,
  listProjectsChannel,
  registerChannel,
  signInChannel,
  signOutChannel,
  type CreateProjectInput,
  type DesktopResult,
  type JoinMeetingInput,
  type RegisterInput,
  type SignInInput,
} from '../bridge';
import type { AccountService } from './account-service';
import { isConferenceApp, isProjectAiSettings } from './api-validation';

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

export function readRegisterInput(value: unknown): RegisterInput | undefined {
  const input = fields(value, ['email', 'password', 'displayName']);
  if (
    input &&
    boundedString(input.email, 320) &&
    boundedString(input.password, 1024) &&
    boundedString(input.displayName, 400)
  ) {
    return {
      email: input.email,
      password: input.password,
      displayName: input.displayName,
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

function isAssignableRole(value: unknown): value is AssignableProjectRole {
  return value === 'leader' || value === 'reviewer' || value === 'member';
}

function readAddMemberInput(value: unknown): AddProjectMemberInput | undefined {
  const input = fields(value, ['email', 'roleKey', 'requestId']);
  if (
    input &&
    boundedString(input.email, 254) &&
    isAssignableRole(input.roleKey) &&
    typeof input.requestId === 'string' &&
    requestId.test(input.requestId)
  ) {
    return {
      email: input.email,
      roleKey: input.roleKey,
      requestId: input.requestId,
    };
  }
}

export function readJoinMeetingInput(
  value: unknown,
): JoinMeetingInput | undefined {
  const input = fields(value, [
    'meetingId',
    'conferenceApp',
    'decision',
    'noticeVersion',
    'requestId',
  ]);
  if (
    input &&
    isEntityId(input.meetingId) &&
    isConferenceApp(input.conferenceApp) &&
    (input.decision === 'granted' ||
      input.decision === 'declined' ||
      input.decision === 'withdrawn') &&
    typeof input.noticeVersion === 'string' &&
    input.noticeVersion.length > 0 &&
    input.noticeVersion.length <= 128 &&
    typeof input.requestId === 'string' &&
    requestId.test(input.requestId)
  ) {
    return {
      meetingId: input.meetingId,
      conferenceApp: input.conferenceApp,
      decision: input.decision,
      noticeVersion: input.noticeVersion,
      requestId: input.requestId,
    };
  }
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
    [signOutChannel]: () => service.signOut(),
    [listProjectsChannel]: async (cursor) =>
      isCursor(cursor) ? service.listProjects(cursor) : invalidInput(),
    [createProjectChannel]: async (value) => {
      const input = readCreateProjectInput(value);
      return input ? service.createProject(input) : invalidInput();
    },
    [getProjectChannel]: async (projectId) =>
      isEntityId(projectId) ? service.getProject(projectId) : invalidInput(),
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
      isEntityId(projectId) && isEntityId(userId) && isAssignableRole(roleKey)
        ? service.updateProjectMemberRole(projectId, userId, roleKey)
        : invalidInput(),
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
    [getMeetingChannel]: async (meetingId) =>
      isEntityId(meetingId) ? service.getMeeting(meetingId) : invalidInput(),
    [getOwnAttendanceChannel]: async (meetingId) =>
      isEntityId(meetingId)
        ? service.getOwnAttendance(meetingId)
        : invalidInput(),
    [getConsentNoticeChannel]: async (meetingId) =>
      isEntityId(meetingId)
        ? service.getConsentNotice(meetingId)
        : invalidInput(),
    [joinMeetingChannel]: async (value) => {
      const input = readJoinMeetingInput(value);
      return input ? service.joinMeeting(input) : invalidInput();
    },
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
