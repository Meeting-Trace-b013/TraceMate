import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  browserDetectorId,
  createBrowserExtensionDetector,
  createBrowserMeetingTracker,
  sourceTimeoutMs,
} from '../src/main/mute/browser-extension-detector';
import { createRecordingPolicyController } from '../src/main/mute/policy-controller';
import { createScriptedDetector } from '../src/main/mute/scripted-detector';
import { createRecorderService } from '../src/main/recorder/recorder-service';
import { createRecordingStore } from '../src/main/recorder/recording-store';
import { meetingId, participantId, userId } from './fakes/api';
import { tone } from './fakes/audio';
import { FakeExtensionLink } from './fakes/extension-link';

const clock = Date.parse('2026-12-10T10:00:00.000Z');
const identity = {
  apiOrigin: 'https://meet.example',
  accountId: userId,
  meetingId,
  participantId,
};
const sessionId = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

/**
 * The recorder with the real browser check fed by a fake link, so the pause
 * reasons and journal rows are the ones a Meet participant would produce.
 */
describe('recorder with the Google Meet browser check', () => {
  let root: string;
  const stores: ReturnType<typeof createRecordingStore>[] = [];

  beforeEach(async () => {
    vi.useFakeTimers({ now: clock });
    root = await mkdtemp(join(tmpdir(), 'tracemate-browser-check-'));
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const store of stores.splice(0)) await store.close();
    await rm(root, { recursive: true, force: true });
  });

  function setup(mode: 'strict' | 'default') {
    const link = new FakeExtensionLink();
    const tracker = createBrowserMeetingTracker({ link });
    const mic = createScriptedDetector({
      id: 'os-mic',
      kind: 'system-microphone',
    });
    const store = createRecordingStore({
      root: join(root, 'recordings'),
      platform: process.platform,
    });
    stores.push(store);
    const recorder = createRecorderService({
      store,
      authorization: {
        refresh: async () => ({ ok: true as const, value: identity }),
        currentIdentity: () => identity,
      },
      chunkDuration: { ok: true, value: 1_000 },
      monotonicNow: () => Date.now() - clock,
      now: () => Date.now(),
      newSessionId: () => sessionId,
      createPolicy: () =>
        createRecordingPolicyController({
          mode,
          detectors: [mic, createBrowserExtensionDetector({ tracker })],
          resumeSettleMs: 5,
        }),
    });
    return { link, mic, recorder, tracker };
  }

  function journal() {
    return new DatabaseSync(join(root, 'recordings/v1/journal.sqlite'), {
      readOnly: true,
    });
  }

  it('Strict pauses until Meet reports unmuted, pauses on mute and on a dead extension, and journals each edge', async () => {
    const { link, mic, recorder } = setup('strict');
    expect(
      (await recorder.start({ participantId, deviceId: 'default' })).ok,
    ).toBe(true);
    mic.report('unmuted');
    await vi.advanceTimersByTimeAsync(10);
    expect(recorder.snapshot()).toMatchObject({
      status: 'paused',
      pauseReason: 'mute_unavailable',
    });
    expect(recorder.append(sessionId, 1, tone(1_600, 440))).toBe(false);

    link.report('unmuted');
    await vi.advanceTimersByTimeAsync(10);
    expect(recorder.snapshot()).toMatchObject({
      status: 'recording',
      captureGeneration: 2,
    });
    expect(recorder.append(sessionId, 2, tone(1_600, 440))).toBe(true);

    link.report('muted');
    expect(recorder.snapshot()).toMatchObject({
      status: 'paused',
      pauseReason: 'mute_detected',
    });
    const check = recorder
      .policySnapshot()
      .checks.find((c) => c.detectorId === browserDetectorId);
    expect(check?.observation.controlText).toBe(
      'Turn on microphone (ctrl + d)',
    );

    link.report('unmuted');
    await vi.advanceTimersByTimeAsync(10);
    expect(recorder.snapshot().status).toBe('recording');

    // No heartbeat for three periods: the check turns unknown and Strict pauses.
    await vi.advanceTimersByTimeAsync(sourceTimeoutMs);
    expect(recorder.snapshot()).toMatchObject({
      status: 'paused',
      pauseReason: 'mute_unavailable',
    });

    await recorder.stop('user');
    using db = journal();
    expect(
      db
        .prepare('SELECT event, reason FROM recording_events ORDER BY sequence')
        .all(),
    ).toEqual([
      { event: 'pause', reason: 'mute_unavailable' },
      { event: 'resume', reason: 'mute_unavailable' },
      { event: 'pause', reason: 'mute_detected' },
      { event: 'resume', reason: 'mute_detected' },
      { event: 'pause', reason: 'mute_unavailable' },
    ]);
    // The observed control text stays in memory for the local view only.
    const everything = JSON.stringify(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map(({ name }) => db.prepare(`SELECT * FROM "${String(name)}"`).all()),
    );
    expect(everything).not.toMatch(/microphone \(ctrl|Google Meet reports/u);
  });

  it('Default records while the extension is not connected and pauses on a Meet mute', async () => {
    const { link, mic, recorder } = setup('default');
    await recorder.start({ participantId, deviceId: 'default' });
    mic.report('unmuted');
    await vi.advanceTimersByTimeAsync(10);
    expect(recorder.snapshot().status).toBe('recording');
    expect(recorder.policySnapshot().decision.allowedUnknown).toEqual([
      browserDetectorId,
    ]);

    link.report('muted');
    expect(recorder.snapshot()).toMatchObject({
      status: 'paused',
      pauseReason: 'mute_detected',
    });
    await recorder.stop('user');
  });

  it('records the Strict override of an unknown browser check without control text', async () => {
    const { link, mic, recorder } = setup('strict');
    await recorder.start({ participantId, deviceId: 'default' });
    mic.report('unmuted');
    link.report('unknown', {
      detail: 'ambiguous',
      controlText: 'Secret label text',
    });
    await vi.advanceTimersByTimeAsync(3_100);
    expect(recorder.applyOverride(sessionId, 'start')?.accepted).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(recorder.snapshot().status).toBe('recording');
    await recorder.stop('user');
    using db = journal();
    const rows = db
      .prepare(
        'SELECT event, checks, end_reason FROM recording_overrides ORDER BY sequence',
      )
      .all();
    expect(rows).toEqual([
      {
        event: 'start',
        checks: JSON.stringify([
          { detectorId: browserDetectorId, basis: 'unavailable' },
        ]),
        end_reason: null,
      },
      {
        event: 'end',
        checks: JSON.stringify([
          { detectorId: browserDetectorId, basis: 'unavailable' },
        ]),
        end_reason: 'session_end',
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain('Secret label text');
  });
});
