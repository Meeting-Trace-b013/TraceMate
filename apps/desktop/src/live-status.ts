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
  ConferenceApp,
  MeetingParticipant,
  MuteMode,
  PauseReason,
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
  participantId: string;
  displayName: string;
  consentState: MeetingParticipant['consentState'];
  conferenceApp: ConferenceApp | null;
  recorder: RecorderStatusKey;
  /**
   * Why the recorder is paused, shown to the leader next to "Paused" (Task
   * 3.9). Always null unless `recorder` is `paused`.
   */
  pauseReason: LivePauseReason | null;
  muteMode: MuteMode | null;
  /** The latest reported counts, or null when nothing was ever reported. */
  counts: LiveStatusCounts | null;
  /** The counts are the last known ones from a laptop with No signal. */
  countsStale: boolean;
  /** The server's receive time of the latest report (ISO 8601). */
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

export function toLiveStatusRow(
  participant: MeetingParticipant,
): LiveStatusRow {
  const presence = participant.recorderPresence;
  const base = {
    participantId: participant.id,
    displayName: participant.displayName,
    consentState: participant.consentState,
    conferenceApp: participant.conferenceApp,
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

/** Rows by name, then by participant ID so equal names keep their order. */
export function sortLiveStatusRows(rows: LiveStatusRow[]): LiveStatusRow[] {
  return [...rows].sort(
    (a, b) =>
      a.displayName.localeCompare(b.displayName) ||
      (a.participantId < b.participantId
        ? -1
        : a.participantId > b.participantId
          ? 1
          : 0),
  );
}

export interface LiveStatusSummary {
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
