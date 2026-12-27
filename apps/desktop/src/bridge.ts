import type {
  AcceptAgreements,
  AccountUser,
  AgreementStatus,
  ConferenceApp,
  Meeting,
  MeetingPage,
  MeetingRecordingCoverage,
  MeetingSummary,
  MeetingTransition,
  OwnAttendance,
  MeetingParticipantPage,
  MeetingRosterPage,
  OwnParticipant,
  PolicySet,
  PolicyVersions,
  Project,
  ProjectAiSettings,
  ProjectMember,
  ProjectMemberPage,
  ProcessingJob,
  ProjectRoleKey,
  RecordingConsentStatus,
  ApprovedProjectItemPage,
  ExtractionTypeKey,
  RejectedProjectItemPage,
  ReviewQueuePage,
  ReviewResult,
  ReviewWrite,
  SavedSummaryLanguage,
  SummaryLanguagePreference,
  SummaryLanguageTag,
  Task,
  TaskChangePage,
  TaskCreate,
  TaskPage,
  TaskUpdate,
  TranscriptSegmentPage,
  UtcTimestamp,
} from '@tracemate/contracts';
import type { BrowserExtensionStatus } from './browser-extension';
import type { LiveStatusSnapshot } from './live-status';
import type { RealtimeSignal } from './realtime';
import type {
  InterruptedRecording,
  RecorderSnapshot,
  RecordingChunk,
  RecordingStarted,
  StartRecordingInput,
  StopRecordingInput,
} from './recorder';
import type { UploadScopeInput, UploadStatus } from './upload';
import type { RecordingPolicySnapshot } from './recording-policy';

export const checkBackendChannel = 'tracemate:check-backend';
export const getMicrophoneAccessChannel = 'tracemate:get-microphone-access';
export const requestMicrophoneAccessChannel =
  'tracemate:request-microphone-access';
export const openMicrophoneSettingsChannel =
  'tracemate:open-microphone-settings';

export type BackendHealth =
  | { status: 'connected'; version: string }
  | { status: 'unavailable'; message: string };

/**
 * Operating-system microphone consent. `unknown` means the platform has no
 * readable setting (Linux) and the browser-level request decides.
 */
export type MicrophoneAccessStatus =
  'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';

export interface MicrophoneAccess {
  status: MicrophoneAccessStatus;
  /** The OS can still show its own consent prompt (macOS before a choice). */
  canRequest: boolean;
  /** TraceMate can open the OS microphone privacy settings. */
  canOpenSettings: boolean;
}

export interface DesktopBridge
  extends
    AccountBridge,
    RecordingPolicyBridge,
    RecorderBridge,
    UploadBridge,
    LiveStatusBridge,
    RealtimeBridge,
    FinalizeBridge,
    ResultsBridge,
    TasksBridge,
    ReviewsBridge,
    BrowserExtensionBridge {
  checkBackend(): Promise<BackendHealth>;
  getMicrophoneAccess(): Promise<MicrophoneAccess>;
  requestMicrophoneAccess(): Promise<MicrophoneAccess>;
  openMicrophoneSettings(): Promise<boolean>;
}

export const getRecordingPolicyChannel = 'tracemate:get-recording-policy';
/** Main to renderer only: a new recording-policy snapshot. */
export const recordingPolicyChangedChannel =
  'tracemate:recording-policy-changed';

/**
 * The Smart Mute decision (Task 2.12). There is no manual Pause or Resume:
 * recording pauses only automatically (FR-040).
 */
export interface RecordingPolicyBridge {
  getRecordingPolicy(): Promise<RecordingPolicySnapshot>;
  /** Calls the listener with each changed snapshot. Returns an unsubscribe. */
  onRecordingPolicyChanged(
    listener: (snapshot: RecordingPolicySnapshot) => void,
  ): () => void;
}

