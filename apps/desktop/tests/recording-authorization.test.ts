import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OwnAttendance } from '@tracemate/contracts';
import type { DesktopResult } from '../src/bridge';
import type { AttendanceObservation } from '../src/main/account-service';
import { createRecordingAuthorization } from '../src/main/recorder/consent-gate';
import {
  authSession,
  meetingId,
  participant,
  participantId,
} from './fakes/api';
import { deferred } from './fakes/deferred';

const apiOrigin = 'https://meet.example';
const scope = { meetingId, participantId };
const granted = {
  ok: true,
  value: {
    meetingStatus: 'in_progress',
    participant: participant({ consentState: 'granted' }),
  },
} as const;

function setup(clock?: () => number) {
  let time = 0;
  const account = authSession();
  let current = true;
  let expired = false;
  const accountChanged = () => {
    current = false;
  };
  const getRecordingAccount = async () => ({
    userId: account.user.id,
    isCurrent: () => current && !expired,
    isExpired: () => expired,
  });
  const getOwnAttendance = vi
    .fn<
      (
        meetingId: string,
        observe?: (observation: AttendanceObservation) => void,
      ) => Promise<DesktopResult<OwnAttendance>>
    >()
    .mockResolvedValue(granted);
  const onLost = vi.fn();
  const diagnostic = vi.fn();
  return {
    authorization: createRecordingAuthorization(
      { getRecordingAccount, getOwnAttendance },
      apiOrigin,
      onLost,
      clock ?? (() => time),
      diagnostic,
    ),
    getOwnAttendance,
    accountChanged,
    expireAuthentication: () => {
      expired = true;
    },
    onLost,
    diagnostic,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe('microphone authorization', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('requires a fresh matching grant before enabling audio and before starting', async () => {
    const { authorization, getOwnAttendance } = setup();
    expect(authorization.valid()).toBe(false);
    const enabled = authorization.enable(scope);
    expect(authorization.valid()).toBe(false);
    expect(await enabled).toEqual({ ok: true, value: null });
    expect(authorization.currentIdentity(participantId)).toEqual({
      ...scope,
      apiOrigin,
      accountId: authSession().user.id,
    });
    expect(
      (await authorization.refresh('55555555-5555-4555-9555-555555555556')).ok,
    ).toBe(false);
    expect((await authorization.refresh(participantId)).ok).toBe(true);
    expect(getOwnAttendance).toHaveBeenCalledTimes(2);
  });

  it.each(['withdrawal', 'ended', 'network', 'account'] as const)(
    'revokes the lease on %s',
    async (scenario) => {
      vi.useFakeTimers({ now: 0 });
      const {
        authorization,
        getOwnAttendance,
        accountChanged,
        onLost,
        diagnostic,
      } = setup(Date.now);
      await authorization.enable(scope);
      if (scenario === 'network')
        getOwnAttendance.mockResolvedValue({
          ok: false,
          error: { kind: 'network', message: 'offline' },
        });
      if (scenario === 'withdrawal')
        getOwnAttendance.mockResolvedValue({
          ok: true,
          value: {
            meetingStatus: 'in_progress',
            participant: participant({ consentState: 'withdrawn' }),
          },
        });
      if (scenario === 'ended')
        getOwnAttendance.mockResolvedValue({
          ok: true,
          value: {
            meetingStatus: 'ended',
            participant: participant({ consentState: 'granted' }),
          },
        });
      if (scenario === 'account') accountChanged();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(onLost).toHaveBeenCalledTimes(1);
      if (scenario === 'network')
        expect(onLost).toHaveBeenCalledWith(
          expect.stringContaining('could not reach the server'),
        );
      const reasons = {
        network: 'transport_failure',
        ended: 'meeting_ended',
        withdrawal: 'consent_withdrawn',
        account: 'authentication_changed',
      };
      expect(diagnostic).toHaveBeenLastCalledWith(
        expect.objectContaining({ event: 'lost', reason: reasons[scenario] }),
      );
      expect(authorization.valid()).toBe(false);
      expect((await authorization.refresh(participantId)).ok).toBe(false);
    },
  );

  it('cannot resurrect authorization when a response arrives after expiry or cleanup', async () => {
    const { authorization, getOwnAttendance, advance, onLost } = setup();
    const matching = {
      ok: true,
      value: {
        meetingStatus: 'in_progress',
        participant: participant({ consentState: 'granted' }),
      },
    } as const;
    await authorization.enable(scope);
    let resolveLate!: (result: DesktopResult<OwnAttendance>) => void;
    const late = new Promise<DesktopResult<OwnAttendance>>((resolve) => {
      resolveLate = resolve;
    });
    getOwnAttendance.mockReturnValueOnce(late);
    const check = authorization.refresh();
    await Promise.resolve();
    advance(2_501);
    expect(authorization.valid()).toBe(false);
    resolveLate(matching);
    expect((await check).ok).toBe(false);
    expect(onLost).toHaveBeenCalledWith(
      expect.stringContaining('check expired'),
    );
    const reopening = authorization.enable(scope);
    expect(authorization.disable(scope)).toBe(true);
    expect((await reopening).ok).toBe(false);
    expect(authorization.valid()).toBe(false);
  });

  it('runs an overdue poll as soon as the previous request completes within its lease', async () => {
    vi.useFakeTimers({ now: 0 });
    const { authorization, getOwnAttendance, diagnostic, onLost } = setup(
      Date.now,
    );
    const starts: number[] = [];
    const delays = [0, 1_005, 1_475, 35];
    getOwnAttendance.mockImplementation(async () => {
      const delay = delays[starts.length] ?? 35;
      starts.push(Date.now());
      if (delay)
        await new Promise<void>((resolve) => setTimeout(resolve, delay));
      return granted;
    });
    await authorization.enable(scope);
    await vi.advanceTimersByTimeAsync(2_006);
    expect(starts).toEqual([0, 1_000, 2_006]);
    await vi.advanceTimersByTimeAsync(2_520);
    expect(onLost).not.toHaveBeenCalled();
    expect(authorization.valid()).toBe(true);
    expect(
      starts.every((time, i) => !i || time - starts[i - 1]! >= 1_000),
    ).toBe(true);
    expect(diagnostic).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'verified',
        trigger: 'poll',
        requestElapsedMs: 1_475,
        pollOverdueMs: 6,
      }),
    );
    authorization.clear();
  });

  it('expires at the hard deadline when timers cannot run and ignores the late response', async () => {
    const { authorization, getOwnAttendance, advance, diagnostic, onLost } =
      setup();
    const pending = deferred<DesktopResult<OwnAttendance>>();
    await authorization.enable(scope);
    getOwnAttendance.mockReturnValueOnce(pending.promise);
    advance(1_020);
    const renewal = authorization.refresh();
    await Promise.resolve();
    advance(1_480);
    expect(authorization.currentIdentity()).toBeNull();
    expect(diagnostic).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: 'lost',
        reason: 'lease_expired',
        leaseRemainingMs: 0,
        requestElapsedMs: 1_480,
      }),
    );
    pending.resolve(granted);
    expect((await renewal).ok).toBe(false);
    expect(diagnostic).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: 'late_response' }),
    );
    expect(onLost).toHaveBeenCalledOnce();
  });

  it('keeps revocation fail-closed when diagnostics fail', async () => {
    const { authorization, diagnostic, onLost } = setup();
    diagnostic.mockImplementation(() => {
      throw new Error('log unavailable');
    });
    expect((await authorization.enable(scope)).ok).toBe(true);
    authorization.revokeConsent('withdrawn');
    expect(authorization.valid()).toBe(false);
    expect(onLost).toHaveBeenCalledOnce();
  });

  it('runs a fresh Resume check after the in-flight poll resolves without overlapping them', async () => {
    vi.useFakeTimers({ now: 0 });
    const { authorization, getOwnAttendance, diagnostic } = setup(Date.now);
    const poll = deferred<DesktopResult<OwnAttendance>>();
    const fresh = deferred<DesktopResult<OwnAttendance>>();
    await authorization.enable(scope);
    getOwnAttendance
      .mockReturnValueOnce(poll.promise)
      .mockReturnValueOnce(fresh.promise);
    await vi.advanceTimersByTimeAsync(1_000);
    const resume = authorization.refresh(participantId, 'resume');
    const completed = vi.fn();
    void resume.then(completed);
    expect(getOwnAttendance).toHaveBeenCalledTimes(2);
    poll.resolve(granted);
    await vi.advanceTimersByTimeAsync(0);
    expect(getOwnAttendance).toHaveBeenCalledTimes(3);
    expect(completed).not.toHaveBeenCalled();
    fresh.resolve(granted);
    expect((await resume).ok).toBe(true);
    expect(diagnostic).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: 'verified',
        trigger: 'resume',
      }),
    );
    authorization.clear();
  });

  it('does not attempt Resume after a queued poll observes consent withdrawal', async () => {
    vi.useFakeTimers({ now: 0 });
    const { authorization, getOwnAttendance, diagnostic } = setup(Date.now);
    const poll = deferred<DesktopResult<OwnAttendance>>();
    await authorization.enable(scope);
    getOwnAttendance.mockReturnValueOnce(poll.promise);
    await vi.advanceTimersByTimeAsync(1_000);
    const resume = authorization.refresh(participantId, 'resume');
    poll.resolve({
      ...granted,
      value: {
        ...granted.value,
        participant: participant({ consentState: 'withdrawn' }),
      },
    });
    expect((await resume).ok).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getOwnAttendance).toHaveBeenCalledTimes(2);
    expect(diagnostic).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: 'lost',
        reason: 'consent_withdrawn',
      }),
    );
  });

  it('reports local authentication expiry separately from lease expiration', async () => {
    const { authorization, diagnostic, expireAuthentication } = setup();
    await authorization.enable(scope);
    expireAuthentication();
    expect(authorization.currentIdentity()).toBeNull();
    expect(diagnostic).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: 'lost',
        reason: 'authentication_expired',
        leaseRemainingMs: 2_500,
      }),
    );
  });

  it.each([
    { outcome: 'network_timeout', kind: 'network' },
    { outcome: 'transport_failure', kind: 'network' },
    { outcome: 'http_error', httpStatus: 502, kind: 'server-unavailable' },
    { outcome: 'http_error', httpStatus: 429, kind: 'invalid-response' },
    { outcome: 'invalid_response', httpStatus: 200, kind: 'invalid-response' },
    { outcome: 'authentication_rejected', httpStatus: 401, kind: 'signed-out' },
  ] as const)(
    'immediately revokes on $outcome ($httpStatus) without retries or sensitive diagnostics',
    async (fixture) => {
      vi.useFakeTimers({ now: 0 });
      const { authorization, getOwnAttendance, diagnostic, onLost } = setup(
        Date.now,
      );
      const httpStatus =
        'httpStatus' in fixture ? fixture.httpStatus : undefined;
      await authorization.enable(scope);
      getOwnAttendance.mockImplementationOnce(async (_id, observe) => {
        observe?.({ outcome: fixture.outcome, httpStatus });
        return {
          ok: false,
          error: {
            kind: fixture.kind,
            message: 'private-field-from-server',
            code: 'private-code',
          },
        };
      });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(onLost).toHaveBeenCalledOnce();
      expect(authorization.valid()).toBe(false);
      expect(diagnostic).toHaveBeenLastCalledWith({
        event: 'lost',
        trigger: 'poll',
        reason: fixture.outcome,
        attendanceOutcome: fixture.outcome,
        httpStatus: httpStatus ?? null,
        transportDiagnostic: null,
        leaseRemainingAtStartMs: 1_500,
        leaseRemainingMs: 1_500,
        requestElapsedMs: 0,
        pollOverdueMs: 0,
        pollTimerDelayMs: 0,
      });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(getOwnAttendance).toHaveBeenCalledTimes(2);
    },
  );
});

describe('conferencing app for the mute checks (Task 2.15)', () => {
  it('reports the app the server records for the verified participant only', async () => {
    const { authorization, getOwnAttendance } = setup();
    expect(authorization.conferenceApp(participantId)).toBeNull();
    getOwnAttendance.mockResolvedValue({
      ok: true,
      value: {
        meetingStatus: 'in_progress',
        participant: participant({
          consentState: 'granted',
          conferenceApp: 'google_meet',
        }),
      },
    });
    await authorization.enable(scope);
    expect(authorization.conferenceApp(participantId)).toBe('google_meet');
    expect(
      authorization.conferenceApp('66666666-6666-4666-8666-666666666666'),
    ).toBeNull();

    // A later verification picks up a changed app.
    getOwnAttendance.mockResolvedValue(granted);
    await authorization.refresh(participantId, 'resume');
    expect(authorization.conferenceApp(participantId)).toBe('zoom');

    authorization.disable(scope);
    expect(authorization.conferenceApp(participantId)).toBeNull();
  });
});
