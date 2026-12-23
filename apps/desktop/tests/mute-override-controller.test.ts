import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createRecordingPolicyController,
  defaultUnknownNoticeDelayMs,
  type OverrideEvent,
  type RecordingPolicyController,
} from '../src/main/mute/policy-controller';
import {
  createScriptedDetector,
  type ScriptedDetector,
} from '../src/main/mute/scripted-detector';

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
  overrides: OverrideEvent[];
}

async function setup(
  mode: 'default' | 'strict' = 'strict',
  disableUnknownOverride = false,
): Promise<Setup> {
  const mic = createScriptedDetector({
    id: 'os-mic',
    kind: 'system-microphone',
    now,
  });
  const zoom = createScriptedDetector({
    id: 'zoom',
    kind: 'desktop-meeting-app',
    now,
  });
  const controller = createRecordingPolicyController({
    detectors: [mic, zoom],
    mode,
    consent: 'granted',
    disableUnknownOverride,
    now,
  });
  const overrides: OverrideEvent[] = [];
  controller.subscribeOverrides((event) => overrides.push(event));
  await controller.start();
  return { controller, mic, zoom, overrides };
}

/** Strict, mic unmuted, Zoom unavailable (unknown after checking), paused. */
async function pausedOnUnknown() {
  const result = await setup();
  result.mic.report('unmuted');
  result.zoom.unavailable('Zoom is not running');
  await advance(500);
  expect(result.controller.snapshot().decision).toMatchObject({
    state: 'paused',
    pauseReason: 'mute_unavailable',
  });
  return result;
}

beforeEach(() => {
  clock = 1_000;
  vi.useFakeTimers();
});

afterEach(() => vi.useRealTimers());

it('keeps a fail-closed session paused when either required check is unknown', async () => {
  const { controller, mic, zoom, overrides } = await setup('strict', true);
  mic.report('unmuted');
  zoom.unavailable('Zoom could not be read');
  await advance(500);

  expect(controller.startOverride().accepted).toBe(false);
  expect(controller.snapshot()).toMatchObject({
    unknownOverrideDisabled: true,
    decision: { state: 'paused', pauseReason: 'mute_unavailable' },
  });

  zoom.report('unmuted');
  await advance(500);
  expect(controller.snapshot().decision.state).toBe('recording');

  mic.unavailable('CoreAudio reading expired');
  expect(controller.startOverride().accepted).toBe(false);
  expect(controller.snapshot().decision.state).toBe('paused');
  expect(overrides).toEqual([]);
  await controller.stop();
});

describe('startup: still checking versus unknown after checking', () => {
  it('shows "checking" and refuses an override until a reading arrives or the grace ends', async () => {
    const { controller, mic } = await setup();
    expect(controller.snapshot()).toMatchObject({
      checking: true,
      decision: { state: 'paused', pauseReason: 'mute_unavailable' },
    });
    expect(controller.startOverride().accepted).toBe(false);

    mic.report('unmuted');
    expect(controller.snapshot().checking).toBe(true); // zoom still awaiting
    await advance(defaultUnknownNoticeDelayMs - 1);
    expect(controller.snapshot().checking).toBe(true);
    await advance(1);
    expect(controller.snapshot().checking).toBe(false);
    expect(controller.startOverride().accepted).toBe(true);
  });

  it('stops checking as soon as every check has reported', async () => {
    const { controller, mic, zoom } = await setup();
    mic.report('unmuted');
    zoom.unavailable('Zoom is not running');
    expect(controller.snapshot().checking).toBe(false);
  });

  it('a normal start that reports quickly never shows an unknown notice state', async () => {
    const { controller, mic, zoom } = await setup();
    const seen: boolean[] = [];
    controller.subscribe((s) => seen.push(s.checking));
    mic.report('unmuted');
    zoom.report('unmuted', 'Mute');
    await advance(300);
    expect(controller.snapshot().decision.state).toBe('recording');
    expect(controller.snapshot().checking).toBe(false);
  });
});

