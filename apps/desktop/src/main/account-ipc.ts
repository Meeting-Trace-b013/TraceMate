import type {
  AcceptAgreements,
  JsonValue,
  PolicyVersions,
} from '@tracemate/contracts';
import {
  createProjectChannel,
  getProjectChannel,
  getProjectSummaryChannel,
  listProjectMembersChannel,
  addProjectMemberChannel,
  deleteProjectChannel,
  archiveProjectChannel,
  reopenProjectChannel,
  listArchivedProjectsChannel,
  updateProjectMemberRoleChannel,
  updateProjectSettingsChannel,
  type AddProjectMemberInput,
  attendMeetingChannel,
  leaveMeetingChannel,
  deleteMeetingChannel,
  createMeetingChannel,
  transitionMeetingChannel,
  type CreateMeetingInput,
  type MeetingTransitionTarget,
  removeProjectMemberChannel,
  transferMeetingHostChannel,
  setGroupRecordingChannel,
  listMeetingParticipantsChannel,
  listMeetingRosterChannel,
  getMeetingChannel,
  getOwnAttendanceChannel,
  getSessionChannel,
  getRecordingConsentChannel,
  changeRecordingConsentChannel,
  getFinalizeOverviewChannel,
  getLatestProcessingJobChannel,
  requestProcessingChannel,
  type RequestProcessingInput,
  resumeProcessingChannel,
  type ResumeProcessingInput,
  getMeetingResultsChannel,
  getReadingLanguageChannel,
  setReadingLanguageChannel,
  setSummaryLanguageChannel,
  type SummaryLanguageInput,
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
  type ListApprovedItemsInput,
  createTaskChannel,
  type CreateTaskInput,
  type DesktopResult,
  listTaskHistoryChannel,
  listTasksChannel,
  type TaskListInput,
  updateTaskChannel,
  type UpdateTaskInput,
  listApprovedItemsChannel,
  listRejectedItemsChannel,
  listReviewQueueChannel,
  reviewItemChannel,
  type ReviewItemInput,
  type RecordingConsentInput,
  type RegisterInput,
  type SignInInput,
} from '../bridge';
import type { AccountService } from './account-service';
import {
  isConferenceApp,
  isProjectAiSettings,
  isProjectRole,
  summaryLanguageTags,
  extractionTypes,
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

/** A change made in Settings → Privacy & recording (ADR 037). */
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

/** The API's task text limits, in characters (FR-016). */
export const maxTaskTitleLength = 200;
export const maxTaskDescriptionLength = 4000;
export const maxTaskNoteLength = 1000;
const taskStatuses = ['todo', 'in_progress', 'blocked', 'done', 'cancelled'];
const taskPriorities = ['low', 'medium', 'high'];

/**
 * Task text as the API accepts it: trimmed, nonblank, within its limit, with
 * no control character other than a line break or tab and no lone surrogate.
 */
function isTaskText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.trim() === value &&
    [...value].length <= limit &&
    !/(?![\t\n\r])[\p{Cc}\p{Surrogate}]/u.test(value)
  );
}

function isTaskTitle(value: unknown): value is string {
  return isTaskText(value, maxTaskTitleLength) && !/[\t\n\r]/u.test(value);
}

type TaskFields = Omit<CreateTaskInput, 'title' | 'requestId'>;

/** Copies the optional fields that are present and valid, or fails. */
function readTaskFields(input: Fields): TaskFields | undefined {
  const fieldsOut: TaskFields = {};
  if ('description' in input) {
    const { description } = input;
    if (
      description !== null &&
      !isTaskText(description, maxTaskDescriptionLength)
    )
      return;
    fieldsOut.description = description;
  }
  if ('assigneeId' in input) {
    const { assigneeId } = input;
    if (assigneeId !== null && !isEntityId(assigneeId)) return;
    fieldsOut.assigneeId = assigneeId;
  }
  if ('dueAt' in input) {
    const { dueAt } = input;
    if (dueAt !== null && !isCanonicalUtc(dueAt)) return;
    fieldsOut.dueAt = dueAt;
  }
  if ('priority' in input) {
    const { priority } = input;
    if (
      priority !== null &&
      !(typeof priority === 'string' && taskPriorities.includes(priority))
    )
      return;
    fieldsOut.priority = priority as TaskFields['priority'];
  }
  return fieldsOut;
}

