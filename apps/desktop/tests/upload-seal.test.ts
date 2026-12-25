/**
 * Sealing the recording manifest from the desktop (ADR 027 proposal 4): the
 * real journal and upload manager against the fake API of the queue tests.
 */
import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../src/main/api-client';
import { SealedRecordingError } from '../src/main/recorder/recording-store';
import { createRecorderService } from '../src/main/recorder/recorder-service';
import {
  meetingId,
  otherUserId,
  ownParticipant,
  participantId,
  userId,
} from './fakes/api';
import {
  apiOrigin,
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
const isSeal = (request: ApiRequest) => request.path.endsWith('/finalization');
const emptyManifest = (expectedChunkCount: number) => ({
  expectedChunkCount,
  captureGaps: [],
  clockSamples: [],
});

describe('sealing the recording manifest', () => {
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

  const dbPath = () => join(h.root, 'recordings', 'v1', 'journal.sqlite');
  function sql(statement: string, ...values: (string | number)[]) {
    using db = new DatabaseSync(dbPath());
    db.prepare(statement).run(...values);
  }
  function rows(table: string) {
    using db = new DatabaseSync(dbPath());
    return db.prepare(`SELECT * FROM ${table}`).all();
  }
  const manifestRow = () => rows('upload_manifests')[0];

  async function turn(ms = 0) {
    await settle(undefined, 20);
    await vi.advanceTimersByTimeAsync(ms);
    await settle(undefined, 20);
  }
  /** Records, starts the queue and waits for the chunks while still live. */
  async function uploaded(count = 3) {
    await h.record({ sessionId: sessionOne, count });
    const manager = h.manager();
    await manager.start();
    await settle(() => h.api.stored().length === count);
    await turn();
    return manager;
  }
  function openSecondSession(id = sessionTwo) {
    return h.store.openSession({
      id,
      apiOrigin,
      accountId: userId,
      meetingId,
      participantId,
      openedAt: '2026-12-10T10:05:00.000Z',
      chunkDurationMs: 1_000,
    });
  }
  const seal = async (manager: ReturnType<Harness['manager']>) =>
    (await manager.status(scopeInput)).seal;

  describe('when', () => {
    it('waits while the meeting is live, then seals once after it ends', async () => {
      const manager = await uploaded(3);
      await turn(61_000);
      await turn(61_000);
      expect(h.api.seals()).toHaveLength(0);
      expect(await seal(manager)).toBe('waiting');

      h.state.meetingStatus = 'ended';
      await turn(61_000);
      await settle(() => h.api.seals().length === 1);
      await turn();

      const [request] = h.api.seals();
      const [apiSessionId] = [...h.api.sessions.keys()];
      expect(request).toMatchObject({
        method: 'PUT',
        path: `/api/v1/recording-sessions/${apiSessionId}/finalization`,
        token,
      });
      expect(request?.body).toEqual(emptyManifest(3));
      expect(await seal(manager)).toBe('sealed');
      expect(manifestRow()).toMatchObject({
        api_session_id: apiSessionId,
        expected_chunk_count: 3,
        body: JSON.stringify(emptyManifest(3)),
        blocked_reason: null,
      });

      // Nothing is sent again, now or after a restart.
      await turn(120_000);
      await h.restart();
      const next = h.manager();
      await next.start();
      await turn(120_000);
      expect(h.api.seals()).toHaveLength(1);
      expect(await seal(next)).toBe('sealed');
    });

    it('asks about a live meeting once per recheck period', async () => {
      await uploaded(2);
      const before = h.accounts.attendance.mock.calls.length;
      for (let minute = 0; minute < 3; minute += 1) await turn(60_000);
      const calls = h.accounts.attendance.mock.calls.length - before;
      expect(calls).toBeGreaterThanOrEqual(2);
      expect(calls).toBeLessThanOrEqual(4);
    });

    it('seals as soon as a recording stops in an ended meeting, without waiting for the recheck', async () => {
      const manager = await uploaded(2);
      const writer = openSecondSession();
      h.state.meetingStatus = 'ended';
      manager.notifyChunk(sessionTwo);
      await turn(61_000);
      expect(h.api.seals()).toHaveLength(0);
      // Recording again is not yet "waiting to close".
      expect(await seal(manager)).toBe('none');

      writer.finish('2026-12-10T10:06:00.000Z', 'user');
      manager.notifyRecordingStopped(sessionTwo);
      await settle(() => h.api.seals().length === 1);
      expect(h.api.seals()[0]?.body).toEqual(emptyManifest(2));
    });

    it('seals at once when the server says the meeting changed (FR-011)', async () => {
      const manager = await uploaded(2);
      h.state.meetingStatus = 'ended';
      await turn(1_000);
      expect(h.api.seals()).toHaveLength(0);
      // Another meeting's change asks nothing.
      const calls = h.accounts.attendance.mock.calls.length;
      manager.meetingsChanged(otherUserId);
      await turn(1_000);
      expect(h.accounts.attendance.mock.calls).toHaveLength(calls);

      manager.meetingsChanged(meetingId);
      await settle(() => h.api.seals().length === 1);
      expect(await seal(manager)).toBe('sealed');
      // A sealed recording has nothing left to ask.
      const sealed = h.accounts.attendance.mock.calls.length;
      manager.meetingsChanged(null);
      await turn(1_000);
      expect(h.accounts.attendance.mock.calls).toHaveLength(sealed);
    });

    it('asks again after a reconnect, for every meeting', async () => {
      const manager = await uploaded(2);
      h.state.meetingStatus = 'ended';
      manager.meetingsChanged(null);
      await settle(() => h.api.seals().length === 1);
    });

    it('reads the meeting again when a recording stops, not a status read a moment ago', async () => {
      const manager = await uploaded(2);
      h.state.meetingStatus = 'ended';
      manager.notifyRecordingStopped(sessionOne);
      await settle(() => h.api.seals().length === 1);
      expect(h.api.seals()).toHaveLength(1);
    });

    it('waits while a chunk is still being written', async () => {
      const manager = await uploaded(2);
      sql(
        "UPDATE recording_chunks SET file_state = 'staged' WHERE session_id = ? AND sequence = 1",
        sessionOne,
      );
      h.state.meetingStatus = 'ended';
      await turn(61_000);
      await turn(61_000);
      expect(h.api.seals()).toHaveLength(0);
      sql("UPDATE recording_chunks SET file_state = 'available'");
      manager.notifyRecordingStopped(sessionOne);
      await settle(() => h.api.seals().length === 1);
    });

    it('seals a crash-recovered Interrupted session after the restart', async () => {
      await h.record({ sessionId: sessionOne, count: 2, finish: false });
      h.state.meetingStatus = 'ended';
      await h.restart();
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.seals().length === 1);
      await turn();
      expect(h.api.seals()[0]?.body).toEqual(emptyManifest(2));
      expect(await seal(manager)).toBe('sealed');
    });

    it('seals after a restart even when nothing is left to upload', async () => {
      await uploaded(2);
      await h.restart();
      h.state.meetingStatus = 'ended';
      await h.manager().start();
      await settle(() => h.api.seals().length === 1);
      expect(h.api.puts().filter((r) => !isSeal(r))).toHaveLength(2);
    });

    it('seals after the connection returns', async () => {
      const manager = await uploaded(2);
      h.state.meetingStatus = 'ended';
      h.accounts.attendance.mockResolvedValueOnce({
        ok: false,
        error: { kind: 'network', message: 'offline' },
      });
      manager.notifyRecordingStopped(sessionOne);
      await turn();
      expect(h.api.seals()).toHaveLength(0);
      expect(await seal(manager)).toBe('waiting');
      manager.hintNetworkOnline();
      await settle(() => h.api.seals().length === 1);
    });

    it('sends every chunk recorded across two local sessions first, and seals their gap', async () => {
      await h.record({ sessionId: sessionOne, count: 2 });
      await h.record({
        sessionId: sessionTwo,
        count: 1,
        startedAt: '2026-12-10T10:00:30.000Z',
        openedAt: '2026-12-10T10:00:30.000Z',
      });
      h.state.meetingStatus = 'ended';
      await h.manager().start();
      await settle(() => h.api.seals().length === 1);
      expect(h.api.seals()[0]?.body).toEqual({
        expectedChunkCount: 3,
        captureGaps: [
          { startOffsetMs: 2_000, endOffsetMs: 30_000, kind: 'paused' },
        ],
        clockSamples: [],
      });
      expect(h.api.requests.at(-1)?.path).toMatch(/finalization$/u);
    });

    it('counts a chunk whose file is gone, so the manifest tells what was recorded', async () => {
      await h.record({ sessionId: sessionOne, count: 3 });
      using db = new DatabaseSync(dbPath());
      const row = db
        .prepare(
          'SELECT relative_path FROM recording_chunks WHERE sequence = 1',
        )
        .get();
      await rm(
        join(
          h.root,
          'recordings',
          'v1',
          'audio',
          ...String(row?.relative_path).split('/'),
        ),
      );
      h.state.meetingStatus = 'ended';
      await h.manager().start();
      await settle(() => h.api.seals().length === 1);
      expect(h.api.seals()[0]?.body).toEqual(emptyManifest(3));
      expect(h.api.stored().map((entry) => entry.sequence)).toEqual([0, 2]);
    });

    it('seals a session whose upload window closed, with the chunks still missing', async () => {
      h.api.scriptWhen(
        (request) => request.path.endsWith('/chunks/1'),
        err(409, 'upload_window_closed'),
      );
      h.state.meetingStatus = 'ended';
      await h.record({ sessionId: sessionOne, count: 3 });
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.seals().length === 1);
      await turn();
      expect(h.api.seals()[0]?.body).toEqual(emptyManifest(3));
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason: 'window_closed',
        seal: 'sealed',
      });
    });
  });

  describe('retries and replays', () => {
    async function endedMeeting() {
      const manager = await uploaded(2);
      h.state.meetingStatus = 'ended';
      return manager;
    }

    it('keeps one sealed session when the response is lost after the server committed', async () => {
      const manager = await endedMeeting();
      h.api.scriptWhen(isSeal, (request) => {
        h.api.respond(request);
        return { kind: 'network' };
      });
      manager.notifyRecordingStopped(sessionOne);
      await settle(() => h.api.seals().length === 1);
      await turn();
      expect(manifestRow()).toMatchObject({
        sealed_at: null,
        attempts: 1,
        last_error: 'offline',
      });
      expect(await seal(manager)).toBe('waiting');

      await turn(2_000);
      await settle(() => h.api.seals().length === 2);
      await turn();
      const [first, second] = h.api.seals();
      expect(JSON.stringify(second?.body)).toBe(JSON.stringify(first?.body));
      expect(h.api.manifests.size).toBe(1);
      expect(await seal(manager)).toBe('sealed');
    });

    it('sends the stored body again after a crash before the journal update', async () => {
      const manager = await endedMeeting();
      h.api.scriptWhen(isSeal, (request) => {
        h.api.respond(request);
        return { kind: 'network' };
      });
      manager.notifyRecordingStopped(sessionOne);
      await settle(() => h.api.seals().length === 1);
      await turn();
      const stored = manifestRow()?.body;

      await h.restart();
      // Whatever the journal would compute now, the stored bytes are sent.
      sql('UPDATE recording_chunks SET start_offset_ms = 90000');
      sql('UPDATE upload_manifests SET next_attempt_at = NULL');
      const next = h.manager();
      await next.start();
      await settle(() => h.api.seals().length === 2);
      await turn();
      expect(JSON.stringify(h.api.seals()[1]?.body)).toBe(stored);
      expect(await seal(next)).toBe('sealed');
    });

    it.each([
      ['408', err(408, 'audio_body_timeout'), 750],
      ['429 with Retry-After', err(429, 'rate_limited', '2'), 2_250],
      ['500', err(500, 'x'), 750],
      ['503', err(503, 'audio_storage_unavailable'), 750],
      ['a timeout', { kind: 'timeout' } as ApiResponse, 750],
      ['a lost connection', { kind: 'network' } as ApiResponse, 750],
    ])('retries %s after its delay', async (_name, response, delay) => {
      const manager = await endedMeeting();
      h.api.scriptWhen(isSeal, response);
      manager.notifyRecordingStopped(sessionOne);
      await settle(() => h.api.seals().length === 1);
      await turn(delay - 20);
      expect(h.api.seals()).toHaveLength(1);
      await turn(40);
      await settle(() => h.api.seals().length === 2);
      await turn();
      expect(await seal(manager)).toBe('sealed');
    });

    it('stops on 401 and seals after the same account signs in again', async () => {
      const manager = await endedMeeting();
      h.api.scriptWhen(isSeal, err(401, 'unauthorized'));
      manager.notifyRecordingStopped(sessionOne);
      await settle(() => h.api.seals().length === 1);
      await turn(120_000);
      expect(h.api.seals()).toHaveLength(1);
      expect(h.account.reject).toHaveBeenCalledTimes(1);

      h.state.signedIn = true;
      manager.accountChanged();
      await settle(() => h.api.seals().length === 2);
      await turn();
      expect(await seal(manager)).toBe('sealed');
    });

    it.each([
      ['403 consent', err(403, 'recording_consent_required')],
      ['403 other', err(403, 'forbidden')],
      ['404', err(404, 'recording_not_found')],
      ['409 conflict', err(409, 'recording_manifest_conflict')],
      ['400', err(400, 'invalid_input')],
      ['413', err(413, 'body_too_large')],
      ['415', err(415, 'unsupported_media_type')],
      ['422', err(422, 'invalid_input')],
    ])('blocks on %s for good and keeps the audio', async (name, response) => {
      const manager = await endedMeeting();
      h.api.scriptWhen(isSeal, response);
      manager.notifyRecordingStopped(sessionOne);
      await settle(() => h.api.seals().length === 1);
      await turn(120_000);
      manager.hintNetworkOnline();
      await manager.retryNow(scopeInput);
      await turn(120_000);
      await h.restart();
      const next = h.manager();
      await next.start();
      await turn(120_000);
      expect(h.api.seals()).toHaveLength(1);

      // The server no longer refuses a seal for consent (ADR 037, FEAT-03):
      // that code now names one chunk outside every consent window, so on a
      // seal it is a plain refusal that leaves the upload session alone.
      const reason = {
        '403 other': 'not_permitted',
        '404': 'session_unknown',
        '409 conflict': 'manifest_conflict',
      }[name];
      expect(await next.status(scopeInput)).toMatchObject({
        seal: 'blocked',
        sealReason: reason ?? 'rejected',
        // Every chunk is on the server, so uploading itself is not blocked.
        phase: 'idle',
        uploaded: 2,
        failed: 0,
      });
      // Only a refusal that would stop chunks too ends the upload session.
      expect((await h.journal()).session(scope)?.blockedReason).toBe(
        name === '403 other' || name === '404' ? reason : null,
      );
      for (const row of rows('recording_chunks')) {
        await expect(
          stat(
            join(
              h.root,
              'recordings',
              'v1',
              'audio',
              ...String(row.relative_path).split('/'),
            ),
          ),
        ).resolves.toBeTruthy();
      }
    });

    /** Ends the meeting with chunks 1 and 2 still waiting when the seal goes. */
    async function refusedWithChunksQueued(response: ApiResponse) {
      h.api.scriptWhen(
        (request) => request.path.endsWith('/chunks/1'),
        err(503, 'audio_storage_unavailable'),
      );
      h.api.scriptWhen(isSeal, response);
      h.state.meetingStatus = 'ended';
      await h.record({ sessionId: sessionOne, count: 3 });
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.seals().length === 1);
      await settle(undefined, 20);
      expect(h.api.stored()).toHaveLength(1);
      return manager;
    }

    it.each([
      ['409 conflict', err(409, 'recording_manifest_conflict')],
      ['409 other', err(409, 'something_else')],
      ['400', err(400, 'invalid_input')],
      ['413', err(413, 'body_too_large')],
      ['415', err(415, 'unsupported_media_type')],
      ['422', err(422, 'invalid_input')],
      ['418', err(418, 'teapot')],
    ])(
      'keeps uploading the queued chunks after %s, and never seals again',
      async (name, response) => {
        const sealReason =
          name === '409 conflict' ? 'manifest_conflict' : 'rejected';
        const manager = await refusedWithChunksQueued(response);
        const refused = await manager.status(scopeInput);
        expect(refused).toMatchObject({
          seal: 'blocked',
          sealReason,
          uploaded: 1,
          waiting: 2,
          failed: 0,
        });
        expect(refused.phase).not.toBe('blocked');

        await turn(2_000);
        await settle(() => h.api.stored().length === 3);
        await turn(120_000);
        manager.hintNetworkOnline();
        await manager.retryNow(scopeInput);
        await turn(120_000);
        await h.restart();
        const next = h.manager();
        await next.start();
        await turn(120_000);

        expect(h.api.stored().map((entry) => entry.sequence)).toEqual([
          0, 1, 2,
        ]);
        expect(h.api.seals()).toHaveLength(1);
        expect(await next.status(scopeInput)).toMatchObject({
          seal: 'blocked',
          sealReason,
          phase: 'idle',
          uploaded: 3,
          waiting: 0,
          failed: 0,
        });
        expect((await h.journal()).session(scope)?.blockedReason).toBeNull();
        // The stored manifest still closes the recording to new audio.
        expect(() => openSecondSession()).toThrow(SealedRecordingError);
      },
    );

    it.each([
      ['403', err(403, 'forbidden'), 'not_permitted'],
      ['404', err(404, 'recording_not_found'), 'session_unknown'],
    ])(
      'stops the queued chunks too after %s',
      async (_name, response, reason) => {
        const manager = await refusedWithChunksQueued(response);
        await turn(120_000);
        expect(h.api.stored()).toHaveLength(1);
        expect(await manager.status(scopeInput)).toMatchObject({
          seal: 'blocked',
          sealReason: reason,
          phase: 'blocked',
          reason,
          uploaded: 1,
          waiting: 0,
          failed: 2,
        });
      },
    );

    it('treats a 200 that does not describe this seal as not yet sealed', async () => {
      const manager = await endedMeeting();
      h.api.scriptWhen(isSeal, {
        kind: 'ok',
        status: 200,
        body: { session: { id: 'other', status: 'open' } },
      } as ApiResponse);
      manager.notifyRecordingStopped(sessionOne);
      await settle(() => h.api.seals().length === 1);
      await turn();
      expect(await seal(manager)).toBe('waiting');
      await turn(2_000);
      await settle(() => h.api.seals().length === 2);
    });

    it('logs only IDs, counts, codes and times', async () => {
      const manager = await endedMeeting();
      h.api.scriptWhen(isSeal, err(503, 'audio_storage_unavailable'));
      manager.notifyRecordingStopped(sessionOne);
      await settle(() => h.api.seals().length === 1);
      await turn(2_000);
      await settle(() => h.api.seals().length === 2);
      await turn();
      const sealLogs = h.logs.filter((event) => event.event.startsWith('seal'));
      expect(sealLogs.map((event) => event.event)).toEqual([
        'seal_retry',
        'sealed',
      ]);
      const allowed = new Set([
        'event',
        'apiSessionId',
        'expectedChunkCount',
        'gapCount',
        'httpStatus',
        'reason',
        'attempts',
        'delayMs',
      ]);
      for (const event of sealLogs) {
        for (const key of Object.keys(event))
          expect(allowed.has(key)).toBe(true);
      }
      expect(JSON.stringify(sealLogs)).not.toContain(token);
      const dump = JSON.stringify(rows('upload_manifests'));
      expect(dump).not.toContain(token);
      expect(dump).not.toContain('server says');
    });
  });

  describe('outside_recording_manifest', () => {
    it('fails that chunk only, keeps its audio and sends the later ones', async () => {
      h.api.scriptWhen(
        (request) => request.path.endsWith('/chunks/1'),
        err(409, 'outside_recording_manifest'),
      );
      await h.record({ sessionId: sessionOne, count: 3 });
      const manager = h.manager();
      await manager.start();
      await settle(() => h.api.stored().length === 2);
      await turn(120_000);
      expect(h.api.stored().map((entry) => entry.sequence)).toEqual([0, 2]);
      expect(
        h.api.puts().filter((r) => r.path.endsWith('/chunks/1')),
      ).toHaveLength(1);
      expect(await manager.status(scopeInput)).toMatchObject({
        uploaded: 2,
        failed: 1,
        waiting: 0,
        phase: 'failed',
        reason: 'outside_recording_manifest',
      });
      expect((await h.journal()).session(scope)?.blockedReason).toBeNull();
      const [, second] = rows('recording_chunks');
      expect(second?.file_state).toBe('available');
    });
  });

  describe('consent at the end (ADR 037, FEAT-03)', () => {
    it.each(['withdrawn', 'declined', 'pending'] as const)(
      'seals the audio recorded under consent when the server now shows %s',
      async (consentState) => {
        // Audio recorded before a withdrawal is kept and processed (C4): the
        // recording still closes.
        const manager = await uploaded(2);
        h.state.consent = ownParticipant({ consentState });
        h.state.meetingStatus = 'ended';
        manager.notifyRecordingStopped(sessionOne);
        await turn(120_000);
        expect(h.api.seals()).toHaveLength(1);
        expect(await seal(manager)).toBe('sealed');
      },
    );
  });

  describe('never sealed', () => {
    it('when the server no longer shows the participant', async () => {
      const manager = await uploaded(2);
      h.state.consent = null;
      h.state.meetingStatus = 'ended';
      manager.notifyRecordingStopped(sessionOne);
      await turn(120_000);
      expect(h.api.seals()).toHaveLength(0);
      expect(rows('upload_manifests')).toHaveLength(0);
    });

    it('without an API session: offline for the whole meeting', async () => {
      h.api.scriptWhen(
        (request) => request.method === 'POST',
        ...Array.from({ length: 30 }, () => ({ kind: 'network' }) as const),
      );
      h.state.meetingStatus = 'ended';
      await h.record({ sessionId: sessionOne, count: 2 });
      const manager = h.manager();
      await manager.start();
      await turn(1_000);
      await turn(5_000);
      expect(h.api.seals()).toHaveLength(0);
      expect(rows('upload_manifests')).toHaveLength(0);
      expect(await manager.status(scopeInput)).toMatchObject({
        seal: 'none',
        waiting: 2,
      });
    });

    it('while signed out, and resumes for the same account', async () => {
      const manager = await uploaded(2);
      h.state.meetingStatus = 'ended';
      manager.suspend();
      h.state.signedIn = false;
      manager.accountChanged();
      await turn(120_000);
      manager.notifyRecordingStopped(sessionOne);
      await turn(120_000);
      expect(h.api.seals()).toHaveLength(0);

      h.state.signedIn = true;
      manager.suspend();
      manager.accountChanged();
      await settle(() => h.api.seals().length === 1);
    });

    it("by another account, and another account's session is left alone", async () => {
      await uploaded(2);
      await h.restart();
      h.state.meetingStatus = 'ended';
      h.account.userId = otherUserId;
      const manager = h.manager();
      await manager.start();
      await turn(120_000);
      expect(h.api.seals()).toHaveLength(0);
      expect(
        (await h.journal()).unsealedScopes(apiOrigin, otherUserId),
      ).toEqual([]);
      h.account.userId = userId;
      manager.accountChanged();
      await settle(() => h.api.seals().length === 1);
    });

    it('for a session recorded against another API origin', async () => {
      await uploaded(2);
      await h.restart();
      h.state.meetingStatus = 'ended';
      const manager = h.manager({ apiOrigin: 'https://other.example' });
      await manager.start();
      await turn(120_000);
      expect(h.api.seals()).toHaveLength(0);
    });
  });

  describe('a sealed session takes nothing new', () => {
    async function sealed() {
      const manager = await uploaded(2);
      h.state.meetingStatus = 'ended';
      manager.notifyRecordingStopped(sessionOne);
      await settle(() => h.api.seals().length === 1);
      await turn();
      return manager;
    }

    it('refuses to open another local recording for it', async () => {
      await sealed();
      expect(() => openSecondSession()).toThrow(SealedRecordingError);
      expect(rows('recording_sessions')).toHaveLength(1);
    });

    it('tells the participant and records nothing', async () => {
      await sealed();
      const identity = Object.freeze({
        apiOrigin,
        accountId: userId,
        meetingId,
        participantId,
      });
      const recorder = createRecorderService({
        store: h.store,
        authorization: {
          refresh: async () => ({ ok: true, value: identity }),
          currentIdentity: () => identity,
        } as never,
        chunkDuration: { ok: true, value: 1_000 },
        now: () => Date.parse(firstStart),
        newSessionId: () => sessionTwo,
      });
      const result = await recorder.start({
        participantId,
        deviceId: 'default',
      });
      expect(result).toEqual({
        ok: false,
        error: {
          kind: 'conflict',
          message:
            'Your recording for this meeting is already closed, so new audio could not be uploaded. Nothing was recorded.',
        },
      });
      expect(recorder.snapshot().status).toBe('idle');
      expect(rows('recording_sessions')).toHaveLength(1);
    });

    it('gives no API sequence to a chunk that appears afterwards', async () => {
      await sealed();
      sql(
        `INSERT INTO recording_chunks
           SELECT session_id, 9, 9000, duration_ms, sample_count, captured_at,
                  staged_at, 'late.flac', byte_length, sha256, 'available', 'pending'
           FROM recording_chunks WHERE sequence = 0`,
      );
      expect((await h.journal()).enqueue(apiOrigin, userId)).toBe(0);
      expect(rows('upload_chunks')).toHaveLength(2);
    });

    it('still refuses after a restart', async () => {
      await sealed();
      await h.restart();
      expect(() => openSecondSession()).toThrow(SealedRecordingError);
    });
  });
});
