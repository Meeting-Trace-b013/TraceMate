/**
 * Meeting panel poller (FR-039, Task 3.8, ADR 029). While the Meeting Host or
 * the project Leader has a live meeting room open, Electron main reads the
 * meeting's roster of every project member every five seconds, and at once
 * after a realtime signal, and pushes typed rows to the renderer.
 *
 * Rules this module keeps:
 * - The data is the meeting roster. The meeting read only tells
 *   main when the meeting has ended, so polling can stop.
 * - One request in flight. A cycle starts five seconds after the previous one
 *   started, or right after it ends when it took longer. Each request has a
 *   three-second timeout of its own.
 * - The server decides No signal. Main passes the status through.
 * - 401 ends the sign-in, as any rejected request does. 401, 403, 404, 409 and
 *   an ended meeting stop polling. 401, 403 and 404 also drop the rows, so a
 *   viewer who lost access keeps nothing (FIX-06). Anything else keeps the
 *   last rows, marks them stale and tries again at the next cycle.
 * - The token stays here. Logs carry outcome classes and status codes only.
 */
import {
  recorderHeartbeatIntervalMs,
  type MeetingRosterEntry,
} from '@tracemate/contracts';
import {
  sortLiveStatusRows,
  toLiveStatusRow,
  type LiveStatusSnapshot,
  type LiveStatusState,
} from '../../live-status';
import type { UploadAccount } from '../account-service';
import type { ApiResponse, ApiTransport } from '../api-client';
import { isMeeting, isMeetingRosterPage } from '../api-validation';

export const liveStatusRequestTimeoutMs = 3_000;
/**
 * The shortest time between two reads that signals ask for (ADR 038). A burst
 * of attendance signals makes one read, not one per signal.
 */
export const liveStatusPokeGapMs = 400;
/** 100 pages of 50 is far beyond any project meeting. Stops a cursor loop. */
export const maxLiveStatusPages = 100;

/** The states in which polling has stopped. */
export type LiveStatusStopState = Exclude<
  LiveStatusState,
  'loading' | 'live' | 'stale'
>;

export type LiveStatusLogEvent =
  | {
      event: 'failed';
      outcome:
        | 'network'
        | 'timeout'
        | 'configuration'
        | 'server_error'
        | 'rate_limited'
        | 'rejected'
        | 'invalid_response';
      httpStatus: number | null;
    }
  | {
      event: 'stopped';
      reason: LiveStatusStopState;
      httpStatus: number | null;
    };

export interface LiveStatusPollerOptions {
  transport: ApiTransport;
  account: () => Promise<UploadAccount | null>;
  publish: (snapshot: LiveStatusSnapshot) => void;
  intervalMs?: number;
  timeoutMs?: number;
  maxPages?: number;
  pokeGapMs?: number;
  /** A monotonic clock in milliseconds, for the cadence. */
  now?: () => number;
  /** This laptop's wall clock, for the "last updated" text only. */
  wallClock?: () => number;
  log?: (event: LiveStatusLogEvent) => void;
}

export interface LiveStatusPoller {
  /** Starts polling one meeting at once. A second meeting replaces the first. */
  watch(meetingId: string): void;
  /** Stops polling and cancels the request in flight. */
  unwatch(): void;
  /** The meeting being watched, if any. */
  watching(): string | null;
  /**
   * Reads now instead of at the next five-second tick, because a signal said
   * something changed (ADR 038). Several pokes in a row make one read. Does
   * nothing when no meeting is watched.
   */
  poke(): void;
}

type Read<T> =
  | { ok: true; value: T }
  | { ok: false; stop: LiveStatusStopState | null; status: number | null };

interface Run {
  meetingId: string;
  snapshot: LiveStatusSnapshot;
  timer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  /** A poke arrived while a read was running. Read once more when it ends. */
  again: boolean;
  /** When the last read began, on the monotonic clock. */
  beganAt: number;
  abort: AbortController | null;
  loggedFailure: string | null;
  stopped: boolean;
}

