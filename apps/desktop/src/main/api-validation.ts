import {
  attendanceIntervalLimit,
  type AttendanceInterval,
} from '@tracemate/contracts';
import type {
  AccountUser,
  AgreementStatus,
  APIError,
  ApprovedItem,
  ApprovedProjectItem,
  ApprovedProjectItemPage,
  AuthSession,
  ConferenceApp,
  ExtractedItem,
  ExtractionTypeKey,
  ItemWarning,
  JsonValue,
  Meeting,
  MeetingPage,
  MeetingParticipant,
  MeetingParticipantPage,
  MeetingRecordingCoverage,
  MeetingRosterEntry,
  MeetingRosterPage,
  MeetingSummary,
  OwnParticipant,
  PauseReason,
  PolicyKind,
  PolicySet,
  ProcessingJob,
  ProcessingRerunMode,
  ProcessingStage,
  Project,
  ProjectAiSettings,
  ProjectMember,
  ProjectMemberPage,
  ProjectPage,
  ProjectRoleKey,
  RecorderPresence,
  RecordingConsentState,
  RecordingConsentStatus,
  RejectedProjectItem,
  RejectedProjectItemPage,
  Review,
  ReviewEvidenceLine,
  ReviewQueueItem,
  ReviewQueuePage,
  ReviewResult,
  SavedSummaryLanguage,
  SummaryLanguagePreference,
  SummaryLanguageTag,
  SuggestedTaskStatus,
  Task,
  TaskChange,
  TaskChangePage,
  TaskChangeSet,
  TaskPage,
  TranscriptSegment,
  TranscriptSegmentPage,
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
  'leader',
  'co_leader',
  'member',
] as const satisfies readonly ProjectRoleKey[];

const speechLanguages = ['arabic', 'english', 'mixed', 'auto'] as const;
export const summaryLanguageTags = [
  'ar',
  'en',
] as const satisfies readonly SummaryLanguageTag[];

const summaryLanguages = ['meeting_language', 'arabic', 'english'] as const;

const meetingStatuses = ['scheduled', 'in_progress', 'ended'] as const;
const consentStates = ['pending', 'granted', 'declined', 'withdrawn'] as const;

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

/**
 * The meeting end on an attendance read. Absent from servers older than
 * FIX-03, which a reader treats as an unknown end.
 */