export const getUploadStatusChannel = 'tracemate:get-upload-status';
export const retryUploadsChannel = 'tracemate:retry-uploads';
export const networkOnlineChannel = 'tracemate:network-online';
/** Main to renderer only: a changed upload status for the signed-in account. */
export const uploadStatusChangedChannel = 'tracemate:upload-status-changed';
export const listLocalRemovalsChannel = 'tracemate:list-local-removals';
export const dismissLocalRemovalChannel = 'tracemate:dismiss-local-removal';
/** Main to renderer only: a deleted meeting's recording left this computer. */
export const localRemovalsChangedChannel = 'tracemate:local-removals-changed';

/**
 * A meeting the project Leader deleted whose recording this computer held
 * (FR-048, ADR 043). Its audio and journal entries were removed here. The
 * notice is shown once, until the person dismisses it.
 */
export interface LocalRemoval {
  meetingId: string;
  removedAt: string;
}

/**
 * The upload queue (Task 3.6, ADR 027). The renderer reads counts and a short
 * reason, and can ask for a retry. Main sends the audio. The renderer never
 * receives a token, a file path or audio bytes.
 */
export interface UploadBridge {
  getUploadStatus(
    scope: UploadScopeInput,
  ): Promise<DesktopResult<UploadStatus>>;
  /** Clears waiting delays for this participant. Affects only this account. */
  retryUploads(scope: UploadScopeInput): Promise<DesktopResult<UploadStatus>>;
  /** A hint that the browser reports the network is back. */
  reportNetworkOnline(): Promise<DesktopResult<null>>;
  onUploadStatusChanged(listener: (status: UploadStatus) => void): () => void;
  /** Deleted meetings whose local recording was removed, not yet dismissed. */
  listLocalRemovals(): Promise<DesktopResult<LocalRemoval[]>>;
  dismissLocalRemoval(meetingId: string): Promise<DesktopResult<null>>;
  onLocalRemovalsChanged(listener: () => void): () => void;
}

export const watchLiveStatusChannel = 'tracemate:watch-live-status';
export const unwatchLiveStatusChannel = 'tracemate:unwatch-live-status';
/** Main to renderer only: new rows for the watched meeting. */
export const liveStatusChangedChannel = 'tracemate:live-status-changed';

/**
 * The leader live status panel (Task 3.8, ADR 029). The renderer names the
 * meeting. Main polls the participant list every five seconds with the token
 * it holds and pushes typed rows. Only one meeting is watched at a time.
 */
export interface LiveStatusBridge {
  watchLiveStatus(meetingId: string): Promise<DesktopResult<null>>;
  unwatchLiveStatus(): Promise<DesktopResult<null>>;
  onLiveStatusChanged(
    listener: (snapshot: LiveStatusSnapshot) => void,
  ): () => void;
}

/** Main to renderer only: something changed, or the stream (re)connected. */
export const realtimeSignalChannel = 'tracemate:realtime-signal';

/**
 * Realtime signals (ADR 038). Main holds the event stream and the token. The
 * renderer hears only validated signals that name what changed, and reads the
 * new state from the normal routes.
 */
export interface RealtimeBridge {
  onRealtimeSignal(listener: (signal: RealtimeSignal) => void): () => void;
}

export const getFinalizeOverviewChannel = 'tracemate:get-finalize-overview';
export const getLatestProcessingJobChannel =
  'tracemate:get-latest-processing-job';
export const requestProcessingChannel = 'tracemate:request-processing';
export const resumeProcessingChannel = 'tracemate:resume-processing';

/**
 * What the leader's Finalize screen reads (Task 3.21). Everything comes from
 * the server: the coverage snapshot, the latest job and the display names of
 * the expected participants only. Nobody outside the expected set is named.
 */
export interface FinalizeOverview {
  coverage: MeetingRecordingCoverage;
  /** Display names keyed by participant ID, for expected participants only. */
  names: Record<string, string>;
  /** The meeting's latest processing job, or null when none was requested. */
  latestJob: ProcessingJob | null;
}

