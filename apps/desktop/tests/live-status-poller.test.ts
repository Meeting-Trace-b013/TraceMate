import {
  recorderHeartbeatIntervalMs,
  type MeetingRosterEntry,
} from '@tracemate/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveStatusSnapshot } from '../src/live-status';
import type { UploadAccount } from '../src/main/account-service';
import type { ApiRequest, ApiResponse } from '../src/main/api-client';
import {
  createLiveStatusPoller,
  liveStatusRequestTimeoutMs,
  type LiveStatusLogEvent,
} from '../src/main/live-status/live-status-poller';
import { meeting, meetingId, rosterEntry } from './fakes/api';

const token = 'secret-token-must-never-reach-the-renderer';
const meetingPath = `/api/v1/meetings/${meetingId}`;
const listPath = `${meetingPath}/roster`;

function person(index: number, over: Partial<MeetingRosterEntry> = {}) {
  const suffix = String(index).padStart(12, '0');
  return rosterEntry({
    participantId: `66666666-6666-4666-8666-${suffix}`,
    userId: `77777777-7777-4777-8777-${suffix}`,
    displayName: `Person ${String(index).padStart(3, '0')}`,
    ...over,
  });
}

const ok = (body: unknown): ApiResponse => ({ kind: 'ok', status: 200, body });
const error = (status: number): ApiResponse => ({
  kind: 'error',
  status,
  error: { error: 'x', message: 'x', code: 'x' },
});

/** Serves the meeting and pages of `people` 50 at a time, like the API. */
function pagedServer(people: MeetingRosterEntry[]) {
  return (request: ApiRequest): ApiResponse => {
    if (request.path === meetingPath) return ok(meeting());
    const url = new URL(request.path, 'http://api.test');
    if (url.pathname !== listPath) return error(404);
    const start = Number(url.searchParams.get('cursor') ?? '0');
    const items = people.slice(start, start + 50);
    const next = start + 50 < people.length ? String(start + 50) : null;
    return ok({ items, nextCursor: next });
  };
}

function setup(
  options: {
    respond?: (
      request: ApiRequest,
      index: number,
    ) => ApiResponse | Promise<ApiResponse>;
    signedIn?: boolean;
  } = {},
) {
  const requests: ApiRequest[] = [];
  const snapshots: LiveStatusSnapshot[] = [];
  const logs: LiveStatusLogEvent[] = [];
  const state = { signedIn: options.signedIn ?? true };
  const account = {
    userId: 'u',
    accessToken: token,
    isCurrent: () => state.signedIn,
    isExpired: () => false,
    reject: vi.fn(async () => {
      state.signedIn = false;
    }),
  } as UploadAccount & { reject: ReturnType<typeof vi.fn> };
  const respond = options.respond ?? pagedServer([person(1), person(2)]);
  const poller = createLiveStatusPoller({
    transport: async (request) => {
      requests.push(request);
      return respond(request, requests.length - 1);
    },
    account: async () => (state.signedIn ? account : null),
    publish: (snapshot) => snapshots.push(snapshot),
    now: () => Date.now(),
    wallClock: () => Date.now(),
    log: (event) => logs.push(event),
  });
  const last = () => snapshots.at(-1)!;
  return { poller, requests, snapshots, logs, account, state, last };
}

