/**
 * The desktop seal check when consent is withdrawn and given again (Task
 * 3.22, ADR 037, FEAT-03): the real journal and upload manager against the
 * fake API of the queue tests.
 *
 * One API recording session takes the audio of every consent window of the
 * meeting. The queue no longer compares grants: a later grant neither blocks
 * the session nor holds back its seal, and a withdrawal keeps the audio
 * recorded before it (C4).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ownParticipant } from './fakes/api';
import {
  consentId,
  createHarness,
  scopeInput,
  sessionOne,
  sessionTwo,
  settle,
  type Harness,
} from './fakes/upload-harness';

const t0 = Date.parse('2026-12-10T10:30:00.000Z');
const newGrantId = '77777777-7777-4777-8777-777777777777';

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

  async function endAndSettle() {
    h.state.meetingStatus = 'ended';
    await turn(61_000);
    await turn(61_000);
  }

  it('seals one session holding the audio of both windows after a withdrawal and a new grant', async () => {
    const manager = await uploaded();
    // Withdrawn, then given again: the recorder starts a new local session
    // under the new grant.
    await h.record({
      sessionId: sessionTwo,
      count: 2,
      startedAt: '2026-12-10T10:05:00.000Z',
      openedAt: '2026-12-10T10:05:00.000Z',
      consentId: newGrantId,
    });
    manager.notifyChunk(sessionTwo);
    await settle(() => h.api.stored().length === 4);
    await endAndSettle();
    expect(
      h.api
        .posts()
        .filter((request) => request.path.endsWith('/recording-sessions')),
    ).toHaveLength(1);
    expect(h.api.posts()[0]!.body).toMatchObject({ consentId });
    expect(h.api.seals()).toHaveLength(1);
    expect(await manager.status(scopeInput)).toMatchObject({
      seal: 'sealed',
      failed: 0,
    });
  });

  it('seals the audio recorded before a withdrawal', async () => {
    const manager = await uploaded();
    h.state.consent = ownParticipant({ consentState: 'withdrawn' });
    await endAndSettle();
    expect(h.api.seals()).toHaveLength(1);
    expect(await manager.status(scopeInput)).toMatchObject({ seal: 'sealed' });
  });

  it('seals an open recording after a restart', async () => {
    await uploaded(false);
    await h.restart();
    const next = h.manager();
    await next.start();
    await endAndSettle();
    expect(h.api.seals()).toHaveLength(1);
    expect(await next.status(scopeInput)).toMatchObject({ seal: 'sealed' });
  });
});