export interface RequestProcessingInput {
  meetingId: string;
  /** The participants the leader chose to leave out, up to 50 distinct IDs. */
  omitParticipantIds: string[];
  /**
   * The incomplete participants to process with the audio the server has
   * (FIX-04), up to 50 distinct IDs, none of them also left out.
   */
  processAvailableParticipantIds: string[];
  /** Reused for retries of the same choice (Idempotency-Key). */
  requestId: string;
}

/** Continues a failed job from the stage that failed (ADR 030, ADR 033). */
export interface ResumeProcessingInput {
  meetingId: string;
  /** The failed job on screen. The server refuses it once it was replaced. */
  jobId: string;
  /** Reused for retries of the same request (Idempotency-Key). */
  requestId: string;
}

/**
 * Finalize & process (Task 3.21, ADR 030). Leaders and Co-Leaders read coverage
 * and start processing. Any member can read the latest job. The server
 * rechecks coverage, consent and role on every request.
 */
export interface FinalizeBridge {
  getFinalizeOverview(
    meetingId: string,
  ): Promise<DesktopResult<FinalizeOverview>>;
  getLatestProcessingJob(
    meetingId: string,
  ): Promise<DesktopResult<ProcessingJob | null>>;
  requestProcessing(
    input: RequestProcessingInput,
  ): Promise<DesktopResult<ProcessingJob>>;
  /** Meeting Host only. Answers the new job that continues the failed one. */
  resumeProcessing(
    input: ResumeProcessingInput,
  ): Promise<DesktopResult<ProcessingJob>>;
}

export const getMeetingResultsChannel = 'tracemate:get-meeting-results';
export const setSummaryLanguageChannel = 'tracemate:set-summary-language';
export const getReadingLanguageChannel = 'tracemate:get-reading-language';
export const setReadingLanguageChannel = 'tracemate:set-reading-language';
export const listTranscriptSegmentsChannel =
  'tracemate:list-transcript-segments';

/**
 * One part of a meeting's results (summary or transcript). Main decides the
 * state from the API response, so the renderer never guesses from HTTP.
 */
export type ResultPart<T> =
  | { status: 'ready'; value: T }
  /** The job has not produced this part (HTTP 409). */
  | { status: 'not-ready' }
  /** The server does not offer this read route yet (404 without an API code). */
  | { status: 'unavailable' }
  | { status: 'failed'; error: DesktopError };

export interface MeetingResults {
  /** The meeting's latest processing job, or null when none was requested. */
  job: ProcessingJob | null;
  /** Null until the job has finished; results are read only then. */
  summary: ResultPart<MeetingSummary> | null;
  /** The first transcript page, or null until the job has finished. */
  transcript: ResultPart<TranscriptSegmentPage> | null;
}

export interface TranscriptPageInput {
  /** The meeting and job the page must belong to; main checks every segment. */
  meetingId: string;
  jobId: string;
  cursor: string;
}

export interface SummaryLanguageInput {
  /** The meeting and job whose summary is read again in the new language. */
  meetingId: string;
  jobId: string;
  language: SummaryLanguageTag;
}

/**
 * Meeting results (transcript and summary). Every project member can read
 * them; the server rechecks membership and role on every request.
 */
export interface ResultsBridge {
  getMeetingResults(meetingId: string): Promise<DesktopResult<MeetingResults>>;
  /**
   * Saves the language this account reads summaries in, for every meeting and
   * device (ADR 041), then answers this meeting's summary in that language.
   */
  setSummaryLanguage(
    input: SummaryLanguageInput,
  ): Promise<DesktopResult<MeetingSummary>>;
  /**
   * The same saved choice, for item and task titles (ADR 041). Null until the
   * account chooses one.
   */
  getReadingLanguage(): Promise<DesktopResult<SavedSummaryLanguage>>;
  setReadingLanguage(
    language: SummaryLanguageTag,
  ): Promise<DesktopResult<SummaryLanguagePreference>>;
  listTranscriptSegments(
    input: TranscriptPageInput,
  ): Promise<DesktopResult<TranscriptSegmentPage>>;
}

