import {
  recorderNoSignalAfterMs,
  type ConferenceApp,
  type MeetingParticipant,
  type MuteMode,
  type ProjectRoleKey,
} from '@tracemate/contracts';
import type { LiveStatusSummary, RecorderStatusKey } from '../../live-status';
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
  no_signal: `No report in ${recorderNoSignalAfterMs / 1000} s: stopped, closed the app or lost connection.`,
  not_reported: 'Joined, but this laptop has not started recording.',
};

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

/** One sentence for the summary line, so it reads the same to everyone. */
export function summaryCountsText(summary: LiveStatusSummary): string {
  return [
    `${summary.recording} recording`,
    `${summary.paused} paused`,
    `${summary.idle} idle`,
    `${summary.noSignal} no signal`,
    `${summary.notReported} not reported yet`,
  ].join(', ');
}

export const waitingUploadsNote =
  'From the latest heartbeats, not a final count. Confirming that every recording is in comes with finalization.';
