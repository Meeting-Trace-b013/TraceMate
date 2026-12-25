/**
 * FIX-03 end to end: the real recorder writing to a real journal, the real
 * upload queue sending it, and a fake API that refuses any chunk ending after
 * the meeting end, as the API's intake does. The leader ends the meeting
 * mid-chunk and this remote desktop sees it a poll later.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwnAttendance } from '@tracemate/contracts';
import { stopRecordingChannel } from '../src/bridge';
import type { ApiRequest, ApiResponse } from '../src/main/api-client';
import {
  meetingEndSource,
  userStopEndSource,
} from '../src/main/recorder/meeting-end';
import { createRecorderHandlers } from '../src/main/recorder/recorder-ipc';
import {
  createRecorderService,
  type CaptureEndReport,
  type RecorderClock,
} from '../src/main/recorder/recorder-service';
import { meetingId, ownParticipant, participantId, userId } from './fakes/api';
import { tone } from './fakes/audio';
import {
  apiOrigin,
  consentId,
  createHarness,
  firstStart,
  scope,
  scopeInput,
  sessionOne,
  settle,
  type Harness,
} from './fakes/upload-harness';

const identity = Object.freeze({
  apiOrigin,
  accountId: userId,
  meetingId,
  participantId,
});
const serverBase = Date.parse(firstStart);
/** Clock bound 20 ms plus half the 100 ms delivery bound. */
const startBoundMs = 70;
const clock: RecorderClock = {
  estimate: (mono) => ({ serverTimeMs: serverBase + mono, uncertaintyMs: 20 }),
  samples: () => [],
  onSample: () => () => undefined,
};

async function meeting(
  h: Harness,
  options: {
    /** The FIX-03 behavior; false replays the field failure. */
    fixed: boolean;
    endOffsetMs: number;
    observedAfterMs: number;
    /** How this desktop learns of it. Default: the poll sees the meeting end. */
    stoppedBy?: 'host-stop' | 'window';
    transport?: (request: ApiRequest) => ApiResponse | null;
  },
) {
  let mono = 0;
  const reports: CaptureEndReport[] = [];
  const recorder = createRecorderService({
    store: h.store,
    authorization: {
      refresh: async () => ({ ok: true, value: identity }),
      currentIdentity: () => identity,
    },
    chunkDuration: { ok: true, value: 1_000 },
    monotonicNow: () => mono,
    now: () => serverBase + mono,
    newSessionId: () => sessionOne,
    clock,
    confirmBeforeWrite: options.fixed,
    onCaptureEnded: (report) => reports.push(report),
  });
  (await h.journal()).recordGrant(scope, consentId, '2026-12-09T23:00:00.000Z');
  const manager = h.manager({
    transport: async (request) =>
      options.transport?.(request) ?? h.api.transport(request),
  });
  await manager.start();
  recorder.onChunkSaved((chunk) => manager.notifyChunk(chunk.sessionId));
  const started = await recorder.start({ participantId, deviceId: 'mic' });
  if (!started.ok) throw new Error('The recorder did not start.');
  const { sessionId } = started.value;
  // The first batch arrives at 150 ms, so media offsets equal server time
  // minus the start (see recorder-meeting-end.test.ts).
  mono = 150;
  const endMono = options.endOffsetMs;
  const until = options.endOffsetMs + options.observedAfterMs;
  for (let fed = 0; fed * 100 < until;) {
    expect(
      recorder.append(sessionId, 1, tone(1_600, 220 + (fed % 10) * 30)),
    ).toBe(true);
    fed += 1;
    mono = 150 + fed * 100;
    if (mono >= endMono && h.api.meetingEndedAtMs === null) {
      // The leader's PATCH: the server now has an end and refuses audio after it.
      h.api.meetingEndedAtMs = serverBase + options.endOffsetMs;
      if (!options.stoppedBy) h.state.meetingStatus = 'ended';
    }
    if ((fed * 100) % 1_000 === 0) {
      // A poll begins now. Before the end it finds the meeting live.
      if (mono < endMono) recorder.confirmCapture(identity, mono);
      await settle(undefined, 12);
    }
  }
  // The poll that saw the end: capture stops and the remote's recorder closes.
  const endedAt = new Date(serverBase + options.endOffsetMs).toISOString();
  if (options.stoppedBy) {
    // FR-040: the Host stopped the group recording. The meeting goes on.
    const windowStart = new Date(serverBase - 1_000).toISOString();
    const attendance: OwnAttendance = {
      meetingStatus: 'in_progress',
      meetingEndedAt: null,
      recordingStartedAt: null,
      recordingStoppedAt: endedAt,
      participant: ownParticipant({ consentState: 'granted' }),
    };
    const read = async () => ({ ok: true as const, value: attendance });
    if (options.stoppedBy === 'host-stop')
      await recorder.stop(
        'authorization-lost',
        undefined,
        undefined,
        meetingEndSource(
          {
            reason: 'group_recording_stopped',
            scope: { meetingId, participantId },
            recordingStartedAt: windowStart,
            recordingStoppedAt: endedAt,
            meetingEndedAt: null,
          },
          read,
        ),
      );
    else
      // The meeting page saw the stop first and closed its recorder.
      await createRecorderHandlers(recorder, undefined, () =>
        userStopEndSource({ meetingId, startedAt: windowStart }, read),
      )[stopRecordingChannel]!({ sessionId, reason: 'user' });
  } else
    await recorder.stop(
      'authorization-lost',
      undefined,
      undefined,
      options.fixed ? async () => ({ kind: 'ended', endedAt }) : undefined,
    );
  manager.notifyRecordingStopped(sessionId);
  // Let uploads, retries and sealing finish.
  for (let round = 0; round < 40; round += 1) {
    await settle(undefined, 20);
    const status = await manager.status(scopeInput);
    if (status.seal === 'sealed' && status.waiting === 0) break;
    await vi.advanceTimersByTimeAsync(5_000);
  }
  return { manager, reports, status: await manager.status(scopeInput) };
}

