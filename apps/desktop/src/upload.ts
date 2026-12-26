/**
 * Upload queue types shared by main, preload and renderer (Task 3.6, ADR 027).
 * This file holds types and constants only, so the renderer can import it
 * without pulling in main-process code. The renderer reads counts and a short
 * reason code. It never receives a token, header, file path or audio.
 */

/**
 * Why uploads are not moving. These are codes, never raw server text. The
 * renderer maps each to a short message and a next step.
 */
export type UploadReason =
  // Temporary. The queue keeps trying.
  | 'offline'
  | 'server_unavailable'
  | 'server_busy'
  // The server does not take the recording time yet (ADR 027).
  | 'timing_check'
  | 'signed_out'
  | 'consent_not_current'
  // Permanent for the session or chunk. Audio stays on this computer.
  // `consent_withdrawn` is kept by sessions an older version blocked.
  | 'consent_withdrawn'
  | 'consent_reference_missing'
  // One chunk captured between two consent windows (ADR 037, FEAT-03).
  | 'outside_consent_window'
  // A whole recording that no consent of this person covers.
  | 'consent_not_covered'
  // The project role, and only that (REC-05).
  | 'not_permitted'
  | 'project_archived'
  | 'left_meeting'
  // Refused without a reason this version knows, or by a version that did not
  // keep it.
  | 'refused'
  | 'window_closed'
  | 'meeting_not_live'
  | 'session_conflict'
  | 'session_unknown'
  | 'timing_rejected'
  // The start lies outside the Host's recording (`group_recording_inactive`).
  | 'recording_window_mismatch'
  // A check found no proof of when the audio was recorded (REC-06). Final.
  | 'timing_unverified'
  | 'invalid_audio'
  | 'chunk_conflict'
  | 'rejected'
  | 'file_missing'
  | 'file_corrupt'
  // The server has the final list of this recording (ADR 027 proposal 4).
  | 'outside_recording_manifest'
  | 'manifest_conflict';

/** Reasons that clear on their own: the queue is only waiting. */
export const temporaryUploadReasons: readonly UploadReason[] = [
  'offline',
  'server_unavailable',
  'server_busy',
  'timing_check',
  'signed_out',
  'consent_not_current',
];

/**
 * Where the queue is. `blocked` and `failed` need the participant or a
 * teammate to act. The others resolve by themselves.
 */
export type UploadPhase =
  | 'idle'
  | 'uploading'
  | 'waiting'
  | 'offline'
  | 'retrying'
  | 'blocked'
  | 'failed';

/**
 * Whether the server has this participant's sealed manifest (chunk count and
 * capture gaps). `waiting` means recording has stopped and the manifest is not
 * on the server yet: the meeting has not ended, or the request has not got
 * through. `none` covers nothing to seal and a recording still in progress.
 */
export type UploadSealState = 'none' | 'waiting' | 'sealed' | 'blocked';

/**
 * What Retry now can do for refused audio (REC-06). `available`: TraceMate
 * can check it with the server. The others are what the last check found: the
 * server was not reachable (it is asked again), the recording has to stop
 * first, or the server still refuses.
 */
export type UploadRecovery =
  'none' | 'available' | 'unreachable' | 'recording' | 'refused';

/** The queue for one meeting and participant of the signed-in account. */
export interface UploadStatus {
  meetingId: string;
  participantId: string;
  /** Chunks saved on this computer for this meeting. */
  saved: number;
  /** Chunks the server has confirmed with a durable receipt. */
  uploaded: number;
  /** Saved chunks still to send, including those waiting to retry. */
  waiting: number;
  /** Chunks that will not be sent. The audio is still on this computer. */
  failed: number;
  phase: UploadPhase;
  /** Many consecutive failures. The chunk stays queued and keeps retrying. */
  stalled: boolean;
  reason: UploadReason | null;
  /** Milliseconds until the next automatic attempt, when one is scheduled. */
  retryInMs: number | null;
  /**
   * When this computer last stored a server receipt (ISO 8601), or null if
   * nothing has uploaded yet (Task 3.8). A time only, never a response.
   */
  lastUploadedAt: string | null;
  seal: UploadSealState;
  /** Why sealing is blocked. Null unless `seal` is `blocked`. */
  sealReason: UploadReason | null;
  recovery: UploadRecovery;
}

export interface UploadScopeInput {
  meetingId: string;
  participantId: string;
}

export function idleUploadStatus(scope: UploadScopeInput): UploadStatus {
  return {
    ...scope,
    saved: 0,
    uploaded: 0,
    waiting: 0,
    failed: 0,
    phase: 'idle',
    stalled: false,
    reason: null,
    retryInMs: null,
    lastUploadedAt: null,
    seal: 'none',
    sealReason: null,
    recovery: 'none',
  };
}