export function isOptionalMeetingEnd(
  value: unknown,
): value is string | null | undefined {
  return value === undefined || isNullableTimestamp(value);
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

export function isProjectRole(value: unknown): value is ProjectRoleKey {
  return isOneOf(projectRoles, value);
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

const policyKinds: readonly PolicyKind[] = ['terms', 'privacy', 'recording'];
const recordingConsentStates: readonly RecordingConsentState[] = [
  'never_asked',
  'consented',
  'declined',
  'withdrawn',
  'out_of_date',
];

function isPolicyDocument(
  value: unknown,
): value is { version: string; text: string } {
  return isObject(value) && isText(value.version) && isText(value.text);
}

export function isPolicySet(value: unknown): value is PolicySet {
  return (
    isObject(value) &&
    isPolicyDocument(value.terms) &&
    isPolicyDocument(value.privacy) &&
    isPolicyDocument(value.recording)
  );
}

function isAcceptance(
  value: unknown,
): value is { version: string; accepted: boolean } {
  return (
    isObject(value) &&
    isText(value.version) &&
    typeof value.accepted === 'boolean'
  );
}

export function isAgreementStatus(value: unknown): value is AgreementStatus {
  if (!isObject(value) || !isObject(value.recording)) return false;
  const { version, state } = value.recording;
  return (
    isAcceptance(value.terms) &&
    isAcceptance(value.privacy) &&
    isText(version) &&
    recordingConsentStates.some((known) => known === state) &&
    Array.isArray(value.pending) &&
    value.pending.every((kind) => policyKinds.some((known) => known === kind))
  );
}

export function isProject(value: unknown): value is Project {
  return (
    isObject(value) &&
    isText(value.id) &&
    isText(value.name) &&
    isTimestamp(value.createdAt) &&
    isProjectAiSettings(value.aiSettings) &&
    (value.archivedAt === null || isTimestamp(value.archivedAt))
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
    isString(value.displayName) &&
    isProjectRole(value.roleKey) &&
    typeof value.canReview === 'boolean' &&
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
    isText(value.hostUserId) &&
    isNullableTimestamp(value.recordingStartedAt) &&
    isTimestamp(value.startsAt) &&
    isNullableTimestamp(value.startedAt) &&
    isNullableTimestamp(value.endedAt)
  );
}

export function isMeetingPage(value: unknown): value is MeetingPage {
  return isPage(value, isMeeting);
}

/** One stay in a live meeting (FEAT-09): open, or closed with its reason. */
export function isAttendanceInterval(
  value: unknown,
): value is AttendanceInterval {
  if (!isObject(value) || !isTimestamp(value.joinedAt)) return false;
  return value.leftAt === null
    ? value.leaveReason === null
    : isTimestamp(value.leftAt) &&
        isOneOf(
          ['left', 'disconnected', 'meeting_ended'] as const,
          value.leaveReason,
        );
}

/**
 * Presence and stays, which servers before FEAT-09 omit. When sent, both
 * are checked; `present` must agree with the latest stay.
 */
function hasValidStays(value: Fields): boolean {
  if (value.present === undefined && value.intervals === undefined) return true;
  if (
    typeof value.present !== 'boolean' ||
    !Array.isArray(value.intervals) ||
    value.intervals.length > attendanceIntervalLimit ||
    !value.intervals.every(isAttendanceInterval)
  )
    return false;
  const latest = value.intervals.at(-1) as AttendanceInterval | undefined;
  return value.present === (latest !== undefined && latest.leftAt === null);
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
    (value.recorderPresence === null || isObject(value.recorderPresence)) &&
    hasValidStays(value)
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
    // `strict` is a stored mode from before ADR 042 retired it.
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

/**
 * One member of the meeting panel (FR-039). Attendance fields are all null
 * for a member who has not joined, or all present for one who has.
 */
export function isMeetingRosterEntry(
  value: unknown,
): value is MeetingRosterEntry {
  if (!isObject(value)) return false;
  const joined = value.participantId !== null;
  return (
    isText(value.userId) &&
    isText(value.displayName) &&
    isProjectRole(value.projectRole) &&
    typeof value.isHost === 'boolean' &&
    (joined
      ? isText(value.participantId) &&
        isTimestamp(value.joinedAt) &&
        (value.conferenceApp === null || isConferenceApp(value.conferenceApp))
      : value.joinedAt === null &&
        value.conferenceApp === null &&
        value.recorderPresence === null &&
        value.present !== true &&
        (value.intervals === undefined ||
          (Array.isArray(value.intervals) && value.intervals.length === 0))) &&
    hasValidStays(value) &&
    isOneOf(['consented', 'no_consent', 'withdrawn'] as const, value.consent) &&
    isOneOf(
      ['ready', 'no_permission', 'no_device', 'unknown'] as const,
      value.microphone,
    ) &&
    (value.recorderPresence === null ||
      isRecorderPresence(value.recorderPresence)) &&
    typeof value.online === 'boolean' &&
    (value.connectionLost === undefined ||
      typeof value.connectionLost === 'boolean')
  );
}

export function isMeetingRosterPage(
  value: unknown,
): value is MeetingRosterPage {
  return isPage(value, isMeetingRosterEntry);
}

export function isListedParticipantPage(
  value: unknown,
): value is MeetingParticipantPage {
  return isPage(value, isListedParticipant);
}

/**
 * The caller's own attendance (ADR 037, FEAT-03): the participant with the
 * grant of its current consent window, which a recording session names. A
 * granted attendance always has one, and only a granted one does.
 */
export function isOwnParticipant(value: unknown): value is OwnParticipant {
  if (!isMeetingParticipant(value)) return false;
  const { consentId, consentGrantedAt } = value as unknown as Fields;
  // Absent from servers older than REC-02.
  if (consentGrantedAt !== undefined && !isNullableTimestamp(consentGrantedAt))
    return false;
  return value.consentState === 'granted'
    ? isText(consentId)
    : consentId === null;
}

/** Settings → Privacy & recording (ADR 037). */
export function isRecordingConsentStatus(
  value: unknown,
): value is RecordingConsentStatus {
  return (
    isObject(value) &&
    isText(value.noticeVersion) &&
    recordingConsentStates.some((known) => known === value.state) &&
    isNullableTimestamp(value.decidedAt)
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

function isNullableText(value: unknown): value is string | null {
  return value === null || isText(value);
}

/** A snake-case code, such as an omission reason a newer API may add. */
function isCode(value: unknown): value is string {
  return isString(value) && /^[a-z][a-z0-9_]{0,63}$/u.test(value);
}

function isSequenceRange(value: unknown): boolean {
  return (
    isObject(value) &&
    isCount(value.first) &&
    isCount(value.last) &&
    value.first <= value.last
  );
}

/** One session in the coverage read (ADR 030). Complete means nothing missing. */
function isSessionCoverage(value: unknown): boolean {
  if (
    !isObject(value) ||
    !isText(value.sessionId) ||
    !isCount(value.receivedChunkCount) ||
    !Array.isArray(value.missingSequenceRanges) ||
    !value.missingSequenceRanges.every(isSequenceRange)
  )
    return false;
  if (value.uploadStatus === 'complete')
    return (
      isCount(value.expectedChunkCount) &&
      value.missingSequenceRanges.length === 0
    );
  return (
    value.uploadStatus === 'incomplete' &&
    (value.expectedChunkCount === null || isCount(value.expectedChunkCount))
  );
}

function isExpectedParticipant(value: unknown): boolean {
  if (
    !isObject(value) ||
    !isText(value.participantId) ||
    !Array.isArray(value.sessions) ||
    !value.sessions.every(isSessionCoverage)
  )
    return false;
  const sessions = value.sessions as Fields[];
  switch (value.uploadStatus) {
    case 'missing':
      return sessions.length === 0;
    case 'incomplete':
      return sessions.length > 0;
    case 'complete':
      return (
        sessions.length > 0 &&
        sessions.every((session) => session.uploadStatus === 'complete')
      );
    default:
      return false;
  }
}

/**
 * The recording coverage read (Task 3.2, ADR 030). Upload readiness needs a
 * nonempty, all-complete expected set, and eligibility needs readiness and an
 * ended meeting. A body that breaks these rules is not trusted.
 */
export function isMeetingRecordingCoverage(
  value: unknown,
): value is MeetingRecordingCoverage {
  if (
    !isObject(value) ||
    !isText(value.meetingId) ||
    !isOneOf(meetingStatuses, value.meetingStatus) ||
    typeof value.uploadReady !== 'boolean' ||
    typeof value.eligibleForFinalization !== 'boolean' ||
    !Array.isArray(value.expectedParticipants) ||
    !value.expectedParticipants.every(isExpectedParticipant)
  )
    return false;
  const participants = value.expectedParticipants as Fields[];
  const ids = new Set(
    participants.map((entry) => String(entry.participantId).toLowerCase()),
  );
  if (ids.size !== participants.length) return false;
  // Absent from a server older than the confirmation. Nobody is in both lists.
  const silent = value.noAudioParticipantIds;
  if (
    silent !== undefined &&
    (!isIdList(silent) || silent.some((id) => ids.has(id.toLowerCase())))
  )
    return false;
  if (value.uploadReady)
    return (
      participants.length > 0 &&
      participants.every((entry) => entry.uploadStatus === 'complete') &&
      (!value.eligibleForFinalization || value.meetingStatus === 'ended')
    );
  return !value.eligibleForFinalization;
}

export const processingStages = [
  'preparing',
  'transcribing',
  'synchronizing',
  'extracting',
  'summarizing',
  'validating',
] as const satisfies readonly ProcessingStage[];

const processingStatuses = [
  'queued',
  ...processingStages,
  'succeeded',
  'failed',
  'cancelled',
] as const satisfies readonly ProcessingJob['status'][];

const rerunModes = [
  'resume_from_checkpoint',
  'from_start',
  'analysis_only',
  'include_late_audio',
] as const satisfies readonly ProcessingRerunMode[];

function isOmission(value: unknown): boolean {
  return (
    isObject(value) &&
    isText(value.participantId) &&
    isNullableText(value.sessionId) &&
    // The renderer reads a reason it does not know as "left out".
    isCode(value.reason)
  );
}

function isMissingInterval(value: unknown): boolean {
  return (
    isObject(value) &&
    isCount(value.startOffsetMs) &&
    (value.endOffsetMs === null ||
      (isCount(value.endOffsetMs) && value.endOffsetMs > value.startOffsetMs))
  );
}

/** A session a job processed with missing audio (FIX-04). */
function isPartialInput(value: unknown): boolean {
  return (
    isObject(value) &&
    isText(value.participantId) &&
    isText(value.sessionId) &&
    isCount(value.includedChunkCount) &&
    value.includedChunkCount > 0 &&
    (value.expectedChunkCount === null || isCount(value.expectedChunkCount)) &&
    Array.isArray(value.missingSequenceRanges) &&
    value.missingSequenceRanges.every(isSequenceRange) &&
    Array.isArray(value.missingIntervals) &&
    value.missingIntervals.every(isMissingInterval)
  );
}

function isProcessingFailure(value: unknown): boolean {
  return (
    value === null ||
    (isObject(value) &&
      isOneOf(processingStages, value.stage) &&
      isText(value.code) &&
      isString(value.message))
  );
}

/** A public processing job (Task 3.2, Task 3.4). Progress is 0 to 100. */
export function isProcessingJob(value: unknown): value is ProcessingJob {
  return (
    isObject(value) &&
    isText(value.id) &&
    isText(value.meetingId) &&
    isOneOf(processingStatuses, value.status) &&
    isOneOf(['complete', 'partial'] as const, value.inputCoverage) &&
    Array.isArray(value.omissions) &&
    value.omissions.every(isOmission) &&
    Array.isArray(value.partialInputs) &&
    value.partialInputs.every(isPartialInput) &&
    (value.partialInputs.length === 0 || value.inputCoverage === 'partial') &&
    isTimestamp(value.createdAt) &&
    (value.progressPercent === null ||
      (isCount(value.progressPercent) && value.progressPercent <= 100)) &&
    isProcessingFailure(value.failure) &&
    isNullableText(value.previousJobId) &&
    (value.rerunMode === null || isOneOf(rerunModes, value.rerunMode)) &&
    isNullableTimestamp(value.supersededAt)
  );
}

const entityId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Segment and evidence IDs are entity IDs (UUIDs), as the contract says. */
function isEntityId(value: unknown): value is string {
  return isString(value) && entityId.test(value);
}

/** Segment and evidence IDs are compared without regard to letter case. */
function sameId(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * A transcript segment of one job (FR-013). Offsets are milliseconds from the
 * start of the meeting timeline and a segment always has a length.
 */
export function isTranscriptSegment(
  value: unknown,
): value is TranscriptSegment {
  return (
    isObject(value) &&
    isEntityId(value.id) &&
    isText(value.meetingId) &&
    isText(value.processingJobId) &&
    isText(value.participantId) &&
    isCount(value.startMs) &&
    isCount(value.endMs) &&
    value.endMs > value.startMs &&
    isCount(value.clockUncertaintyMs) &&
    isText(value.speakerName) &&
    isString(value.originalText) &&
    isText(value.text) &&
    isNullableText(value.languageTag) &&
    isCount(value.revision) &&
    value.revision >= 1
  );
}

/**
 * A transcript page whose segments all belong to the requested job of the
 * requested meeting, so summary evidence can only resolve inside that job.
 */
export function isTranscriptSegmentPageFor(
  jobId: string,
  meetingId: string,
): (value: unknown) => value is TranscriptSegmentPage {
  return (value): value is TranscriptSegmentPage =>
    isPage(value, isTranscriptSegment) &&
    value.items.every(
      (segment) =>
        sameId(segment.processingJobId, jobId) &&
        sameId(segment.meetingId, meetingId),
    );
}

function isEvidence(value: unknown): value is [string, ...string[]] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(isEntityId) &&
    new Set(value.map((id: string) => id.toLowerCase())).size === value.length
  );
}

/** The account's saved reading language, or null before it chose one. */
export function isSavedSummaryLanguage(
  value: unknown,
): value is SavedSummaryLanguage {
  return (
    isObject(value) &&
    (value.language === null || isOneOf(summaryLanguageTags, value.language))
  );
}

/** Both languages of a title, one of them the title itself, or none (ADR 041). */
function hasValidTitles(value: Fields): boolean {
  const { titles } = value;
  if (titles === undefined || titles === null) return true;
  return (
    isObject(titles) &&
    isText(titles.ar) &&
    isText(titles.en) &&
    (value.title === titles.ar || value.title === titles.en)
  );
}

/** The saved summary language, which must be the one just asked for. */
export function isSummaryLanguage(
  language: SummaryLanguageTag,
): (value: unknown) => value is SummaryLanguagePreference {
  return (value): value is SummaryLanguagePreference =>
    isObject(value) && value.language === language;
}

/**
 * The proposed meeting summary (FR-017, FR-028). A topic or next step without
 * evidence is refused, so nothing unsupported is shown as supported.
 */
export function isMeetingSummaryFor(
  jobId: string,
  meetingId: string,
): (value: unknown) => value is MeetingSummary {
  return (value): value is MeetingSummary =>
    isObject(value) &&
    isText(value.meetingId) &&
    sameId(value.meetingId, meetingId) &&
    isText(value.processingJobId) &&
    sameId(value.processingJobId, jobId) &&
    isOneOf(['complete', 'partial'] as const, value.inputCoverage) &&
    Array.isArray(value.omissions) &&
    value.omissions.every(isOmission) &&
    isCount(value.approvedItemCount) &&
    isString(value.summary) &&
    Array.isArray(value.topics) &&
    value.topics.every(
      (topic) =>
        isObject(topic) &&
        isText(topic.title) &&
        isString(topic.summary) &&
        isEvidence(topic.evidenceSegmentIds),
    ) &&
    Array.isArray(value.nextSteps) &&
    value.nextSteps.every(
      (step) =>
        isObject(step) &&
        isText(step.text) &&
        isEvidence(step.evidenceSegmentIds),
    ) &&
    isOneOf(summaryLanguageTags, value.languageTag) &&
    Array.isArray(value.availableLanguages) &&
    value.availableLanguages.every((tag) => isOneOf(summaryLanguageTags, tag));
}

const taskStatuses = [
  'todo',
  'in_progress',
  'blocked',
  'done',
  'cancelled',
] as const;
const taskPriorities = ['low', 'medium', 'high'] as const;
const taskChangeFields = [
  'created',
  'status',
  'title',
  'description',
  'assigneeId',
  'dueAt',
  'priority',
] as const;

function isNullableEntityId(value: unknown): value is string | null {
  return value === null || isEntityId(value);
}

function isRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/** A task of one project (FR-016, FR-030), as the API returns it. */
export function isTaskOf(projectId: string) {
  return (value: unknown): value is Task =>
    isObject(value) &&
    isEntityId(value.id) &&
    isEntityId(value.projectId) &&
    sameId(value.projectId, projectId) &&
    isNullableEntityId(value.sourceItemId) &&
    isNullableEntityId(value.sourceMeetingId) &&
    // Absent from servers before FR-048.
    (value.sourceMeetingDeletedAt === undefined ||
      isNullableTimestamp(value.sourceMeetingDeletedAt)) &&
    Array.isArray(value.evidenceSegmentIds) &&
    value.evidenceSegmentIds.every(isEntityId) &&
    isText(value.title) &&
    hasValidTitles(value) &&
    (value.description === null || isString(value.description)) &&
    isNullableEntityId(value.assigneeId) &&
    isNullableTimestamp(value.dueAt) &&
    isOneOf(taskStatuses, value.status) &&
    (value.priority === null || isOneOf(taskPriorities, value.priority)) &&
    typeof value.overdue === 'boolean' &&
    isRevision(value.revision);
}

/** Any task, for a change whose project main does not know in advance. */
export function isTask(value: unknown): value is Task {
  return isObject(value) && isEntityId(value.projectId)
    ? isTaskOf(value.projectId)(value)
    : false;
}

export function isTaskPageOf(projectId: string) {
  const isItem = isTaskOf(projectId);
  return (value: unknown): value is TaskPage => isPage(value, isItem);
}

function isTaskChangeSet(value: unknown): value is TaskChangeSet {
  if (!isObject(value)) return false;
  const entries = Object.entries(value);
  return (
    entries.length > 0 &&
    entries.every(
      ([field, change]) =>
        isOneOf(taskChangeFields, field) &&
        isObject(change) &&
        'from' in change &&
        'to' in change,
    )
  );
}

/** One entry of a task's history (FR-030). */
export function isTaskChangeOf(taskId: string) {
  return (value: unknown): value is TaskChange =>
    isObject(value) &&
    isEntityId(value.id) &&
    isEntityId(value.taskId) &&
    sameId(value.taskId, taskId) &&
    isEntityId(value.actorId) &&
    isString(value.actorName) &&
    isTimestamp(value.recordedAt) &&
    (value.note === null || isString(value.note)) &&
    isTaskChangeSet(value.changes);
}

export function isTaskChangePageOf(taskId: string) {
  const isItem = isTaskChangeOf(taskId);
  return (value: unknown): value is TaskChangePage => isPage(value, isItem);
}

export const extractionTypes = [
  'task',
  'decision',
  'agreement',
  'problem',
  'question',
  'progress',
] as const satisfies readonly ExtractionTypeKey[];
const suggestedTaskStatuses = [
  'in_progress',
  'blocked',
  'done',
] as const satisfies readonly SuggestedTaskStatus[];

const itemWarnings = [
  'missing_evidence',
  'unclear_owner',
] as const satisfies readonly ItemWarning[];

/** JSON as the API stores it, nested at most 64 deep as its parser allows. */
function isJson(value: unknown, depth = 0): value is JsonValue {
  if (depth > 64) return false;
  if (value === null || typeof value === 'boolean' || isString(value))
    return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value))
    return value.every((entry) => isJson(entry, depth + 1));
  return (
    isObject(value) &&
    Object.values(value).every((entry) => isJson(entry, depth + 1))
  );
}

function isDetails(value: unknown): value is ExtractedItem['details'] {
  return isObject(value) && isJson(value);
}

function isIdList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every(isEntityId) &&
    new Set(value.map((id: string) => id.toLowerCase())).size === value.length
  );
}