describe('starting an override', () => {
  it('resumes through the policy and records the unknown checks, never control text', async () => {
    const { controller, overrides } = await pausedOnUnknown();
    const result = controller.startOverride();
    expect(result.accepted).toBe(true);
    expect(controller.snapshot().decision.state).toBe('recording');
    expect(controller.snapshot().override).toMatchObject({
      checks: [{ detectorId: 'zoom', basis: 'unavailable' }],
      coversMissingMeetingApp: false,
    });
    expect(overrides).toEqual([
      {
        type: 'start',
        mode: 'strict',
        checks: [{ detectorId: 'zoom', basis: 'unavailable' }],
        coversMissingMeetingApp: false,
        reason: null,
        at: clock,
      },
    ]);
    expect(JSON.stringify(overrides)).not.toMatch(/not running|controlText/u);
  });

  it('covers a missing conferencing check', async () => {
    const mic = createScriptedDetector({
      id: 'os-mic',
      kind: 'system-microphone',
      now,
    });
    const controller = createRecordingPolicyController({
      detectors: [mic],
      mode: 'strict',
      consent: 'granted',
      now,
    });
    await controller.start();
    mic.report('unmuted');
    await advance(500);
    expect(controller.snapshot().decision.blockers).toEqual([
      { kind: 'meeting-app-check-missing' },
    ]);
    expect(controller.startOverride().accepted).toBe(true);
    expect(controller.snapshot().decision.state).toBe('recording');
    expect(controller.snapshot().override?.coversMissingMeetingApp).toBe(true);
  });

  it('is refused in Default, with a detected mute, without consent, and after Stop', async () => {
    const def = await setup('default');
    def.mic.report('unmuted');
    def.zoom.unavailable();
    await advance(500);
    expect(def.controller.startOverride().accepted).toBe(false);

    const muted = await setup();
    muted.mic.report('muted');
    muted.zoom.unavailable();
    await advance(500);
    expect(muted.controller.startOverride().accepted).toBe(false);
    expect(muted.controller.snapshot().decision.pauseReason).toBe(
      'mute_detected',
    );

    const stopped = await pausedOnUnknown();
    await stopped.controller.stop();
    expect(stopped.controller.startOverride().accepted).toBe(false);

    const noConsent = await pausedOnUnknown();
    noConsent.controller.setConsent('withdrawn');
    expect(noConsent.controller.startOverride().accepted).toBe(false);
    expect(noConsent.overrides).toHaveLength(0);
  });

  it('refuses a second start while one is active', async () => {
    const { controller, overrides } = await pausedOnUnknown();
    expect(controller.startOverride().accepted).toBe(true);
    expect(controller.startOverride().accepted).toBe(false);
    expect(overrides).toHaveLength(1);
  });

  it('applies at once, without waiting for the resume settle window', async () => {
    const { controller } = await pausedOnUnknown();
    controller.startOverride();
    expect(controller.snapshot().decision.state).toBe('recording');
  });
});

