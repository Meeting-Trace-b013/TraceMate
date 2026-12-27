/** Proposed v1 wire shapes. See docs/api/openapi.yaml and CONTRACT_NOTES.md. */
export type EntityId = string; // UUID
export type UtcTimestamp = string; // RFC 3339 UTC
export type ProjectRoleKey = 'leader' | 'co_leader' | 'member';
export type ExtractionTypeKey =
  'task' | 'decision' | 'agreement' | 'problem' | 'question' | 'progress';
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface User {
  id: EntityId;
  displayName: string;
}

export interface AccountUser extends User {
  email: string;
}

export interface SignInRequest {
  email: string;
  password: string;
}

/** The three documents a person agrees to (ADR 037). */
export type PolicyKind = 'terms' | 'privacy' | 'recording';

/** The versions an account agrees to. All three are required to register. */
export interface PolicyVersions {
  termsVersion: string;
  privacyVersion: string;
  recordingVersion: string;
}

export interface RegisterAccount extends SignInRequest {
  displayName: string;
  agreements: PolicyVersions;
}

/** One document with its exact text (Markdown). */
export interface PolicyDocument {
  version: string;
  text: string;
}

/** The current text of each document. Public: read before an account exists. */
export interface PolicySet {
  terms: PolicyDocument;
  privacy: PolicyDocument;
  recording: PolicyDocument;
}

/**
 * The account's recording consent. `declined` is a "no" given at the prompt.
 * `out_of_date` is a grant for an older notice version.
 */
export type RecordingConsentState =
  'never_asked' | 'consented' | 'declined' | 'withdrawn' | 'out_of_date';

/** What the signed-in account has agreed to and what is still to answer. */
export interface AgreementStatus {
  terms: { version: string; accepted: boolean };
  privacy: { version: string; accepted: boolean };
  recording: { version: string; state: RecordingConsentState };
  /** Documents with no answer for the current version, in a fixed order. */
  pending: PolicyKind[];
}

/**
 * The answer to the sign-in prompt. Terms and Privacy must be accepted.
 * Recording may be granted or declined. The route never overwrites an answer
 * already given for the current recording version.
 */
export interface AcceptAgreements {
  termsVersion: string;
  privacyVersion: string;
  recording: { version: string; decision: 'granted' | 'declined' };
}

/**
 * The account's recording consent as Settings shows it (ADR 037). Only
 * `consented` lets a device record.
 */
export interface RecordingConsentStatus {
  /** The active recording consent notice. */
  noticeVersion: string;
  state: RecordingConsentState;
  /** When the latest answer was given, or null when the account never answered. */
  decidedAt: UtcTimestamp | null;
}

/**
 * A change made in Settings. A grant names the notice version that was shown.
 * A withdrawal may carry the moment the person decided, measured on the server
 * clock, for a decision made offline. The server uses the earlier of that and
 * the moment it received the request.
 */
export type RecordingConsentChange =
  | { decision: 'granted'; noticeVersion: string }
  | { decision: 'withdrawn'; decidedAt?: UtcTimestamp };

export interface AuthSession {
  accessToken: string;
  expiresAt: UtcTimestamp;
  user: AccountUser;
}

export interface Project {
  id: EntityId;
  name: string;
  createdAt: UtcTimestamp;
  aiSettings: ProjectAiSettings;
  /**
   * When the Leader archived the project, or null (FEAT-11, ADR 043). An
   * archived project is read-only and only its Leader sees it.
   */
  archivedAt: UtcTimestamp | null;
}

export interface ProjectAiSettings {
  speechLanguage: 'arabic' | 'english' | 'mixed' | 'auto';
  summaryLanguage: 'meeting_language' | 'arabic' | 'english';
  vocabulary: string[];
}

export interface ProjectMember {
  projectId: EntityId;
  userId: EntityId; // Internal identity; never shown in place of the name
  displayName: string; // Read from the account at response time; not unique
  roleKey: ProjectRoleKey;
  joinedAt: UtcTimestamp;
  /** A Member with an existing review grant may review AI suggestions (FR-015). */
  canReview: boolean;
}

export interface ProjectCreate {
  name: string;
}

export interface MemberAddByEmail {
  email: string;
  roleKey?: 'member';
}

export interface MemberRoleChange {
  roleKey: ProjectRoleKey;
}

export interface ProjectPage {
  items: Project[];
  nextCursor: string | null;
}

