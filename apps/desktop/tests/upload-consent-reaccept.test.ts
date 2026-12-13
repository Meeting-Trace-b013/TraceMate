/**
 * The desktop seal check when consent is given again (Task 3.22): the real
 * journal and upload manager against the fake API of the queue tests. The
 * queue compares the grant it last stored with the one the API session was
 * opened under.
 *
 * The same-grant cases are what the server now answers for a repeated accept.
 * The new-grant and stored-decline cases record behavior the task did not
 * change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JoinMeetingInput } from '../src/bridge';
import { meetingId, participant, userId } from './fakes/api';
import {
  consentId,
  createHarness,
  scope,
  scopeInput,
  sessionOne,
  settle,
  type Harness,
} from './fakes/upload-harness';

const t0 = Date.parse('2026-12-10T10:30:00.000Z');
const newGrantId = '77777777-7777-4777-8777-777777777777';
const decline: JoinMeetingInput = {
  meetingId,
  conferenceApp: 'teams',
  decision: 'declined',
  noticeVersion: 'recording-v1',
  requestId: 'decline-1',
};

describe('consent given again and the seal check', () => {
  let h: Harness;

  beforeEach(async () => {
    vi.useFakeTimers({
      now: t0,
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
    h = await createHarness();
  });

  afterEach(async () => {
    await h.dispose();
    vi.useRealTimers();
  });

  async function turn(ms = 0) {
    await settle(undefined, 20);
    await vi.advanceTimersByTimeAsync(ms);
    await settle(undefined, 20);
  }

  /** Records two chunks and uploads them while the meeting is live. */
  async function uploaded(finish = true) {
    await h.record({ sessionId: sessionOne, count: 2, finish });
    const manager = h.manager();
    await manager.start();
    await settle(() => h.api.stored().length === 2);
    await turn();
    return manager;
  }

  const grant = (manager: ReturnType<Harness['manager']>, id: string) =>
    manager.recordGrant(
      { accountId: userId, meetingId, participantId: scope.participantId },
      { id, recordedAt: '2026-12-10T10:20:00.000Z' },
    );

  async function endAndSettle() {
    h.state.meetingStatus = 'ended';
    await turn(61_000);
    await turn(61_000);
  }

  it('seals when the repeated accept returns the grant already stored', async () => {
    const manager = await uploaded();
    grant(manager, consentId);
    await endAndSettle();
    expect(h.api.seals()).toHaveLength(1);
    expect(await manager.status(scopeInput)).toMatchObject({ seal: 'sealed' });
  });

  it('seals an open recording when the accept during it returns the same grant', async () => {
    const manager = await uploaded(false);
    grant(manager, consentId);
    await h.restart();
    const next = h.manager();
    await next.start();
    await endAndSettle();
    expect(h.api.seals()).toHaveLength(1);
    expect(await next.status(scopeInput)).toMatchObject({ seal: 'sealed' });
  });

  it('does not seal when a different grant arrives before the seal', async () => {
    const manager = await uploaded();
    grant(manager, newGrantId);
    await endAndSettle();
    expect(h.api.seals()).toHaveLength(0);
    expect(await manager.status(scopeInput)).toMatchObject({
      phase: 'blocked',
      reason: 'consent_not_current',
    });
  });

  it('stays sealed when a different grant arrives after the seal', async () => {
    const manager = await uploaded();
    await endAndSettle();
    expect(h.api.seals()).toHaveLength(1);
    grant(manager, newGrantId);
    await turn(61_000);
    expect(h.api.seals()).toHaveLength(1);
    expect(await manager.status(scopeInput)).toMatchObject({ seal: 'sealed' });
  });

  it('does not seal the earlier recording after a delivered decline and a new grant', async () => {
    const manager = await uploaded();
    manager.holdConsentChange(decline, { accountId: userId });
    h.state.consent = participant({ consentState: 'declined' });
    manager.consentChangeDelivered(decline, { accountId: userId });
    await turn();

    h.state.consent = participant({ consentState: 'granted' });
    grant(manager, newGrantId);
    await endAndSettle();
    expect(h.api.seals()).toHaveLength(0);
    expect(await manager.status(scopeInput)).toMatchObject({
      phase: 'blocked',
      reason: 'consent_not_current',
    });
  });

  it('never sends a stored decline when agreeing afterwards returns a new record', async () => {
    const manager = await uploaded();
    manager.holdConsentChange(decline, { accountId: userId });
    manager.consentDeliveryFailed(decline, { accountId: userId });
    grant(manager, newGrantId);
    h.accounts.deliverConsent.mockClear();
    await turn(600_000);
    expect(h.accounts.deliverConsent).not.toHaveBeenCalled();
  });

  it('still sends a stored decline when agreeing afterwards returns no record', async () => {
    const manager = await uploaded();
    manager.holdConsentChange(decline, { accountId: userId });
    manager.consentDeliveryFailed(decline, { accountId: userId });
    // The server already showed "granted", so the account service returned no
    // consent record and nothing called `recordGrant` to clear the decline.
    h.accounts.deliverConsent.mockImplementation(async () => ({
      ok: true,
      value: {
        participant: participant({ consentState: 'declined' }),
        consent: null,
      },
    }));
    await turn(600_000);
    expect(h.accounts.deliverConsent).toHaveBeenCalledWith(
      expect.objectContaining({
        decision: 'declined',
        requestId: 'decline-1',
      }),
    );
    await endAndSettle();
    expect(h.api.seals()).toHaveLength(0);
  });
});
