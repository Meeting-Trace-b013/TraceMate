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

export interface LiveStatusSummary {
  /** Every current project member. */
  members: number;
  joined: number;
  consented: number;
  withdrawn: number;
  noConsent: number;
  /** Joined members whose microphone reports ready. */
  microphoneReady: number;
  recording: number;
  paused: number;
  /**
   * Paused rows by reason, in a fixed order, zero buckets left out (Task 3.9).
   * A paused row without a reason is counted in `paused` only; the server
   * always sends one, so this does not happen in practice.
   */
  pausedByReason: { reason: LivePauseReason; count: number }[];
  idle: number;
  noSignal: number;
  notReported: number;
  /** Laptops that have sent at least one report. */
  reportingLaptops: number;
  /**
   * The sum of the latest reported waiting counts. Based on heartbeats, so it
   * is not the authoritative "all recordings are in" (Task 3.2).
   */
  waitingUploads: number;
}

/** The order of the paused breakdown: the most common and actionable first. */
export const pauseReasonOrder: readonly LivePauseReason[] = [
  'mute_detected',
  'manual',
  'mute_unavailable',
  'device_interrupted',
  'permission_lost',
  'other',
];

export function summarizeLiveStatus(rows: LiveStatusRow[]): LiveStatusSummary {
  const byReason = new Map<LivePauseReason, number>();
  const summary: LiveStatusSummary = {
    members: rows.length,
    joined: 0,
    consented: 0,
    withdrawn: 0,
    noConsent: 0,
    microphoneReady: 0,
    recording: 0,
    paused: 0,
    pausedByReason: [],
    idle: 0,
    noSignal: 0,
    notReported: 0,
    reportingLaptops: 0,
    waitingUploads: 0,
  };
  for (const row of rows) {
    if (row.consent === 'consented') summary.consented += 1;
    else if (row.consent === 'withdrawn') summary.withdrawn += 1;
    else summary.noConsent += 1;
    // Recorder state belongs to the meeting, so only joined members count.
    if (!row.joined) continue;
    summary.joined += 1;
    if (row.microphone === 'ready') summary.microphoneReady += 1;
    switch (row.recorder) {
      case 'recording':
        summary.recording += 1;
        break;
      case 'paused':
        summary.paused += 1;
        if (row.pauseReason)
          byReason.set(
            row.pauseReason,
            (byReason.get(row.pauseReason) ?? 0) + 1,
          );
        break;
      case 'idle':
        summary.idle += 1;
        break;
      case 'no_signal':
        summary.noSignal += 1;
        break;
      case 'not_reported':
        summary.notReported += 1;
        break;
    }
    if (row.counts) {
      summary.reportingLaptops += 1;
      summary.waitingUploads += row.counts.waiting;
    }
  }
  summary.pausedByReason = pauseReasonOrder.flatMap((reason) => {
    const count = byReason.get(reason) ?? 0;
    return count > 0 ? [{ reason, count }] : [];
  });
  return summary;
}