export interface ProjectMemberPage {
  items: ProjectMember[];
  nextCursor: string | null;
}

export interface Meeting {
  id: EntityId;
  hostUserId: EntityId;
  recordingStartedAt: UtcTimestamp | null;
  projectId: EntityId;
  title: string;
  status: 'scheduled' | 'in_progress' | 'ended';
  startsAt: UtcTimestamp; // Scheduled start
  startedAt: UtcTimestamp | null; // Actual meeting timeline origin
  endedAt: UtcTimestamp | null;
}

export interface MeetingCreate {
  title: string;
  startsAt: UtcTimestamp;
}

export interface MeetingHostTransfer {
  userId: string;
}

export interface MeetingRecordingCommand {
  recording: boolean;
}

export interface MeetingTransition {
  status: Exclude<Meeting['status'], 'scheduled'>;
}

export interface MeetingPage {
  items: Meeting[];
  nextCursor: string | null;
}

/**
 * A meeting's copy of the account's recording consent (ADR 037). Joining
 * copies it, and a change in Settings reaches every live meeting. `declined`
 * is an answer only the retired per-meeting step gave (ADR 015).
 */
export type MeetingConsentState =
  'pending' | 'granted' | 'declined' | 'withdrawn';

export type ConferenceApp =
  'teams' | 'zoom' | 'google_meet' | 'discord' | 'other';

export interface ParticipantJoin {
  conferenceApp: ConferenceApp;
}

/**
 * Why a stay in a live meeting ended (FEAT-09): the person chose Leave, no
 * TraceMate of theirs reported for `appStaleAfterMs`, or the meeting ended.
 */
export type AttendanceLeaveReason = 'left' | 'disconnected' | 'meeting_ended';

/** One stay in the meeting, from a join to the matching leave (FEAT-09). */
export interface AttendanceInterval {
  joinedAt: UtcTimestamp;
  /** Null while the person is still present. */
  leftAt: UtcTimestamp | null;
  leaveReason: AttendanceLeaveReason | null;
}

export interface MeetingParticipant {
  id: EntityId;
  meetingId: EntityId;
  userId: EntityId;
  /** The account's display name (Task 3.8, ADR 029). */
  displayName: string;
  /** The first join. Later stays are in `intervals`. */
  joinedAt: UtcTimestamp;
  consentState: MeetingConsentState;
  conferenceApp: ConferenceApp | null;
  recorderPresence: RecorderPresence | null;
  /**
   * Whether the person is in the meeting now: their latest stay is open
   * (FEAT-09). Servers before FEAT-09 omit it, which reads as present.
   */
  present?: boolean;
  /** The latest stays, oldest first, at most `attendanceIntervalLimit`. */
  intervals?: AttendanceInterval[];
}

export interface OwnAttendance {
  recordingStartedAt: UtcTimestamp | null;
  meetingStatus: Meeting['status'];
  /**
   * The authoritative meeting end, null until the meeting has ended. A
   * recorder keeps only audio captured before it (FIX-03). Servers older than
   * FIX-03 omit it, so a client treats absence as an unknown end.
   */
  meetingEndedAt?: UtcTimestamp | null;
  /**
   * When the latest recording window that has closed was stopped, by the Host
   * or by the meeting end. Null when none has closed. It stays set while a
   * newer window is open. Older servers omit it, which means unknown.
   */
  recordingStoppedAt?: UtcTimestamp | null;
  participant: OwnParticipant | null;
}

/**
 * The caller's own attendance (ADR 037). The server writes its consent from
 * the account, so it names the grant that stands now: a recording session is
 * opened under it. Only the person's own reads carry it.
 */
export interface OwnParticipant extends MeetingParticipant {
  /** The consent record of the current grant, or null without one. */
  consentId: EntityId | null;
  /**
   * When the server recorded that grant, or null without one. A recorder's
   * session starts after it (ADR 010). Older servers omit it.
   */
  consentGrantedAt?: UtcTimestamp | null;
}

export interface MeetingParticipantPage {
  items: MeetingParticipant[];
  nextCursor: string | null;
}

/**
 * What a desktop in the meeting room reports about its microphone (FR-039):
 * the OS permission and whether any input device exists. It never names a
 * device and never opens the microphone.
 */
export type MicrophoneReadiness = 'ready' | 'no_permission' | 'no_device';

