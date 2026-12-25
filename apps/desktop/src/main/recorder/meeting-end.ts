/**
 * How the end of capture tells the recorder where the server stopped
 * accepting audio: the meeting end (FIX-03) or the Host's stop of the group
 * recording (FR-040). Capture has already stopped when this runs: it only
 * decides how much of the audio still waiting for confirmation is kept.
 *
 * - A meeting end or a Host stop with the server's time cuts the audio there.
 * - A loss that says nothing about the meeting (a timeout, a transport or
 *   HTTP failure, an expired lease) asks the server once more, briefly.
 * - A stop from this app's own window asks too. The meeting page closes its
 *   recorder as soon as it learns that the Host stopped or the meeting ended,
 *   which is often before this desktop's next attendance check.
 * - A consent decision, a sign-in problem or a changed identity is never
 *   treated as either end: no source, so nothing is cut. Withdrawal keeps its
 *   own hold and quarantine path.
 */
import type { OwnAttendance } from '@tracemate/contracts';
import type { DesktopResult } from '../../bridge';
import type {
  AuthorizationLoss,
  LossReason,
  RecordingWindow,
} from './consent-gate';
import type {
  MeetingEndResolution,
  MeetingEndSource,
} from './recorder-service';

export type ReadAttendance = (
  meetingId: string,
  timeoutMs: number,
  signal: AbortSignal,
) => Promise<DesktopResult<OwnAttendance>>;

export interface FinalCheckOptions {
  attempts?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
}

/** Losses after which the meeting may or may not have ended. */
const uncertainLosses: ReadonlySet<LossReason> = new Set<LossReason>([
  'network_timeout',
  'transport_failure',
  'http_error',
  'invalid_response',
  'lease_expired',
  'check_failed',
]);

function endedAtOf(value: string | null | undefined): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? value
    : null;
}

/** The stop of the window that began at `startedAt`, if this time can be it. */
function windowStop(
  startedAt: string | null,
  stoppedAt: string | null | undefined,
): string | null {
  const stop = endedAtOf(stoppedAt);
  return startedAt && stop && Date.parse(stop) >= Date.parse(startedAt)
    ? stop
    : null;
}

/** Where audio of the window that began at `startedAt` stops being accepted. */
function endOf(
  startedAt: string | null,
  meetingEndedAt: string | null | undefined,
  recordingStoppedAt: string | null | undefined,
): MeetingEndResolution {
  const meetingEnd = endedAtOf(meetingEndedAt);
  const stop = windowStop(startedAt, recordingStoppedAt);
  // The Host may have stopped recording before ending the meeting.
  const endedAt =
    meetingEnd && stop
      ? Date.parse(stop) < Date.parse(meetingEnd)
        ? stop
        : meetingEnd
      : (stop ?? meetingEnd);
  // An older server that sends no time cannot place a cut.
  return endedAt ? { kind: 'ended', endedAt } : { kind: 'unknown' };
}

/** What an attendance answer says about the window that began at `startedAt`. */
export function resolution(
  startedAt: string | null,
  attendance: OwnAttendance,
): MeetingEndResolution | null {
  const { meetingStatus, meetingEndedAt, recordingStoppedAt } = attendance;
  if (meetingStatus === 'ended')
    return endOf(startedAt, meetingEndedAt, recordingStoppedAt);
  if (meetingStatus !== 'in_progress') return null;
  // A window opened since then does not cover this session's audio.
  return attendance.recordingStartedAt === startedAt
    ? { kind: 'live' }
    : endOf(startedAt, null, recordingStoppedAt);
}

export function meetingEndSource(
  loss: AuthorizationLoss,
  readAttendance: ReadAttendance,
  options?: FinalCheckOptions,
): MeetingEndSource | undefined {
  if (
    loss.reason === 'meeting_ended' ||
    loss.reason === 'group_recording_stopped'
  ) {
    const end = endOf(
      loss.recordingStartedAt,
      loss.meetingEndedAt,
      loss.recordingStoppedAt,
    );
    return async () => end;
  }
  if (!uncertainLosses.has(loss.reason)) return undefined;
  return askForEnd(
    { meetingId: loss.scope.meetingId, startedAt: loss.recordingStartedAt },
    readAttendance,
    options,
  );
}

/** For a stop from this app's own window. One short request: someone waits. */
export function userStopEndSource(
  window: RecordingWindow | null,
  readAttendance: ReadAttendance,
): MeetingEndSource | undefined {
  return window
    ? askForEnd(window, readAttendance, { attempts: 1 })
    : undefined;
}

function askForEnd(
  { meetingId, startedAt }: RecordingWindow,
  readAttendance: ReadAttendance,
  {
    attempts = 2,
    retryDelayMs = 200,
    timeoutMs = 1_500,
  }: FinalCheckOptions = {},
): MeetingEndSource {
  return async () => {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0)
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      const controller = new AbortController();
      try {
        const result = await readAttendance(
          meetingId,
          timeoutMs,
          controller.signal,
        );
        const known = result.ok ? resolution(startedAt, result.value) : null;
        if (known) return known;
      } catch {
        // Try again, then report the end as unknown.
      }
    }
    return { kind: 'unknown' };
  };
}