export const listTasksChannel = 'tracemate:list-tasks';
export const createTaskChannel = 'tracemate:create-task';
export const updateTaskChannel = 'tracemate:update-task';
export const listTaskHistoryChannel = 'tracemate:list-task-history';

export interface TaskListInput {
  /** Only tasks assigned to the signed-in member. */
  mine: boolean;
  /** Cancelled tasks are left out unless this is true. */
  includeCancelled: boolean;
  cursor: string | null;
}

/** A manual task, sent once with the same key on every retry (FR-016). */
export type CreateTaskInput = TaskCreate & { requestId: string };

/** A change against the task's current revision (FR-016, FR-030). */
export type UpdateTaskInput = TaskUpdate & { requestId: string };

/**
 * The project's tasks (FR-016, FR-030). Every member reads them. The Leader
 * and Co-Leaders create and change any task; a Member changes only the
 * status of a task assigned to them, never to or from Cancelled. The server
 * decides every request.
 */
export interface TasksBridge {
  listTasks(
    projectId: string,
    input: TaskListInput,
  ): Promise<DesktopResult<TaskPage>>;
  createTask(
    projectId: string,
    input: CreateTaskInput,
  ): Promise<DesktopResult<Task>>;
  updateTask(
    taskId: string,
    input: UpdateTaskInput,
  ): Promise<DesktopResult<Task>>;
  listTaskHistory(
    taskId: string,
    cursor: string | null,
  ): Promise<DesktopResult<TaskChangePage>>;
}

export const listReviewQueueChannel = 'tracemate:list-review-queue';
export const reviewItemChannel = 'tracemate:review-item';
export const listApprovedItemsChannel = 'tracemate:list-approved-items';
export const listRejectedItemsChannel = 'tracemate:list-rejected-items';

/** Which approved items to read, at least one type, and where to go on. */
export interface ListApprovedItemsInput {
  types: ExtractionTypeKey[];
  cursor: string | null;
}

/** An edit, approval or rejection of one suggestion, sent once per key (FR-015). */
export type ReviewItemInput = ReviewWrite & { requestId: string };

/**
 * The project's extracted items (FR-015, FR-017). Every member reads the
 * approved ones. The Leader, Co-Leaders and Members with a review grant also
 * read the pending and rejected ones and decide the pending; the server checks
 * every request, so a Member without a grant is refused.
 */
export interface ReviewsBridge {
  listReviewQueue(
    projectId: string,
    cursor: string | null,
  ): Promise<DesktopResult<ReviewQueuePage>>;
  reviewItem(
    itemId: string,
    input: ReviewItemInput,
  ): Promise<DesktopResult<ReviewResult>>;
  listApprovedItems(
    projectId: string,
    input: ListApprovedItemsInput,
  ): Promise<DesktopResult<ApprovedProjectItemPage>>;
  listRejectedItems(
    projectId: string,
    cursor: string | null,
  ): Promise<DesktopResult<RejectedProjectItemPage>>;
}

export const getBrowserExtensionChannel = 'tracemate:get-browser-extension';
export const copyExtensionPairingCodeChannel =
  'tracemate:copy-extension-pairing-code';
/** Main to renderer only: a new browser extension status. */
export const browserExtensionChangedChannel =
  'tracemate:browser-extension-changed';

/**
 * The Google Meet browser extension (Task 2.15). The renderer reads the
 * connection status and asks main to copy the pairing code. It never
 * receives the code or the token itself.
 */
export interface BrowserExtensionBridge {
  getBrowserExtension(): Promise<BrowserExtensionStatus>;
  /** Main writes the code to the clipboard and clears it after a minute. */
  copyExtensionPairingCode(): Promise<DesktopResult<null>>;
  onBrowserExtensionChanged(
    listener: (status: BrowserExtensionStatus) => void,
  ): () => void;
}

