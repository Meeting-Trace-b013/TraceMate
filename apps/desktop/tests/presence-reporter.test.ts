import type { PauseReason } from '@tracemate/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { idleRecorderSnapshot, type RecorderSnapshot } from '../src/recorder';
import type { RecordingPauseReason } from '../src/recorder';
import type { UploadAccount } from '../src/main/account-service';
import type { ApiRequest, ApiResponse } from '../src/main/api-client';
import {
  createPresenceReporter,
  presenceRequestTimeoutMs,
  shapeOf,
  toWirePauseReason,
  type PresenceLogEvent,
  type PresenceReporter,
} from '../src/main/presence/presence-reporter';
import { idleUploadStatus } from '../src/upload';
import { meetingId, participantId, userId } from './fakes/api';

const token = 'secret-token-must-never-be-logged';
const scope = { accountId: userId, meetingId, participantId };
const path = `/api/v1/meetings/${meetingId}/participants/me/recording-presence`;
const okResponse: ApiResponse = { kind: 'ok', status: 200, body: {} };

function snapshot(overrides: Partial<RecorderSnapshot> = {}): RecorderSnapshot {
  return {
    ...idleRecorderSnapshot,
    session: {
      sessionId: 'aaaaaaaa-0000-4000-8000-000000000001',
      participantId,
      startedAt: null,
      clockUncertaintyMs: null,
      chunkDurationMs: 1_000,
    },
    ...overrides,
  };
}

/** A recorder whose state the test sets and announces. It cannot be stopped. */
function fakeRecorder() {
  let current: RecorderSnapshot = idleRecorderSnapshot;
  const listeners = new Set<(value: RecorderSnapshot) => void>();
  return {
    snapshot: vi.fn((accountId?: string | null) =>
      accountId === userId ? current : idleRecorderSnapshot,
    ),
    subscribe: (listener: (value: RecorderSnapshot) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: RecorderSnapshot) {
      current = next;
      for (const listener of listeners) listener(next);
    },
    listenerCount: () => listeners.size,
    // Anything that would touch capture is absent on purpose.
  };
}

function setup(
  options: {
    respond?: (request: ApiRequest, index: number) => Promise<ApiResponse>;
    signedIn?: boolean;
  } = {},
) {
  const recorder = fakeRecorder();
  const requests: ApiRequest[] = [];
  const logs: PresenceLogEvent[] = [];
  const state = { signedIn: options.signedIn ?? true, accountId: userId };
  const account = {
    userId,
    accessToken: token,
    isCurrent: () => state.signedIn,
    isExpired: () => false,
    reject: vi.fn(async () => {
      state.signedIn = false;
    }),
  } as UploadAccount & { reject: ReturnType<typeof vi.fn> };
  const counts = { saved: 6, uploaded: 4, waiting: 2 };
  const reporter = createPresenceReporter({
    transport: async (request) => {
      requests.push(request);
      return options.respond
        ? options.respond(request, requests.length - 1)
        : okResponse;
    },
    account: async () => (state.signedIn ? account : null),
    recorder,
    uploads: {
      status: async (input) => ({
        ...idleUploadStatus(input),
        ...counts,
      }),
    },
    now: () => Date.now(),
    log: (event) => logs.push(event),
  });
  return { reporter, recorder, requests, logs, account, counts, state };
}

const bodyOf = (request: ApiRequest) => request.body as Record<string, unknown>;