export interface MicrophoneReadinessReport {
  microphone: MicrophoneReadiness;
}

/** One word per member, as ADR 037 "States the leader sees" defines. */
export type RosterConsent = 'consented' | 'no_consent' | 'withdrawn';

/**
 * One current project member in the meeting panel (FR-039). Only the current
 * Meeting Host and the project Leader read it. A member who has not joined
 * has null attendance fields, consent read from the account and an unknown
 * microphone.
 */
export interface MeetingRosterEntry {
  userId: EntityId;
  displayName: string;
  projectRole: ProjectRoleKey;
  isHost: boolean;
  participantId: EntityId | null;
  joinedAt: UtcTimestamp | null;
  conferenceApp: ConferenceApp | null;
  consent: RosterConsent;
  microphone: MicrophoneReadiness | 'unknown';
  recorderPresence: RecorderPresence | null;
  /** Whether this member's TraceMate is running and signed in (FEAT-08). */
  online: boolean;
  /**
   * Still online, but silent for more than `connectionLostAfterMs`. Older
   * servers omit it.
   */
  connectionLost?: boolean;
  /**
   * Whether the member is in the meeting now (FEAT-09). False for one who
   * has not joined. Servers before FEAT-09 omit it.
   */
  present?: boolean;
  /** The member's stays, oldest first; empty for one who has not joined. */
  intervals?: AttendanceInterval[];
}

export interface MeetingRosterPage {
  items: MeetingRosterEntry[];
  nextCursor: string | null;
}

/**
 * Smart Mute has one mode (ADR 042): a detected mute pauses, and an unknown
 * check keeps recording and is disclosed. Desktops send only this value.
 */
export type MuteMode = 'default';
/**
 * A mode as stored. `strict` comes only from recordings and heartbeats made
 * before ADR 042 retired Strict; it stays readable and uploadable.
 */
export type StoredMuteMode = MuteMode | 'strict';
export type PauseReason =
  | 'mute_detected'
  | 'mute_unavailable'
  | 'manual'
  | 'device_interrupted'
  | 'permission_lost';

type RecorderState<OtherStatus extends 'idle' | 'recording' | 'no_signal'> =
  | { status: 'paused'; pauseReason: PauseReason }
  | { status: OtherStatus; pauseReason: PauseReason | null };

interface RecordingChunkCounts {
  chunksSaved: number;
  chunksUploaded: number;
  chunksWaiting: number;
}

export type RecordingHeartbeat = RecordingChunkCounts &
  RecorderState<'idle' | 'recording'> & { muteMode: MuteMode };

export type RecorderPresence = RecordingChunkCounts &
  RecorderState<'idle' | 'recording' | 'no_signal'> & {
    muteMode: StoredMuteMode | null;
    lastHeartbeatAt: UtcTimestamp | null;
  };

export interface CaptureGap {
  startOffsetMs: number;
  endOffsetMs: number;
  kind: 'paused' | 'interrupted';
}

/**
 * What the server recorded about when the caller could be recorded in a
 * meeting (REC-06): the consent windows of their own attendance and the
 * Host's recording windows. A desktop compares a refused recording with it
 * before it asks again. The server still judges every session and chunk.
 */
export interface RecordingEvidence {
  participantId: EntityId;
  meetingId: EntityId;
  meetingStartedAt: UtcTimestamp | null;
  meetingEndedAt: UtcTimestamp | null;
  /** Whether the server still takes this meeting's recordings. */
  uploadsOpen: boolean;
  /** In order. `consentId` is the grant that opened the window (ADR 037). */
  consentWindows: {
    consentId: EntityId;
    grantedAt: UtcTimestamp;
    /** Null while the window is open. */
    closedAt: UtcTimestamp | null;
  }[];
  /** In order (ADR 040). */
  recordingWindows: {
    startedAt: UtcTimestamp;
    /** Null while the Host is recording. */
    stoppedAt: UtcTimestamp | null;
  }[];
}

export interface RecordingSession {
  id: EntityId;
  participantId: EntityId;
  consentId: EntityId;
  startedAt: UtcTimestamp;
  clockUncertaintyMs: number;
  mediaType: 'audio/flac';
  sampleRateHz: 16000;
  channelCount: 1;
  muteMode: StoredMuteMode;
  status: 'open' | 'finalized' | 'quarantined';
  expectedChunkCount: number | null;
  captureGaps: CaptureGap[];
  /**
   * The participant's earlier session in this meeting when this one was opened
   * under a later grant (ADR 037). The time between them is a consent gap, not
   * missing audio. Null otherwise.
   */
  continuesSessionId: EntityId | null;
}

