/**
 * How a lost recording lease tells the recorder where the meeting ended
 * (FIX-03). Capture has already stopped when this runs: it only decides how
 * much of the audio still waiting for confirmation is kept.
 *
 * - A meeting end with the server's `meetingEndedAt` cuts the audio there.
 * - A loss that says nothing about the meeting (a timeout, a transport or
 *   HTTP failure, an expired lease) asks the server once more, briefly.
 * - A consent decision, a sign-in problem or a changed identity is never
 *   treated as the meeting ending: no source, so nothing is cut. Withdrawal
 *   keeps its own hold and quarantine path.
 */
import type { OwnAttendance } from '@tracemate/contracts';
import type { DesktopResult } from '../../bridge';
import type { AuthorizationLoss, LossReason } from './consent-gate';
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

function resolution(attendance: OwnAttendance): MeetingEndResolution | null {
  if (attendance.meetingStatus === 'in_progress') return { kind: 'live' };
  if (attendance.meetingStatus !== 'ended') return null;
  const endedAt = endedAtOf(attendance.meetingEndedAt);
  // An ended meeting without its end (an older server) cannot place a cut.
  return endedAt ? { kind: 'ended', endedAt } : { kind: 'unknown' };
}

export function meetingEndSource(
  loss: AuthorizationLoss,
  readAttendance: ReadAttendance,
  {
    attempts = 2,
    retryDelayMs = 200,
    timeoutMs = 1_500,
  }: FinalCheckOptions = {},
): MeetingEndSource | undefined {
  if (loss.reason === 'meeting_ended') {
    const endedAt = endedAtOf(loss.meetingEndedAt);
    return async () =>
      endedAt ? { kind: 'ended', endedAt } : { kind: 'unknown' };
  }
  if (!uncertainLosses.has(loss.reason)) return undefined;
  const { meetingId } = loss.scope;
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
        const known = result.ok ? resolution(result.value) : null;
        if (known) return known;
      } catch {
        // Try again, then report the end as unknown.
      }
    }
    return { kind: 'unknown' };
  };
}