describe('ending an override', () => {
  async function active() {
    const result = await pausedOnUnknown();
    result.controller.startOverride();
    result.overrides.length = 0;
    return result;
  }

  it('ends when the participant ends it and pauses again', async () => {
    const { controller, overrides } = await active();
    expect(controller.endOverride().accepted).toBe(true);
    expect(controller.snapshot()).toMatchObject({
      override: null,
      decision: { state: 'paused', pauseReason: 'mute_unavailable' },
    });
    expect(overrides).toMatchObject([{ type: 'end', reason: 'participant' }]);
    expect(controller.endOverride().accepted).toBe(false);
  });

  it('ends when a covered check reports a known state, and keeps recording', async () => {
    const { controller, zoom, overrides } = await active();
    zoom.report('unmuted', 'Mute');
    expect(controller.snapshot().override).toBeNull();
    expect(overrides).toMatchObject([{ type: 'end', reason: 'known_state' }]);
    expect(controller.snapshot().decision.state).toBe('recording');
  });

  it('ends and pauses at once when any check reports muted (muted wins)', async () => {
    const { controller, zoom, overrides } = await active();
    zoom.report('muted', 'Unmute');
    expect(controller.snapshot()).toMatchObject({
      override: null,
      decision: { state: 'paused', pauseReason: 'mute_detected' },
    });
    expect(overrides).toMatchObject([{ type: 'end', reason: 'muted' }]);

    // Muted by an uncovered check also wins.
    const other = await active();
    other.mic.report('muted');
    expect(other.controller.snapshot().decision.pauseReason).toBe(
      'mute_detected',
    );
    expect(other.overrides).toMatchObject([{ reason: 'muted' }]);
  });

  it('does not come back after a mute clears: the participant must choose again', async () => {
    const { controller, zoom } = await active();
    zoom.report('muted', 'Unmute');
    zoom.unavailable('Zoom is not running');
    await advance(500);
    expect(controller.snapshot().decision.state).toBe('paused');
    expect(controller.snapshot().override).toBeNull();
  });

  it('ends on consent withdrawal and cannot be restored by granting again', async () => {
    const { controller, overrides } = await active();
    controller.setConsent('withdrawn');
    expect(overrides).toMatchObject([{ reason: 'consent' }]);
    controller.setConsent('granted');
    expect(controller.snapshot().override).toBeNull();
    expect(controller.snapshot().decision.state).toBe('paused');
  });

  it('ends on a mode switch, in both directions', async () => {
    const { controller, overrides } = await active();
    controller.setMode('default');
    expect(overrides).toMatchObject([{ reason: 'mode_switch' }]);
    controller.setMode('strict');
    expect(controller.snapshot().override).toBeNull();
    expect(controller.snapshot().decision.state).toBe('paused');
  });

  it('ends at session end', async () => {
    const { controller, overrides } = await active();
    await controller.stop();
    expect(overrides).toMatchObject([{ reason: 'session_end' }]);
    expect(controller.snapshot().override).toBeNull();
    await controller.stop();
    expect(overrides).toHaveLength(1);
  });

  it('a new unknown check ends it and the notice returns', async () => {
    const mic = createScriptedDetector({
      id: 'os-mic',
      kind: 'system-microphone',
      now,
    });
    const zoom = createScriptedDetector({
      id: 'zoom',
      kind: 'desktop-meeting-app',
      now,
    });
    const controller = createRecordingPolicyController({
      detectors: [mic, zoom],
      mode: 'strict',
      consent: 'granted',
      now,
    });
    const overrides: OverrideEvent[] = [];
    controller.subscribeOverrides((event) => overrides.push(event));
    await controller.start();
    mic.report('unmuted');
    zoom.unavailable();
    await advance(500);
    controller.startOverride();
    // The mic is a different check than the one the participant saw.
    mic.unavailable('Microphone check failed');
    expect(overrides.at(-1)).toMatchObject({ reason: 'new_unknown' });
    expect(controller.snapshot()).toMatchObject({
      override: null,
      decision: { state: 'paused' },
    });
  });

  it('a check that was known when chosen ends the override when it becomes unknown', async () => {
    const { controller, mic, overrides } = await active();
    mic.unavailable('Microphone check failed');
    expect(overrides).toMatchObject([{ reason: 'new_unknown' }]);
    // mic was unmuted (known) when chosen, so it was not covered.
    expect(controller.snapshot().override).toBeNull();
    expect(controller.snapshot().decision.state).toBe('paused');
  });
});

describe('an override is session state only', () => {
  it('a new controller starts with no override, whatever the earlier one held', async () => {
    const first = await pausedOnUnknown();
    first.controller.startOverride();
    const second = await setup();
    expect(second.controller.snapshot().override).toBeNull();
    expect(second.controller.snapshot().decision.state).toBe('paused');
  });
});