describe('recorder presence reporter (FR-019)', () => {
  let reporter: PresenceReporter | undefined;
  beforeEach(() => {
    vi.useFakeTimers({
      now: Date.parse('2026-12-11T10:00:00.000Z'),
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
  });
  afterEach(() => {
    reporter?.dispose();
    reporter = undefined;
    vi.useRealTimers();
  });

  describe('cadence', () => {
    it('reports at once, then every 5 seconds, from the start of the last report', async () => {
      const harness = setup();
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(4_999);
      expect(harness.requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(harness.requests).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(harness.requests).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(harness.requests).toHaveLength(5);
    });

    it('sends the exact request: own route, bearer token in main, six fields', async () => {
      const harness = setup();
      reporter = harness.reporter;
      harness.recorder.set(snapshot({ status: 'recording' }));
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      const [request] = harness.requests;
      expect(request).toMatchObject({
        method: 'PUT',
        path,
        token,
        timeoutMs: presenceRequestTimeoutMs,
      });
      expect(request?.signal).toBeInstanceOf(AbortSignal);
      expect(request?.body).toEqual({
        status: 'recording',
        pauseReason: null,
        // Default is the only Smart Mute mode (ADR 042).
        muteMode: 'default',
        chunksSaved: 6,
        chunksUploaded: 4,
        chunksWaiting: 2,
      });
      expect(Object.keys(bodyOf(request!)).sort()).toEqual([
        'chunksSaved',
        'chunksUploaded',
        'chunksWaiting',
        'muteMode',
        'pauseReason',
        'status',
      ]);
    });

    it('keeps the request timeout well under the interval', () => {
      expect(presenceRequestTimeoutMs).toBeLessThan(5_000);
    });

    it('reads the counts afresh for every report', async () => {
      const harness = setup();
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      harness.counts.saved = 9;
      harness.counts.uploaded = 9;
      harness.counts.waiting = 0;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(bodyOf(harness.requests[1]!)).toMatchObject({
        chunksSaved: 9,
        chunksUploaded: 9,
        chunksWaiting: 0,
      });
    });
  });

  describe('changes', () => {
    it('sends at once when the status or pause reason changes', async () => {
      const harness = setup();
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      expect(bodyOf(harness.requests[0]!).status).toBe('idle');

      await vi.advanceTimersByTimeAsync(1_200);
      harness.recorder.set(snapshot({ status: 'recording' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(2);
      expect(bodyOf(harness.requests[1]!)).toMatchObject({
        status: 'recording',
        pauseReason: null,
      });

      await vi.advanceTimersByTimeAsync(300);
      harness.recorder.set(
        snapshot({ status: 'paused', pauseReason: 'mute_detected' }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(3);
      expect(bodyOf(harness.requests[2]!)).toMatchObject({
        status: 'paused',
        pauseReason: 'mute_detected',
      });

      // Only the reason changes, and that is also reported.
      harness.recorder.set(
        snapshot({ status: 'paused', pauseReason: 'manual' }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(4);
      expect(bodyOf(harness.requests[3]!).pauseReason).toBe('manual');
    });

    it('does not send for changes that only move chunk counts', async () => {
      const harness = setup();
      reporter = harness.reporter;
      harness.recorder.set(snapshot({ status: 'recording' }));
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      for (let saved = 1; saved <= 4; saved += 1) {
        harness.recorder.set(
          snapshot({ status: 'recording', chunksSaved: saved }),
        );
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(1);
    });

    it('schedules the next periodic report from the start of the change report', async () => {
      const harness = setup();
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(3_000);
      harness.recorder.set(snapshot({ status: 'recording' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(2);
      // The first report's own timer does not also fire at 5 s.
      await vi.advanceTimersByTimeAsync(2_000);
      expect(harness.requests).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(harness.requests).toHaveLength(3);
    });
  });

  describe('state mapping', () => {
    it.each<[RecordingPauseReason, PauseReason]>([
      ['mute_detected', 'mute_detected'],
      ['mute_unavailable', 'mute_unavailable'],
      ['manual', 'manual'],
      ['device_interrupted', 'device_interrupted'],
      ['permission_lost', 'permission_lost'],
      // The one desktop-only reason has no wire value, so it is the closest one.
      ['authorization_unavailable', 'permission_lost'],
    ])('reports the pause reason %s as %s', async (internal, wire) => {
      expect(toWirePauseReason(internal)).toBe(wire);
      const harness = setup();
      reporter = harness.reporter;
      harness.recorder.set(
        snapshot({ status: 'paused', pauseReason: internal }),
      );
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      expect(bodyOf(harness.requests[0]!)).toMatchObject({
        status: 'paused',
        pauseReason: wire,
      });
    });

    it('reports idle before capture, while starting and while stopping', () => {
      for (const status of ['idle', 'starting', 'stopping'] as const) {
        expect(shapeOf(snapshot({ status }), participantId)).toEqual({
          status: 'idle',
          pauseReason: null,
        });
      }
      expect(shapeOf(idleRecorderSnapshot, participantId)).toEqual({
        status: 'idle',
        pauseReason: null,
      });
    });

    it('reports idle for a session that belongs to another participant', () => {
      expect(
        shapeOf(
          snapshot({ status: 'recording' }),
          'bbbbbbbb-0000-4000-8000-000000000002',
        ),
      ).toEqual({ status: 'idle', pauseReason: null });
    });

    it('sends nothing rather than a paused report without a reason', async () => {
      const harness = setup();
      reporter = harness.reporter;
      harness.recorder.set(snapshot({ status: 'paused', pauseReason: null }));
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(0);
      harness.recorder.set(
        snapshot({ status: 'paused', pauseReason: 'manual' }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(1);
    });

    it('reads the recorder only for the signed-in account', async () => {
      const harness = setup();
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.recorder.snapshot).toHaveBeenCalledWith(userId);
    });
  });

  describe('one request at a time', () => {
    it('never overlaps, and a change during a request follows once it settles', async () => {
      let release: (response: ApiResponse) => void = () => undefined;
      let inFlight = 0;
      let peak = 0;
      const harness = setup({
        respond: () => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          return new Promise<ApiResponse>((resolve) => {
            release = (response) => {
              inFlight -= 1;
              resolve(response);
            };
          });
        },
      });
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(1);

      // The request hangs for a long time and nothing else is sent.
      await vi.advanceTimersByTimeAsync(30_000);
      harness.recorder.set(snapshot({ status: 'recording' }));
      harness.recorder.set(
        snapshot({ status: 'paused', pauseReason: 'mute_detected' }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(1);

      release(okResponse);
      await vi.advanceTimersByTimeAsync(0);
      // One follow-up with the state of that moment, not one per change.
      expect(harness.requests).toHaveLength(2);
      expect(bodyOf(harness.requests[1]!)).toMatchObject({
        status: 'paused',
        pauseReason: 'mute_detected',
      });
      release(okResponse);
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(2);
      expect(peak).toBe(1);
    });

    it('starts the next report on schedule after a slow one, not a full interval later', async () => {
      const harness = setup({
        respond: async (_request, index) => {
          if (index === 0) {
            await new Promise((resolve) => setTimeout(resolve, 3_000));
            return { kind: 'timeout' };
          }
          return okResponse;
        },
      });
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(harness.requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(harness.requests).toHaveLength(2);
    });
  });

  describe('failure', () => {
    it.each<[string, ApiResponse | 'throw']>([
      ['a network failure', { kind: 'network' }],
      ['a timeout', { kind: 'timeout' }],
      ['a missing configuration', { kind: 'configuration' }],
      ['a server error', { kind: 'error', status: 503, error: null }],
      ['a rate limit', { kind: 'error', status: 429, error: null }],
      [
        'a rejected body',
        {
          kind: 'error',
          status: 400,
          error: { error: 'Bad Request', message: 'x', code: 'invalid_input' },
        },
      ],
      ['an exception', 'throw'],
    ])(
      'keeps its schedule after %s and never queues the missed ones',
      async (_label, failure) => {
        let failing = true;
        const harness = setup({
          respond: async () => {
            if (!failing) return okResponse;
            if (failure === 'throw') throw new Error('boom');
            return failure;
          },
        });
        reporter = harness.reporter;
        reporter.start(scope);
        await vi.advanceTimersByTimeAsync(0);
        // Eight failed intervals: exactly one request each, never a burst.
        await vi.advanceTimersByTimeAsync(40_000);
        expect(harness.requests).toHaveLength(9);
        failing = false;
        await vi.advanceTimersByTimeAsync(0);
        expect(harness.requests).toHaveLength(9);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(harness.requests).toHaveLength(10);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(harness.requests).toHaveLength(11);
      },
    );

    it('logs a long outage once, with codes and no token or body', async () => {
      const harness = setup({
        respond: async () => ({ kind: 'network', status: undefined }),
      });
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.logs).toEqual([
        { event: 'failed', outcome: 'network', httpStatus: null, code: null },
      ]);
      expect(JSON.stringify(harness.logs)).not.toContain(token);
    });

    it('stops quietly when the server says consent or the meeting is gone', async () => {
      for (const [status, reason] of [
        [403, 'consent_or_meeting'],
        [409, 'consent_or_meeting'],
        [404, 'not_found'],
      ] as const) {
        const harness = setup({
          respond: async () => ({
            kind: 'error',
            status,
            error: { error: 'x', message: 'x', code: 'meeting_not_live' },
          }),
        });
        harness.reporter.start(scope);
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(harness.requests, String(status)).toHaveLength(1);
        expect(harness.logs).toEqual([
          {
            event: 'stopped',
            reason,
            httpStatus: status,
            code: 'meeting_not_live',
          },
        ]);
        harness.reporter.dispose();
      }
    });

    it('ends the sign-in on a 401, like any rejected request, and stops', async () => {
      const harness = setup({
        respond: async () => ({ kind: 'error', status: 401, error: null }),
      });
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.requests).toHaveLength(1);
      expect(harness.account.reject).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(harness.logs)).not.toContain(token);
    });
  });

  describe('stopping', () => {
    it('sends nothing after stop and cancels a request in flight', async () => {
      let signal: AbortSignal | undefined;
      const harness = setup({
        respond: (request) => {
          signal = request.signal;
          return new Promise<ApiResponse>(() => undefined);
        },
      });
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      expect(signal?.aborted).toBe(false);
      reporter.stop();
      expect(signal?.aborted).toBe(true);
      harness.recorder.set(snapshot({ status: 'recording' }));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.requests).toHaveLength(1);
    });

    it('sends nothing after stop when no request was in flight', async () => {
      const harness = setup();
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(harness.requests).toHaveLength(2);
      reporter.stop();
      harness.recorder.set(snapshot({ status: 'recording' }));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.requests).toHaveLength(2);
    });

    it('sends one last idle report on a Stop, once, and then nothing', async () => {
      const harness = setup();
      reporter = harness.reporter;
      harness.recorder.set(snapshot({ status: 'recording' }));
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      harness.recorder.set(
        snapshot({ status: 'stopping', stopReason: 'user' }),
      );
      reporter.stop({ final: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(2);
      expect(harness.requests[1]).toMatchObject({
        method: 'PUT',
        path,
        token,
        timeoutMs: 2_000,
      });
      expect(bodyOf(harness.requests[1]!)).toMatchObject({
        status: 'idle',
        pauseReason: null,
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.requests).toHaveLength(2);
      // A second stop has nothing left to do.
      reporter.stop({ final: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(2);
    });

    it('sends no last report over a recording that began again', async () => {
      const harness = setup();
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      reporter.stop({ final: true });
      harness.recorder.set(snapshot({ status: 'recording' }));
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.requests).toHaveLength(2);
      expect(bodyOf(harness.requests[1]!)).toMatchObject({
        status: 'recording',
      });
    });

    it('does not retry a failed last report', async () => {
      const harness = setup({
        respond: async (_request, index) =>
          index === 0 ? okResponse : { kind: 'network' },
      });
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      reporter.stop({ final: true });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.requests).toHaveLength(2);
    });

    it('sends no last report after a sign-out', async () => {
      const harness = setup();
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      harness.state.signedIn = false;
      reporter.stop({ final: true });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.requests).toHaveLength(1);
    });

    it('stops when the account has signed out or changed', async () => {
      const harness = setup();
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      harness.state.signedIn = false;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.requests).toHaveLength(1);
      expect(harness.logs).toContainEqual(
        expect.objectContaining({ event: 'stopped', reason: 'signed_out' }),
      );
    });

    it('does not report for an account other than the one that joined', async () => {
      const harness = setup();
      reporter = harness.reporter;
      reporter.start({
        ...scope,
        accountId: '99999999-0000-4000-8000-000000000009',
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.requests).toHaveLength(0);
    });

    it('replaces its scope on a new start and releases the recorder on dispose', async () => {
      const harness = setup();
      reporter = harness.reporter;
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(0);
      reporter.start(scope);
      await vi.advanceTimersByTimeAsync(5_000);
      // Two starts, then one periodic report from the second.
      expect(harness.requests).toHaveLength(3);
      reporter.dispose();
      expect(harness.recorder.listenerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.requests).toHaveLength(3);
    });
  });
});