export type RecordingSessionCreate = Pick<
  RecordingSession,
  | 'consentId'
  | 'startedAt'
  | 'clockUncertaintyMs'
  | 'mediaType'
  | 'sampleRateHz'
  | 'channelCount'
  | 'muteMode'
>;

export interface AudioChunkMetadata {
  sessionId: EntityId;
  sequence: number;
  startOffsetMs: number;
  durationMs: number;
  byteLength: number;
  sha256: string;
  receivedAt: UtcTimestamp;
}

/** One uncached reading of the server clock (ADR 010). */
export interface ServerTime {
  serverTime: UtcTimestamp;
}

/**
 * One time sample on the API session's timeline (ADR 010): the media offset
 * where it applies, the server time estimated there and the bound on its error.
 */
export interface RecordingClockSample {
  offsetMs: number;
  estimatedServerTime: UtcTimestamp;
  uncertaintyMs: number;
}

/** The manifest a participant seals when capture ends (ADR 005). */
export interface RecordingFinalize {
  expectedChunkCount: number;
  captureGaps: CaptureGap[];
  clockSamples: RecordingClockSample[];
}

export interface RecordingStatus {
  session: RecordingSession;
  missingSequenceRanges: SequenceRange[];
}

export interface SequenceRange {
  first: number;
  last: number;
}

export type RecordingSessionCoverage = {
  sessionId: EntityId;
  receivedChunkCount: number;
} & (
  | {
      uploadStatus: 'complete';
      expectedChunkCount: number;
      missingSequenceRanges: [];
    }
  | {
      uploadStatus: 'incomplete';
      expectedChunkCount: number | null;
      missingSequenceRanges: SequenceRange[];
    }
);

type CompleteRecordingParticipant = {
  participantId: EntityId;
  uploadStatus: 'complete';
  sessions: [
    Extract<RecordingSessionCoverage, { uploadStatus: 'complete' }>,
    ...Extract<RecordingSessionCoverage, { uploadStatus: 'complete' }>[],
  ];
};

export type ExpectedRecordingParticipant =
  | CompleteRecordingParticipant
  | ({ participantId: EntityId } & (
      | { uploadStatus: 'missing'; sessions: [] }
      | {
          uploadStatus: 'incomplete';
          sessions: [RecordingSessionCoverage, ...RecordingSessionCoverage[]];
        }
    ));

export type MeetingRecordingCoverage = {
  meetingId: EntityId;
  meetingStatus: Meeting['status'];
  /**
   * Participants whose own desktop confirmed, after the meeting, that it
   * captured nothing because its microphone stayed muted or paused. They are
   * not expected, so they are neither missing nor left out. Someone who sent no
   * audio and no confirmation is still `missing`. Absent from older servers.
   */
  noAudioParticipantIds?: EntityId[];
} & (
  | {
      eligibleForFinalization: false;
      uploadReady: false;
      expectedParticipants: ExpectedRecordingParticipant[];
    }
  | ({
      uploadReady: true;
      expectedParticipants: [
        CompleteRecordingParticipant,
        ...CompleteRecordingParticipant[],
      ];
    } & (
      | { eligibleForFinalization: false }
      | { eligibleForFinalization: true; meetingStatus: 'ended' }
    ))
);

/** The answer to a desktop's confirmation that it captured no audio. */
export interface NoAudioConfirmation {
  participantId: EntityId;
  confirmedAt: UtcTimestamp;
}

export type ProcessingStage =
  | 'preparing'
  | 'transcribing'
  | 'synchronizing'
  | 'extracting'
  | 'summarizing'
  | 'validating';

/**
 * `include_late_audio` (FIX-04) starts over with the partial sessions frozen
 * again from the chunks received since, and copies every other input.
 */
export type ProcessingRerunMode =
  | 'resume_from_checkpoint'
  | 'from_start'
  | 'analysis_only'
  | 'include_late_audio';

/** The body of the rerun request (Task 3.2, ADR 030). */
export interface ProcessingRerun {
  mode: ProcessingRerunMode;
}

/**
 * The optional body of Finalize & process (Task 3.4, ADR 030 D9). No body, `{}`
 * and an empty list all ask for complete coverage.
 */