export interface RecordingScope {
  meetingId: string;
  participantId: string;
}

export const enableMicrophoneChannel = 'tracemate:enable-meeting-microphone';
export const disableMicrophoneChannel = 'tracemate:disable-meeting-microphone';
export const privacyStopChannel = 'tracemate:privacy-stop-meeting-microphone';
export const recordAgainChannel = 'tracemate:record-again-meeting-microphone';
/** The `code` of an enable refused because of the participant's Privacy stop. */
export const privacyHoldCode = 'privacy_hold';
export const reportMicrophoneReadinessChannel =
  'tracemate:report-microphone-readiness';
export const microphoneAuthorizationLostChannel =
  'tracemate:microphone-authorization-lost';

export const getRecorderStateChannel = 'tracemate:get-recorder-state';
export const startRecordingChannel = 'tracemate:start-recording';
export const appendRecordingAudioChannel = 'tracemate:append-recording-audio';
export const stopRecordingChannel = 'tracemate:stop-recording';
export const getInterruptedRecordingsChannel =
  'tracemate:get-interrupted-recordings';
export const openRecordingFolderChannel = 'tracemate:open-recording-folder';
/** Main to renderer only: a new recorder snapshot. */
export const recorderStateChangedChannel = 'tracemate:recorder-state-changed';
/** Main to renderer only: a chunk was saved. Never carries a file path. */
export const recordingChunkSavedChannel = 'tracemate:recording-chunk-saved';

/**
 * Recorder core (Task 2.9). The renderer captures and resamples the
 * microphone; main chunks, encodes and saves. The renderer never receives a
 * file path or filesystem access.
 */
export interface RecorderBridge {
  /**
   * The meeting room calls this by itself once the Host's group recording is
   * on (FR-040). Main refuses with `privacyHoldCode` while the participant's
   * Privacy stop holds for this meeting.
   */
  enableMicrophone(scope: RecordingScope): Promise<DesktopResult<null>>;
  disableMicrophone(scope: RecordingScope): Promise<void>;
  /**
   * Privacy stop: closes the microphone and holds it off for this meeting
   * until the participant selects Record again. Main keeps the hold in the
   * local journal for this account, so neither the automatic start, a new
   * group recording window, a microphone change nor a restart lifts it.
   */
  privacyStop(scope: RecordingScope): Promise<void>;
  /** Record again: lifts the participant's own Privacy stop, then enables. */
  recordAgain(scope: RecordingScope): Promise<DesktopResult<null>>;
  /**
   * Tells the meeting panel whether this computer could record (FR-039).
   * Main adds the OS microphone permission. It never opens the microphone
   * and sends no device name.
   */
  reportMicrophoneReadiness(
    meetingId: string,
    deviceAvailable: boolean,
  ): Promise<DesktopResult<null>>;
  onMicrophoneAuthorizationLost(
    listener: (message: string) => void,
  ): () => void;
  getRecorderState(): Promise<RecorderSnapshot>;
  /** Main refuses unless it has seen this participant's consent granted. */
  startRecording(
    input: StartRecordingInput,
  ): Promise<DesktopResult<RecordingStarted>>;
  /**
   * Sends up to one second of 16 kHz mono samples. Resolves false when main
   * dropped the batch because the session is not open. `processedAt` is this
   * computer's wall clock when the audio engine processed the first sample of
   * a capture, so a late delivery does not move the recording.
   */
  appendRecordingAudio(
    sessionId: string,
    captureGeneration: number,
    samples: Int16Array,
    processedAt?: number,
  ): Promise<boolean>;
  /** Seals the partial chunk and closes the session. */
  stopRecording(
    input: StopRecordingInput,
  ): Promise<DesktopResult<RecorderSnapshot>>;
  getInterruptedRecordings(
    scope: RecordingScope,
  ): Promise<DesktopResult<InterruptedRecording[]>>;
  openRecordingFolder(sessionId: string): Promise<DesktopResult<null>>;
  onRecorderStateChanged(
    listener: (snapshot: RecorderSnapshot) => void,
  ): () => void;
  onRecordingChunkSaved(listener: (chunk: RecordingChunk) => void): () => void;
}