/** Lets the awaited account read and transport promises settle. */
async function settle() {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse('2026-12-11T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('live status poller', () => {
  it('publishes loading at once, then rows, and polls every 5 s', async () => {
    const { poller, requests, snapshots, last } = setup();
    poller.watch(meetingId);
    expect(snapshots[0]).toMatchObject({ state: 'loading', rows: [] });
    await settle();
    expect(last()).toMatchObject({ state: 'live', meetingId });
    expect(last().rows.map((row) => row.displayName)).toEqual([
      'Person 001',
      'Person 002',
    ]);
    expect(last().lastUpdatedAt).toBe(Date.now());
    expect(requests.map((request) => request.path)).toEqual([
      meetingPath,
      listPath,
    ]);
    // Every request carries the token in main and the 3 s timeout.
    for (const request of requests) {
      expect(request).toMatchObject({
        method: 'GET',
        token,
        timeoutMs: liveStatusRequestTimeoutMs,
      });
    }
    expect(recorderHeartbeatIntervalMs).toBe(5_000);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(requests).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(requests).toHaveLength(6);
    poller.unwatch();
  });

  // FR-039: a member who has not joined has no participant ID, so each row
  // keeps the member's user ID, which the Members page already shows this
  // renderer. The token, the cursor and the raw presence still stay in main.
  it('never sends the token, a cursor or a raw response to the renderer', async () => {
    const { poller, snapshots } = setup();
    poller.watch(meetingId);
    await settle();
    const text = JSON.stringify(snapshots);
    expect(text).not.toContain(token);
    expect(text).not.toMatch(/nextCursor|recorderPresence|joinedAt|seenAt/u);
    for (const snapshot of snapshots)
      for (const row of snapshot.rows)
        expect(Object.keys(row).sort()).toEqual(
          [
            'conferenceApp',
            'consent',
            'counts',
            'countsStale',
            'displayName',
            // Attendance now and every join and leave (FEAT-09).
            'intervals',
            'isHost',
            'joined',
            'lastHeartbeatAt',
            'microphone',
            'muteMode',
            // Whether the member's TraceMate runs, never when it reported (FEAT-08).
            'online',
            'connectionLost',
            'participantId',
            'pauseReason',
            'present',
            'projectRole',
            'recorder',
            'userId',
          ].sort(),
        );
    poller.unwatch();
  });

  it('keeps one request in flight and starts the next cycle only after a slow one ends', async () => {
    const pending: Array<(response: ApiResponse) => void> = [];
    const server = pagedServer([person(1)]);
    const { poller, requests, last } = setup({
      respond: (request) =>
        request.path === meetingPath
          ? new Promise((resolve) => pending.push(resolve))
          : server(request),
    });
    poller.watch(meetingId);
    await settle();
    expect(requests).toHaveLength(1);
    // 2.5 s later the meeting read answers. The list request follows.
    await vi.advanceTimersByTimeAsync(2_500);
    pending.shift()!(ok(meeting()));
    await settle();
    expect(requests).toHaveLength(2);
    expect(last().state).toBe('live');
    // The next cycle is 5 s after the previous start, not after its end.
    await vi.advanceTimersByTimeAsync(2_499);
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(3);
    // While that read hangs, no second cycle starts.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(requests).toHaveLength(3);
    poller.unwatch();
  });

  it('times out a request after 3 s, keeps the last rows as stale and recovers', async () => {
    let hang = false;
    const server = pagedServer([person(1), person(2)]);
    const { poller, requests, last, logs } = setup({
      respond: (request) =>
        hang ? new Promise<ApiResponse>(() => undefined) : server(request),
    });
    poller.watch(meetingId);
    await settle();
    const firstUpdate = last().lastUpdatedAt;
    expect(last().state).toBe('live');

    hang = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(last().state).toBe('live');
    const aborted = requests.at(-1)!.signal!;
    expect(aborted.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(liveStatusRequestTimeoutMs);
    await settle();
    expect(aborted.aborted).toBe(true);
    expect(last()).toMatchObject({
      state: 'stale',
      lastUpdatedAt: firstUpdate,
    });
    expect(last().rows).toHaveLength(2);
    expect(logs).toContainEqual({
      event: 'failed',
      outcome: 'timeout',
      httpStatus: null,
    });

    hang = false;
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(last().state).toBe('live');
    expect(last().lastUpdatedAt).toBeGreaterThan(firstUpdate!);
    poller.unwatch();
  });

  it.each([
    ['network', { kind: 'network' } as ApiResponse, 'network'],
    ['429', error(429), 'rate_limited'],
    ['500', error(500), 'server_error'],
    ['503', error(503), 'server_error'],
    ['invalid body', ok({ items: 'nope' }), 'invalid_response'],
  ] as const)(
    'marks rows stale on %s, logs the class once and keeps trying',
    async (_name, failure, outcome) => {
      let failing = false;
      const server = pagedServer([person(1)]);
      const { poller, requests, last, logs } = setup({
        respond: (request) =>
          failing && request.path !== meetingPath ? failure : server(request),
      });
      poller.watch(meetingId);
      await settle();
      failing = true;
      for (let i = 0; i < 3; i += 1) {
        await vi.advanceTimersByTimeAsync(5_000);
        await settle();
      }
      expect(last()).toMatchObject({ state: 'stale' });
      expect(last().rows).toHaveLength(1);
      expect(logs.filter((event) => event.event === 'failed')).toEqual([
        expect.objectContaining({ outcome }),
      ]);
      expect(requests.length).toBeGreaterThanOrEqual(8);
      failing = false;
      await vi.advanceTimersByTimeAsync(5_000);
      await settle();
      expect(last().state).toBe('live');
      poller.unwatch();
    },
  );

  it('shows stale with no rows when the very first read fails', async () => {
    const { poller, last } = setup({
      respond: () => ({ kind: 'network' }),
    });
    poller.watch(meetingId);
    await settle();
    expect(last()).toMatchObject({
      state: 'stale',
      rows: [],
      lastUpdatedAt: null,
    });
    poller.unwatch();
  });

  it.each([
    [403, 'forbidden'],
    [404, 'not_found'],
    [409, 'ended'],
  ] as const)('stops on %s as %s', async (status, state) => {
    const { poller, requests, last, logs, account } = setup({
      respond: (request) =>
        request.path === meetingPath ? ok(meeting()) : error(status),
    });
    poller.watch(meetingId);
    await settle();
    expect(last().state).toBe(state);
    expect(poller.watching()).toBeNull();
    expect(logs).toContainEqual({
      event: 'stopped',
      reason: state,
      httpStatus: status,
    });
    expect(account.reject).not.toHaveBeenCalled();
    const count = requests.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests).toHaveLength(count);
  });

  it('stops when the meeting read says the meeting has ended', async () => {
    const { poller, requests, last } = setup({
      respond: () => ok(meeting({ status: 'ended' })),
    });
    poller.watch(meetingId);
    await settle();
    expect(last().state).toBe('ended');
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests).toHaveLength(1);
  });

  it('keeps the last rows when the meeting ends during the view', async () => {
    let ended = false;
    const server = pagedServer([person(1)]);
    const { poller, last } = setup({
      respond: (request) =>
        ended ? ok(meeting({ status: 'ended' })) : server(request),
    });
    poller.watch(meetingId);
    await settle();
    ended = true;
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(last().state).toBe('ended');
    expect(last().rows).toHaveLength(1);
  });

  it.each([
    [401, 'signed_out'],
    [403, 'forbidden'],
    [404, 'not_found'],
  ] as const)(
    'drops every row when access ends with %s during the view (FIX-06)',
    async (status, state) => {
      // A leader demoted to member, removed from the project or signed out.
      let revoked = false;
      const server = pagedServer([person(1), person(2)]);
      const { poller, last } = setup({
        respond: (request) =>
          revoked && request.path !== meetingPath
            ? error(status)
            : server(request),
      });
      poller.watch(meetingId);
      await settle();
      expect(last().rows).toHaveLength(2);
      revoked = true;
      await vi.advanceTimersByTimeAsync(5_000);
      await settle();
      expect(last()).toMatchObject({ state, rows: [] });
      expect(poller.watching()).toBeNull();
    },
  );

  it('ends the sign-in and stops on 401', async () => {
    const { poller, requests, last, account } = setup({
      respond: () => error(401),
    });
    poller.watch(meetingId);
    await settle();
    expect(last().state).toBe('signed_out');
    expect(account.reject).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests).toHaveLength(1);
  });

  it('stops without a request when nobody is signed in, and after a sign-out', async () => {
    const signedOut = setup({ signedIn: false });
    signedOut.poller.watch(meetingId);
    await settle();
    expect(signedOut.last().state).toBe('signed_out');
    expect(signedOut.requests).toHaveLength(0);

    const later = setup();
    later.poller.watch(meetingId);
    await settle();
    later.state.signedIn = false;
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(later.last().state).toBe('signed_out');
    expect(later.requests).toHaveLength(2);
  });

  it('stops and cancels the request in flight when the view closes', async () => {
    const { poller, requests, snapshots } = setup({
      respond: () => new Promise<ApiResponse>(() => undefined),
    });
    poller.watch(meetingId);
    await settle();
    expect(requests).toHaveLength(1);
    poller.unwatch();
    expect(requests[0]!.signal!.aborted).toBe(true);
    expect(poller.watching()).toBeNull();
    const published = snapshots.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveLength(1);
    expect(snapshots).toHaveLength(published);
  });

  it('replaces one meeting with another and ignores the old one', async () => {
    const other = '88888888-8888-4888-8888-888888888888';
    const { poller, snapshots } = setup();
    poller.watch(meetingId);
    poller.watch(other.toUpperCase());
    expect(poller.watching()).toBe(other);
    await settle();
    expect(snapshots.filter((s) => s.meetingId === meetingId)).toEqual([
      expect.objectContaining({ state: 'loading' }),
    ]);
    poller.unwatch();
  });

  it('reads every page for more than 50 members, in name order', async () => {
    const people = Array.from({ length: 123 }, (_, index) =>
      person(123 - index),
    );
    const { poller, requests, last } = setup({ respond: pagedServer(people) });
    poller.watch(meetingId);
    await settle();
    expect(requests.map((request) => request.path)).toEqual([
      meetingPath,
      listPath,
      `${listPath}?cursor=50`,
      `${listPath}?cursor=100`,
    ]);
    expect(last().rows).toHaveLength(123);
    expect(last().rows[0]!.displayName).toBe('Person 001');
    expect(last().rows[122]!.displayName).toBe('Person 123');
    expect(new Set(last().rows.map((row) => row.userId)).size).toBe(123);
    poller.unwatch();
  });

  it('never shows half a list: a failed later page keeps the previous rows', async () => {
    const people = Array.from({ length: 60 }, (_, index) => person(index));
    let failSecondPage = false;
    const server = pagedServer(people);
    const { poller, last } = setup({
      respond: (request) =>
        failSecondPage && request.path.includes('cursor=')
          ? error(503)
          : server(request),
    });
    poller.watch(meetingId);
    await settle();
    expect(last().rows).toHaveLength(60);
    failSecondPage = true;
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(last()).toMatchObject({ state: 'stale' });
    expect(last().rows).toHaveLength(60);
    poller.unwatch();
  });

  it('treats a repeating cursor as a failed read instead of looping', async () => {
    const { poller, requests, last } = setup({
      respond: (request) =>
        request.path === meetingPath
          ? ok(meeting())
          : ok({ items: [person(1)], nextCursor: 'same' }),
    });
    poller.watch(meetingId);
    await settle();
    expect(last().state).toBe('stale');
    expect(requests.length).toBeLessThan(5);
    poller.unwatch();
  });

  it('passes the server status through and never derives No signal itself', async () => {
    // The report is an hour old by this laptop's clock, but the server says
    // recording. The server decides (ADR 028).
    const people = [
      person(1, {
        recorderPresence: {
          status: 'recording',
          pauseReason: null,
          muteMode: 'default',
          chunksSaved: 3,
          chunksUploaded: 2,
          chunksWaiting: 1,
          lastHeartbeatAt: '2026-12-11T09:00:00.000Z',
        },
      }),
    ];
    const { poller, last } = setup({ respond: pagedServer(people) });
    poller.watch(meetingId);
    await settle();
    expect(last().rows[0]!.recorder).toBe('recording');
    poller.unwatch();
  });

  it('logs only outcome classes and status codes', async () => {
    const { poller, logs } = setup({ respond: () => error(500) });
    poller.watch(meetingId);
    await settle();
    poller.unwatch();
    const text = JSON.stringify(logs);
    expect(text).not.toContain(token);
    expect(text).not.toContain(meetingId);
    for (const event of logs)
      expect(Object.keys(event).sort()).toEqual(
        event.event === 'failed'
          ? ['event', 'httpStatus', 'outcome']
          : ['event', 'httpStatus', 'reason'],
      );
  });
});