/** A task and the status a progress report implies for it: both or neither (FR-029). */
function isStatusSuggestion(value: Record<string, unknown>) {
  const taskId = value.progressOfTaskId ?? null;
  const status = value.suggestedTaskStatus ?? null;
  if (taskId === null && status === null) return true;
  return (
    value.typeKey === 'progress' &&
    isEntityId(taskId) &&
    isOneOf(suggestedTaskStatuses, status)
  );
}

/**
 * An extracted item (FR-014, FR-015). Approval needs evidence, so an approved
 * item always cites a line, and a pending one without evidence says so.
 */
export function isExtractedItem(value: unknown): value is ExtractedItem {
  if (
    !isObject(value) ||
    !isEntityId(value.id) ||
    !isEntityId(value.meetingId) ||
    !isEntityId(value.processingJobId) ||
    !isOneOf(extractionTypes, value.typeKey) ||
    !isText(value.title) ||
    !hasValidTitles(value) ||
    !isDetails(value.details) ||
    !isRevision(value.revision) ||
    !(
      value.duplicateOfTaskId === undefined ||
      isNullableEntityId(value.duplicateOfTaskId)
    ) ||
    !isStatusSuggestion(value) ||
    !isObject(value.original) ||
    !isString(value.original.title) ||
    !isDetails(value.original.details) ||
    !isIdList(value.original.evidenceSegmentIds) ||
    !isIdList(value.evidenceSegmentIds) ||
    !Array.isArray(value.warnings) ||
    !value.warnings.every((warning) => isOneOf(itemWarnings, warning)) ||
    new Set(value.warnings).size !== value.warnings.length
  )
    return false;
  const cited = value.evidenceSegmentIds.length > 0;
  const flagged = value.warnings.includes('missing_evidence');
  if (value.reviewStatus === 'rejected') return true;
  if (value.reviewStatus === 'approved') return cited;
  return value.reviewStatus === 'pending' && cited !== flagged;
}