export interface ProcessingRequest {
  /**
   * The participants to leave out, up to 50 without duplicates. Each must be
   * expected and missing or incomplete at the moment of the write.
   */
  omitParticipantIds?: EntityId[];
  /**
   * The participants whose verified chunks are processed although some are
   * missing (FIX-04), up to 50 without duplicates and none also left out. Each
   * must be expected, missing chunks or unfinished, and have a chunk to use.
   */
  processAvailableParticipantIds?: EntityId[];
}

/**
 * Where a frozen session has no audio, as offsets from the session start
 * (FIX-04). `endOffsetMs` is null when the gap runs to the unknown end of the
 * session, after its last received chunk.
 */
export interface MissingAudioInterval {
  startOffsetMs: number;
  endOffsetMs: number | null;
}

/**
 * A session processed with the chunks it had when the job was frozen, as the
 * leader chose (FIX-04). Immutable. `expectedChunkCount` is null when the
 * recording was never closed, so chunks after the last one may be missing too.
 */
export interface ProcessingPartialInput {
  participantId: EntityId;
  sessionId: EntityId;
  includedChunkCount: number;
  expectedChunkCount: number | null;
  missingSequenceRanges: SequenceRange[];
  missingIntervals: MissingAudioInterval[];
}

/**
 * Why a recording session was left out of a job. `participant_omitted` marks a
 * session of a left-out participant that has no fault of its own (Task 3.4,
 * proposed). A client must treat a reason it does not know as "left out".
 * `interrupted_capture` is reserved and never written.
 */
export type ProcessingOmissionReason =
  | 'no_audio'
  | 'missing_chunks'
  | 'unfinished_session'
  | 'participant_omitted'
  | 'interrupted_capture';

export interface ProcessingOmission {
  participantId: EntityId;
  /** Null only for a participant who has no recording session. */
  sessionId: EntityId | null;
  reason: ProcessingOmissionReason;
}

export interface ProcessingJob {
  id: EntityId;
  meetingId: EntityId;
  status: 'queued' | ProcessingStage | 'succeeded' | 'failed' | 'cancelled';
  inputCoverage: 'complete' | 'partial';
  omissions: ProcessingOmission[];
  /** Sessions processed with missing audio (FIX-04); empty when none. */
  partialInputs: ProcessingPartialInput[];
  createdAt: UtcTimestamp;
  progressPercent: number | null;
  failure: { stage: ProcessingStage; code: string; message: string } | null;
  /** The job this one replaced, or null for the job Finalize created. */
  previousJobId: EntityId | null;
  /** How this job reuses the earlier one, or null for the first job. */
  rerunMode: ProcessingRerunMode | null;
  /** When a rerun replaced this job, or null while it is the latest. */
  supersededAt: UtcTimestamp | null;
}

export interface TranscriptSegment {
  id: EntityId;
  meetingId: EntityId;
  processingJobId: EntityId;
  participantId: EntityId; // Source-track attribution
  startMs: number;
  endMs: number;
  clockUncertaintyMs: number;
  speakerName: string;
  originalText: string;
  text: string;
  languageTag: string | null;
  revision: number;
}

/** One page of a job's sealed transcript (ADR 033). */
export interface TranscriptSegmentPage {
  items: TranscriptSegment[];
  nextCursor: string | null;
}

/**
 * Proposed meeting summary (FR-017, FR-028). Each topic and next step cites
 * the transcript segments that support it, as the summary step's line
 * evidence does. */
export interface SummaryTopic {
  title: string;
  summary: string;
  evidenceSegmentIds: [EntityId, ...EntityId[]];
}

export interface SummaryNextStep {
  text: string;
  evidenceSegmentIds: [EntityId, ...EntityId[]];
}

export type SummaryLanguageTag = 'ar' | 'en';

/** The language the signed-in account reads summaries and item titles in (ADR 041). */
export interface SummaryLanguagePreference {
  language: SummaryLanguageTag;
}

/** The account's saved reading language, or null before it chose one (ADR 041). */
export interface SavedSummaryLanguage {
  language: SummaryLanguageTag | null;
}

