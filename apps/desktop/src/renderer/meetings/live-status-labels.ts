import {
  recorderNoSignalAfterMs,
  type ConferenceApp,
  type MeetingParticipant,
  type MuteMode,
  type PauseReason,
  type ProjectRoleKey,
} from '@tracemate/contracts';
import type {
  LivePauseReason,
  LiveStatusRow,
  LiveStatusSummary,
  RecorderStatusKey,
} from '../../live-status';
import { conferenceAppOptions } from './labels';

/**
 * Owners and leaders see who is recording (Features p. 3, ADR 014
 * `attendance.read`). Members and reviewers never see the entry point.
 */
export function canSeeLiveStatus(role: ProjectRoleKey | null): boolean {
  return role === 'owner' || role === 'leader';
}

/** Product words for each recorder state (Features p. 3). */
export const recorderStatusLabels: Record<RecorderStatusKey, string> = {
  recording: 'Recording',
  paused: 'Paused',
  idle: 'Idle',
  no_signal: 'No signal',
  not_reported: 'Not reported yet',
};

/** Short explanations, shown as a note and a tooltip. */
export const recorderStatusNotes: Partial<Record<RecorderStatusKey, string>> = {
  idle: 'Their TraceMate is reporting but not recording.',
  no_signal: `No report in ${recorderNoSignalAfterMs / 1000} s: stopped, closed the app or lost connection.`,
  not_reported: 'Joined, but this laptop has not started recording.',
};

export interface PauseReasonCopy {
  /** Shown after "Paused · " in the table. */
  label: string;
  /** The bucket word in the summary line, after a count. */
  summary: string;
  /** What it means and what the leader can do, for the tooltip and legend. */
  hint: string;
}

/**
 * Why a participant is paused, in the leader's words (Task 3.9, Features p. 3).
 * Typed as a record of every `PauseReason`, so a new wire value does not
 * compile until it has words here. The wording stays within what the code
 * carries: `mute_detected` does not say which check fired, and
 * `permission_lost` also stands for the desktop's `authorization_unavailable`
 * (ADR 028 proposal 1).
 */
export const pauseReasonCopy: Record<PauseReason, PauseReasonCopy> = {
  mute_detected: {
    label: 'Muted',
    summary: 'muted',
    hint: 'TraceMate found them muted and stopped recording until they unmute. Ask them to unmute if they should be heard.',
  },
  mute_unavailable: {
    label: 'Mute status unknown',
    summary: 'mute status unknown',
    hint: 'Strict mode paused because TraceMate could not check whether they are muted. Ask them to follow the notice on their screen.',
  },
  manual: {
    // Reads "Paused · By participant" in the table, not "Paused · Paused by…".
    label: 'By participant',
    summary: 'by participant',
    hint: 'They paused recording themselves. Ask them to resume when they should be recorded.',
  },
  device_interrupted: {
    label: 'Microphone disconnected',
    summary: 'microphone disconnected',
    hint: 'Their microphone stopped sending audio. Ask them to check their microphone or headset.',
  },
  permission_lost: {
    label: 'Recording permission lost or can’t be verified',
    summary: 'permission lost or unverified',
    hint: 'TraceMate lost, or could not confirm, permission to record: microphone access, or a consent check that could not reach the server. Ask them to check their connection and microphone access.',
  },
};

const otherPauseReason: PauseReasonCopy = {
  label: 'Other reason',
  summary: 'other reason',
  hint: 'Their app reported a reason this version of TraceMate does not know. Ask the participant.',
};

export function pauseReasonText(reason: LivePauseReason): PauseReasonCopy {
  return reason === 'other' ? otherPauseReason : pauseReasonCopy[reason];
}

export const consentLabels: Record<MeetingParticipant['consentState'], string> =
  {
    pending: 'Pending',
    granted: 'Granted',
    declined: 'Declined',
    withdrawn: 'Withdrawn',
  };

export const muteModeLabels: Record<MuteMode, string> = {
  default: 'Default',
  strict: 'Strict',
};

export function conferenceAppLabel(app: ConferenceApp | null): string {
  if (!app) return 'Not given';
  return (
    conferenceAppOptions.find((option) => option.value === app)?.label ?? app
  );
}

/**
 * "Time since last report" is display text only. The server already decided
 * the status, so a live status never shows more than the 20-second window and
 * a No signal status never shows less, whatever this laptop's clock says.
 */
export function reportAgeLabel(
  status: RecorderStatusKey,
  lastHeartbeatAt: string | null,
  nowMs: number,
): string {
  if (!lastHeartbeatAt) return 'Never';
  const reported = Date.parse(lastHeartbeatAt);
  if (Number.isNaN(reported)) return 'Unknown';
  const limit = recorderNoSignalAfterMs / 1000;
  const seconds = Math.max(0, Math.floor((nowMs - reported) / 1000));
  if (status === 'no_signal') {
    if (seconds <= limit) return `Over ${limit} s ago`;
    return seconds < 120
      ? `${seconds} s ago`
      : `${Math.floor(seconds / 60)} min ago`;
  }
  return seconds < 1 ? 'Just now' : `${Math.min(seconds, limit)} s ago`;
}

export function formatClockTime(epochMs: number): string {
  return new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' }).format(
    new Date(epochMs),
  );
}

export const waitingUploadsNote =
  'From the latest heartbeats, not a final count. Confirming that every recording is in comes with finalization.';

/**
 * How the leader's table marks a row (FE-07). Consent comes first: a
 * participant who declined or withdrew cannot be recorded, whatever their
 * laptop last reported. Otherwise the server's recorder status decides:
 * `connected` is a laptop that reports while idle, `stale` one with No signal,
 * and `waiting` a participant whose laptop has never reported.
 */
export type LiveRowTone =
  'recording' | 'paused' | 'connected' | 'stale' | 'waiting' | 'unavailable';

export function liveRowTone(row: LiveStatusRow): LiveRowTone {
  if (row.consentState === 'declined' || row.consentState === 'withdrawn')
    return 'unavailable';
  switch (row.recorder) {
    case 'recording':
      return 'recording';
    case 'paused':
      return 'paused';
    case 'idle':
      return 'connected';
    case 'no_signal':
      return 'stale';
    case 'not_reported':
      return 'waiting';
  }
}

const consentOrder: readonly MeetingParticipant['consentState'][] = [
  'granted',
  'pending',
  'declined',
  'withdrawn',
];

/**
 * Attendance and recording readiness in one sentence: everyone who joined,
 * then consent by state, with Granted always named and empty states left out.
 */
export function attendanceText(rows: readonly LiveStatusRow[]): string {
  const counts = new Map<MeetingParticipant['consentState'], number>();
  for (const row of rows)
    counts.set(row.consentState, (counts.get(row.consentState) ?? 0) + 1);
  const consent = consentOrder
    .filter((state) => state === 'granted' || (counts.get(state) ?? 0) > 0)
    .map(
      (state) =>
        `${counts.get(state) ?? 0} ${consentLabels[state].toLowerCase()}`,
    )
    .join(', ');
  return `${rows.length} joined. Recording consent: ${consent}.`;
}

/** The paused breakdown, or null when nobody is paused for a known reason. */
export function pausedReasonsText(summary: LiveStatusSummary): string | null {
  if (summary.pausedByReason.length === 0) return null;
  return summary.pausedByReason
    .map(({ reason, count }) => `${count} ${pauseReasonText(reason).summary}`)
    .join(', ');
}