function isEvidenceLine(value: unknown): value is ReviewEvidenceLine {
  return (
    isObject(value) &&
    isEntityId(value.segmentId) &&
    isString(value.speakerName) &&
    isCount(value.startMs) &&
    isString(value.text)
  );
}

/** An item's meeting and its shown evidence lines, its own and each once. */
function hasItemContext(
  value: Fields,
  item: Pick<ExtractedItem, 'evidenceSegmentIds'>,
): boolean {
  if (
    !isString(value.meetingTitle) ||
    !Array.isArray(value.evidence) ||
    !value.evidence.every(isEvidenceLine)
  )
    return false;
  const cited = new Set(item.evidenceSegmentIds.map((id) => id.toLowerCase()));
  const shown = value.evidence.map((line) => line.segmentId.toLowerCase());
  return (
    shown.every((id) => cited.has(id)) && new Set(shown).size === shown.length
  );
}

function isReviewQueueItem(value: unknown): value is ReviewQueueItem {
  return (
    isObject(value) &&
    isExtractedItem(value.item) &&
    value.item.reviewStatus === 'pending' &&
    hasItemContext(value, value.item)
  );
}

export function isReviewQueuePage(value: unknown): value is ReviewQueuePage {
  return isPage(value, isReviewQueueItem);
}

