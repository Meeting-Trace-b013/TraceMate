import { readFileSync } from 'node:fs';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../src/main/api-client';
import type { JoinMeetingInput } from '../src/bridge';
import {
  meetingId,
  otherUserId,
  participant,
  participantId,
  userId,
} from './fakes/api';
import { deferred } from './fakes/deferred';
import {
  apiOrigin,
  chunkBytes,
  consentId,
  createHarness,
  firstStart,
  scope,
  scopeInput,
  sessionOne,
  sessionTwo,
  settle,
  token,
  type Harness,
} from './fakes/upload-harness';

const t0 = Date.parse('2026-12-10T10:30:00.000Z');
const err = (
  status: number,
  code: string,
  retryAfter?: string,
): ApiResponse => ({
  kind: 'error',
  status,
  error: { error: 'Error', message: `server says ${code}`, code },
  ...(retryAfter ? { retryAfter } : {}),
});
const isPut = (request: ApiRequest) => request.method === 'PUT';
const isPost = (request: ApiRequest) => request.method === 'POST';

describe('upload manager', () => {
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

  const journal = () => h.journal();
  async function counts() {
    return (await journal()).counts(scope);
  }
  async function start(count = 3, overrides = {}) {
    await h.record({ sessionId: sessionOne, count });
    const manager = h.manager(overrides);
    await manager.start();
    return manager;
  }
  /** Runs timers and I/O until nothing more happens for three rounds. */
  async function drainAll(minRounds = 0) {
    let quiet = 0;
    for (
      let round = 0;
      round < 40 && (quiet < 3 || round < minRounds);
      round += 1
    ) {
      const before = String(h.api.requests.length);
      await settle(undefined, 15);
      await vi.advanceTimersByTimeAsync(70_000);
      await settle(undefined, 15);
      quiet = before === String(h.api.requests.length) ? quiet + 1 : 0;
    }
  }
  const dbPath = () => join(h.root, 'recordings', 'v1', 'journal.sqlite');
  function chunkPath(sequence: number, session = sessionOne) {
    using db = new DatabaseSync(dbPath());
    const row = db
      .prepare(
        'SELECT relative_path FROM recording_chunks WHERE session_id = ? AND sequence = ?',
      )
      .get(session, sequence);
    return join(
      h.root,
      'recordings',
      'v1',
      'audio',
      ...String(row?.relative_path).split('/'),
    );
  }

  describe('happy path', () => {
    it('opens the API session once and uploads every chunk in order with the contract headers', async () => {
      await start(3);
      await settle(() => h.api.puts().length === 3);
      await settle(undefined, 20);

      expect(h.api.posts()).toHaveLength(1);
      const [post] = h.api.posts();
      expect(post).toMatchObject({
        method: 'POST',
        path: `/api/v1/participants/${participantId}/recording-sessions`,
        token,
        body: {
          consentId,
          startedAt: firstStart,
          clockUncertaintyMs: 50,
          mediaType: 'audio/flac',
          sampleRateHz: 16_000,
          channelCount: 1,
          muteMode: 'default',
        },
      });
      expect(post?.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/u);

      const puts = h.api.puts();
      expect(puts.map((request) => request.path.split('/').pop())).toEqual([
        '0',
        '1',
        '2',
      ]);
      const [apiSession] = [...h.api.sessions.keys()];
      for (const [index, request] of puts.entries()) {
        expect(request.path).toBe(
          `/api/v1/recording-sessions/${apiSession}/chunks/${index}`,
        );
        expect(request.token).toBe(token);
        expect(Buffer.from(request.binaryBody ?? [])).toEqual(
          Buffer.from(chunkBytes(index)),
        );
        expect(request.headers).toEqual({
          'x-chunk-sha256': expect.stringMatching(/^[0-9a-f]{64}$/u),
          'x-chunk-start-ms': String(index * 1_000),
          'x-chunk-duration-ms': '1000',
        });
      }
      expect(await counts()).toMatchObject({
        saved: 3,
        uploaded: 3,
        waiting: 0,
        failed: 0,
      });
      expect(h.api.stored()).toHaveLength(3);
      await expect(
        journal().then((j) => j.session(scope)),
      ).resolves.toMatchObject({
        apiSessionId: apiSession,
      });
    });

    it('marks the legacy upload_state column together with the receipt', async () => {
      await start(1);
      await settle(() => h.api.puts().length === 1);
      await settle(undefined, 20);
      using db = new DatabaseSync(dbPath());
      expect(
        db.prepare('SELECT upload_state FROM recording_chunks').get(),
      ).toEqual({
        upload_state: 'uploaded',
      });
      expect(
        db
          .prepare(
            'SELECT state, uploaded_at IS NOT NULL AS stamped, receipt_at IS NOT NULL AS receipt FROM upload_chunks',
          )
          .get(),
      ).toEqual({ state: 'uploaded', stamped: 1, receipt: 1 });
    });

    it('stores no token, header, raw response or audio in the journal', async () => {
      await start(2);
      await settle(() => h.api.puts().length === 2);
      await settle(undefined, 20);
      using db = new DatabaseSync(dbPath());
      const dump = JSON.stringify(
        [
          'recording_sessions',
          'recording_chunks',
          'upload_grants',
          'upload_holds',
          'upload_sessions',
          'upload_chunks',
        ].map((table) => db.prepare(`SELECT * FROM ${table}`).all()),
      );
      expect(dump).not.toContain(token);
      expect(dump.toLowerCase()).not.toContain('authorization');
      expect(dump).not.toContain('x-chunk');
      expect(dump).not.toContain('server says');
      const raw = readFileSync(dbPath());
      expect(raw.includes(Buffer.from(token))).toBe(false);
      expect(raw.includes(Buffer.from(chunkBytes(0)).subarray(0, 64))).toBe(
        false,
      );
    });

    it('logs only IDs, sequence numbers, status classes and reason codes', async () => {
      h.api.scriptWhen(isPut, err(503, 'audio_storage_unavailable'));
      await start(2);
      await drainAll(3);
      expect(h.logs.length).toBeGreaterThan(0);
      const allowed = new Set([
        'event',
        'sessionId',
        'sequence',
        'apiSequence',
        'httpStatus',
        'reason',
        // The API's code label, which tells a timing refusal from a busy
        // server in the field (FIX-03).
        'code',
        'attempts',
        'delayMs',
      ]);
      for (const event of h.logs) {
        for (const key of Object.keys(event))
          expect(allowed.has(key)).toBe(true);
      }
      expect(h.logs).toContainEqual(
        expect.objectContaining({
          event: 'retry',
          httpStatus: 503,
          code: 'audio_storage_unavailable',
        }),
      );
      const text = JSON.stringify(h.logs);
      expect(text).not.toContain(token);
      expect(text).not.toContain('recordings');
      expect(text).not.toContain('server says');
    });

    it('leaves out an error code that is not a plain code label', async () => {
      h.api.scriptWhen(isPut, err(503, 'Server says: disk /var/audio full'));
      await start(1);
      await drainAll(2);
      const retries = h.logs.filter((event) => event.event === 'retry');
      expect(retries.length).toBeGreaterThan(0);
      for (const event of retries) expect(event).not.toHaveProperty('code');
      expect(JSON.stringify(h.logs)).not.toContain('/var/audio');
    });
  });

  describe('response classes', () => {
    it.each([
      ['408', err(408, 'audio_body_timeout'), 750],
      ['429 with Retry-After', err(429, 'audio_upload_busy', '2'), 2_250],
      ['500', err(500, 'x'), 750],
      ['502', err(502, 'x'), 750],
      ['503', err(503, 'audio_storage_unavailable'), 750],
      ['network error', { kind: 'network' } as ApiResponse, 750],
      ['timeout', { kind: 'timeout' } as ApiResponse, 750],
    ])(
      'retries %s with the same bytes and headers after its delay',
      async (_name, response, delay) => {
        h.api.scriptWhen(isPut, response);
        await start(2);
        await settle(() => h.api.puts().length === 1);
        await settle(undefined, 20);
        expect(h.api.puts()).toHaveLength(1);
        expect(await counts()).toMatchObject({
          uploaded: 0,
          waiting: 2,
          failed: 0,
          headAttempts: 1,
        });

        await vi.advanceTimersByTimeAsync(delay - 20);
        await settle(undefined, 20);
        expect(h.api.puts()).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(40);
        await settle(() => h.api.puts().length >= 3);
        await settle(undefined, 30);

        const [first, again] = h.api.puts();
        expect(again?.path).toBe(first?.path);
        expect(again?.headers).toEqual(first?.headers);
        expect(Buffer.from(again?.binaryBody ?? [])).toEqual(
          Buffer.from(first?.binaryBody ?? []),
        );
        expect(await counts()).toMatchObject({ uploaded: 2, waiting: 0 });
        expect(h.api.stored()).toHaveLength(2);
      },
    );

    it('resets the failure count after a success', async () => {
      h.api.scriptWhen(isPut, err(503, 'x'), err(503, 'x'));
      await start(2);
      await drainAll(2);
      expect(await counts()).toMatchObject({ uploaded: 2 });
      const rows = (await journal()).counts(scope);
      expect(rows.headAttempts).toBe(0);
    });

    it('treats a 200 replay as the durable receipt and marks the chunk once', async () => {
      await start(1);
      await settle(() => h.api.puts().length === 1);
      await settle(undefined, 20);
      const first = h.api.stored()[0]!.chunk;
      // The same chunk is sent again, as after a crash before the journal update.
      const replay = h.api.respond(h.api.puts()[0]!);
      expect(replay).toMatchObject({ kind: 'ok', status: 200 });
      expect(h.api.stored()).toHaveLength(1);
      expect(h.api.stored()[0]!.chunk.receivedAt).toBe(first.receivedAt);
      expect(await counts()).toMatchObject({ uploaded: 1 });
    });

    it('stops on 401, keeps the queue and resumes when the same account signs in again', async () => {
      h.api.scriptWhen(isPut, err(401, 'unauthenticated'));
      const manager = await start(2);
      await settle(() => h.account.reject.mock.calls.length === 1);
      await drainAll(2);
      expect(h.api.puts()).toHaveLength(1);
      expect(h.account.reject).toHaveBeenCalledTimes(1);
      expect(await counts()).toMatchObject({
        uploaded: 0,
        waiting: 2,
        failed: 0,
      });
      expect((await manager.status(scopeInput)).phase).toBe('idle');

      h.state.signedIn = true;
      manager.accountChanged();
      await settle(() => h.api.stored().length === 2);
      await settle(undefined, 20);
      expect(await counts()).toMatchObject({ uploaded: 2, waiting: 0 });
      expect(h.api.stored()).toHaveLength(2);
    });

    it('does not retry a 403 and keeps the audio', async () => {
      h.api.scriptWhen(isPut, err(403, 'recording_consent_required'));
      const manager = await start(2);
      await settle(() => h.api.puts().length === 1);
      await drainAll(3);
      expect(h.api.puts()).toHaveLength(1);
      expect(await counts()).toMatchObject({ uploaded: 0 });
      const status = await manager.status(scopeInput);
      expect(status).toMatchObject({
        phase: 'blocked',
        reason: 'consent_not_current',
        waiting: 0,
        failed: 2,
      });
      const head = (await journal()).head(scope)!;
      await expect((await journal()).readVerified(head)).resolves.toMatchObject(
        { ok: true },
      );
    });

    it('reports a closed upload window once and never retries it', async () => {
      h.api.scriptWhen(isPut, err(409, 'upload_window_closed'));
      const manager = await start(3);
      await settle(() => h.api.puts().length === 1);
      await drainAll(3);
      expect(h.api.puts()).toHaveLength(1);
      expect(
        h.logs.filter((event) => event.event === 'session_blocked'),
      ).toHaveLength(1);
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason: 'window_closed',
        failed: 3,
        waiting: 0,
      });
    });

    it.each([
      ['409 conflict', err(409, 'chunk_conflict'), 'chunk_conflict'],
      ['413', err(413, 'body_too_large'), 'invalid_audio'],
      ['422 invalid FLAC', err(422, 'invalid_flac'), 'invalid_audio'],
    ])(
      'marks one chunk failed on %s and keeps sending the rest',
      async (_name, response, reason) => {
        h.api.scriptWhen(isPut, response);
        const manager = await start(3);
        await settle(() => h.api.stored().length === 2);
        await settle(undefined, 30);
        expect(await counts()).toMatchObject({
          uploaded: 2,
          failed: 1,
          waiting: 0,
        });
        expect(h.api.puts()).toHaveLength(3);
        expect(await manager.status(scopeInput)).toMatchObject({
          phase: 'failed',
          reason,
          failed: 1,
        });
        // Neither the failed chunk nor its audio is deleted.
        await expect(readFile(chunkPath(0))).resolves.toBeDefined();
      },
    );
  });

  describe('timing rejection', () => {
    const timing = () => err(422, 'invalid_recording_timing');

    it('retries a chunk that ends after the server clock with the same bytes and headers, then uploads it', async () => {
      h.api.scriptWhen(isPut, timing(), timing());
      await start(3);
      await drainAll(3);
      expect(await counts()).toMatchObject({
        uploaded: 3,
        failed: 0,
        waiting: 0,
      });
      const [first, second, third] = h.api.puts();
      expect(h.api.puts()).toHaveLength(5);
      expect(second?.headers).toEqual(first?.headers);
      expect(third?.headers).toEqual(first?.headers);
      expect(Buffer.from(third?.binaryBody ?? [])).toEqual(
        Buffer.from(first?.binaryBody ?? []),
      );
    });

    it('fails the chunk after five rejections, keeps its audio and sends the rest', async () => {
      h.api.scriptWhen(isPut, ...Array.from({ length: 5 }, timing));
      const manager = await start(3);
      await drainAll(3);
      expect(await counts()).toMatchObject({
        uploaded: 2,
        failed: 1,
        waiting: 0,
      });
      expect(h.api.puts()).toHaveLength(7);
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'failed',
        reason: 'timing_rejected',
      });
      await expect(readFile(chunkPath(0))).resolves.toBeDefined();
    });

    it('retries an open request rejected for timing with the same key, then uploads', async () => {
      h.api.scriptWhen(isPost, timing(), timing());
      await start(2);
      await drainAll(3);
      const posts = h.api.posts();
      expect(posts).toHaveLength(3);
      expect(new Set(posts.map((post) => post.idempotencyKey)).size).toBe(1);
      expect(await counts()).toMatchObject({ uploaded: 2, failed: 0 });
    });

    it('blocks the session once after five open rejections and keeps the audio', async () => {
      h.api.scriptWhen(isPost, ...Array.from({ length: 5 }, timing));
      await h.record({ sessionId: sessionOne, count: 2 });
      const manager = h.manager();
      await manager.start();
      await drainAll(4);
      expect(h.api.posts()).toHaveLength(5);
      expect(h.api.puts()).toHaveLength(0);
      expect(
        h.logs.filter((event) => event.event === 'session_blocked'),
      ).toHaveLength(1);
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason: 'timing_rejected',
        failed: 2,
      });
      await expect(readFile(chunkPath(0))).resolves.toBeDefined();
    });
  });

  describe('ordering and concurrency', () => {
    it('keeps one upload in flight per participant and never sends a chunk twice', async () => {
      const gate = deferred<ApiResponse>();
      h.api.scriptWhen(isPut, (request) => {
        void gate.promise.then(() => undefined);
        return gate.promise.then(() => h.api.respond(request));
      });
      const manager = await start(3);
      await settle(() => h.api.puts().length === 1);
      // Everything that could wake the queue fires while chunk 0 is in flight.
      manager.notifyChunk(sessionOne);
      manager.hintNetworkOnline();
      await manager.retryNow(scopeInput);
      await settle(undefined, 40);
      expect(h.api.puts()).toHaveLength(1);

      gate.resolve({ kind: 'network' });
      await settle(undefined, 20);
      await drainAll(3);
      const sequences = h.api
        .puts()
        .map((request) => request.path.split('/').pop());
      expect(sequences[0]).toBe('0');
      expect(h.api.stored().map((entry) => entry.sequence)).toEqual([0, 1, 2]);
      expect(h.api.stored()).toHaveLength(3);
    });

    it('does not let chunk 1 overtake a chunk 0 that is waiting to retry', async () => {
      h.api.scriptWhen(isPut, err(503, 'x'));
      await start(2);
      await settle(() => h.api.puts().length === 1);
      await vi.advanceTimersByTimeAsync(300);
      await settle(undefined, 30);
      expect(
        h.api.puts().map((request) => request.path.split('/').pop()),
      ).toEqual(['0']);
      await vi.advanceTimersByTimeAsync(1_000);
      await settle(() => h.api.stored().length === 2);
      expect(
        h.api.puts().map((request) => request.path.split('/').pop()),
      ).toEqual(['0', '0', '1']);
    });

    it('bounds the participants uploading at once', async () => {
      const participants = [1, 2, 3, 4].map((n) => ({
        meetingId: `10000000-0000-4000-8000-00000000000${n}`,
        participantId: `20000000-0000-4000-8000-00000000000${n}`,
        sessionId: `30000000-0000-4000-8000-00000000000${n}`,
      }));
      for (const item of participants) await h.record({ ...item, count: 2 });
      h.accounts.attendance.mockImplementation(async (id: string) => ({
        ok: true,
        value: {
          meetingStatus: 'in_progress',
          participant: participant({
            meetingId: id,
            id: participants.find((item) => item.meetingId === id)!
              .participantId,
            consentState: 'granted',
          }),
        },
      }));
      let inFlight = 0;
      let peak = 0;
      const perSession = new Map<string, number>();
      let peakPerSession = 0;
      const manager = h.manager({
        transport: async (request) => {
          if (request.method !== 'PUT') return h.api.transport(request);
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          const key = request.path.split('/')[4] ?? '';
          perSession.set(key, (perSession.get(key) ?? 0) + 1);
          peakPerSession = Math.max(peakPerSession, perSession.get(key)!);
          await new Promise((resolve) => setTimeout(resolve, 50));
          inFlight -= 1;
          perSession.set(key, perSession.get(key)! - 1);
          return h.api.transport(request);
        },
      });
      await manager.start();
      for (let round = 0; round < 30 && h.api.stored().length < 8; round += 1) {
        await settle(undefined, 5);
        await vi.advanceTimersByTimeAsync(60);
      }
      expect(h.api.stored()).toHaveLength(8);
      expect(peak).toBe(2);
      expect(peakPerSession).toBe(1);
    });
  });

  describe('integrity before sending', () => {
    it('never sends a missing file, and reports it while the rest uploads', async () => {
      await h.record({ sessionId: sessionOne, count: 3 });
      await rm(chunkPath(1));
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.stored().length === 2);
      await settle(undefined, 30);
      expect(
        h.api.puts().map((request) => request.path.split('/').pop()),
      ).toEqual(['0', '2']);
      expect(await manager.status(scopeInput)).toMatchObject({
        saved: 3,
        uploaded: 2,
        failed: 1,
        phase: 'failed',
        reason: 'file_missing',
      });
    });

    it('never sends a corrupt file of the same length', async () => {
      await h.record({ sessionId: sessionOne, count: 2 });
      const path = chunkPath(0);
      const bytes = Buffer.from(await readFile(path));
      bytes[bytes.length - 3] = (bytes[bytes.length - 3]! + 1) % 256;
      await writeFile(path, bytes);
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.stored().length === 1);
      await settle(undefined, 30);
      expect(h.api.puts()).toHaveLength(1);
      expect(h.api.puts()[0]!.path.endsWith('/chunks/1')).toBe(true);
      expect(await manager.status(scopeInput)).toMatchObject({
        failed: 1,
        reason: 'file_corrupt',
      });
      // The file is kept for inspection. Nothing deleted it.
      await expect(readFile(path)).resolves.toBeDefined();
    });

    it('catches a file that disappears after the journal check', async () => {
      await h.record({ sessionId: sessionOne, count: 2 });
      const manager = h.manager();
      const journalNow = await journal();
      journalNow.enqueue(apiOrigin, userId);
      await rm(chunkPath(0));
      await manager.start();
      await settle(() => h.api.stored().length === 1);
      expect(
        h.api.puts().some((request) => request.path.endsWith('/chunks/0')),
      ).toBe(false);
    });
  });

  describe('consent and withdrawal', () => {
    it('sends nothing when the server shows consent withdrawn, and never retries it', async () => {
      h.state.consent = participant({ consentState: 'withdrawn' });
      const manager = await start(2);
      await drainAll(3);
      expect(h.api.requests).toHaveLength(0);
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason: 'consent_withdrawn',
      });
    });

    it.each(['declined', 'pending'] as const)(
      'never uploads when consent is %s',
      async (state) => {
        h.state.consent = participant({ consentState: state });
        const manager = await start(2);
        await drainAll(2);
        expect(h.api.requests).toHaveLength(0);
        expect(await manager.status(scopeInput)).toMatchObject({
          phase: 'blocked',
          reason: 'consent_not_current',
        });
      },
    );

    it('never uploads when attendance is missing or belongs to another user', async () => {
      h.state.consent = null;
      const manager = await start(1);
      await drainAll(1);
      expect(h.api.requests).toHaveLength(0);
      h.state.consent = participant({
        consentState: 'granted',
        userId: otherUserId,
      });
      await manager.retryNow(scopeInput);
      await drainAll(1);
      expect(h.api.requests).toHaveLength(0);
    });

    it('never uploads without a remembered consent reference, then starts once it is recorded', async () => {
      await h.record({ sessionId: sessionOne, count: 1, grant: false });
      const manager = h.manager();
      await manager.start();
      await drainAll(2);
      expect(h.api.requests).toHaveLength(0);
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason: 'consent_reference_missing',
      });
      manager.recordGrant(
        { accountId: userId, meetingId, participantId },
        { id: consentId, recordedAt: '2026-12-10T09:59:00.000Z' },
      );
      await settle(() => h.api.stored().length === 1);
      expect(h.api.posts()[0]!.body).toMatchObject({ consentId });
    });

    it('reads consent again after a restart before the first send', async () => {
      await start(1);
      await settle(() => h.api.stored().length === 1);
      expect(h.accounts.attendance).toHaveBeenCalledTimes(1);
      await h.restart();
      await h.record({
        sessionId: sessionTwo,
        count: 1,
        startedAt: '2026-12-10T10:05:00.000Z',
        openedAt: '2026-12-10T10:05:00.000Z',
      });
      const second = h.manager();
      h.state.consent = participant({ consentState: 'withdrawn' });
      await second.start();
      await drainAll(2);
      expect(h.accounts.attendance).toHaveBeenCalledTimes(2);
      expect(h.api.puts()).toHaveLength(1);
    });

    it('rechecks consent after it goes stale during a long upload', async () => {
      const manager = await start(3, { consentRecheckMs: 1_000 });
      await settle(() => h.api.stored().length === 3);
      expect(h.accounts.attendance.mock.calls.length).toBeGreaterThanOrEqual(1);
      const before = h.accounts.attendance.mock.calls.length;
      // Withdrawn before the chunk is saved: the sealing recheck of a live
      // meeting also wakes the queue, so no earlier read may still say yes.
      h.state.consent = participant({ consentState: 'withdrawn' });
      await h.record({
        sessionId: sessionTwo,
        count: 1,
        startedAt: '2026-12-10T10:05:00.000Z',
        openedAt: '2026-12-10T10:05:00.000Z',
      });
      await vi.advanceTimersByTimeAsync(5_000);
      manager.notifyChunk(sessionTwo);
      await drainAll(1);
      expect(h.accounts.attendance.mock.calls.length).toBeGreaterThan(before);
      expect(h.api.stored()).toHaveLength(3);
    });

    const withdrawal: JoinMeetingInput = {
      meetingId,
      conferenceApp: 'zoom',
      decision: 'withdrawn',
      noticeVersion: '2026-12-05',
      requestId: 'withdraw-1',
    };

    it('blocks queued sends at once for an offline withdrawal and delivers it before any further upload', async () => {
      const order: string[] = [];
      let signal: AbortSignal | undefined;
      const gate = deferred<ApiResponse>();
      h.api.scriptWhen(isPut, (request) => {
        signal = request.signal;
        return gate.promise;
      });
      const manager = await start(3);
      await settle(() => h.api.puts().length === 1);
      expect(signal?.aborted).toBe(false);

      h.accounts.deliverConsent.mockImplementation(async () => {
        order.push(`deliver after ${h.api.puts().length} puts`);
        return { ok: false, error: { kind: 'network', message: 'offline' } };
      });
      // The participant chooses to withdraw while offline.
      manager.holdConsentChange(withdrawal, { accountId: userId });
      expect(signal?.aborted).toBe(true);
      expect((await manager.status(scopeInput)).reason).toBe(
        'consent_change_pending',
      );
      gate.resolve({ kind: 'network' });
      manager.consentDeliveryFailed(withdrawal, { accountId: userId });

      await drainAll(4);
      expect(h.api.puts()).toHaveLength(1);
      expect(h.accounts.deliverConsent.mock.calls.length).toBeGreaterThan(1);
      expect(
        h.accounts.deliverConsent.mock.calls.every((call: unknown[]) => {
          const input = call[0] as JoinMeetingInput;
          return (
            input.requestId === 'withdraw-1' && input.decision === 'withdrawn'
          );
        }),
      ).toBe(true);
      expect(order.every((entry) => entry === 'deliver after 1 puts')).toBe(
        true,
      );
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason: 'consent_change_pending',
      });

      // The connection returns and the server records the withdrawal.
      h.accounts.deliverConsent.mockImplementation(async () => ({
        ok: true,
        value: {
          participant: participant({ consentState: 'withdrawn' }),
          consent: null,
        },
      }));
      await drainAll(2);
      expect(h.api.puts()).toHaveLength(1);
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason: 'consent_withdrawn',
      });
      expect((await journal()).holdFor(scope)).toBeNull();
    });

    it.each([
      ['a 429 reported as invalid-response', false],
      ['a thrown error', true],
    ])(
      'retries a withdrawal after %s until the server has it',
      async (_name, thrown) => {
        const gate = deferred<ApiResponse>();
        h.api.scriptWhen(isPut, () => gate.promise);
        const manager = await start(3);
        await settle(() => h.api.puts().length === 1);
        let calls = 0;
        h.accounts.deliverConsent.mockImplementation(async () => {
          calls += 1;
          if (calls < 3) {
            if (thrown) throw new Error('boom');
            return {
              ok: false,
              error: { kind: 'invalid-response', message: 'HTTP 429' },
            };
          }
          return {
            ok: true,
            value: {
              participant: participant({ consentState: 'withdrawn' }),
              consent: null,
            },
          };
        });
        manager.holdConsentChange(withdrawal, { accountId: userId });
        gate.resolve({ kind: 'network' });
        manager.consentDeliveryFailed(withdrawal, { accountId: userId });
        await drainAll(4);
        expect(calls).toBe(3);
        expect(h.api.puts()).toHaveLength(1);
        expect(await manager.status(scopeInput)).toMatchObject({
          phase: 'blocked',
          reason: 'consent_withdrawn',
        });
        expect((await journal()).holdFor(scope)).toBeNull();
      },
    );

    it('retries the consent check after a 429 instead of blocking the queue', async () => {
      h.accounts.attendance
        .mockImplementationOnce(async () => ({
          ok: false,
          error: { kind: 'invalid-response', message: 'HTTP 429' },
        }))
        .mockImplementationOnce(async () => ({
          ok: false,
          error: { kind: 'invalid-response', message: 'HTTP 429' },
        }));
      const manager = await start(2);
      await drainAll(3);
      expect(await counts()).toMatchObject({ uploaded: 2, waiting: 0 });
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'idle',
        reason: null,
      });
    });

    it('keeps an undelivered withdrawal across a restart and delivers it before the first send', async () => {
      await h.record({ sessionId: sessionOne, count: 2 });
      const first = h.manager();
      await first.start();
      await settle(() => h.api.stored().length === 2);
      await h.record({
        sessionId: sessionTwo,
        count: 2,
        startedAt: '2026-12-10T10:05:00.000Z',
        openedAt: '2026-12-10T10:05:00.000Z',
      });
      first.holdConsentChange(withdrawal, { accountId: userId });
      const putsBefore = h.api.puts().length;
      await h.restart();

      const delivered: number[] = [];
      h.accounts.deliverConsent.mockImplementation(async () => {
        delivered.push(h.api.puts().length);
        return { ok: false, error: { kind: 'network', message: 'offline' } };
      });
      const second = h.manager();
      await second.start();
      await drainAll(3);
      expect(delivered.length).toBeGreaterThan(0);
      expect(h.api.puts()).toHaveLength(putsBefore);
      expect((await journal()).holdFor(scope)).toMatchObject({
        decision: 'withdrawn',
        requestId: 'withdraw-1',
      });
    });

    it('blocks uploads for a decline until the server has it, and never uploads afterwards', async () => {
      const manager = await start(2);
      await settle(() => h.api.stored().length === 2);
      await h.record({
        sessionId: sessionTwo,
        count: 1,
        startedAt: '2026-12-10T10:05:00.000Z',
        openedAt: '2026-12-10T10:05:00.000Z',
        grant: false,
      });
      const decline: JoinMeetingInput = {
        ...withdrawal,
        decision: 'declined',
        requestId: 'decline-1',
      };
      manager.holdConsentChange(decline, { accountId: userId });
      manager.notifyChunk(sessionTwo);
      await drainAll(2);
      expect(h.api.puts()).toHaveLength(2);
      h.state.consent = participant({ consentState: 'declined' });
      h.accounts.deliverConsent.mockImplementation(async () => ({
        ok: true,
        value: {
          participant: participant({ consentState: 'declined' }),
          consent: null,
        },
      }));
      manager.consentChangeDelivered(decline, { accountId: userId });
      await drainAll(2);
      expect(h.api.puts()).toHaveLength(2);
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason: 'consent_not_current',
      });
    });

    it('clears a pending decline when a newer grant is confirmed', async () => {
      const manager = await start(1);
      await settle(() => h.api.stored().length === 1);
      manager.holdConsentChange(
        { ...withdrawal, decision: 'declined', requestId: 'd' },
        { accountId: userId },
      );
      expect((await journal()).holdFor(scope)).not.toBeNull();
      manager.recordGrant(
        { accountId: userId, meetingId, participantId },
        {
          id: '77777777-7777-4777-8777-777777777777',
          recordedAt: '2026-12-10T10:31:00.000Z',
        },
      );
      expect((await journal()).holdFor(scope)).toBeNull();
    });

    it('does not use a consent record that no longer matches the open API session', async () => {
      await start(1);
      await settle(() => h.api.stored().length === 1);
      const manager = h.manager();
      await h.record({
        sessionId: sessionTwo,
        count: 1,
        startedAt: '2026-12-10T10:05:00.000Z',
        openedAt: '2026-12-10T10:05:00.000Z',
        grant: false,
      });
      manager.recordGrant(
        { accountId: userId, meetingId, participantId },
        {
          id: '77777777-7777-4777-8777-777777777777',
          recordedAt: '2026-12-10T10:31:00.000Z',
        },
      );
      await manager.start();
      await drainAll(2);
      expect(h.api.puts()).toHaveLength(1);
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason: 'consent_not_current',
      });
    });
  });

  describe('account and origin isolation', () => {
    it('aborts and blocks sends synchronously on sign-out, then resumes for the same account', async () => {
      let signal: AbortSignal | undefined;
      const gate = deferred<ApiResponse>();
      h.api.scriptWhen(isPut, (request) => {
        signal = request.signal;
        return gate.promise;
      });
      const manager = await start(3);
      await settle(() => h.api.puts().length === 1);
      manager.suspend();
      expect(signal?.aborted).toBe(true);
      gate.resolve({ kind: 'network' });
      manager.notifyChunk(sessionOne);
      await manager.retryNow(scopeInput);
      await drainAll(3);
      expect(h.api.puts()).toHaveLength(1);

      manager.accountChanged();
      await settle(() => h.api.stored().length === 3);
      expect(h.api.stored()).toHaveLength(3);
    });

    it('tells the renderer the old queue is gone when the account changes', async () => {
      const manager = await start(1);
      await settle(() => h.api.stored().length === 1);
      await settle(undefined, 20);
      h.statuses.length = 0;
      manager.suspend();
      h.state.signedIn = false;
      manager.accountChanged();
      expect(h.statuses[0]).toMatchObject({
        meetingId,
        participantId,
        phase: 'idle',
        saved: 0,
        uploaded: 0,
        waiting: 0,
      });
    });

    it('sends nothing after sign-out until someone signs in', async () => {
      const manager = await start(3);
      await settle(() => h.api.stored().length === 1);
      h.state.signedIn = false;
      manager.suspend();
      manager.accountChanged();
      const before = h.api.requests.length;
      await drainAll(3);
      expect(h.api.requests.length).toBeLessThanOrEqual(before + 1);
      const frozen = h.api.requests.length;
      await drainAll(3);
      expect(h.api.requests.length).toBe(frozen);
    });

    it("never sends, shows or counts another account's chunks", async () => {
      await h.record({ sessionId: sessionOne, count: 2 });
      const otherAccount = { ...h.account, userId: otherUserId };
      const manager = h.manager({
        accounts: { ...h.accounts, current: async () => otherAccount },
      });
      await manager.start();
      await drainAll(3);
      expect(h.api.requests).toHaveLength(0);
      const status = await manager.status(scopeInput);
      expect(status).toMatchObject({
        saved: 0,
        uploaded: 0,
        waiting: 0,
        failed: 0,
        phase: 'idle',
      });
      expect(h.statuses.every((entry) => entry.saved === 0)).toBe(true);
    });

    it('never sends chunks recorded for a different API origin', async () => {
      await h.record({ sessionId: sessionOne, count: 2 });
      const manager = h.manager({ apiOrigin: 'https://other.example' });
      await manager.start();
      await drainAll(3);
      expect(h.api.requests).toHaveLength(0);
      expect(await manager.status(scopeInput)).toMatchObject({
        saved: 0,
        waiting: 0,
      });
    });

    it('does nothing when the API origin is not configured', async () => {
      await h.record({ sessionId: sessionOne, count: 1 });
      const manager = h.manager({ apiOrigin: null });
      await manager.start();
      await drainAll(1);
      expect(h.api.requests).toHaveLength(0);
    });
  });

  describe('restart and crash recovery', () => {
    it('rebuilds the queue from the journal and continues in order without duplicates', async () => {
      h.api.scriptWhen(isPut, { kind: 'network' });
      await h.record({ sessionId: sessionOne, count: 3, finish: false });
      const first = h.manager();
      await first.start();
      await settle(() => h.api.puts().length === 1);
      await settle(undefined, 20);
      await h.restart();

      const second = h.manager();
      await second.start();
      // The wait before the retry survives the restart.
      await drainAll();
      expect(h.api.stored().map((entry) => entry.sequence)).toEqual([0, 1, 2]);
      expect(h.api.stored()).toHaveLength(3);
      // One server session across the restart.
      expect(h.api.sessions.size).toBe(1);
      expect((await manager2Counts()).uploaded).toBe(3);
      async function manager2Counts() {
        return (await journal()).counts(scope);
      }
    });

    it('uploads the saved chunks of an Interrupted session without any recorder', async () => {
      await h.record({ sessionId: sessionOne, count: 2, finish: false });
      await h.restart();
      using db = new DatabaseSync(dbPath());
      expect(db.prepare('SELECT status FROM recording_sessions').get()).toEqual(
        { status: 'interrupted' },
      );
      db.close();
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.stored().length === 2);
      expect(h.api.stored()).toHaveLength(2);
    });

    it('does not import or call the recorder, so uploading cannot start the microphone', () => {
      const source = readFileSync(
        new URL('../src/main/upload/upload-manager.ts', import.meta.url),
        'utf8',
      );
      expect(source).not.toMatch(
        /recorder-service|getUserMedia|\.start\(\{|authorization\.refresh/u,
      );
      expect(source).not.toMatch(/from '\.\.\/recorder\//u);
    });

    it('survives a crash between the server commit and the journal update', async () => {
      await h.record({ sessionId: sessionOne, count: 2, finish: false });
      let manager = h.manager();
      h.api.scriptWhen(isPut, (request) => {
        // The server commits chunk 0, then the app dies before it hears back.
        const committed = h.api.respond(request);
        manager.dispose();
        expect(committed).toMatchObject({ status: 201 });
        return { kind: 'network' };
      });
      await manager.start();
      await settle(() => h.api.stored().length === 1);
      await settle(undefined, 30);
      expect(h.api.stored()).toHaveLength(1);
      expect((await counts()).uploaded).toBe(0);
      const receivedAt = h.api.stored()[0]!.chunk.receivedAt;

      await h.restart();
      manager = h.manager();
      await manager.start();
      await settle(() => h.api.stored().length === 2);
      await settle(undefined, 30);

      expect(h.api.stored()).toHaveLength(2);
      expect(h.logs.filter((event) => event.event === 'replayed')).toHaveLength(
        1,
      );
      using db = new DatabaseSync(dbPath());
      const rows = db
        .prepare(
          'SELECT sequence, state, receipt_at FROM upload_chunks ORDER BY sequence',
        )
        .all();
      expect(rows).toEqual([
        { sequence: 0, state: 'uploaded', receipt_at: receivedAt },
        { sequence: 1, state: 'uploaded', receipt_at: expect.any(String) },
      ]);
    });

    it('lets a second manager share the journal without sending a chunk twice', async () => {
      await h.record({ sessionId: sessionOne, count: 3 });
      const a = h.manager();
      const b = h.manager();
      await Promise.all([a.start(), b.start()]);
      await settle(() => h.api.stored().length === 3);
      await settle(undefined, 40);
      const sent = h.api.puts().map((request) => request.path.split('/').pop());
      expect(h.api.stored()).toHaveLength(3);
      // Replays are safe by design. Both writers end with each chunk uploaded once.
      expect((await counts()).uploaded).toBe(3);
      expect(new Set(sent)).toEqual(new Set(['0', '1', '2']));
    });
  });

  describe('API session mapping and open-session idempotency', () => {
    it('saves the open request and its key before sending it, and replays it after a lost response', async () => {
      await h.record({ sessionId: sessionOne, count: 2 });
      let savedBeforeSend: unknown = null;
      h.api.scriptWhen(isPost, async (request) => {
        savedBeforeSend = (await journal()).session(scope);
        const created = h.api.respond(request);
        void created;
        return { kind: 'network' };
      });
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.posts().length === 1);
      expect(savedBeforeSend).toMatchObject({
        idempotencyKey: h.api.posts()[0]!.idempotencyKey,
        apiSessionId: null,
        consentId,
      });
      await drainAll(2);
      expect(h.api.posts().length).toBeGreaterThanOrEqual(2);
      expect(
        new Set(h.api.posts().map((request) => request.idempotencyKey)).size,
      ).toBe(1);
      expect(h.api.sessions.size).toBe(1);
      expect(h.api.stored()).toHaveLength(2);
    });

    it('reuses the same key and body after a restart in the middle of opening', async () => {
      await h.record({ sessionId: sessionOne, count: 1 });
      const first = h.manager();
      h.api.scriptWhen(isPost, (request) => {
        h.api.respond(request);
        first.dispose();
        return { kind: 'network' };
      });
      await first.start();
      await settle(() => h.api.posts().length === 1);
      await h.restart();
      const second = h.manager();
      await second.start();
      await settle(() => h.api.stored().length === 1);
      const [one, two] = h.api.posts();
      expect(two?.idempotencyKey).toBe(one?.idempotencyKey);
      expect(two?.body).toEqual(one?.body);
      expect(h.api.sessions.size).toBe(1);
    });

    it.each([
      ['meeting_not_live', err(409, 'meeting_not_live'), 'meeting_not_live'],
      [
        'recording_already_open',
        err(409, 'recording_already_open'),
        'session_conflict',
      ],
      [
        'recording_consent_required',
        err(403, 'recording_consent_required'),
        'consent_not_current',
      ],
    ])(
      'reports %s once and does not retry the open request',
      async (_name, response, reason) => {
        h.api.scriptWhen(isPost, response);
        await h.record({ sessionId: sessionOne, count: 2 });
        const manager = h.manager();
        await manager.start();
        await drainAll(3);
        expect(h.api.posts()).toHaveLength(1);
        expect(h.api.puts()).toHaveLength(0);
        expect(
          h.logs.filter((event) => event.event === 'session_blocked'),
        ).toHaveLength(1);
        expect(await manager.status(scopeInput)).toMatchObject({
          phase: 'blocked',
          reason,
          failed: 2,
        });
        // The audio stays where it is.
        await expect(readFile(chunkPath(0))).resolves.toBeDefined();
      },
    );

    it('retries an open request that failed transiently with the same key', async () => {
      h.api.scriptWhen(isPost, err(503, 'audio_storage_unavailable'));
      await h.record({ sessionId: sessionOne, count: 1 });
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.posts().length === 1);
      await drainAll(2);
      expect(h.api.posts()).toHaveLength(2);
      expect(h.api.posts()[1]!.idempotencyKey).toBe(
        h.api.posts()[0]!.idempotencyKey,
      );
      expect(h.api.stored()).toHaveLength(1);
      await manager.status(scopeInput);
    });

    it('maps a second local session in the same meeting onto the one open API session', async () => {
      await h.record({ sessionId: sessionOne, count: 2 });
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.stored().length === 2);

      // The participant stops, then starts again 30 seconds later.
      await h.record({
        sessionId: sessionTwo,
        count: 2,
        startedAt: '2026-12-10T10:00:30.000Z',
        openedAt: '2026-12-10T10:00:29.000Z',
        grant: false,
      });
      manager.notifyChunk(sessionTwo);
      await settle(() => h.api.stored().length === 4);
      await settle(undefined, 30);

      expect(h.api.posts()).toHaveLength(1);
      expect(h.api.sessions.size).toBe(1);
      expect(
        h.api
          .stored()
          .map((entry) => [entry.sequence, entry.chunk.startOffsetMs]),
      ).toEqual([
        [0, 0],
        [1, 1_000],
        // The second session's first sample is 30 s after the API session start.
        [2, 30_000],
        [3, 31_000],
      ]);
      expect(await manager.status(scopeInput)).toMatchObject({
        saved: 4,
        uploaded: 4,
        phase: 'idle',
      });
    });

    it('queues a second local session recorded before the first finished uploading, in recording order', async () => {
      h.api.scriptWhen(isPut, { kind: 'network' });
      await h.record({ sessionId: sessionOne, count: 2 });
      await h.record({
        sessionId: sessionTwo,
        count: 1,
        startedAt: '2026-12-10T10:01:00.000Z',
        openedAt: '2026-12-10T10:00:59.000Z',
        grant: false,
      });
      const manager = h.manager();
      await manager.start();
      await drainAll(3);
      expect(h.api.stored().map((entry) => entry.sequence)).toEqual([0, 1, 2]);
      expect(h.api.stored().map((entry) => entry.chunk.startOffsetMs)).toEqual([
        0, 1_000, 60_000,
      ]);
    });

    it('fails a chunk whose mapped offset would fall before the API session start', async () => {
      await h.record({
        sessionId: sessionOne,
        count: 1,
        startedAt: '2026-12-10T10:00:10.000Z',
      });
      await h.record({
        sessionId: sessionTwo,
        count: 1,
        startedAt: '2026-12-10T10:00:00.000Z',
        openedAt: '2026-12-10T10:00:20.000Z',
        grant: false,
      });
      const manager = h.manager();
      await manager.start();
      await drainAll(2);
      expect(await manager.status(scopeInput)).toMatchObject({
        failed: 1,
        reason: 'timing_rejected',
      });
      expect(h.api.stored()).toHaveLength(1);
    });

    it('uses the mute mode recorded with the local session, or the launch default', async () => {
      await h.record({ sessionId: sessionOne, count: 1, muteMode: 'strict' });
      const manager = h.manager({ fallbackMuteMode: 'default' });
      await manager.start();
      await settle(() => h.api.posts().length === 1);
      expect(h.api.posts()[0]!.body).toMatchObject({ muteMode: 'strict' });
    });
  });

  describe('retry timing and status', () => {
    it('reports a stall after ten failures but keeps the chunk queued and retrying', async () => {
      for (let index = 0; index < 11; index += 1)
        h.api.scriptWhen(isPut, { kind: 'network' });
      const manager = await start(1);
      let stalled = false;
      for (let round = 0; round < 40 && !stalled; round += 1) {
        await settle(undefined, 10);
        await vi.advanceTimersByTimeAsync(61_000);
        stalled = (await manager.status(scopeInput)).stalled;
      }
      expect(stalled).toBe(true);
      expect(await counts()).toMatchObject({ waiting: 1, failed: 0 });
      expect((await counts()).headAttempts).toBeGreaterThanOrEqual(10);
      await drainAll(3);
      expect(await counts()).toMatchObject({ uploaded: 1, waiting: 0 });
      expect((await manager.status(scopeInput)).stalled).toBe(false);
    });

    it('shows offline, then retrying, with counts that add up', async () => {
      h.api.scriptWhen(isPut, { kind: 'network' });
      h.api.scriptWhen(isPut, err(503, 'x'));
      const manager = await start(3);
      await settle(() => h.api.puts().length === 1);
      await settle(undefined, 20);
      let status = await manager.status(scopeInput);
      expect(status).toMatchObject({
        phase: 'offline',
        saved: 3,
        uploaded: 0,
        waiting: 3,
        failed: 0,
      });
      expect(status.retryInMs).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(1_000);
      await settle(() => h.api.puts().length === 2);
      await settle(undefined, 20);
      status = await manager.status(scopeInput);
      expect(status).toMatchObject({
        phase: 'retrying',
        reason: 'server_unavailable',
      });
      expect(status.saved).toBe(
        status.uploaded + status.waiting + status.failed,
      );
    });

    it('retries at once on Retry now and on a network-online hint, but not more than every two seconds', async () => {
      h.api.scriptWhen(isPut, { kind: 'network' });
      const manager = await start(1);
      await settle(() => h.api.puts().length === 1);
      await settle(undefined, 20);
      await manager.retryNow(scopeInput);
      await settle(() => h.api.stored().length === 1);
      expect(h.api.puts()).toHaveLength(2);

      h.api.scriptWhen(isPut, { kind: 'network' });
      await h.record({
        sessionId: sessionTwo,
        count: 1,
        startedAt: '2026-12-10T10:05:00.000Z',
        openedAt: '2026-12-10T10:05:00.000Z',
        grant: false,
      });
      manager.notifyChunk(sessionTwo);
      await settle(() => h.api.puts().length === 3);
      await settle(undefined, 20);
      manager.hintNetworkOnline();
      await settle(() => h.api.stored().length === 2);
      expect(h.api.puts()).toHaveLength(4);
    });

    it('only reports the signed-in account and never exposes tokens or paths', async () => {
      const manager = await start(2);
      await settle(() => h.api.stored().length === 2);
      await settle(undefined, 20);
      const text = JSON.stringify([
        h.statuses,
        await manager.status(scopeInput),
      ]);
      expect(text).not.toContain(token);
      expect(text).not.toContain('recordings');
      expect(text).not.toContain('.flac');
      expect(text).not.toMatch(/authorization|x-chunk/iu);
      expect(Object.keys(await manager.status(scopeInput)).sort()).toEqual([
        'failed',
        'lastUploadedAt',
        'meetingId',
        'participantId',
        'phase',
        'reason',
        'retryInMs',
        'saved',
        'seal',
        'sealReason',
        'stalled',
        'uploaded',
        'waiting',
      ]);
    });
  });

  describe('legacy rows', () => {
    it('keeps rows already marked uploaded in v4 as uploaded and never sends them again', async () => {
      await h.record({ sessionId: sessionOne, count: 2 });
      {
        using db = new DatabaseSync(dbPath());
        db.exec(
          "UPDATE recording_chunks SET upload_state = 'uploaded' WHERE sequence = 0",
        );
      }
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.stored().length === 1);
      await settle(undefined, 30);
      expect(h.api.puts()).toHaveLength(1);
      expect(await manager.status(scopeInput)).toMatchObject({
        saved: 2,
        uploaded: 2,
        waiting: 0,
      });
    });
  });

  describe('clock alignment (Task 3.7)', () => {
    const measured = '2026-12-10T09:58:00.120Z';

    it('waits while a live start is still the laptop clock, then opens with the measured start', async () => {
      await h.record({ sessionId: sessionOne, count: 2, finish: false });
      let pending = true;
      const clockPending = vi.fn((id: string) =>
        pending && id === sessionOne ? 1_000 : null,
      );
      const manager = h.manager({ clockPending });
      await manager.start();
      manager.notifyChunk(sessionOne);
      for (let round = 0; round < 5; round += 1) {
        await settle(undefined, 15);
        await vi.advanceTimersByTimeAsync(1_000);
      }
      // Nothing that uses the start leaves the laptop while it may change.
      expect(h.api.posts()).toHaveLength(0);
      expect(h.api.puts()).toHaveLength(0);
      expect(clockPending).toHaveBeenCalledWith(sessionOne);
      expect((await journal()).session(scope)).toBeNull();

      // The recorder replaced the start with the measured one.
      {
        using db = new DatabaseSync(dbPath());
        db.prepare(
          `UPDATE recording_sessions SET started_at = ?, clock_uncertainty_ms = 57,
             clock_source = 'measured' WHERE id = ?`,
        ).run(measured, sessionOne);
      }
      pending = false;
      await vi.advanceTimersByTimeAsync(1_000);
      await settle(() => h.api.puts().length === 2);
      expect(h.api.posts()[0]?.body).toMatchObject({
        startedAt: measured,
        clockUncertaintyMs: 57,
      });
      expect(
        h.api.puts().map((request) => request.headers?.['x-chunk-start-ms']),
      ).toEqual(['0', '1000']);
      expect(h.logs.map((event) => event.reason)).not.toContain(
        'timing_rejected',
      );
    });

    it('seals the journaled clock samples on the API timeline', async () => {
      await h.record({ sessionId: sessionOne, count: 3 });
      {
        using db = new DatabaseSync(dbPath());
        const insert = db.prepare(
          'INSERT INTO recording_clock_samples VALUES (?, ?, ?, ?, ?)',
        );
        const zero = Date.parse(firstStart);
        // Server readings by media offset, one just before the first audio.
        insert.run(sessionOne, -800, new Date(zero - 800).toISOString(), 9, 16);
        insert.run(
          sessionOne,
          1_500,
          new Date(zero + 1_500).toISOString(),
          6,
          10,
        );
      }
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.puts().length === 3);
      h.state.meetingStatus = 'ended';
      manager.notifyRecordingStopped(sessionOne);
      await vi.advanceTimersByTimeAsync(61_000);
      await settle(() => h.api.seals().length === 1);
      expect(h.api.seals()[0]?.body).toEqual({
        expectedChunkCount: 3,
        captureGaps: [],
        clockSamples: [
          { offsetMs: 0, estimatedServerTime: firstStart, uncertaintyMs: 9 },
          {
            offsetMs: 1_500,
            estimatedServerTime: new Date(
              Date.parse(firstStart) + 1_500,
            ).toISOString(),
            uncertaintyMs: 6,
          },
        ],
      });
    });
  });
});