function hasOnly(value: Fields, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const optionalTaskKeys = ['description', 'assigneeId', 'dueAt', 'priority'];

export function readCreateTaskInput(
  value: unknown,
): CreateTaskInput | undefined {
  if (
    !isRecord(value) ||
    !hasOnly(value, ['title', 'requestId', ...optionalTaskKeys]) ||
    !isTaskTitle(value.title) ||
    typeof value.requestId !== 'string' ||
    !requestId.test(value.requestId)
  )
    return;
  const rest = readTaskFields(value);
  return rest && { title: value.title, ...rest, requestId: value.requestId };
}

/** A change needs the revision and at least one field; a note alone is none. */
export function readUpdateTaskInput(
  value: unknown,
): UpdateTaskInput | undefined {
  if (
    !isRecord(value) ||
    !hasOnly(value, [
      'expectedRevision',
      'status',
      'title',
      'note',
      'requestId',
      ...optionalTaskKeys,
    ]) ||
    typeof value.expectedRevision !== 'number' ||
    !Number.isSafeInteger(value.expectedRevision) ||
    value.expectedRevision < 1 ||
    typeof value.requestId !== 'string' ||
    !requestId.test(value.requestId)
  )
    return;
  const update: UpdateTaskInput = {
    expectedRevision: value.expectedRevision,
    requestId: value.requestId,
  };
  if ('status' in value) {
    const { status } = value;
    if (typeof status !== 'string' || !taskStatuses.includes(status)) return;
    update.status = status as UpdateTaskInput['status'];
  }
  if ('title' in value) {
    if (!isTaskTitle(value.title)) return;
    update.title = value.title;
  }
  if ('note' in value) {
    if (!isTaskText(value.note, maxTaskNoteLength)) return;
    update.note = value.note;
  }
  const rest = readTaskFields(value);
  if (!rest) return;
  Object.assign(update, rest);
  const changed = Object.keys(update).filter(
    (key) => !['expectedRevision', 'requestId', 'note'].includes(key),
  );
  return changed.length ? update : undefined;
}

function readTaskListInput(value: unknown): TaskListInput | undefined {
  const input = fields(value, ['mine', 'includeCancelled', 'cursor']);
  if (
    input &&
    typeof input.mine === 'boolean' &&
    typeof input.includeCancelled === 'boolean' &&
    isCursor(input.cursor)
  )
    return {
      mine: input.mine,
      includeCancelled: input.includeCancelled,
      cursor: input.cursor,
    };
}

/** Review limits (FR-015): an AI title may be up to 500 characters. */
export const maxReviewTitleLength = 500;
export const maxReviewReasonLength = 1000;
export const maxReviewEvidence = 50;
const maxDetailsLength = 16_384;

/** JSON a reviewer sends back: finite numbers, nested at most 16 deep. */
function isJsonValue(value: unknown, depth = 0): value is JsonValue {
  if (depth > 16) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'string') return !/[\0\p{Surrogate}]/u.test(value);
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value))
    return value.every((entry) => isJsonValue(entry, depth + 1));
  return (
    isRecord(value) &&
    Object.entries(value).every(
      ([key, entry]) =>
        !/[\0\p{Surrogate}]/u.test(key) && isJsonValue(entry, depth + 1),
    )
  );
}

/**
 * An item's details as a reviewer edits them. The task fields the API turns
 * into a task follow the task rules; other keys came from the item and are
 * sent back unchanged.
 */
function isReviewDetails(value: unknown): value is Record<string, JsonValue> {
  if (
    !isRecord(value) ||
    !isJsonValue(value) ||
    JSON.stringify(value).length > maxDetailsLength
  )
    return false;
  const known = readTaskFields(
    Object.fromEntries(
      Object.entries(value).filter(([key]) => optionalTaskKeys.includes(key)),
    ),
  );
  return known !== undefined;
}