export interface MeetingSummary {
  meetingId: EntityId;
  processingJobId: EntityId;
  inputCoverage: 'complete' | 'partial';
  omissions: ProcessingOmission[];
  approvedItemCount: number;
  summary: string;
  topics: SummaryTopic[];
  nextSteps: SummaryNextStep[];
  /** The language of this summary. */
  languageTag: SummaryLanguageTag;
  /** Every language this meeting's summary can be read in (ADR 041). */
  availableLanguages: SummaryLanguageTag[];
}

export type ReviewStatus = 'pending' | 'approved' | 'rejected';
export type ItemWarning = 'missing_evidence' | 'unclear_owner';

type EvidenceReferences = [EntityId, ...EntityId[]];
type MissingEvidenceWarnings =
  | ['missing_evidence']
  | ['missing_evidence', 'unclear_owner']
  | ['unclear_owner', 'missing_evidence'];

/**
 * An AI title in Arabic, with its English words kept in English letters, and
 * in English (ADR 041). `title` is always one of the two.
 */
export type ItemTitles = Record<SummaryLanguageTag, string>;

interface ExtractedItemFields {
  id: EntityId;
  meetingId: EntityId;
  processingJobId: EntityId;
  typeKey: ExtractionTypeKey;
  title: string;
  /** Null when there is one title only: an older item, or one a person rewrote. */
  titles?: ItemTitles | null;
  details: { [key: string]: JsonValue };
  revision: number;
  /** An open task this item seems to repeat, suggested at extraction (ADR 035, E6). */
  duplicateOfTaskId?: EntityId | null;
  /** A progress item's open task of the same owner (FR-029), suggested at extraction. */
  progressOfTaskId?: EntityId | null;
  /** The status that progress report implies for `progressOfTaskId`. */
  suggestedTaskStatus?: SuggestedTaskStatus | null;
}

/** The task statuses a progress report can suggest (FR-029). */
export type SuggestedTaskStatus = 'in_progress' | 'blocked' | 'done';

export type ApprovedItem = ExtractedItemFields & {
  reviewStatus: 'approved';
  evidenceSegmentIds: EvidenceReferences;
};

export interface ItemOriginal {
  title: string;
  details: { [key: string]: JsonValue };
  evidenceSegmentIds: EntityId[];
}

export type ExtractedItem = ExtractedItemFields & {
  original: ItemOriginal;
} & (
    | {
        reviewStatus: 'approved' | 'pending';
        evidenceSegmentIds: EvidenceReferences;
        warnings: ItemWarning[];
      }
    | {
        reviewStatus: 'pending';
        evidenceSegmentIds: [];
        warnings: MissingEvidenceWarnings;
      }
    | {
        reviewStatus: 'rejected';
        evidenceSegmentIds: EntityId[];
        warnings: ItemWarning[];
      }
  );

export interface Review {
  id: EntityId;
  extractedItemId: EntityId;
  reviewerId: EntityId;
  action: 'edit' | 'approve' | 'reject';
  resultingRevision: number;
  recordedAt: UtcTimestamp;
  reason: string | null;
}

export type ReviewWrite = {
  expectedRevision: number;
  reason?: string;
} & (
  | {
      action: 'edit';
      title: string;
      details: ExtractedItem['details'];
      evidenceSegmentIds?: EntityId[];
    }
  | {
      action: 'approve';
      /**
       * Required when the item has a suggested duplicate (ADR 035, E6): `link`
       * adds the item to that task, `separate` creates a new task.
       */
      duplicate?: 'link' | 'separate';
      /**
       * The deadline of the new task, for a task item only (ADR 035). The
       * client resolves the meeting's day in the reviewer's time zone. It
       * cannot go with `link`, which creates no task.
       */
      dueAt?: UtcTimestamp;
      /**
       * Required when the item suggests a task status (FR-029): `apply` moves
       * the task to `suggestedTaskStatus`, `keep` leaves it as it is.
       */
      taskStatus?: 'apply' | 'keep';
    }
  | { action: 'reject' }
);

export interface ReviewPage {
  items: Review[];
  nextCursor: string | null;
}

export interface ReviewResult {
  review: Review;
  item: ExtractedItem;
  task: Task | null;
}

/** To do, In progress, Blocked, Completed and Cancelled (FR-030). */
export type TaskStatus =
  'todo' | 'in_progress' | 'blocked' | 'done' | 'cancelled';
export type TaskPriority = 'low' | 'medium' | 'high';

