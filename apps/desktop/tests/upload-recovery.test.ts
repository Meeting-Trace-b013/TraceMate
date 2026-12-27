/**
 * Recovery of recordings the server refused because of their times (REC-06)
 * and its idempotence (REC-07): the real journal and upload queue against a
 * fake API that judges sessions and chunks as the intake does.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  RecordingEvidence,
  RecordingFinalize,
} from '@tracemate/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../src/main/api-client';
import {
  apiError,
  meetingId,
  ok,
  otherUserId,
  participantId,
} from './fakes/api';
import { deferred } from './fakes/deferred';
import {
  consentId,
  createHarness,
  scope,
  scopeInput,
  sessionOne,
  sessionTwo,
  settle,
  sha,
  type Harness,
  type RecordOptions,
} from './fakes/upload-harness';

const laterConsent = '66666666-6666-4666-8666-000000000002';
/** When the Host pressed record, on the server's clock. */
const pressed = Date.parse('2026-12-10T10:00:00.000Z');
const at = (ms: number) => new Date(pressed + ms).toISOString();

const evidence = (
  over: Partial<RecordingEvidence> = {},
): RecordingEvidence => ({
  participantId,
  meetingId,
  meetingStartedAt: at(-600_000),
  meetingEndedAt: null,
  uploadsOpen: true,
  consentWindows: [{ consentId, grantedAt: at(-300_000), closedAt: null }],
  recordingWindows: [{ startedAt: at(0), stoppedAt: null }],
  ...over,
});
/** The participant consented just before the capture, as a late joiner does. */
const lateJoiner = (grantedMs: number) =>
  evidence({
    consentWindows: [{ consentId, grantedAt: at(grantedMs), closedAt: null }],
    recordingWindows: [{ startedAt: at(-60_000), stoppedAt: null }],
  });

const isCheck = (request: ApiRequest) =>
  request.path.endsWith('/recording-evidence');
const isPost = (request: ApiRequest) => request.method === 'POST';
const isPut = (request: ApiRequest) => request.method === 'PUT';