export function createLiveStatusPoller({
  transport,
  account,
  publish,
  intervalMs = recorderHeartbeatIntervalMs,
  timeoutMs = liveStatusRequestTimeoutMs,
  maxPages = maxLiveStatusPages,
  pokeGapMs = liveStatusPokeGapMs,
  now = () => performance.now(),
  wallClock = () => Date.now(),
  log = () => undefined,
}: LiveStatusPollerOptions): LiveStatusPoller {
  let run: Run | null = null;

  function emit(event: LiveStatusLogEvent): void {
    try {
      log(event);
    } catch {
      // A failed log write must not change anything else.
    }
  }

  function push(target: Run, next: Partial<LiveStatusSnapshot>): void {
    target.snapshot = { ...target.snapshot, ...next };
    try {
      publish(target.snapshot);
    } catch {
      // A closed window must not stop the poller's own bookkeeping.
    }
  }

  function finish(target: Run): void {
    target.stopped = true;
    if (target.timer !== null) clearTimeout(target.timer);
    target.timer = null;
    target.abort?.abort();
    target.abort = null;
    if (run === target) run = null;
  }

  function logFailure(
    target: Run,
    outcome: Extract<LiveStatusLogEvent, { event: 'failed' }>['outcome'],
    httpStatus: number | null,
  ): void {
    const key = `${outcome}:${httpStatus ?? ''}`;
    if (target.loggedFailure === key) return;
    target.loggedFailure = key;
    emit({ event: 'failed', outcome, httpStatus });
  }

  /** One request with its own timeout, whatever the transport does. */
  async function request(
    target: Run,
    path: string,
    token: string,
  ): Promise<ApiResponse> {
    const controller = new AbortController();
    target.abort = controller;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timedOut = new Promise<ApiResponse>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ kind: 'timeout' });
      }, timeoutMs);
      timer.unref?.();
    });
    try {
      return await Promise.race([
        transport({
          method: 'GET',
          path,
          token,
          timeoutMs,
          signal: controller.signal,
        }),
        timedOut,
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
      if (target.abort === controller) target.abort = null;
    }
  }

  function classify<T>(
    target: Run,
    response: ApiResponse,
    isValid: (body: unknown) => body is T,
  ): Read<T> {
    if (response.kind === 'ok') {
      if (isValid(response.body)) return { ok: true, value: response.body };
      logFailure(target, 'invalid_response', response.status);
      return { ok: false, stop: null, status: response.status };
    }
    if (response.kind === 'error') {
      const { status } = response;
      const stop: LiveStatusStopState | null =
        status === 401
          ? 'signed_out'
          : status === 403
            ? 'forbidden'
            : status === 404
              ? 'not_found'
              : status === 409
                ? 'ended'
                : null;
      if (stop) return { ok: false, stop, status };
      logFailure(
        target,
        status >= 500
          ? 'server_error'
          : status === 429
            ? 'rate_limited'
            : 'rejected',
        status,
      );
      return { ok: false, stop: null, status };
    }
    logFailure(
      target,
      response.kind,
      'status' in response ? (response.status ?? null) : null,
    );
    return { ok: false, stop: null, status: null };
  }

  /** Reads every page. Fails as a whole, so rows are never half updated. */
  async function readAll(
    target: Run,
    token: string,
  ): Promise<Read<MeetingRosterEntry[]>> {
    const meetingPath = `/api/v1/meetings/${encodeURIComponent(target.meetingId)}`;
    const meeting = classify(
      target,
      await request(target, meetingPath, token),
      isMeeting,
    );
    if (!meeting.ok) return meeting;
    if (meeting.value.status === 'ended')
      return { ok: false, stop: 'ended', status: null };

    const items: MeetingRosterEntry[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (let page = 0; page < maxPages; page += 1) {
      if (target.stopped) return { ok: false, stop: null, status: null };
      const query: string = cursor
        ? `?cursor=${encodeURIComponent(cursor)}`
        : '';
      const read = classify(
        target,
        await request(target, `${meetingPath}/roster${query}`, token),
        isMeetingRosterPage,
      );
      if (!read.ok) return read;
      items.push(...read.value.items);
      cursor = read.value.nextCursor;
      if (!cursor) return { ok: true, value: items };
      if (seen.has(cursor)) break;
      seen.add(cursor);
    }
    // A repeating cursor or too many pages. Keep the last good rows.
    logFailure(target, 'invalid_response', null);
    return { ok: false, stop: null, status: null };
  }

  function schedule(target: Run, beganAt: number): void {
    if (target.stopped) return;
    // From the previous start, so the cadence holds while requests are quick.
    // A poke that came during the read asks for the next one as soon as the
    // gap allows.
    const wait = target.again ? pokeGapMs : intervalMs;
    target.again = false;
    const delay = Math.max(0, beganAt + wait - now());
    target.timer = setTimeout(() => {
      target.timer = null;
      void cycle(target);
    }, delay);
    target.timer.unref?.();
  }

  function stop(
    target: Run,
    state: LiveStatusStopState,
    httpStatus: number | null,
  ): void {
    emit({ event: 'stopped', reason: state, httpStatus });
    // A viewer who lost access keeps no one's rows (FIX-06). An ended
    // meeting keeps the last rows for the viewer who could see them.
    push(target, state === 'ended' ? { state } : { state, rows: [] });
    finish(target);
  }

  async function cycle(target: Run): Promise<void> {
    if (target.stopped || target.inFlight) return;
    target.inFlight = true;
    const beganAt = now();
    target.beganAt = beganAt;
    try {
      const current = await account();
      if (target.stopped) return;
      if (!current?.isCurrent()) {
        stop(target, 'signed_out', null);
        return;
      }
      const result = await readAll(target, current.accessToken);
      if (target.stopped) return;
      if (result.ok) {
        target.loggedFailure = null;
        push(target, {
          state: 'live',
          rows: sortLiveStatusRows(result.value.map(toLiveStatusRow)),
          lastUpdatedAt: wallClock(),
        });
      } else if (result.stop) {
        if (result.stop === 'signed_out') await current.reject();
        stop(target, result.stop, result.status);
        return;
      } else {
        // Keep the last good rows, or none yet, and try again next cycle.
        push(target, { state: 'stale' });
      }
    } catch {
      if (!target.stopped) {
        logFailure(target, 'invalid_response', null);
        push(target, { state: 'stale' });
      }
    } finally {
      target.inFlight = false;
    }
    schedule(target, beganAt);
  }

  return {
    watch(meetingId) {
      const id = meetingId.toLowerCase();
      if (run && !run.stopped && run.meetingId === id) {
        // Already watching. Repeat the last snapshot for a new view.
        push(run, {});
        return;
      }
      if (run) finish(run);
      const target: Run = {
        meetingId: id,
        snapshot: {
          meetingId: id,
          state: 'loading',
          rows: [],
          lastUpdatedAt: null,
        },
        timer: null,
        inFlight: false,
        again: false,
        beganAt: Number.NEGATIVE_INFINITY,
        abort: null,
        loggedFailure: null,
        stopped: false,
      };
      run = target;
      push(target, {});
      void cycle(target);
    },
    unwatch() {
      if (run) finish(run);
    },
    watching() {
      return run && !run.stopped ? run.meetingId : null;
    },
    poke() {
      const target = run;
      if (!target || target.stopped) return;
      if (target.inFlight) {
        target.again = true;
        return;
      }
      if (target.timer !== null) clearTimeout(target.timer);
      const delay = Math.max(0, target.beganAt + pokeGapMs - now());
      target.timer = setTimeout(() => {
        target.timer = null;
        void cycle(target);
      }, delay);
      target.timer.unref?.();
    },
  };
}
