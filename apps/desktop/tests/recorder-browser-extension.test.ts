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
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });

  function setup() {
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

  it('records until Meet reports a mute, records through a dead extension, and journals each edge', async () => {
    const { link, mic, recorder } = setup();
    expect(
      (await recorder.start({ participantId, deviceId: 'default' })).ok,
    ).toBe(true);
    mic.report('unmuted');
    await vi.advanceTimersByTimeAsync(10);
    // Meet has not reported: unknown keeps recording (ADR 042).
    expect(recorder.snapshot().status).toBe('recording');

    link.report('unmuted');
    await vi.advanceTimersByTimeAsync(10);
    const generation = recorder.snapshot().captureGeneration!;
    expect(recorder.snapshot().status).toBe('recording');
    expect(recorder.append(sessionId, generation, tone(1_600, 440))).toBe(true);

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

    // No heartbeat for three periods: the check turns unknown and recording
    // continues with the check disclosed.
    await vi.advanceTimersByTimeAsync(sourceTimeoutMs);
    expect(recorder.snapshot().status).toBe('recording');
    expect(recorder.policySnapshot().decision.allowedUnknown).toEqual([
      browserDetectorId,
    ]);

    await recorder.stop('user');
    using db = journal();
    expect(
      db
        .prepare('SELECT event, reason FROM recording_events ORDER BY sequence')
        .all(),
    ).toEqual([
      { event: 'pause', reason: 'mute_detected' },
      { event: 'resume', reason: 'mute_detected' },
    ]);
    // No override exists any more, so nothing is journaled for one.
    expect(db.prepare('SELECT * FROM recording_overrides').all()).toEqual([]);
    // The observed control text stays in memory for the local view only.
    const everything = JSON.stringify(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map(({ name }) => db.prepare(`SELECT * FROM "${String(name)}"`).all()),
    );
    expect(everything).not.toMatch(/microphone \(ctrl|Google Meet reports/u);
  });

  it('records while the extension is not connected and pauses on a Meet mute', async () => {
    const { link, mic, recorder } = setup();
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
});