/** Who decided an item and when, or null when no review was recorded. */
function isDecision(value: unknown, withReason: boolean): boolean {
  return (
    value === null ||
    (isObject(value) &&
      isString(value.reviewerName) &&
      isTimestamp(value.recordedAt) &&
      (!withReason || value.reason === null || isString(value.reason)))
  );
}

function isApprovedItem(value: unknown): value is ApprovedItem {
  return (
    isObject(value) &&
    isEntityId(value.id) &&
    isEntityId(value.meetingId) &&
    isEntityId(value.processingJobId) &&
    isOneOf(extractionTypes, value.typeKey) &&
    isText(value.title) &&
    hasValidTitles(value) &&
    isDetails(value.details) &&
    isRevision(value.revision) &&
    value.reviewStatus === 'approved' &&
    isIdList(value.evidenceSegmentIds) &&
    value.evidenceSegmentIds.length > 0
  );
}

/** A page of approved items of the asked types only (FR-017). */
export function isApprovedItemPageOf(types: readonly ExtractionTypeKey[]) {
  return (value: unknown): value is ApprovedProjectItemPage =>
    isPage(
      value,
      (entry): entry is ApprovedProjectItem =>
        isObject(entry) &&
        isApprovedItem(entry.item) &&
        types.includes(entry.item.typeKey) &&
        hasItemContext(entry, entry.item) &&
        isDecision(entry.decision, false),
    );
}

