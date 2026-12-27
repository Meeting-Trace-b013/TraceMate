import {
  microphoneStaleAfterMs,
  recorderNoSignalAfterMs,
  type AttendanceInterval,
  type AttendanceLeaveReason,
  type MeetingRosterEntry,
  type PauseReason,
  type RosterConsent,
} from '@tracemate/contracts';
import type {
  LivePauseReason,
  LiveStatusRow,
  RecorderStatusKey,
} from '../../live-status';

/** Short explanations, shown as a tooltip. */
export const recorderStatusNotes: Partial<Record<RecorderStatusKey, string>> = {
  idle: 'Their TraceMate is reporting but not recording.',
  no_signal: `No report in ${recorderNoSignalAfterMs / 1000} s: stopped, closed the app or lost connection.`,
};

export interface PauseReasonCopy {
  /** Shown under the name of someone in the Paused group. */
  label: string;
  /** What it means and what the Host can do, for the tooltip. */
  hint: string;
}

/**
 * Why a participant is paused, in the panel's words (Task 3.9, Features p. 3).
 * Typed as a record of every `PauseReason`, so a new wire value does not
 * compile until it has words here. The wording stays within what the code
 * carries: `mute_detected` does not say which check fired, and
 * `permission_lost` also stands for the desktop's `authorization_unavailable`
 * (ADR 028 proposal 1).
 */
export const pauseReasonCopy: Record<PauseReason, PauseReasonCopy> = {
  mute_detected: {
    label: 'Muted',
    hint: 'TraceMate found them muted and stopped recording until they unmute. Ask them to unmute if they should be heard.',
  },
  mute_unavailable: {
    label: 'Mute status unknown',
    // Sent only by a desktop from before ADR 042 retired Strict.
    hint: 'Their TraceMate paused because it could not check whether they are muted. Ask them to update TraceMate.',
  },
  manual: {
    label: 'By participant',
    hint: 'They paused recording themselves. Ask them to resume when they should be recorded.',
  },
  device_interrupted: {
    label: 'Microphone disconnected',
    hint: 'Their microphone stopped sending audio. Ask them to check their microphone or headset.',
  },
  permission_lost: {
    label: 'Recording permission lost or can’t be verified',
    hint: 'TraceMate lost, or could not confirm, permission to record: microphone access, or a consent check that could not reach the server. Ask them to check their connection and microphone access.',
  },
};

const otherPauseReason: PauseReasonCopy = {
  label: 'Other reason',
  hint: 'Their app reported a reason this version of TraceMate does not know. Ask the participant.',
};

export function pauseReasonText(reason: LivePauseReason): PauseReasonCopy {
  return reason === 'other' ? otherPauseReason : pauseReasonCopy[reason];
}

/** One word per member, as ADR 037 "States the leader sees" defines (the panel's readers since ADR 040). */
export const consentLabels: Record<RosterConsent, string> = {
  consented: 'Consented',
  no_consent: 'No consent',
  withdrawn: 'Withdrawn',
};

export const microphoneLabels: Record<
  MeetingRosterEntry['microphone'],
  string
> = {
  ready: 'Ready',
  no_permission: 'No permission',
  no_device: 'No microphone',
  unknown: 'Unknown',
};

/** What each microphone word means, for the panel's tooltip. */
export const microphoneNotes: Record<MeetingRosterEntry['microphone'], string> =
  {
    ready: 'Their computer allows TraceMate to use a connected microphone.',
    no_permission:
      'Their computer has not allowed TraceMate to use the microphone. Ask them to allow it in their system settings.',
    no_device:
      'Their computer has no microphone connected. Ask them to connect one.',
    unknown: `Not known: they have not joined, or their TraceMate has not reported in the last ${microphoneStaleAfterMs / 1000} seconds.`,
  };

export function formatClockTime(epochMs: number): string {
  return new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' }).format(
    new Date(epochMs),
  );
}

/**
 * How the panel reads a row (FE-07). Consent comes first: a
 * participant without consent in this meeting cannot be recorded, whatever
 * their laptop last reported. Joining copies the account's consent
 * (ADR 037), so a pending row is an account that has not agreed. Otherwise the server's recorder status decides:
 * `connected` is a laptop that reports while idle, `stale` one with No signal,
 * and `waiting` a participant whose laptop has never reported.
 */
export type LiveRowTone =
  | 'recording'
  | 'paused'
  | 'connected'
  | 'stale'
  | 'waiting'
  | 'unavailable'
  | 'absent';

export function liveRowTone(row: LiveStatusRow): LiveRowTone {
  if (!row.joined) return 'absent';
  // Someone who chose Leave is out of the meeting. A disconnected desktop
  // may still be recording, so its recorder state still shows.
  if (!row.present && row.intervals.at(-1)?.leaveReason === 'left')
    return 'absent';
  if (row.consent !== 'consented') return 'unavailable';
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

/** Why a stay ended, in the words the room and Results use (FEAT-09). */
export const leaveReasonLabels: Record<AttendanceLeaveReason, string> = {
  left: 'Left',
  disconnected: 'Disconnected',
  meeting_ended: 'Meeting ended',
};

/** A stay time as hours and minutes, in this computer's time zone. */
export function formatStayTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(
    new Date(value),
  );
}

/**
 * Every join and leave in one line, oldest first: "Joined 10:02 · left
 * 10:15 · rejoined 10:20". The meeting end closes the last stay without a
 * word of its own.
 */
export function stayTimelineText(stays: readonly AttendanceInterval[]): string {
  const parts: string[] = [];
  stays.forEach((stay, index) => {
    parts.push(
      `${index === 0 ? 'Joined' : 'rejoined'} ${formatStayTime(stay.joinedAt)}`,
    );
    if (stay.leftAt && stay.leaveReason && stay.leaveReason !== 'meeting_ended')
      parts.push(
        `${leaveReasonLabels[stay.leaveReason].toLowerCase()} ${formatStayTime(stay.leftAt)}`,
      );
  });
  return parts.join(' · ');
}
