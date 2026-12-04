/** Proposed v1 wire shapes. See docs/api/openapi.yaml and the TM-002 ADRs. */
export type EntityId = string; // UUID
export type UtcTimestamp = string; // RFC 3339 UTC
export type ProjectRoleKey = string; // Four roles expected. Names and grants are pending.
export type ExtractionTypeKey = string; // Six types expected. Names and payloads are pending.
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface User {
  id: EntityId;
  displayName: string;
}

export interface Project {
  id: EntityId;
  name: string;
  createdAt: UtcTimestamp;
}

export interface ProjectMember {
  projectId: EntityId;
  userId: EntityId;
  roleKey: ProjectRoleKey;
  joinedAt: UtcTimestamp;
}

export interface Meeting {
  id: EntityId;
  projectId: EntityId;
  title: string;
  status: 'scheduled' | 'in_progress' | 'ended';
  startsAt: UtcTimestamp; // Scheduled start
  startedAt: UtcTimestamp | null; // Actual meeting timeline origin
  endedAt: UtcTimestamp | null;
}

export interface ConsentRecord {
  id: EntityId;
  participantId: EntityId;
  decision: 'granted' | 'declined' | 'withdrawn';
  noticeVersion: string;
  recordedAt: UtcTimestamp;
}

export interface MeetingParticipant {
  id: EntityId;
  meetingId: EntityId;
  userId: EntityId;
  joinedAt: UtcTimestamp;
  consentState: 'pending' | ConsentRecord['decision'];
}

export interface CaptureGap {
  startOffsetMs: number;
  endOffsetMs: number;
  kind: 'paused' | 'interrupted';
}

export interface RecordingSession {
  id: EntityId;
  participantId: EntityId;
  consentId: EntityId;
  startedAt: UtcTimestamp;
  clockUncertaintyMs: number;
  mediaType: string;
  status: 'open' | 'finalized' | 'quarantined';
  expectedChunkCount: number | null;
  captureGaps: CaptureGap[];
}

export interface AudioChunkMetadata {
  sessionId: EntityId;
  sequence: number;
  startOffsetMs: number;
  durationMs: number;
  byteLength: number;
  sha256: string;
  receivedAt: UtcTimestamp;
}

export interface RecordingStatus {
  session: RecordingSession;
  missingSequenceRanges: SequenceRange[];
}

export interface SequenceRange {
  first: number;
  last: number;
}

export interface ProcessingJob {
  id: EntityId;
  meetingId: EntityId;
  status:
    | 'queued'
    | 'transcribing'
    | 'extracting'
    | 'succeeded'
    | 'failed'
    | 'cancelled';
  inputCoverage: 'complete' | 'partial';
  omissions: {
    participantId: EntityId;
    sessionId: EntityId | null;
    reason:
      | 'no_audio'
      | 'missing_chunks'
      | 'unfinished_session'
      | 'interrupted_capture';
  }[];
  createdAt: UtcTimestamp;
}

export interface TranscriptSegment {
  id: EntityId;
  meetingId: EntityId;
  processingJobId: EntityId;
  participantId: EntityId; // Source-track attribution
  startMs: number;
  endMs: number;
  clockUncertaintyMs: number;
  text: string;
  languageTag: string | null;
}

export type ReviewStatus = 'pending' | 'approved' | 'rejected';

export interface ExtractedItem {
  id: EntityId;
  meetingId: EntityId;
  processingJobId: EntityId;
  typeKey: ExtractionTypeKey;
  title: string;
  details: { [key: string]: JsonValue };
  evidenceSegmentIds: EntityId[];
  reviewStatus: ReviewStatus;
  revision: number;
}

export interface Review {
  id: EntityId;
  extractedItemId: EntityId;
  reviewerId: EntityId;
  action: 'edit' | 'approve' | 'reject';
  resultingRevision: number;
  recordedAt: UtcTimestamp;
}

export interface Task {
  id: EntityId;
  projectId: EntityId;
  sourceItemId: EntityId;
  title: string;
  description: string | null;
  assigneeId: EntityId | null;
  dueAt: UtcTimestamp | null;
  status: 'todo' | 'in_progress' | 'done';
  revision: number;
}

export interface APIError {
  error: string;
  message: string;
  code: string;
}