describe('recovery of refused recordings', () => {
  let h: Harness;

  beforeEach(async () => {
    vi.useFakeTimers({
      now: pressed + 30 * 60_000,
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
    h = await createHarness();
  });
  afterEach(async () => {
    await h.dispose();
    vi.useRealTimers();
  });

  const dbPath = () => join(h.root, 'recordings', 'v1', 'journal.sqlite');
  function read(sql: string, ...values: string[]) {
    using db = new DatabaseSync(dbPath(), { readOnly: true });
    return db.prepare(sql).all(...values);
  }
  const startOf = (id: string) =>
    read(
      'SELECT started_at, clock_uncertainty_ms FROM recording_sessions WHERE id = ?',
      id,
    )[0] as { started_at: string; clock_uncertainty_ms: number };
  /** Everything about the audio itself. None of it may ever change. */
  const audioOf = (id: string) =>
    read(
      `SELECT sequence, start_offset_ms, duration_ms, sample_count, byte_length,
         sha256, relative_path, file_state
       FROM recording_chunks WHERE session_id = ? ORDER BY sequence`,
      id,
    );
  async function filesOf(id: string) {
    const files = [];
    for (const row of audioOf(id))
      files.push(
        sha(
          await readFile(
            join(
              h.root,
              'recordings',
              'v1',
              'audio',
              ...String(row.relative_path).split('/'),
            ),
          ),
        ),
      );
    return files;
  }
  /** Runs timers and I/O until no request was made for a while. */
  async function drainAll() {
    for (let quiet = 0, round = 0; quiet < 3 && round < 40; round += 1) {
      const before = h.api.requests.length;
      await settle(undefined, 15);
      await vi.advanceTimersByTimeAsync(70_000);
      await settle(undefined, 15);
      quiet = before === h.api.requests.length ? quiet + 1 : 0;
    }
  }
  /** Resolves a call that needs timers and I/O to make progress. */
  async function done<T>(call: Promise<T>): Promise<T> {
    let finished = false;
    void call.finally(() => (finished = true));
    await settle(() => finished);
    return call;
  }

  /** A recording that the server refuses when it is first sent. */
  async function refused(
    server: RecordingEvidence,
    recording: Partial<RecordOptions> = {},
  ) {
    h.api.evidence = server;
    await h.record({
      sessionId: sessionOne,
      count: 3,
      startedAt: at(-30),
      clockUncertaintyMs: 54,
      clockSource: 'measured',
      ...recording,
    });
    const manager = h.manager();
    await manager.start();
    await drainAll();
    expect(h.api.sessions.size).toBe(0);
    expect((await manager.status(scopeInput)).phase).toBe('blocked');
    return manager;
  }

  function uploadedOnce(chunks: number) {
    expect(h.api.sessions.size).toBe(1);
    expect(h.api.stored().map((entry) => entry.sequence)).toEqual(
      Array.from({ length: chunks }, (_, index) => index),
    );
  }

  describe('an eligible recording', () => {
    it('that seemed to start before the Host’s press uploads after Retry now', async () => {
      const manager = await refused(evidence());
      expect(await manager.status(scopeInput)).toMatchObject({
        reason: 'recording_window_mismatch',
        recovery: 'available',
      });
      const audio = audioOf(sessionOne);
      const files = await filesOf(sessionOne);
      const [first] = h.api.posts();

      await done(manager.retryNow(scopeInput));
      await drainAll();

      uploadedOnce(3);
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'idle',
        uploaded: 3,
        failed: 0,
        recovery: 'none',
      });
      // The start is inside what was measured, and no earlier than the press.
      const body = h.api.posts().at(-1)!.body as {
        startedAt: string;
        clockUncertaintyMs: number;
      };
      const start = Date.parse(body.startedAt);
      expect(start - body.clockUncertaintyMs).toBe(pressed);
      expect(start + body.clockUncertaintyMs).toBeLessThanOrEqual(
        pressed - 30 + 54,
      );
      // One key for the whole life of the recording: it can open one session.
      expect(h.api.posts().at(-1)!.idempotencyKey).toBe(first!.idempotencyKey);
      // The audio, its counts and its order are the ones recorded.
      expect(audioOf(sessionOne)).toEqual(audio);
      expect(await filesOf(sessionOne)).toEqual(files);
      expect(h.api.stored().map(({ chunk }) => chunk.startOffsetMs)).toEqual([
        0, 1_000, 2_000,
      ]);
      expect(h.api.stored().map(({ chunk }) => chunk.sha256)).toEqual(files);
      // What the recorder first journaled is kept beside the correction.
      expect(read('SELECT * FROM recording_original_starts')).toMatchObject([
        {
          session_id: sessionOne,
          started_at: at(-30),
          clock_uncertainty_ms: 54,
          clock_source: 'measured',
        },
      ]);
    });

    it('takes its clock samples along, which place the audio for the speech worker', async () => {
      // Neighbours closer together than the correction is long.
      const samples = [-20, 0, 20, 900, 2_500].map((offsetMs) => ({
        offsetMs,
        serverTime: at(offsetMs - 30),
        uncertaintyMs: 3,
        rttMs: 4,
      }));
      const manager = await refused(evidence(), { clockSamples: samples });
      await done(manager.retryNow(scopeInput));
      await drainAll();
      uploadedOnce(3);

      const start = Date.parse(startOf(sessionOne).started_at);
      expect(start).toBeGreaterThanOrEqual(pressed);
      h.state.meetingStatus = 'ended';
      manager.notifyRecordingStopped(sessionOne);
      await drainAll();
      const { clockSamples } = h.api.seals().at(-1)!.body as RecordingFinalize;
      expect(clockSamples!.length).toBeGreaterThan(1);
      for (const sample of clockSamples!)
        expect(Date.parse(sample.estimatedServerTime) - sample.offsetMs).toBe(
          start,
        );
      // When each sample was taken stays as measured, and the shift is kept.
      const [original] = read('SELECT * FROM recording_original_starts');
      expect(original!.clock_samples_shifted_ms).toBe(start - (pressed - 30));
      expect(
        read(
          'SELECT * FROM recording_clock_samples WHERE session_id = ? ORDER BY offset_ms',
          sessionOne,
        ).map((row) => ({
          offsetMs:
            Number(row.offset_ms) + Number(original!.clock_samples_shifted_ms),
          serverTime: row.server_time,
          uncertaintyMs: row.uncertainty_ms,
          rttMs: row.rtt_ms,
        })),
      ).toEqual(samples);
    });

    it('whose bound reached back before the consent uploads after Retry now', async () => {
      const manager = await refused(lateJoiner(0), { startedAt: at(20) });
      expect((await manager.status(scopeInput)).reason).toBe('timing_rejected');
      await done(manager.retryNow(scopeInput));
      await drainAll();
      uploadedOnce(3);
      const { started_at, clock_uncertainty_ms } = startOf(sessionOne);
      expect(Date.parse(started_at) - clock_uncertainty_ms).toBe(pressed);
      expect(Date.parse(started_at) + clock_uncertainty_ms).toBeLessThanOrEqual(
        pressed + 74,
      );
    });

    it('dated by the laptop’s clock is dated by the server samples it journaled', async () => {
      // The laptop is 5 s behind. The samples say the audio began at 40 ms.
      const manager = await refused(evidence(), {
        startedAt: at(-4_960),
        clockUncertaintyMs: 1_050,
        clockSource: 'assumed',
        clockSamples: [
          { offsetMs: 900, serverTime: at(940), uncertaintyMs: 4, rttMs: 6 },
          {
            offsetMs: 1_900,
            serverTime: at(1_941),
            uncertaintyMs: 5,
            rttMs: 8,
          },
        ],
      });
      await done(manager.retryNow(scopeInput));
      await drainAll();
      uploadedOnce(3);
      const { started_at, clock_uncertainty_ms } = startOf(sessionOne);
      expect(
        Math.abs(Date.parse(started_at) - (pressed + 40)),
      ).toBeLessThanOrEqual(clock_uncertainty_ms);
      expect(clock_uncertainty_ms).toBeLessThanOrEqual(60);
    });

    it('keeps a later window at its own time and closes with one manifest', async () => {
      h.api.evidence = evidence({
        recordingWindows: [
          { startedAt: at(0), stoppedAt: at(10_000) },
          { startedAt: at(60_000), stoppedAt: null },
        ],
      });
      await h.record({
        sessionId: sessionTwo,
        count: 2,
        openedAt: at(60_000),
        startedAt: at(60_100),
        clockSource: 'measured',
      });
      const manager = await refused(h.api.evidence, { openedAt: at(-80) });
      await done(manager.retryNow(scopeInput));
      await drainAll();
      uploadedOnce(5);
      const zero = Date.parse(startOf(sessionOne).started_at);
      expect(startOf(sessionTwo).started_at).toBe(at(60_100));
      expect(h.api.stored().map(({ chunk }) => chunk.startOffsetMs)).toEqual([
        0,
        1_000,
        2_000,
        pressed + 60_100 - zero,
        pressed + 61_100 - zero,
      ]);

      h.state.meetingStatus = 'ended';
      manager.notifyRecordingStopped(sessionOne);
      await drainAll();
      expect(h.api.manifests.size).toBe(1);
      expect(h.api.seals().at(-1)!.body).toMatchObject({
        expectedChunkCount: 5,
      });
      expect((await manager.status(scopeInput)).seal).toBe('sealed');
    });

    it('uploads a later recording refused as a whole, without moving the others', async () => {
      h.api.evidence = evidence({
        recordingWindows: [
          { startedAt: at(0), stoppedAt: at(10_000) },
          { startedAt: at(60_000), stoppedAt: null },
        ],
      });
      await h.record({
        sessionId: sessionOne,
        count: 2,
        startedAt: at(100),
        openedAt: at(0),
        clockSource: 'measured',
      });
      await h.record({
        sessionId: sessionTwo,
        count: 1,
        startedAt: at(59_980),
        openedAt: at(59_900),
        clockUncertaintyMs: 54,
        clockSource: 'measured',
      });
      const manager = h.manager();
      await manager.start();
      await drainAll();
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'failed',
        uploaded: 2,
        failed: 1,
        recovery: 'available',
      });
      await done(manager.retryNow(scopeInput));
      await drainAll();
      uploadedOnce(3);
      expect(startOf(sessionOne).started_at).toBe(at(100));
      const moved = Date.parse(startOf(sessionTwo).started_at);
      expect(moved).toBeGreaterThanOrEqual(pressed + 60_000);
      expect(moved).toBeLessThanOrEqual(pressed + 60_034);
      expect(h.api.stored()[2]!.chunk.startOffsetMs).toBe(
        moved - pressed - 100,
      );
    });

    it('asks again, unchanged, once a permission it lacked is back', async () => {
      h.api.evidence = evidence();
      h.api.scriptWhen(isPost, apiError(403, 'forbidden'));
      await h.record({
        sessionId: sessionOne,
        count: 2,
        startedAt: at(100),
        clockSource: 'measured',
      });
      const manager = h.manager();
      await manager.start();
      await drainAll();
      expect((await manager.status(scopeInput)).reason).toBe('not_permitted');
      const before = startOf(sessionOne);
      await done(manager.retryNow(scopeInput));
      await drainAll();
      uploadedOnce(2);
      expect(startOf(sessionOne)).toEqual(before);
      expect(read('SELECT * FROM recording_original_starts')).toEqual([]);
    });
  });

  describe('a recording that stays blocked', () => {
    async function staysBlocked(
      server: RecordingEvidence,
      recording: Partial<RecordOptions>,
      reason: string,
    ) {
      const manager = await refused(server, recording);
      const start = startOf(sessionOne);
      const files = await filesOf(sessionOne);
      const posts = h.api.posts().length;
      await done(manager.retryNow(scopeInput));
      await drainAll();
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason,
        uploaded: 0,
        failed: files.length,
      });
      expect(h.api.posts()).toHaveLength(posts);
      expect(h.api.puts()).toEqual([]);
      // Nothing about it changed on this computer.
      expect(startOf(sessionOne)).toEqual(start);
      expect(await filesOf(sessionOne)).toEqual(files);
      expect(read('SELECT * FROM recording_original_starts')).toEqual([]);
      return manager;
    }

    it('was heard before the Host pressed record, by all it measured', async () => {
      const manager = await staysBlocked(
        evidence(),
        { startedAt: at(-200) },
        'timing_unverified',
      );
      expect((await manager.status(scopeInput)).recovery).toBe('none');
    });

    it('was heard before the consent, by all it measured', () =>
      staysBlocked(lateJoiner(0), { startedAt: at(-60) }, 'timing_unverified'));

    it('has only the laptop’s own clock to date it', () =>
      staysBlocked(
        evidence(),
        { clockUncertaintyMs: 1_050, clockSource: 'assumed' },
        'timing_unverified',
      ));

    it('has clock samples that contradict its measured start', () =>
      staysBlocked(
        evidence(),
        {
          clockSamples: [
            {
              offsetMs: 500,
              serverTime: at(4_000),
              uncertaintyMs: 4,
              rttMs: 6,
            },
          ],
        },
        'timing_unverified',
      ));

    it('could belong to two of the Host’s recordings', () =>
      staysBlocked(
        evidence({
          recordingWindows: [
            { startedAt: at(-60_000), stoppedAt: at(-40) },
            { startedAt: at(0), stoppedAt: null },
          ],
        }),
        {},
        'timing_unverified',
      ));

    it('names a consent the server does not have', () =>
      staysBlocked(
        evidence({
          consentWindows: [
            { consentId: laterConsent, grantedAt: at(-9_000), closedAt: null },
          ],
        }),
        {},
        'consent_not_covered',
      ));

    it('began after its consent was withdrawn', () =>
      staysBlocked(
        evidence({
          consentWindows: [
            { consentId, grantedAt: at(-9_000), closedAt: at(-5_000) },
          ],
        }),
        { startedAt: at(100) },
        'consent_not_covered',
      ));

    it('is past the upload window', () =>
      staysBlocked(
        evidence({ meetingEndedAt: at(60_000), uploadsOpen: false }),
        {},
        'window_closed',
      ));

    it('belongs to someone the server still refuses', async () => {
      const manager = await refused(evidence());
      h.api.scriptWhen(isCheck, apiError(403, 'forbidden'));
      await done(manager.retryNow(scopeInput));
      await drainAll();
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        recovery: 'refused',
      });
      expect(h.api.sessions.size).toBe(0);
      expect(startOf(sessionOne).started_at).toBe(at(-30));
    });

    it('is checked by a server that does not know the check', async () => {
      const manager = await refused(evidence());
      h.api.scriptWhen(isCheck, {
        kind: 'error',
        status: 404,
        error: { error: 'Not Found', message: 'Route not found.' },
      } as ApiResponse);
      await done(manager.retryNow(scopeInput));
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason: 'recording_window_mismatch',
        recovery: 'refused',
      });
    });

    it('gets an answer that names someone else or makes no sense', async () => {
      const manager = await refused(evidence());
      for (const body of [
        { ...evidence(), participantId: otherUserId },
        { ...evidence(), recordingWindows: [{ startedAt: 'yesterday' }] },
        null,
      ]) {
        h.api.scriptWhen(isCheck, ok(body));
        await done(manager.retryNow(scopeInput));
        expect((await manager.status(scopeInput)).phase).toBe('blocked');
      }
      expect(startOf(sessionOne).started_at).toBe(at(-30));
    });
  });

  describe('a partly uploaded recording', () => {
    it('is not moved once some of it has its place on the server', async () => {
      h.api.evidence = evidence({
        recordingWindows: [
          { startedAt: at(0), stoppedAt: at(10_000) },
          { startedAt: at(60_000), stoppedAt: null },
        ],
      });
      await h.record({
        sessionId: sessionOne,
        count: 1,
        startedAt: at(100),
        openedAt: at(0),
        clockSource: 'measured',
      });
      // Its first chunk seems to begin before the second press.
      await h.record({
        sessionId: sessionTwo,
        count: 3,
        startedAt: at(59_980),
        openedAt: at(59_900),
        clockUncertaintyMs: 54,
        clockSource: 'measured',
      });
      const manager = h.manager();
      await manager.start();
      await drainAll();
      const stored = h.api.stored();
      expect(stored.map((entry) => entry.sequence)).toEqual([0, 2, 3]);

      await done(manager.retryNow(scopeInput));
      await drainAll();
      // Moving it would lay it over the next chunk.
      expect(h.api.stored()).toEqual(stored);
      expect(startOf(sessionTwo).started_at).toBe(at(59_980));
      expect(await manager.status(scopeInput)).toMatchObject({
        phase: 'failed',
        reason: 'timing_unverified',
        failed: 1,
        recovery: 'none',
      });
    });

    it('goes on from the first missing chunk after an interrupted recovery', async () => {
      const manager = await refused(evidence());
      h.api.scriptWhen(
        (request) => isPut(request) && request.path.endsWith('/1'),
        { kind: 'network' },
      );
      await done(manager.retryNow(scopeInput));
      await settle(() => h.api.puts().length === 2);
      await h.restart();
      await h.manager().start();
      await drainAll();
      uploadedOnce(3);
      const sent = h.api.puts().map((request) => request.path.split('/').pop());
      expect(sent).toEqual(['0', '1', '1', '2']);
      expect(h.api.posts().filter((post) => post.body).length).toBe(2);
    });
  });

  it('closes a complete recording whose closing was refused, once the permission is back', async () => {
    h.api.evidence = evidence();
    h.state.meetingStatus = 'ended';
    h.api.scriptWhen(
      (request) => request.path.endsWith('/finalization'),
      apiError(403, 'forbidden'),
    );
    await h.record({
      sessionId: sessionOne,
      count: 3,
      startedAt: at(100),
      clockSource: 'measured',
    });
    const manager = h.manager();
    await manager.start();
    await drainAll();
    uploadedOnce(3);
    expect(await manager.status(scopeInput)).toMatchObject({
      seal: 'blocked',
      sealReason: 'not_permitted',
      recovery: 'available',
    });
    const [refusedBody] = h.api.seals().map(({ body }) => body);

    await done(manager.retryNow(scopeInput));
    await drainAll();

    expect(await manager.status(scopeInput)).toMatchObject({
      phase: 'idle',
      uploaded: 3,
      seal: 'sealed',
    });
    // The same manifest, and no chunk twice.
    expect(h.api.seals().at(-1)!.body).toEqual(refusedBody);
    expect(
      h.api.puts().filter(({ path }) => path.includes('/chunks/')),
    ).toHaveLength(3);
    expect(h.api.posts()).toHaveLength(1);
  });

  describe('repeated, interrupted and concurrent recovery (REC-07)', () => {
    it('runs one check and one upload however often Retry now is chosen', async () => {
      const manager = await refused(evidence());
      const posts = h.api.posts().length;
      await done(
        Promise.all(
          Array.from({ length: 6 }, () => manager.retryNow(scopeInput)),
        ),
      );
      await drainAll();
      await done(manager.retryNow(scopeInput));
      await drainAll();
      uploadedOnce(3);
      expect(h.api.checks()).toHaveLength(1);
      expect(h.api.posts()).toHaveLength(posts + 1);
      expect(h.api.puts()).toHaveLength(3);
      expect(read('SELECT * FROM recording_original_starts')).toHaveLength(1);
    });

    it('starts over after a restart before the check was answered', async () => {
      const manager = await refused(evidence());
      const answer = deferred<ApiResponse>();
      h.api.scriptWhen(isCheck, () => answer.promise);
      const call = manager.retryNow(scopeInput);
      await settle(() => h.api.checks().length === 1);
      await h.restart();
      answer.resolve(ok(evidence()));
      await done(call);
      expect(startOf(sessionOne).started_at).toBe(at(-30));

      const next = h.manager();
      await next.start();
      await drainAll();
      expect(h.api.sessions.size).toBe(0);
      await done(next.retryNow(scopeInput));
      await drainAll();
      uploadedOnce(3);
    });

    it('replays the corrected request when its answer was lost and the app restarted', async () => {
      const manager = await refused(evidence());
      const before = h.api.posts().length;
      h.api.scriptWhen(isPost, (request) => {
        h.api.respond(request);
        return { kind: 'network' };
      });
      await done(manager.retryNow(scopeInput));
      await settle(() => h.api.posts().length === before + 1);
      expect(h.api.sessions.size).toBe(1);
      await h.restart();
      await h.manager().start();
      await drainAll();
      uploadedOnce(3);
      const [corrected, replayed] = h.api.posts().slice(before);
      expect(replayed!.body).toEqual(corrected!.body);
      expect(replayed!.idempotencyKey).toBe(corrected!.idempotencyKey);
    });

    it('changes nothing without the network and finishes by itself when it is back', async () => {
      const manager = await refused(evidence());
      h.api.scriptWhen(isCheck, { kind: 'network' });
      expect(await done(manager.retryNow(scopeInput))).toMatchObject({
        phase: 'blocked',
        reason: 'recording_window_mismatch',
        recovery: 'unreachable',
      });
      expect(startOf(sessionOne).started_at).toBe(at(-30));
      await vi.advanceTimersByTimeAsync(0);
      manager.hintNetworkOnline();
      await drainAll();
      uploadedOnce(3);
    });

    it('tries the check again after a while when nothing says the network is back', async () => {
      const manager = await refused(evidence());
      h.api.scriptWhen(isCheck, { kind: 'network' }, apiError(503, 'busy'));
      await done(manager.retryNow(scopeInput));
      await drainAll();
      expect(h.api.checks()).toHaveLength(3);
      uploadedOnce(3);
    });

    it('changes nothing for an account that signed out during the check', async () => {
      const manager = await refused(evidence());
      const answer = deferred<ApiResponse>();
      h.api.scriptWhen(isCheck, () => answer.promise);
      const call = manager.retryNow(scopeInput);
      await settle(() => h.api.checks().length === 1);
      manager.suspend();
      h.state.signedIn = false;
      answer.resolve(ok(evidence()));
      await done(call);
      manager.accountChanged();
      await drainAll();
      expect(startOf(sessionOne).started_at).toBe(at(-30));
      expect(h.api.sessions.size).toBe(0);
    });

    it('leaves a recording alone while the microphone is still writing it', async () => {
      h.api.evidence = evidence();
      const writer = h.store.openSession({
        id: sessionOne,
        ...scope,
        openedAt: at(-80),
        chunkDurationMs: 1_000,
        consentId,
      });
      const chunk = (sequence: number) =>
        writer.writeChunk(
          {
            sequence,
            startOffsetMs: sequence * 1_000,
            durationMs: 1_000,
            sampleCount: 16_000,
            startedAt: at(-30),
            clockUncertaintyMs: 54,
            clockSource: 'measured',
          },
          new Uint8Array([sequence + 1]),
        );
      await chunk(0);
      const manager = h.manager();
      await manager.start();
      await drainAll();
      expect(await done(manager.retryNow(scopeInput))).toMatchObject({
        phase: 'blocked',
        recovery: 'recording',
      });
      // The recorder still writes with the start it began with.
      await expect(chunk(1)).resolves.toBeDefined();
      writer.finish(at(5_000), 'user');
      manager.notifyRecordingStopped(sessionOne);
      await drainAll();
      expect(h.api.sessions.size).toBe(0);
      await done(manager.retryNow(scopeInput));
      await drainAll();
      uploadedOnce(2);
    });

    it('offers the check for a recording an older version blocked with the wrong reason', async () => {
      const manager = await refused(evidence());
      manager.dispose();
      await h.store.close();
      {
        using db = new DatabaseSync(dbPath());
        db.exec(`UPDATE upload_sessions SET blocked_reason = 'not_permitted';
          DROP TABLE silent_attendances;
          DROP TABLE recording_original_starts; PRAGMA user_version = 11;`);
      }
      await h.restart();
      const next = h.manager();
      await next.start();
      await drainAll();
      // The old code did not say why, so no role is blamed.
      expect(await next.status(scopeInput)).toMatchObject({
        phase: 'blocked',
        reason: 'refused',
        recovery: 'available',
      });
      await done(next.retryNow(scopeInput));
      await drainAll();
      uploadedOnce(3);
    });
  });
});