export interface Task {
  id: EntityId;
  projectId: EntityId;
  sourceItemId: EntityId | null;
  sourceMeetingId: EntityId | null;
  /**
   * When the Leader deleted the meeting this task was approved from (FR-048).
   * The task stays; its source links are null. Absent from older servers.
   */
  sourceMeetingDeletedAt?: UtcTimestamp | null;
  evidenceSegmentIds: EntityId[];
  title: string;
  /** Both languages of an approved AI title, or null when there is only `title`. */
  titles?: ItemTitles | null;
  description: string | null;
  assigneeId: EntityId | null;
  dueAt: UtcTimestamp | null;
  status: TaskStatus;
  priority: TaskPriority | null;
  /** Past its deadline and neither Completed nor Cancelled, on the server's clock. */
  overdue: boolean;
  revision: number;
}

export interface TaskPage {
  items: Task[];
  nextCursor: string | null;
}

/** A manual task (FR-016). Only the Leader and Co-Leaders create one. */
export interface TaskCreate {
  title: string;
  description?: string | null;
  assigneeId?: EntityId | null;
  dueAt?: UtcTimestamp | null;
  priority?: TaskPriority | null;
}

/**
 * A change to a task against its current revision (FR-016, FR-030). The
 * Leader and Co-Leaders may change any field. A Member may change only the
 * status of a task assigned to them, never to Cancelled, with a note.
 */
export interface TaskUpdate {
  expectedRevision: number;
  status?: TaskStatus;
  title?: string;
  description?: string | null;
  assigneeId?: EntityId | null;
  dueAt?: UtcTimestamp | null;
  priority?: TaskPriority | null;
  note?: string;
}

/** The fields one history entry records, each with its value before and after. */
export type TaskChangeField =
  | 'created'
  | 'status'
  | 'title'
  | 'description'
  | 'assigneeId'
  | 'dueAt'
  | 'priority';
export type TaskChangeSet = Partial<
  Record<TaskChangeField, { from: JsonValue; to: JsonValue }>
>;

/** One entry of a task's history: who, when, what and why (FR-030). */
export interface TaskChange {
  id: EntityId;
  taskId: EntityId;
  actorId: EntityId;
  /** Read from the account at response time, so a removed member keeps a name. */
  actorName: string;
  recordedAt: UtcTimestamp;
  note: string | null;
  changes: TaskChangeSet;
}

export interface TaskChangePage {
  items: TaskChange[];
  nextCursor: string | null;
}

/** A transcript line shown as an item's evidence in the review queue. */
export interface ReviewEvidenceLine {
  segmentId: EntityId;
  speakerName: string;
  startMs: number;
  text: string;
}

/**
 * A pending AI suggestion in the project's review queue (FR-015), with its
 * meeting and the evidence lines a reviewer reads before deciding.
 */
export interface ReviewQueueItem {
  item: ExtractedItem;
  meetingTitle: string;
  /** The item's evidence lines a reviewer may read, in transcript order. */
  evidence: ReviewEvidenceLine[];
}

export interface ReviewQueuePage {
  items: ReviewQueueItem[];
  nextCursor: string | null;
}

/** Who decided an item and when, read from its review history (FR-015). */
export interface ItemDecision {
  /** Read from the account at response time, so a removed member keeps a name. */
  reviewerName: string;
  recordedAt: UtcTimestamp;
}

/**
 * An approved item as every project member may read it: no warnings, AI draft
 * or review note.
 */
export interface ApprovedProjectItem {
  item: ApprovedItem;
  meetingTitle: string;
  evidence: ReviewEvidenceLine[];
  decision: ItemDecision | null;
}

export interface ApprovedProjectItemPage {
  items: ApprovedProjectItem[];
  nextCursor: string | null;
}

/** A rejected suggestion with the reviewer's optional reason, for reviewers. */
export interface RejectedProjectItem {
  item: ExtractedItem;
  meetingTitle: string;
  evidence: ReviewEvidenceLine[];
  decision: (ItemDecision & { reason: string | null }) | null;
}

export interface RejectedProjectItemPage {
  items: RejectedProjectItem[];
  nextCursor: string | null;
}

export interface APIError {
  error: string;
  message: string;
  code: string;
}

/**
 * The 409 body of a processing request that coverage blocks. It lists the
 * expected participants who are missing or incomplete, in the coverage shape.
 */
export interface ProcessingBlocked extends APIError {
  code: 'recordings_incomplete';
  coverage: MeetingRecordingCoverage;
}