export const getSessionChannel = 'tracemate:get-session';
export const signInChannel = 'tracemate:sign-in';
export const registerChannel = 'tracemate:register';
export const getPoliciesChannel = 'tracemate:get-policies';
export const getAgreementsChannel = 'tracemate:get-agreements';
export const acceptAgreementsChannel = 'tracemate:accept-agreements';
export const signOutChannel = 'tracemate:sign-out';
export const listProjectsChannel = 'tracemate:list-projects';
export const createProjectChannel = 'tracemate:create-project';
export const getProjectChannel = 'tracemate:get-project';
export const getProjectSummaryChannel = 'tracemate:get-project-summary';
export const listProjectMembersChannel = 'tracemate:list-project-members';
export const deleteProjectChannel = 'tracemate:delete-project';
export const archiveProjectChannel = 'tracemate:archive-project';
export const reopenProjectChannel = 'tracemate:reopen-project';
export const listArchivedProjectsChannel = 'tracemate:list-archived-projects';
export const addProjectMemberChannel = 'tracemate:add-project-member';
export const updateProjectMemberRoleChannel =
  'tracemate:update-project-member-role';
export const updateProjectSettingsChannel = 'tracemate:update-project-settings';
export const listMeetingsChannel = 'tracemate:list-meetings';
export const createMeetingChannel = 'tracemate:create-meeting';
export const transitionMeetingChannel = 'tracemate:transition-meeting';
export const getOwnAttendanceChannel = 'tracemate:get-own-attendance';
export const removeProjectMemberChannel = 'tracemate:remove-project-member';
export const transferMeetingHostChannel = 'tracemate:transfer-meeting-host';
export const setGroupRecordingChannel = 'tracemate:set-group-recording';
export const listMeetingParticipantsChannel =
  'tracemate:list-meeting-participants';
export const listMeetingRosterChannel = 'tracemate:list-meeting-roster';
export const getMeetingChannel = 'tracemate:get-meeting';
export const attendMeetingChannel = 'tracemate:attend-meeting';
export const leaveMeetingChannel = 'tracemate:leave-meeting';
export const deleteMeetingChannel = 'tracemate:delete-meeting';
export const getRecordingConsentChannel = 'tracemate:get-recording-consent';
export const changeRecordingConsentChannel =
  'tracemate:change-recording-consent';

/**
 * Why a desktop request failed. `signed-out` means the session is missing,
 * expired or revoked, and the renderer must return to sign-in.
 */
export type DesktopErrorKind =
  | 'invalid-input'
  | 'invalid-credentials'
  | 'email-in-use'
  | 'signed-out'
  | 'not-found'
  /**
   * The project Leader deleted the meeting (HTTP 410 `meeting_deleted`,
   * FR-048) or the whole project (`project_deleted`, FR-050).
   */
  | 'gone'
  | 'forbidden'
  | 'conflict'
  | 'network'
  | 'server-unavailable'
  | 'invalid-response'
  | 'configuration'
  | 'storage';

export interface DesktopError {
  kind: DesktopErrorKind;
  message: string;
  /** The API error code, when the server supplied one. */
  code?: string;
}

export type DesktopResult<T> =
  { ok: true; value: T } | { ok: false; error: DesktopError };

/** The signed-in account as the renderer sees it. It never holds the token. */
export interface SessionSummary {
  user: AccountUser;
  expiresAt: UtcTimestamp;
  /** The session is kept in encrypted OS storage across restarts. */
  remembered: boolean;
}

