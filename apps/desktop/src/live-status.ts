/**
 * Leader live status panel types (Task 3.8, FR-019, ADR 029). Shared by main,
 * preload and renderer, so this file holds types and pure functions only.
 *
 * The server decides every recorder status, including No signal after 20
 * seconds (ADR 028). Nothing here compares a server time with this laptop's
 * clock to decide a status. The renderer receives rows of fixed codes, counts
 * and times. It never receives a token, a user ID or a raw response.
 */
import type {
  AttendanceInterval,
  ConferenceApp,
  MeetingRosterEntry,
  StoredMuteMode,
  PauseReason,
  ProjectRoleKey,
  RosterConsent,
} from '@tracemate/contracts';

/**
 * Every wire pause reason, as a record so a new `PauseReason` value fails to
 * compile until it is listed here and labelled (live-status-labels.ts).
 */
const knownPauseReasons: Record<PauseReason, true> = {
  mute_detected: true,
  mute_unavailable: true,
  manual: true,
  device_interrupted: true,
  permission_lost: true,
};

/**
 * A pause reason as the leader's panel holds it (Task 3.9). `other` stands for
 * a code this desktop does not know yet, such as one a newer API adds. The raw
 * code never reaches the renderer.
 */
export type LivePauseReason = PauseReason | 'other';

export function toLivePauseReason(value: unknown): LivePauseReason | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(knownPauseReasons, value)
    ? (value as PauseReason)
    : 'other';
}

/** `not_reported` is a participant whose laptop has never reported. */
export type RecorderStatusKey =
  'recording' | 'paused' | 'idle' | 'no_signal' | 'not_reported';

export interface LiveStatusCounts {
  saved: number;
  uploaded: number;
  waiting: number;
}

export interface LiveStatusRow {
  userId: string;
  /** Null for a member who has not joined this meeting. */
  participantId: string | null;
  displayName: string;
  projectRole: ProjectRoleKey;
  isHost: boolean;
  /** Has attendance in this meeting: joined at least once. */
  joined: boolean;
  /**
   * In the meeting now: joined and the latest stay is open (FEAT-09). An
   * older server sends no stays, so it reads as `joined`.
   */
  present: boolean;
  /** Every stay, oldest first; empty for a member who has not joined. */
  intervals: AttendanceInterval[];
  consent: RosterConsent;
  microphone: MeetingRosterEntry['microphone'];
  conferenceApp: ConferenceApp | null;
  /** Whether this member's TraceMate is running and signed in (FEAT-08). */
  online: boolean;
  /** Online, but its reports stopped a few seconds ago. */
  connectionLost: boolean;
  recorder: RecorderStatusKey;
  pauseReason: LivePauseReason | null;
  muteMode: StoredMuteMode | null;
  counts: LiveStatusCounts | null;
  countsStale: boolean;
  lastHeartbeatAt: string | null;
}

/**
 * - `loading`: the first read has not finished.
 * - `live`: the last read succeeded.
 * - `stale`: the last read failed for a temporary reason. Rows are the last
 *   good ones and polling continues.
 * - `ended`, `forbidden`, `not_found`, `signed_out`: polling has stopped.
 */
export type LiveStatusState =
  | 'loading'
  | 'live'
  | 'stale'
  | 'ended'
  | 'forbidden'
  | 'not_found'
  | 'signed_out';

export const stoppedLiveStatusStates: readonly LiveStatusState[] = [
  'ended',
  'forbidden',
  'not_found',
  'signed_out',
];

export interface LiveStatusSnapshot {
  meetingId: string;
  state: LiveStatusState;
  rows: LiveStatusRow[];
  /**
   * This laptop's time (epoch milliseconds) of the last successful read, for
   * the "last updated" text only. Never used to decide a status.
   */
  lastUpdatedAt: number | null;
}

export function toLiveStatusRow(entry: MeetingRosterEntry): LiveStatusRow {
  const presence = entry.recorderPresence;
  const base = {
    userId: entry.userId,
    participantId: entry.participantId,
    displayName: entry.displayName,
    projectRole: entry.projectRole,
    isHost: entry.isHost,
    joined: entry.participantId !== null,
    present: entry.present ?? entry.participantId !== null,
    intervals: entry.intervals ?? [],
    consent: entry.consent,
    microphone: entry.microphone,
    conferenceApp: entry.conferenceApp,
    online: entry.online,
    connectionLost: entry.connectionLost ?? false,
  };
  if (!presence)
    return {
      ...base,
      recorder: 'not_reported',
      pauseReason: null,
      muteMode: null,
      counts: null,
      countsStale: false,
      lastHeartbeatAt: null,
    };
  return {
    ...base,
    recorder: presence.status,
    // The server sends a reason only with paused (ADR 028). Any other status
    // drops a reason, so a stale one can never be shown.
    pauseReason:
      presence.status === 'paused'
        ? toLivePauseReason(presence.pauseReason)
        : null,
    muteMode: presence.muteMode,
    counts: {
      saved: presence.chunksSaved,
      uploaded: presence.chunksUploaded,
      waiting: presence.chunksWaiting,
    },
    countsStale: presence.status === 'no_signal',
    lastHeartbeatAt: presence.lastHeartbeatAt,
  };
}

/** Joined members first, then by name, then by user ID for a stable order. */
export function sortLiveStatusRows(rows: LiveStatusRow[]): LiveStatusRow[] {
  return [...rows].sort(
    (a, b) =>
      Number(b.joined) - Number(a.joined) ||
      a.displayName.localeCompare(b.displayName) ||
      (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0),
  );
}