function isEvidenceList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= maxReviewEvidence &&
    value.every(isEntityId) &&
    new Set(value.map((id: string) => id.toLowerCase())).size === value.length
  );
}

function readListApprovedItemsInput(
  value: unknown,
): ListApprovedItemsInput | undefined {
  if (!isRecord(value) || !hasOnly(value, ['types', 'cursor'])) return;
  const { types, cursor } = value;
  return Array.isArray(types) &&
    types.length > 0 &&
    new Set(types).size === types.length &&
    types.every((type) =>
      (extractionTypes as readonly unknown[]).includes(type),
    ) &&
    isCursor(cursor)
    ? { types: types as ListApprovedItemsInput['types'], cursor }
    : undefined;
}

export function readReviewItemInput(
  value: unknown,
): ReviewItemInput | undefined {
  if (
    !isRecord(value) ||
    typeof value.expectedRevision !== 'number' ||
    !Number.isSafeInteger(value.expectedRevision) ||
    value.expectedRevision < 1 ||
    typeof value.requestId !== 'string' ||
    !requestId.test(value.requestId) ||
    ('reason' in value && !isTaskText(value.reason, maxReviewReasonLength))
  )
    return;
  const common = ['action', 'expectedRevision', 'reason', 'requestId'];
  const base = {
    expectedRevision: value.expectedRevision,
    requestId: value.requestId,
    ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
  };
  if (value.action === 'reject')
    return hasOnly(value, common) ? { action: 'reject', ...base } : undefined;
  if (value.action === 'approve') {
    if (!hasOnly(value, [...common, 'duplicate', 'dueAt', 'taskStatus']))
      return;
    const { duplicate, dueAt, taskStatus } = value;
    if (
      duplicate !== undefined &&
      duplicate !== 'link' &&
      duplicate !== 'separate'
    )
      return;
    if (
      taskStatus !== undefined &&
      taskStatus !== 'apply' &&
      taskStatus !== 'keep'
    )
      return;
    if (dueAt !== undefined && (!isCanonicalUtc(dueAt) || duplicate === 'link'))
      return;
    return {
      action: 'approve',
      ...base,
      ...(duplicate === undefined ? {} : { duplicate }),
      ...(dueAt === undefined ? {} : { dueAt }),
      ...(taskStatus === undefined ? {} : { taskStatus }),
    };
  }
  if (
    value.action !== 'edit' ||
    !hasOnly(value, [...common, 'title', 'details', 'evidenceSegmentIds']) ||
    !isTaskText(value.title, maxReviewTitleLength) ||
    /[\t\n\r]/u.test(value.title) ||
    !isReviewDetails(value.details)
  )
    return;
  const edit = {
    action: 'edit' as const,
    ...base,
    title: value.title,
    details: value.details,
  };
  if (!('evidenceSegmentIds' in value)) return edit;
  return isEvidenceList(value.evidenceSegmentIds)
    ? { ...edit, evidenceSegmentIds: value.evidenceSegmentIds }
    : undefined;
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
    [archiveProjectChannel]: async (...args) => {
      const [projectId] = args;
      return args.length === 1 && isEntityId(projectId)
        ? service.archiveProject(projectId)
        : invalidInput();
    },
    [reopenProjectChannel]: async (...args) => {
      const [projectId] = args;
      return args.length === 1 && isEntityId(projectId)
        ? service.reopenProject(projectId)
        : invalidInput();
    },
    [listArchivedProjectsChannel]: async (...args) => {
      const [cursor] = args;
      return args.length === 1 && isCursor(cursor)
        ? service.listArchivedProjects(cursor)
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
    [listMeetingRosterChannel]: async (meetingId, cursor) =>
      isEntityId(meetingId) &&
      (cursor === null || (typeof cursor === 'string' && cursor.length <= 512))
        ? service.listMeetingRoster(meetingId, cursor)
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
    [leaveMeetingChannel]: async (...args) => {
      const [meetingId] = args;
      return args.length === 1 && isEntityId(meetingId)
        ? service.leaveMeeting(meetingId)
        : invalidInput();
    },
    [deleteMeetingChannel]: async (...args) => {
      const [meetingId] = args;
      return args.length === 1 && isEntityId(meetingId)
        ? service.deleteMeeting(meetingId)
        : invalidInput();
    },
    [listTasksChannel]: async (...args) => {
      const [projectId, value] = args;
      const input = readTaskListInput(value);
      return args.length === 2 && isEntityId(projectId) && input
        ? service.listTasks(projectId, input)
        : invalidInput();
    },
    [createTaskChannel]: async (...args) => {
      const [projectId, value] = args;
      const input = readCreateTaskInput(value);
      return args.length === 2 && isEntityId(projectId) && input
        ? service.createTask(projectId, input)
        : invalidInput();
    },
    [updateTaskChannel]: async (...args) => {
      const [taskId, value] = args;
      const input = readUpdateTaskInput(value);
      return args.length === 2 && isEntityId(taskId) && input
        ? service.updateTask(taskId, input)
        : invalidInput();
    },
    [listTaskHistoryChannel]: async (...args) => {
      const [taskId, cursor] = args;
      return args.length === 2 && isEntityId(taskId) && isCursor(cursor)
        ? service.listTaskHistory(taskId, cursor)
        : invalidInput();
    },
    [listReviewQueueChannel]: async (...args) => {
      const [projectId, cursor] = args;
      return args.length === 2 && isEntityId(projectId) && isCursor(cursor)
        ? service.listReviewQueue(projectId, cursor)
        : invalidInput();
    },
    [reviewItemChannel]: async (...args) => {
      const [itemId, value] = args;
      const input = readReviewItemInput(value);
      return args.length === 2 && isEntityId(itemId) && input
        ? service.reviewItem(itemId, input)
        : invalidInput();
    },
    [listApprovedItemsChannel]: async (...args) => {
      const [projectId, value] = args;
      const input = readListApprovedItemsInput(value);
      return args.length === 2 && isEntityId(projectId) && input
        ? service.listApprovedItems(projectId, input)
        : invalidInput();
    },
    [listRejectedItemsChannel]: async (...args) => {
      const [projectId, cursor] = args;
      return args.length === 2 && isEntityId(projectId) && isCursor(cursor)
        ? service.listRejectedItems(projectId, cursor)
        : invalidInput();
    },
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
    [resumeProcessingChannel]: async (value) => {
      const input = readResumeProcessingInput(value);
      return input ? service.resumeProcessing(input) : invalidInput();
    },
    [getMeetingResultsChannel]: async (meetingId) =>
      isEntityId(meetingId)
        ? service.getMeetingResults(meetingId)
        : invalidInput(),
    [setSummaryLanguageChannel]: async (value) => {
      const input = readSummaryLanguageInput(value);
      return input ? service.setSummaryLanguage(input) : invalidInput();
    },
    [getReadingLanguageChannel]: async () => service.getReadingLanguage(),
    [setReadingLanguageChannel]: async (value) => {
      const language = summaryLanguageTags.find((tag) => tag === value);
      return language ? service.setReadingLanguage(language) : invalidInput();
    },
    [listTranscriptSegmentsChannel]: async (value) => {
      const input = readTranscriptPageInput(value);
      return input ? service.listTranscriptSegments(input) : invalidInput();
    },
  };
}

/** The summary language to save and the meeting and job to read again in it. */
export function readSummaryLanguageInput(
  value: unknown,
): SummaryLanguageInput | undefined {
  const input = fields(value, ['meetingId', 'jobId', 'language']);
  const language = summaryLanguageTags.find((tag) => tag === input?.language);
  return input &&
    language &&
    isEntityId(input.meetingId) &&
    isEntityId(input.jobId)
    ? { meetingId: input.meetingId, jobId: input.jobId, language }
    : undefined;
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

export function readResumeProcessingInput(
  value: unknown,
): ResumeProcessingInput | undefined {
  const input = fields(value, ['meetingId', 'jobId', 'requestId']);
  if (
    !input ||
    !isEntityId(input.meetingId) ||
    !isEntityId(input.jobId) ||
    typeof input.requestId !== 'string' ||
    !requestId.test(input.requestId)
  )
    return undefined;
  return {
    meetingId: input.meetingId,
    jobId: input.jobId,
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