export function isRejectedItemPage(
  value: unknown,
): value is RejectedProjectItemPage {
  return isPage(
    value,
    (entry): entry is RejectedProjectItem =>
      isObject(entry) &&
      isExtractedItem(entry.item) &&
      entry.item.reviewStatus === 'rejected' &&
      hasItemContext(entry, entry.item) &&
      isDecision(entry.decision, true),
  );
}

/**
 * The answer to a review of one item: the review, the item at its new
 * revision and, for an approved task, the task it created or joined.
 */
export function isReviewResultFor(itemId: string) {
  return (value: unknown): value is ReviewResult => {
    if (!isObject(value) || !isObject(value.review)) return false;
    const review = value.review;
    const item = value.item;
    if (
      !isEntityId(review.id) ||
      !isEntityId(review.extractedItemId) ||
      !sameId(review.extractedItemId, itemId) ||
      !isEntityId(review.reviewerId) ||
      !isOneOf(['edit', 'approve', 'reject'] as const, review.action) ||
      !isRevision(review.resultingRevision) ||
      !isTimestamp(review.recordedAt) ||
      !(review.reason === null || isString(review.reason)) ||
      !isExtractedItem(item) ||
      !sameId(item.id, itemId) ||
      item.revision !== review.resultingRevision
    )
      return false;
    const status = {
      edit: 'pending',
      approve: 'approved',
      reject: 'rejected',
    }[(review as Pick<Review, 'action'>).action];
    return (
      item.reviewStatus === status &&
      (value.task === null || isTask(value.task))
    );
  };
}
