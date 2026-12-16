import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  RecordingConsentChange,
  RecordingConsentStatus,
} from '@tracemate/contracts';
import type { DesktopResult } from '../src/bridge';
import { migrateRecordingDatabase } from '../src/main/recorder/recording-database';
import { defaultBackoff } from '../src/main/upload/retry-policy';
import {
  createConsentOutbox,
  type ConsentOutboxLogEvent,
} from '../src/main/upload/consent-outbox';
import {
  createUploadJournal,
  type UploadJournal,
} from '../src/main/upload/upload-journal';
import { deferred } from './fakes/deferred';
import { otherUserId, userId } from './fakes/api';

const origin = 'https://api.example';
const withdrawn: RecordingConsentStatus = {
  noticeVersion: 'recording-v2',
  state: 'withdrawn',
  decidedAt: '2026-12-10T10:00:00.000Z',
};
const offline = {
  ok: false,
  error: { kind: 'network', message: 'offline' },
} as const;

describe('consent outbox (ADR 037, FEAT-03)', () => {
  let db: DatabaseSync;
  let journal: UploadJournal;
  let signedIn: string | null;
  let send: ReturnType<
    typeof vi.fn<
      (
        change: RecordingConsentChange,
        requestId: string,
      ) => Promise<DesktopResult<RecordingConsentStatus>>
    >
  >;
  let logs: ConsentOutboxLogEvent[];
  let delivered: number;
  let keys: number;

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-12-10T10:00:05.000Z') });
    db = new DatabaseSync(':memory:');
    migrateRecordingDatabase(db);
    journal = createUploadJournal(db, '/unused');
    signedIn = userId;
    send = vi.fn(async () => ({ ok: true, value: withdrawn }) as const);
    logs = [];
    delivered = 0;
    keys = 0;
  });

  afterEach(() => {
    db.close();
    vi.useRealTimers();
  });

  function outbox(apiOrigin: string | null = origin) {
    return createConsentOutbox({
      apiOrigin,
      journal: async () => journal,
      accounts: {
        current: async () =>
          signedIn
            ? {
                userId: signedIn,
                accessToken: 'token',
                isCurrent: () => signedIn !== null,
                isExpired: () => false,
                reject: async () => undefined,
              }
            : null,
      },
      send,
      // The full step, so the delays are exact: 1 s, then 2 s.
      random: () => 1,
      newKey: () => `key-${(keys += 1)}`,
      backoff: { ...defaultBackoff, baseMs: 1_000, capMs: 8_000, factor: 2 },
      onDelivered: () => {
        delivered += 1;
      },
      log: (event) => logs.push(event),
    });
  }

  it('sends a withdrawal with its decision time and clears it once the server has it', async () => {
    const box = outbox();
    await box.start();
    expect(box.pending(userId)).toBe(false);
    expect(await box.withdraw(userId, '2026-12-10T10:00:00.000Z')).toEqual({
      ok: true,
      value: withdrawn,
    });
    expect(send).toHaveBeenCalledWith(
      { decision: 'withdrawn', decidedAt: '2026-12-10T10:00:00.000Z' },
      'key-1',
    );
    expect(box.pending(userId)).toBe(false);
    expect(journal.withdrawal(origin, userId)).toBeNull();
    expect(delivered).toBe(1);
    expect(logs).toEqual([{ event: 'withdrawal_delivered' }]);
  });

  it('keeps an offline withdrawal, blocks recording, and retries it with the same key', async () => {
    send.mockResolvedValueOnce(offline).mockResolvedValueOnce(offline);
    const box = outbox();
    await box.start();
    expect(await box.withdraw(userId, null)).toEqual({ ok: true, value: null });
    expect(box.pending(userId)).toBe(true);
    expect(box.pending(otherUserId)).toBe(false);
    expect(journal.withdrawal(origin, userId)).toMatchObject({
      requestId: 'key-1',
      decidedAt: null,
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(box.pending(userId)).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(send).toHaveBeenCalledTimes(3);
    // Without a known time the server uses the moment it received it.
    expect(send.mock.calls.map(([change, key]) => [change, key])).toEqual(
      Array.from({ length: 3 }, () => [{ decision: 'withdrawn' }, 'key-1']),
    );
    expect(box.pending(userId)).toBe(false);
    expect(delivered).toBe(1);
    expect(logs.map((event) => event.event)).toEqual([
      'withdrawal_pending',
      'withdrawal_pending',
      'withdrawal_delivered',
    ]);
  });

  it('keeps the first withdrawal when a second is made before it arrives', async () => {
    send.mockResolvedValue(offline);
    const box = outbox();
    await box.start();
    await box.withdraw(userId, '2026-12-10T10:00:00.000Z');
    await box.withdraw(userId, '2026-12-10T10:00:04.000Z');
    expect(journal.withdrawal(origin, userId)).toMatchObject({
      requestId: 'key-1',
      decidedAt: '2026-12-10T10:00:00.000Z',
    });
    expect(new Set(send.mock.calls.map(([, key]) => key))).toEqual(
      new Set(['key-1']),
    );
    box.dispose();
  });

  it('sends a withdrawal kept by an earlier run when it starts, and blocks recording until then', async () => {
    journal.setWithdrawal(origin, userId, {
      requestId: 'stored',
      decidedAt: '2026-12-10T09:00:00.000Z',
      requestedAt: '2026-12-10T09:00:00.000Z',
    });
    const answer = deferred<DesktopResult<RecordingConsentStatus>>();
    send.mockReturnValueOnce(answer.promise);
    const box = outbox();
    // Before the journal is read, nothing may record.
    expect(box.pending(userId)).toBe(true);
    const started = box.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(box.pending(userId)).toBe(true);
    answer.resolve({ ok: true, value: withdrawn });
    await started;
    expect(send).toHaveBeenCalledWith(
      { decision: 'withdrawn', decidedAt: '2026-12-10T09:00:00.000Z' },
      'stored',
    );
    expect(box.pending(userId)).toBe(false);
  });

  it('waits for the account to sign in again, then sends its own withdrawal only', async () => {
    send.mockResolvedValueOnce({
      ok: false,
      error: { kind: 'signed-out', message: 'Sign in again.' },
    });
    const box = outbox();
    await box.start();
    expect(await box.withdraw(userId, null)).toMatchObject({
      ok: false,
      error: { kind: 'signed-out' },
    });
    // Kept, with no retry timer: a sign-in resumes it.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(box.pending(userId)).toBe(true);

    signedIn = otherUserId;
    box.accountChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(1);

    signedIn = userId;
    box.accountChanged();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(2);
    expect(box.pending(userId)).toBe(false);
  });

  it('flushes a kept withdrawal before a new grant, and reports when it cannot', async () => {
    send.mockResolvedValue(offline);
    const box = outbox();
    await box.start();
    await box.withdraw(userId, null);
    expect(await box.flush()).toBe(false);
    send.mockResolvedValue({ ok: true, value: withdrawn });
    expect(await box.flush()).toBe(true);
    expect(box.pending(userId)).toBe(false);
    expect(await box.flush()).toBe(true);
    box.dispose();
  });

  it('retries at once when the network comes back', async () => {
    send.mockResolvedValueOnce(offline);
    const box = outbox();
    await box.start();
    await box.withdraw(userId, null);
    box.hintNetworkOnline();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(2);
    expect(box.pending(userId)).toBe(false);
  });

  it('refuses without a server address and keeps nothing', async () => {
    const box = outbox(null);
    await box.start();
    expect(await box.withdraw(userId, null)).toMatchObject({
      ok: false,
      error: { kind: 'configuration' },
    });
    expect(journal.withdrawal(origin, userId)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });
});