describe('live status poke (ADR 038)', () => {
  it('reads at once when a signal pokes, instead of waiting for the next tick', async () => {
    const { poller, requests } = setup();
    poller.watch(meetingId);
    await settle();
    expect(requests).toHaveLength(2);
    // Let the minimum gap pass, so the poke is not held back.
    await vi.advanceTimersByTimeAsync(1_000);
    poller.poke();
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    expect(requests).toHaveLength(4);
    poller.unwatch();
  });

  it('turns a burst of pokes into one read', async () => {
    const { poller, requests } = setup();
    poller.watch(meetingId);
    await settle();
    await vi.advanceTimersByTimeAsync(1_000);
    for (let signal = 0; signal < 25; signal += 1) poller.poke();
    await vi.advanceTimersByTimeAsync(0);
    await settle();
    expect(requests).toHaveLength(4);
    poller.unwatch();
  });

  it('holds a poke back until the minimum gap since the last read', async () => {
    const { poller, requests } = setup();
    poller.watch(meetingId);
    await settle();
    // The first read began just now. A poke right after waits out the gap.
    poller.poke();
    await vi.advanceTimersByTimeAsync(399);
    await settle();
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(requests).toHaveLength(4);
    poller.unwatch();
  });

  it('reads once more after a read that was running when the poke came', async () => {
    const pending: Array<(response: ApiResponse) => void> = [];
    const people = [person(1)];
    const serve = pagedServer(people);
    const { poller, requests, last } = setup({
      respond: (request) =>
        new Promise<ApiResponse>((resolve) => {
          pending.push(() => resolve(serve(request)));
        }),
    });
    poller.watch(meetingId);
    await settle();
    // The meeting read is waiting. A poke now must not start a second request.
    poller.poke();
    await settle();
    expect(requests).toHaveLength(1);
    pending.shift()?.(ok(meeting()));
    await settle();
    pending.shift()?.(ok(meeting()));
    await settle();
    expect(requests.length).toBeGreaterThanOrEqual(2);
    // Finish this read, then the poke makes the next one after the gap.
    while (pending.length) pending.shift()?.(ok(meeting()));
    await settle();
    expect(last().state).not.toBe('loading');
    poller.unwatch();
  });

  it('does nothing when no meeting is watched or after unwatch', async () => {
    const { poller, requests } = setup();
    poller.poke();
    await settle();
    poller.watch(meetingId);
    await settle();
    poller.unwatch();
    const before = requests.length;
    poller.poke();
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(requests).toHaveLength(before);
  });
});