export type SessionState =
  { status: 'signed-out' } | { status: 'signed-in'; session: SessionSummary };

export interface SignInInput {
  email: string;
  password: string;
}

export interface RegisterInput extends SignInInput {
  displayName: string;
  /** The versions of the three texts the person read and ticked (ADR 037). */
  agreements: PolicyVersions;
}

/** A project with the caller's role, read from the project's member list. */
export interface ProjectSummary {
  project: Project;
  role: ProjectRoleKey | null;
}

export interface ProjectSummaryPage {
  items: ProjectSummary[];
  nextCursor: string | null;
}

export interface CreateProjectInput {
  name: string;
  /** Reused for retries of the same submission (Idempotency-Key). */
  requestId: string;
}

export interface AddProjectMemberInput {
  email: string;
  /** Reused for retries of the same submission (Idempotency-Key). */
  requestId: string;
}

export interface CreateMeetingInput {
  /** Trimmed and nonblank. The API rejects control characters. */
  title: string;
  /** The scheduled start: RFC 3339 UTC with milliseconds. */
  startsAt: UtcTimestamp;
  /** Reused for retries of the same submission (Idempotency-Key). */
  requestId: string;
}

/** The two lifecycle moves: scheduled to live, and live to ended. */
export type MeetingTransitionTarget = MeetingTransition['status'];

/**
 * A change made in Settings → Privacy & recording (ADR 037, FEAT-03). A grant
 * names the notice version that was shown. The request ID is reused for
 * retries of the same change (Idempotency-Key).
 */
export type RecordingConsentInput =
  | { decision: 'granted'; noticeVersion: string; requestId: string }
  | { decision: 'withdrawn'; requestId: string };

/** The account's recording consent as Settings shows it. */
export interface RecordingConsentView {
  /** The server's answer, or null when a withdrawal could not reach it yet. */
  status: RecordingConsentStatus | null;
  /**
   * A withdrawal made on this computer that the server does not have yet.
   * Recording stays off, and the withdrawal is sent again until it arrives.
   */
  withdrawalPending: boolean;
}

