import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRecordingPolicyController,
  defaultResumeSettleMs,
  defaultUnknownNoticeDelayMs,
  type RecordingPolicyController,
} from '../src/main/mute/policy-controller';
import {
  createScriptedDetector,
  type ScriptedDetector,
} from '../src/main/mute/scripted-detector';
import type { RecordingPolicySnapshot } from '../src/recording-policy';

let clock = 0;
const now = () => clock;

async function advance(ms: number): Promise<void> {
  clock += ms;
  await vi.advanceTimersByTimeAsync(ms);
}

interface Setup {
  controller: RecordingPolicyController;
  mic: ScriptedDetector;
  zoom: ScriptedDetector;
  events: RecordingPolicySnapshot[];
}

async function setup(
  zoomOptions: { failStart?: boolean } = {},
): Promise<Setup> {
  const mic = createScriptedDetector({
    id: 'os-mic',
    kind: 'system-microphone',
    now,
  });
  const zoom = createScriptedDetector({
    id: 'zoom',
    kind: 'desktop-meeting-app',
    label: 'Zoom desktop',
    now,
    ...zoomOptions,
  });
  const controller = createRecordingPolicyController({
    detectors: [mic, zoom],
    now,
  });
  const events: RecordingPolicySnapshot[] = [];
  controller.subscribe((snapshot) => events.push(snapshot));
  await controller.start();
  return { controller, mic, zoom, events };
}

/** Consent granted and both checks unmuted: recording. */
async function recording() {
  const result = await setup();
  result.mic.report('unmuted');
  result.zoom.report('unmuted', 'Mute');
  result.controller.setConsent('granted');
  expect(result.controller.snapshot().decision.state).toBe('recording');
  result.events.length = 0;
  return result;
}

function states(events: RecordingPolicySnapshot[]): string[] {
  return events.map((event) => event.decision.state);
}

beforeEach(() => {
  clock = 1_000;
  vi.useFakeTimers();
});

afterEach(() => vi.useRealTimers());