const manifestOf = (h: Harness) =>
  h.api.seals().at(-1)?.body as { expectedChunkCount: number } | undefined;
const refused = (h: Harness) =>
  h.logs.filter(
    (event) =>
      (event.event === 'retry' || event.event === 'chunk_failed') &&
      event.code === 'invalid_recording_timing',
  );

describe('remote recorder when the leader ends the meeting (FIX-03)', () => {
  let open: Harness[] = [];
  beforeEach(() => {
    vi.useFakeTimers({
      now: Date.parse('2026-12-10T10:30:00.000Z'),
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
  });
  afterEach(async () => {
    for (const h of open) await h.dispose();
    open = [];
    vi.useRealTimers();
  });

  it('replays the field failure without the fix: the final chunk is refused', async () => {
    const h = await createHarness();
    open.push(h);
    const { status } = await meeting(h, {
      fixed: false,
      endOffsetMs: 2_500,
      observedAfterMs: 1_000,
    });
    // As in the cross-network run: 2 of 4 chunks, the crossing one refused
    // five times as `invalid_recording_timing`, then given up.
    expect(h.api.stored().map((entry) => entry.sequence)).toEqual([0, 1]);
    expect(manifestOf(h)?.expectedChunkCount).toBe(4);
    expect(refused(h).filter((event) => event.sequence === 2)).toHaveLength(5);
    expect(status).toMatchObject({ uploaded: 2, failed: 2 });
  });

  for (const observedAfterMs of [500, 1_000, 2_000]) {
    it(`uploads every pre-end chunk and nothing after the end, end seen ${observedAfterMs} ms late`, async () => {
      const h = await createHarness();
      open.push(h);
      const { status, reports } = await meeting(h, {
        fixed: true,
        endOffsetMs: 2_500,
        observedAfterMs,
      });
      const stored = h.api.stored();
      expect(stored.map((entry) => entry.sequence)).toEqual([0, 1, 2]);
      expect(stored.at(-1)?.chunk).toMatchObject({
        startOffsetMs: 2_000,
        durationMs: 500 - startBoundMs,
      });
      for (const { chunk } of stored)
        expect(chunk.startOffsetMs + chunk.durationMs).toBeLessThanOrEqual(
          2_500,
        );
      expect(refused(h)).toEqual([]);
      expect(manifestOf(h)?.expectedChunkCount).toBe(3);
      expect(status).toMatchObject({
        saved: 3,
        uploaded: 3,
        waiting: 0,
        failed: 0,
        seal: 'sealed',
      });
      expect(reports).toHaveLength(1);
    });
  }

  it.each(['host-stop', 'window'] as const)(
    'keeps the audio before the Host stops the group recording (FR-040), seen by the %s',
    async (stoppedBy) => {
      const h = await createHarness();
      open.push(h);
      const { status, reports } = await meeting(h, {
        fixed: true,
        endOffsetMs: 2_500,
        observedAfterMs: 1_000,
        stoppedBy,
      });
      const stored = h.api.stored();
      expect(stored.map((entry) => entry.sequence)).toEqual([0, 1, 2]);
      expect(stored.at(-1)?.chunk).toMatchObject({
        startOffsetMs: 2_000,
        durationMs: 500 - startBoundMs,
      });
      expect(refused(h)).toEqual([]);
      expect(status).toMatchObject({ uploaded: 3, waiting: 0, failed: 0 });
      expect(reports).toMatchObject([{ meetingEnd: 'ended' }]);
    },
  );

  it('ends on a chunk boundary without a missing sequence', async () => {
    const h = await createHarness();
    open.push(h);
    const { status } = await meeting(h, {
      fixed: true,
      endOffsetMs: 3_000,
      observedAfterMs: 600,
    });
    expect(
      h.api.stored().map((entry) => [entry.sequence, entry.chunk.durationMs]),
    ).toEqual([
      [0, 1_000],
      [1, 1_000],
      [2, 1_000 - startBoundMs],
    ]);
    expect(manifestOf(h)?.expectedChunkCount).toBe(3);
    expect(status).toMatchObject({ uploaded: 3, failed: 0, seal: 'sealed' });
  });

  it('retries a final chunk whose upload fails, and a lost response replays idempotently', async () => {
    const h = await createHarness();
    open.push(h);
    let failures = 0;
    const { status } = await meeting(h, {
      fixed: true,
      endOffsetMs: 2_500,
      observedAfterMs: 1_000,
      transport: (request) => {
        if (!request.path.endsWith('/chunks/2')) return null;
        failures += 1;
        // First a network failure, then a committed upload whose answer is lost.
        if (failures === 1) return { kind: 'network' };
        if (failures === 2) h.api.loseResponses = 1;
        return null;
      },
    });
    const finalPuts = h.api
      .puts()
      .filter((request) => request.path.endsWith('/chunks/2'));
    expect(finalPuts.length).toBeGreaterThanOrEqual(2);
    // One stored copy: the replay matched the committed receipt.
    expect(h.api.stored().map((entry) => entry.sequence)).toEqual([0, 1, 2]);
    expect(
      new Set(finalPuts.map((request) => request.headers?.['x-chunk-sha256']))
        .size,
    ).toBe(1);
    expect(status).toMatchObject({ uploaded: 3, failed: 0, seal: 'sealed' });
  });
});
