import { describe, expect, it, vi } from 'vitest';
import type { OwnAttendance } from '@tracemate/contracts';
import type { DesktopResult } from '../src/bridge';
import { createRecordingAuthorization } from '../src/main/recorder/consent-gate';
import {
  authSession,
  meetingId,
  participant,
  participantId,
} from './fakes/api';

const apiOrigin = 'https://meet.example';
const scope = { meetingId, participantId };

function setup() {
  let time = 0;
  const account = authSession();
  let current = true;
  const accountChanged = () => {
    current = false;
  };
  const getRecordingAccount = async () => ({
    userId: account.user.id,
    isCurrent: () => current,
  });
  const getOwnAttendance = vi
    .fn<() => Promise<DesktopResult<OwnAttendance>>>()
    .mockResolvedValue({
      ok: true,
      value: {
        meetingStatus: 'in_progress',
        participant: participant({ consentState: 'granted' }),
      },
    });
  const onLost = vi.fn();
  return {
    authorization: createRecordingAuthorization(
      { getRecordingAccount, getOwnAttendance },
      apiOrigin,
      onLost,
      () => time,
    ),
    getOwnAttendance,
    accountChanged,
    onLost,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe('microphone authorization', () => {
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
      const { authorization, getOwnAttendance, accountChanged, onLost } =
        setup();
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
      authorization.poll();
      await vi.waitFor(() => expect(onLost).toHaveBeenCalledTimes(1));
      if (scenario === 'network')
        expect(onLost).toHaveBeenCalledWith(
          expect.stringContaining('could not reach the server'),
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
});