describe('recording policy controller', () => {
  it('is idle until consent is granted', async () => {
    const { controller, mic, zoom } = await setup();
    mic.report('unmuted');
    zoom.report('unmuted');
    await advance(1_000);
    expect(controller.snapshot().decision.state).toBe('idle');
    expect(controller.snapshot().decision.blockers[0]).toEqual({
      kind: 'consent',
      consent: 'pending',
    });
  });

  it('starts every detector and treats checks with no reading as unknown', async () => {
    const { controller, mic, zoom } = await setup();
    expect([mic.running, zoom.running]).toEqual([true, true]);
    controller.setConsent('granted');
    const snapshot = controller.snapshot();
    expect(snapshot.checks.map((c) => c.observation)).toMatchObject([
      { state: 'unknown', basis: 'awaiting' },
      { state: 'unknown', basis: 'awaiting' },
    ]);
    // Unknown keeps recording and is disclosed (ADR 042).
    expect(snapshot.decision.state).toBe('recording');
    expect(snapshot.decision.allowedUnknown).toEqual(['os-mic', 'zoom']);
  });

  it('pauses at once when a check reports muted', async () => {
    const { controller, zoom, events } = await recording();
    zoom.report('muted', 'Unmute');
    expect(controller.snapshot().decision.state).toBe('paused');
    expect(controller.snapshot().decision.pauseReason).toBe('mute_detected');
    expect(controller.snapshot().checks[1]?.observation.controlText).toBe(
      'Unmute',
    );
    expect(states(events)).toEqual(['paused']);
  });

  it('resumes within half a second once the mute clears', async () => {
    const { controller, zoom, events } = await recording();
    zoom.report('muted');
    events.length = 0;

    zoom.report('unmuted');
    await advance(defaultResumeSettleMs - 1);
    expect(controller.snapshot().decision.state).toBe('paused');
    await advance(1);
    expect(controller.snapshot().decision.state).toBe('recording');
    expect(defaultResumeSettleMs).toBeLessThanOrEqual(500);
    expect(states(events)).toEqual(['recording']);
  });

  it('does not flap while a control toggles faster than the settle window', async () => {
    const { controller, zoom, events } = await recording();
    for (let step = 0; step < 10; step += 1) {
      zoom.report('muted');
      await advance(50);
      zoom.report('unmuted');
      await advance(50);
    }
    // One pause, and no resume until the control has been steady.
    expect(states(events)).toEqual(['paused']);
    await advance(defaultResumeSettleMs);
    expect(controller.snapshot().decision.state).toBe('recording');
    expect(states(events)).toEqual(['paused', 'recording']);
  });

  it('does not publish repeated identical readings', async () => {
    const { zoom, events } = await recording();
    for (let step = 0; step < 5; step += 1) {
      zoom.report('unmuted', 'Mute');
      await advance(100);
    }
    expect(events).toEqual([]);
  });

  it('Stop is final', async () => {
    const { controller, zoom, mic } = await recording();
    await controller.stop();
    expect(controller.snapshot().decision.state).toBe('idle');

    zoom.report('muted');
    zoom.report('unmuted');
    mic.report('unmuted');
    controller.setConsent('granted');
    await advance(2_000);
    expect(controller.snapshot().manual).toBe('stopped');
    expect(controller.snapshot().decision.state).toBe('idle');
  });

  it('withdrawal stops capture at once and cancels a pending resume', async () => {
    const { controller, zoom } = await recording();
    zoom.report('muted');
    zoom.report('unmuted');
    controller.setConsent('withdrawn');
    expect(controller.snapshot().decision.state).toBe('idle');
    await advance(1_000);
    expect(controller.snapshot().decision.state).toBe('idle');
  });

  it('turns a detector that fails to start into unknown', async () => {
    const { controller, mic } = await setup({ failStart: true });
    mic.report('unmuted');
    controller.setConsent('granted');
    const zoomCheck = controller.snapshot().checks[1];
    expect(zoomCheck?.observation).toMatchObject({
      state: 'unknown',
      basis: 'error',
    });
    expect(controller.snapshot().decision.state).toBe('recording');
    expect(controller.snapshot().decision.allowedUnknown).toEqual(['zoom']);
  });

  it('keeps recording and discloses the check when a running detector errors', async () => {
    const { controller, zoom } = await recording();
    zoom.fail();
    expect(controller.snapshot().decision.state).toBe('recording');
    expect(controller.snapshot().decision.allowedUnknown).toEqual(['zoom']);
    expect(controller.snapshot().checks[1]?.observation.basis).toBe('error');
  });

  it('treats a malformed report as unknown, never as unmuted', async () => {
    const { controller, zoom } = await recording();
    zoom.emitRaw({ type: 'observation', state: 'unmuted', observedAt: clock });
    expect(controller.snapshot().checks[1]?.observation).toMatchObject({
      state: 'unknown',
      basis: 'invalid',
    });
    expect(controller.snapshot().checks[1]?.verdict).toBe('allow-unknown');
  });

  it('still pauses on a mute reported beside an unknown check', async () => {
    const { controller, mic, zoom } = await recording();
    zoom.unavailable('Zoom is closed.');
    mic.report('muted');
    expect(controller.snapshot().decision).toMatchObject({
      state: 'paused',
      pauseReason: 'mute_detected',
    });
  });

  it('ignores an older reading that arrives after a newer one', async () => {
    const { controller, zoom } = await recording();
    zoom.report('muted');
    zoom.emitRaw({
      type: 'observation',
      state: 'unmuted',
      reason: 'late',
      observedAt: clock - 10,
    });
    await advance(1_000);
    expect(controller.snapshot().decision.state).toBe('paused');
  });

  it('stops detectors, marks checks stopped and ignores later events', async () => {
    const { controller, zoom, mic, events } = await recording();
    zoom.report('muted');
    zoom.report('unmuted');
    await controller.stop();
    expect([mic.running, zoom.running]).toEqual([false, false]);
    expect(controller.snapshot().manual).toBe('stopped');
    expect(controller.snapshot().decision.state).toBe('idle');
    expect(
      controller.snapshot().checks.map((check) => check.observation.basis),
    ).toEqual(['stopped', 'stopped']);
    await advance(1_000);
    expect(states(events).at(-1)).toBe('idle');
    await expect(controller.start()).rejects.toThrow(/ended/u);
  });

  it('keeps notifying other listeners when one throws', async () => {
    const { controller, zoom } = await recording();
    const seen: string[] = [];
    controller.subscribe(() => {
      throw new Error('listener failure');
    });
    const unsubscribe = controller.subscribe((snapshot) =>
      seen.push(snapshot.decision.state),
    );
    zoom.report('muted');
    unsubscribe();
    zoom.report('unmuted');
    await advance(1_000);
    expect(seen).toEqual(['paused']);
  });

  it('refuses duplicate or invalid detector ids', () => {
    const one = createScriptedDetector({
      id: 'zoom',
      kind: 'desktop-meeting-app',
    });
    const two = createScriptedDetector({
      id: 'zoom',
      kind: 'browser-meeting-app',
    });
    expect(() =>
      createRecordingPolicyController({
        detectors: [one, two],
      }),
    ).toThrow(/twice/u);
    const bad = createScriptedDetector({
      id: 'Bad Id',
      kind: 'digital-silence',
    });
    expect(() => createRecordingPolicyController({ detectors: [bad] })).toThrow(
      /invalid/u,
    );
  });
});

describe('startup: still checking versus unknown after checking', () => {
  it('shows "checking" until every check reports or the grace ends', async () => {
    const { controller, mic } = await setup();
    controller.setConsent('granted');
    expect(controller.snapshot()).toMatchObject({
      checking: true,
      decision: { state: 'recording' },
    });

    mic.report('unmuted');
    expect(controller.snapshot().checking).toBe(true); // zoom still awaiting
    await advance(defaultUnknownNoticeDelayMs - 1);
    expect(controller.snapshot().checking).toBe(true);
    await advance(1);
    expect(controller.snapshot().checking).toBe(false);
    expect(controller.snapshot().decision.allowedUnknown).toEqual(['zoom']);
  });

  it('stops checking as soon as every check has reported', async () => {
    const { controller, mic, zoom } = await setup();
    mic.report('unmuted');
    zoom.unavailable('Zoom is not running');
    expect(controller.snapshot().checking).toBe(false);
  });

  it('a normal start that reports quickly never leaves a check unknown', async () => {
    const { controller, mic, zoom } = await setup();
    controller.setConsent('granted');
    mic.report('unmuted');
    zoom.report('unmuted', 'Mute');
    await advance(300);
    expect(controller.snapshot().decision).toMatchObject({
      state: 'recording',
      allowedUnknown: [],
    });
    expect(controller.snapshot().checking).toBe(false);
  });
});
