import type {
  AccountUser,
  ConferenceApp,
  ConsentNotice,
  ConsentRecord,
  Meeting,
  MeetingPage,
  MeetingParticipant,
  Project,
  ProjectRoleKey,
  UtcTimestamp,
} from '@tracemate/contracts';
import type { ManualIntent, RecordingPolicySnapshot } from './recording-policy';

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

export interface DesktopBridge extends AccountBridge, RecordingPolicyBridge {
  checkBackend(): Promise<BackendHealth>;
  getMicrophoneAccess(): Promise<MicrophoneAccess>;
  requestMicrophoneAccess(): Promise<MicrophoneAccess>;
  openMicrophoneSettings(): Promise<boolean>;
}

export const getRecordingPolicyChannel = 'tracemate:get-recording-policy';
export const recordingIntentChannel = 'tracemate:recording-intent';
/** Main to renderer only: a new recording-policy snapshot. */
export const recordingPolicyChangedChannel =
  'tracemate:recording-policy-changed';

/** Smart Mute decision and manual Pause, Resume and Stop (Task 2.12). */
export interface RecordingPolicyBridge {
  getRecordingPolicy(): Promise<RecordingPolicySnapshot>;
  /** Stop is final. Resume clears only a manual Pause. */
  requestRecordingIntent(
    intent: ManualIntent,
  ): Promise<DesktopResult<RecordingPolicySnapshot>>;
  /** Calls the listener with each changed snapshot. Returns an unsubscribe. */
  onRecordingPolicyChanged(
    listener: (snapshot: RecordingPolicySnapshot) => void,
  ): () => void;
}

export const getSessionChannel = 'tracemate:get-session';
export const signInChannel = 'tracemate:sign-in';
export const registerChannel = 'tracemate:register';
export const signOutChannel = 'tracemate:sign-out';
export const listProjectsChannel = 'tracemate:list-projects';
export const createProjectChannel = 'tracemate:create-project';
export const listMeetingsChannel = 'tracemate:list-meetings';
export const getMeetingChannel = 'tracemate:get-meeting';
export const getConsentNoticeChannel = 'tracemate:get-consent-notice';
export const joinMeetingChannel = 'tracemate:join-meeting';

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
  | 'forbidden'
  | 'conflict'
  | 'network'
  | 'server-unavailable'
  | 'invalid-response'
  | 'configuration';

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

export interface JoinMeetingInput {
  meetingId: string;
  conferenceApp: ConferenceApp;
  decision: 'granted' | 'declined';
  /** The notice version the member read. */
  noticeVersion: string;
  /** Reused for retries of the same decision (Idempotency-Key). */
  requestId: string;
}

export interface JoinMeetingResult {
  participant: MeetingParticipant;
  /** The decision recorded now, or null when the attendance already had one. */
  consent: ConsentRecord | null;
}

export interface AccountBridge {
  getSession(): Promise<SessionState>;
  signIn(input: SignInInput): Promise<DesktopResult<SessionSummary>>;
  register(input: RegisterInput): Promise<DesktopResult<SessionSummary>>;
  signOut(): Promise<DesktopResult<null>>;
  listProjects(
    cursor: string | null,
  ): Promise<DesktopResult<ProjectSummaryPage>>;
  createProject(
    input: CreateProjectInput,
  ): Promise<DesktopResult<ProjectSummary>>;
  listMeetings(
    projectId: string,
    cursor: string | null,
  ): Promise<DesktopResult<MeetingPage>>;
  getMeeting(meetingId: string): Promise<DesktopResult<Meeting>>;
  getConsentNotice(meetingId: string): Promise<DesktopResult<ConsentNotice>>;
  joinMeeting(
    input: JoinMeetingInput,
  ): Promise<DesktopResult<JoinMeetingResult>>;
}