export interface AccountBridge {
  getSession(): Promise<SessionState>;
  signIn(input: SignInInput): Promise<DesktopResult<SessionSummary>>;
  register(input: RegisterInput): Promise<DesktopResult<SessionSummary>>;
  /** The current Terms, Privacy Policy and recording consent text. Public. */
  getPolicies(): Promise<DesktopResult<PolicySet>>;
  /** What the signed-in account has agreed to and what is still to answer. */
  getAgreements(): Promise<DesktopResult<AgreementStatus>>;
  /** Answers the sign-in prompt for an account that has not agreed yet. */
  acceptAgreements(
    input: AcceptAgreements,
  ): Promise<DesktopResult<AgreementStatus>>;
  signOut(): Promise<DesktopResult<null>>;
  listProjects(
    cursor: string | null,
  ): Promise<DesktopResult<ProjectSummaryPage>>;
  createProject(
    input: CreateProjectInput,
  ): Promise<DesktopResult<ProjectSummary>>;
  getProject(projectId: string): Promise<DesktopResult<Project>>;
  /** The project with the caller's current role, read again from the server. */
  getProjectSummary(projectId: string): Promise<DesktopResult<ProjectSummary>>;
  listProjectMembers(
    projectId: string,
    cursor: string | null,
  ): Promise<DesktopResult<ProjectMemberPage>>;
  addProjectMember(
    projectId: string,
    input: AddProjectMemberInput,
  ): Promise<DesktopResult<ProjectMember>>;
  updateProjectMemberRole(
    projectId: string,
    userId: string,
    roleKey: ProjectRoleKey,
  ): Promise<DesktopResult<ProjectMember>>;
  removeProjectMember(
    projectId: string,
    userId: string,
  ): Promise<DesktopResult<null>>;
  /**
   * The Leader deletes the project with all its history (FR-050). Refused
   * while a meeting is live (`project_has_live_meeting`).
   */
  deleteProject(projectId: string): Promise<DesktopResult<null>>;
  /**
   * The Leader archives the project: it keeps its history, becomes read-only
   * and only its Leader sees it (FR-050). Refused while a meeting is live.
   */
  archiveProject(projectId: string): Promise<DesktopResult<Project>>;
  /** The Leader reopens an archived project for all its members (FR-050). */
  reopenProject(projectId: string): Promise<DesktopResult<Project>>;
  /** The archived projects the account leads, for the Archived projects page. */
  listArchivedProjects(
    cursor: string | null,
  ): Promise<DesktopResult<ProjectSummaryPage>>;
  updateProjectSettings(
    projectId: string,
    settings: ProjectAiSettings,
  ): Promise<DesktopResult<ProjectAiSettings>>;
  listMeetings(
    projectId: string,
    cursor: string | null,
  ): Promise<DesktopResult<MeetingPage>>;
  /** Any project member creates a meeting and becomes its Host (FR-005). */
  createMeeting(
    projectId: string,
    input: CreateMeetingInput,
  ): Promise<DesktopResult<Meeting>>;
  /**
   * Leaders and Co-Leaders start or end a meeting. Repeating the current target
   * returns the meeting unchanged. Skipping or reversing a state is a
   * conflict (`invalid_meeting_transition`).
   */
  transitionMeeting(
    meetingId: string,
    status: MeetingTransitionTarget,
  ): Promise<DesktopResult<Meeting>>;
  transferMeetingHost(
    meetingId: string,
    userId: string,
  ): Promise<DesktopResult<Meeting>>;
  setGroupRecording(
    meetingId: string,
    recording: boolean,
  ): Promise<DesktopResult<Meeting>>;
  listMeetingParticipants(
    meetingId: string,
    cursor: string | null,
  ): Promise<DesktopResult<MeetingParticipantPage>>;
  /**
   * One page of the meeting roster: every current project member, with each
   * join and leave (FR-039, FEAT-09). Only the current Host, the project
   * Leader and its Co-Leaders may read it; anyone else gets `forbidden`.
   */
  listMeetingRoster(
    meetingId: string,
    cursor: string | null,
  ): Promise<DesktopResult<MeetingRosterPage>>;
  getMeeting(meetingId: string): Promise<DesktopResult<Meeting>>;
  getOwnAttendance(meetingId: string): Promise<DesktopResult<OwnAttendance>>;
  /**
   * Joins a live meeting (FR-006). No microphone is requested. With the
   * account's recording consent the server grants the attendance at once
   * (ADR 037). A repeat returns the existing attendance, also after the
   * meeting ends.
   */
  attendMeeting(
    meetingId: string,
    conferenceApp: ConferenceApp,
  ): Promise<DesktopResult<OwnParticipant>>;
  /**
   * Leaves a live meeting (FEAT-09). Close the meeting microphone first: the
   * server then opens no new recording until the person joins again. The
   * current Host transfers hosting or ends the meeting instead.
   */
  leaveMeeting(meetingId: string): Promise<DesktopResult<null>>;
  /**
   * Deletes a scheduled or ended meeting with everything recorded or
   * suggested from it (FR-048). Only the project Leader may. Approved tasks
   * stay. A live meeting is refused.
   */
  deleteMeeting(meetingId: string): Promise<DesktopResult<null>>;
  /** Settings → Privacy & recording: the account's recording consent. */
  getRecordingConsent(): Promise<DesktopResult<RecordingConsentView>>;
  /**
   * Gives or withdraws the account's recording consent. A withdrawal turns the
   * microphone off first, and is kept on this computer until the server has
   * it, so it is never lost offline.
   */
  changeRecordingConsent(
    input: RecordingConsentInput,
  ): Promise<DesktopResult<RecordingConsentView>>;
}
