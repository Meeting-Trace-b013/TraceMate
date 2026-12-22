import { describe, expect, it, vi } from 'vitest';
import type { OwnAttendance } from '@tracemate/contracts';
import type { DesktopResult } from '../src/bridge';
import type {
  AuthorizationLoss,
  LossReason,
} from '../src/main/recorder/consent-gate';
import {
  meetingEndSource,
  type ReadAttendance,
} from '../src/main/recorder/meeting-end';
import { meetingId, ownParticipant, participantId } from './fakes/api';

const endedAt = '2026-12-15T13:05:24.503Z';
const loss = (
  reason: LossReason,
  meetingEndedAt: string | null = null,
): AuthorizationLoss => ({
  reason,
  scope: { meetingId, participantId },
  meetingEndedAt,
});
const attendance = (
  meetingStatus: OwnAttendance['meetingStatus'],
  meetingEndedAt?: string | null,
): DesktopResult<OwnAttendance> => ({
  ok: true,
  value: {
    meetingStatus,
    recordingStartedAt:
      meetingStatus === 'in_progress' ? '2026-01-01T00:00:00.000Z' : null,
    ...(meetingEndedAt === undefined ? {} : { meetingEndedAt }),
    participant: ownParticipant({ consentState: 'granted' }),
  },
});
const offline: DesktopResult<OwnAttendance> = {
  ok: false,
  error: { kind: 'network', message: 'offline' },
};

describe('meeting end after a lost lease (FIX-03)', () => {
  it('uses the end the poll reported, without another request', async () => {
    const read = vi.fn<ReadAttendance>();
    const source = meetingEndSource(loss('meeting_ended', endedAt), read);
    expect(await source!()).toEqual({ kind: 'ended', endedAt });
    expect(read).not.toHaveBeenCalled();
  });

  it('reports an unknown end when an older server sent none', async () => {
    const source = meetingEndSource(loss('meeting_ended'), vi.fn());
    expect(await source!()).toEqual({ kind: 'unknown' });
    const malformed = meetingEndSource(
      loss('meeting_ended', 'not a time'),
      vi.fn(),
    );
    expect(await malformed!()).toEqual({ kind: 'unknown' });
  });

  it('never treats consent, sign-in or identity losses as a meeting end', () => {
    for (const reason of [
      'consent_withdrawn',
      'consent_declined',
      'consent_missing',
      'identity_mismatch',
      'authentication_rejected',
      'authentication_expired',
      'authentication_changed',
      'authentication_unavailable',
      'configuration',
      'meeting_not_live',
    ] as const) {
      const read = vi.fn<ReadAttendance>();
      expect(meetingEndSource(loss(reason), read)).toBeUndefined();
      expect(read).not.toHaveBeenCalled();
    }
  });

  it('asks the server once more after a loss that says nothing about the meeting', async () => {
    for (const reason of [
      'network_timeout',
      'transport_failure',
      'http_error',
      'invalid_response',
      'lease_expired',
      'check_failed',
    ] as const) {
      const read = vi.fn<ReadAttendance>(async () =>
        attendance('ended', endedAt),
      );
      expect(await meetingEndSource(loss(reason), read)!()).toEqual({
        kind: 'ended',
        endedAt,
      });
      expect(read).toHaveBeenCalledWith(
        meetingId,
        1_500,
        expect.any(AbortSignal),
      );
    }
    const live = meetingEndSource(loss('lease_expired'), async () =>
      attendance('in_progress', null),
    );
    expect(await live!()).toEqual({ kind: 'live' });
  });

  it('retries once through a network interruption, then gives up as unknown', async () => {
    vi.useFakeTimers();
    try {
      const recovering = vi
        .fn<ReadAttendance>()
        .mockResolvedValueOnce(offline)
        .mockResolvedValueOnce(attendance('ended', endedAt));
      const first = meetingEndSource(loss('transport_failure'), recovering)!();
      await vi.advanceTimersByTimeAsync(200);
      expect(await first).toEqual({ kind: 'ended', endedAt });
      expect(recovering).toHaveBeenCalledTimes(2);

      const down = vi
        .fn<ReadAttendance>()
        .mockResolvedValueOnce(offline)
        .mockRejectedValueOnce(new Error('socket hang up'));
      const second = meetingEndSource(loss('network_timeout'), down)!();
      await vi.advanceTimersByTimeAsync(200);
      expect(await second).toEqual({ kind: 'unknown' });
      expect(down).toHaveBeenCalledTimes(2);

      // An ended meeting without its end cannot place a cut either.
      const old = meetingEndSource(loss('lease_expired'), async () =>
        attendance('ended'),
      );
      expect(await old!()).toEqual({ kind: 'unknown' });
    } finally {
      vi.useRealTimers();
    }
  });
});
