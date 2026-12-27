import type { LiveStatusRow } from '../../live-status';
import {
  consentLabels,
  liveRowTone,
  microphoneLabels,
  microphoneNotes,
  pauseReasonText,
  recorderStatusNotes,
} from './live-status-labels';

/**
 * The groups of the In this meeting panel (FR-039), in the order it lists
 * them. Everyone who is in the meeting now is in exactly one.
 */
export const participantGroups = [
  { key: 'recording', label: 'Recording' },
  { key: 'ready', label: 'Ready' },
  { key: 'paused', label: 'Paused' },
  { key: 'no_consent', label: 'No consent' },
  { key: 'no_signal', label: 'No signal' },
] as const;

export type ParticipantGroupKey = (typeof participantGroups)[number]['key'];

/** Nothing can be recorded from this computer until someone acts on it. */
const microphoneMissing = (row: LiveStatusRow) =>
  row.microphone === 'no_permission' || row.microphone === 'no_device';

/**
 * Whether No signal is about the recording that is on now. A recorder that
 * stops sends one Idle report and then nothing, so the server reads No signal
 * 20 seconds after every normal stop (ADR 028). That silence is a problem only
 * when the last report belongs to the current recording window. Both times
 * come from the server, so this computer's clock decides nothing.
 */
function wentSilent(
  row: LiveStatusRow,
  recordingStartedAt: string | null,
): boolean {
  return (
    recordingStartedAt !== null &&
    row.lastHeartbeatAt !== null &&
    Date.parse(row.lastHeartbeatAt) >= Date.parse(recordingStartedAt)
  );
}

/**
 * The group of one roster row, or null for a member who is not in the meeting
 * now. Consent comes first, then the server's recorder status, as in
 * `liveRowTone`. Ready is a promise that recording can start, so it needs a
 * TraceMate that reaches the server and a microphone that is not missing.
 */
export function participantGroup(
  row: LiveStatusRow,
  recordingStartedAt: string | null,
): ParticipantGroupKey | null {
  if (!row.present) return null;
  const tone = liveRowTone(row);
  switch (tone) {
    case 'absent':
      return null;
    case 'unavailable':
      return 'no_consent';
    case 'recording':
    case 'paused':
      return tone;
    case 'stale':
      if (wentSilent(row, recordingStartedAt)) return 'no_signal';
      break;
    case 'connected':
    case 'waiting':
      break;
  }
  return !row.online || row.connectionLost || microphoneMissing(row)
    ? 'no_signal'
    : 'ready';
}

export interface ParticipantNote {
  text: string;
  /** What it means or what the Host can do, for the tooltip. */
  hint?: string;
}

/** What a row adds to its group's name, or null when the group says it all. */
export function participantNote(
  row: LiveStatusRow,
  group: ParticipantGroupKey,
  recordingStartedAt: string | null,
): ParticipantNote | null {
  if (!row.online)
    return {
      text: 'TraceMate closed',
      hint: 'Their TraceMate is closed, signed out, or has not reached the server for over 45 seconds.',
    };
  if (row.connectionLost)
    return {
      text: 'Connection lost',
      hint: 'Their TraceMate stopped reaching the server a few seconds ago. If it was recording, it goes on for a short time and uploads later.',
    };
  switch (group) {
    case 'recording':
      return null;
    case 'paused': {
      if (!row.pauseReason) return null;
      const { label, hint } = pauseReasonText(row.pauseReason);
      return { text: label, hint };
    }
    case 'no_consent':
      return row.consent === 'withdrawn'
        ? { text: consentLabels.withdrawn }
        : null;
    case 'no_signal':
      if (row.microphone === 'no_permission')
        return {
          text: 'Microphone not allowed',
          hint: microphoneNotes.no_permission,
        };
      if (row.microphone === 'no_device')
        return {
          text: microphoneLabels.no_device,
          hint: microphoneNotes.no_device,
        };
      return {
        text: 'No recording report',
        hint: recorderStatusNotes.no_signal,
      };
    case 'ready':
      return recordingStartedAt === null
        ? null
        : { text: 'Not recording', hint: recorderStatusNotes.idle };
  }
}

/**
 * Up to two initials: the first letter of the first and the last word. A
 * zero-width non-joiner keeps two Arabic letters from joining into one shape.
 */
export function initialsOf(displayName: string): string {
  const letters = displayName
    .split(/\s+/u)
    .flatMap((word) => /[\p{L}\p{N}]\p{M}*/u.exec(word)?.[0] ?? []);
  const picked = letters.length > 1 ? [letters[0]!, letters.at(-1)!] : letters;
  if (picked.length === 0) return '?';
  const joiner = picked.some((letter) => /\p{Script=Arabic}/u.test(letter))
    ? '\u200c'
    : '';
  return picked.join(joiner).toLocaleUpperCase();
}

/** Case and accents aside, so "jose" finds "José" and "احمد" finds "أحمد". */
const searchable = (text: string) =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase().trim();

export function matchesSearch(displayName: string, query: string): boolean {
  return searchable(displayName).includes(searchable(query));
}
