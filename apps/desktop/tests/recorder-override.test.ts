import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRecordingPolicyController } from '../src/main/mute/policy-controller';
import { createScriptedDetector } from '../src/main/mute/scripted-detector';
import {
  createRecorderService,
  type RecorderServiceOptions,
} from '../src/main/recorder/recorder-service';
import { createRecordingStore } from '../src/main/recorder/recording-store';
import { meetingId, participantId, userId } from './fakes/api';
import { tone } from './fakes/audio';

const clock = Date.parse('2026-12-09T10:00:00.000Z');
const identity = {
  apiOrigin: 'https://meet.example',
  accountId: userId,
  meetingId,
  participantId,
};
const firstSession = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const secondSession = '1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d';

/**
 * The recorder with the scripted detector and synthetic audio markers: tones
 * stand in for speech, so a test can see which audio really reached disk.
 */
describe('Strict unknown override through the recorder', () => {
  let root: string;
  const stores: ReturnType<typeof createRecordingStore>[] = [];

  beforeEach(async () => {
    vi.useFakeTimers({ now: clock });
    root = await mkdtemp(join(tmpdir(), 'tracemate-override-'));
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const store of stores.splice(0)) await store.close();
    await rm(root, { recursive: true, force: true });
  });

  function setup(
    mode: 'strict' | 'default' = 'strict',
    sessionIds: string[] = [firstSession],
  ) {
    const mic = createScriptedDetector({
      id: 'os-mic',
      kind: 'system-microphone',
    });
    const zoom = createScriptedDetector({
      id: 'zoom',
      kind: 'desktop-meeting-app',
    });
    const refresh = vi.fn(async () => ({ ok: true as const, value: identity }));
    const store = createRecordingStore({
      root: join(root, 'recordings'),
      platform: process.platform,
    });
    stores.push(store);
    const ids = [...sessionIds];
    const options: RecorderServiceOptions = {
      store,
      authorization: { refresh, currentIdentity: () => identity },
      chunkDuration: { ok: true, value: 1_000 },
      monotonicNow: () => Date.now() - clock,
      now: () => Date.now(),
      newSessionId: () => ids.shift() ?? secondSession,
      createPolicy: () =>
        createRecordingPolicyController({
          mode,
          detectors: [mic, zoom],
          resumeSettleMs: 5,
        }),
    };
    return {
      recorder: createRecorderService(options),
      mic,
      zoom,
      refresh,
      root,
    };
  }

  function journal() {
    return new DatabaseSync(join(root, 'recordings/v1/journal.sqlite'), {
      readOnly: true,
    });
  }

  it('pauses on unknown, resumes only after override plus fresh authorization, and pauses again on mute', async () => {
    const { recorder, mic, zoom, refresh } = setup();
    const started = await recorder.start({
      participantId,
      deviceId: 'default',
    });
    expect(started.ok).toBe(true);
    mic.report('unmuted');
    zoom.unavailable('Zoom is not running');
    await vi.advanceTimersByTimeAsync(10);

    // Strict pauses on the unknown conferencing check: audio is refused.
    expect(recorder.snapshot()).toMatchObject({
      status: 'paused',
      pauseReason: 'mute_unavailable',
      captureGeneration: null,
    });
    expect(recorder.append(firstSession, 1, tone(1_600, 440))).toBe(false);
    const refreshesBefore = refresh.mock.calls.length;

    // Only the participant's request for this session can override.
    expect(recorder.applyOverride(secondSession, 'start')).toBeNull();
    expect(recorder.snapshot().status).toBe('paused');
    expect(recorder.applyOverride(firstSession, 'start')?.accepted).toBe(true);

    // The override resumes through a fresh authorization and a new generation.
    await vi.advanceTimersByTimeAsync(10);
    expect(refresh.mock.calls.length).toBe(refreshesBefore + 1);
    expect(refresh).toHaveBeenLastCalledWith(participantId, 'resume');
    expect(recorder.snapshot()).toMatchObject({
      status: 'recording',
      captureGeneration: 2,
    });
    expect(recorder.append(firstSession, 1, tone(1_600, 440))).toBe(false);
    expect(recorder.append(firstSession, 2, tone(1_600, 440))).toBe(true);

    // A detected mute beats the override at once.
    mic.report('muted');
    expect(recorder.snapshot()).toMatchObject({
      status: 'paused',
      pauseReason: 'mute_detected',
      captureGeneration: null,
    });
    expect(recorder.append(firstSession, 2, tone(1_600, 660))).toBe(false);
    expect(recorder.policySnapshot().override).toBeNull();

    await recorder.stop('user');
    using db = journal();
    expect(
      db
        .prepare(
          'SELECT event, mode, checks, end_reason FROM recording_overrides ORDER BY sequence',
        )
        .all(),
    ).toEqual([
      {
        event: 'start',
        mode: 'strict',
        checks: JSON.stringify([{ detectorId: 'zoom', basis: 'unavailable' }]),
        end_reason: null,
      },
      {
        event: 'end',
        mode: 'strict',
        checks: JSON.stringify([{ detectorId: 'zoom', basis: 'unavailable' }]),
        end_reason: 'muted',
      },
    ]);
    // The pause and resume edges sit beside the override edges.
    expect(
      db
        .prepare('SELECT event, reason FROM recording_events ORDER BY sequence')
        .all(),
    ).toEqual([
      { event: 'pause', reason: 'mute_unavailable' },
      { event: 'resume', reason: 'mute_unavailable' },
      { event: 'pause', reason: 'mute_detected' },
    ]);
  });

  it('keeps no control text or reason text in the override journal', async () => {
    const { recorder, mic, zoom } = setup();
    await recorder.start({ participantId, deviceId: 'default' });
    mic.report('unmuted');
    zoom.unavailable('Unmute my audio, secret-meeting-title');
    await vi.advanceTimersByTimeAsync(10);
    recorder.applyOverride(firstSession, 'start');
    await vi.advanceTimersByTimeAsync(10);
    await recorder.stop('user');
    using db = journal();
    const columns = db
      .prepare("SELECT name FROM pragma_table_info('recording_overrides')")
      .all()
      .map((row) => row.name);
    expect(columns).toEqual([
      'session_id',
      'sequence',
      'event',
      'mode',
      'checks',
      'covers_missing_meeting_app',
      'end_reason',
      'elapsed_ms',
      'occurred_at',
    ]);
    expect(
      JSON.stringify(db.prepare('SELECT * FROM recording_overrides').all()),
    ).not.toMatch(/secret|Unmute my audio/u);
    // Stopping the recorder ended the override and journaled why.
    expect(
      db
        .prepare('SELECT end_reason FROM recording_overrides WHERE event = ?')
        .get('end'),
    ).toEqual({ end_reason: 'session_end' });
  });

  it('ends on manual Pause and never survives into a new session', async () => {
    const first = setup();
    await first.recorder.start({ participantId, deviceId: 'default' });
    first.mic.report('unmuted');
    first.zoom.unavailable();
    await vi.advanceTimersByTimeAsync(10);
    first.recorder.applyOverride(firstSession, 'start');
    await vi.advanceTimersByTimeAsync(10);
    first.recorder.applyIntent(firstSession, 'pause');
    expect(first.recorder.policySnapshot().override).toBeNull();
    first.recorder.applyIntent(firstSession, 'resume');
    await vi.advanceTimersByTimeAsync(10);
    // Back to paused on unknown: the participant has to choose again.
    expect(first.recorder.snapshot()).toMatchObject({
      status: 'paused',
      pauseReason: 'mute_unavailable',
    });
    await first.recorder.stop('user');

    // A restart or recovered session begins with no override at all.
    const restarted = setup('strict', [secondSession]);
    await restarted.recorder.start({ participantId, deviceId: 'default' });
    expect(restarted.recorder.policySnapshot().override).toBeNull();
    expect(restarted.recorder.snapshot().status).toBe('paused');
    await restarted.recorder.stop('user');
  });

  it('refuses an override in Default, where nothing is paused', async () => {
    const { recorder, mic, zoom } = setup('default');
    await recorder.start({ participantId, deviceId: 'default' });
    mic.report('unmuted');
    zoom.unavailable();
    await vi.advanceTimersByTimeAsync(10);
    expect(recorder.snapshot().status).toBe('recording');
    expect(recorder.policySnapshot().decision.allowedUnknown).toEqual(['zoom']);
    expect(recorder.applyOverride(firstSession, 'start')?.accepted).toBe(false);
    await recorder.stop('user');
  });
});
