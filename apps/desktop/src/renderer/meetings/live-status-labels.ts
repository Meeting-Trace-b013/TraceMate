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

/** One sentence for the summary line, so it reads the same to everyone. */
export function summaryCountsText(summary: LiveStatusSummary): string {
  const reasons = summary.pausedByReason
    .map(({ reason, count }) => `${count} ${pauseReasonText(reason).summary}`)
    .join(', ');
  return [
    `${summary.recording} recording`,
    reasons
      ? `${summary.paused} paused (${reasons})`
      : `${summary.paused} paused`,
    `${summary.idle} idle`,
    `${summary.noSignal} no signal`,
    `${summary.notReported} not reported yet`,
  ].join(', ');
}

export const waitingUploadsNote =
  'From the latest heartbeats, not a final count. Confirming that every recording is in comes with finalization.';
