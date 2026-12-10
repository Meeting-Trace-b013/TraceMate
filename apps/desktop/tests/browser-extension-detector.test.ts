import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  browserDetectorId,
  browserDetectorsFor,
  browserReasons,
  createBrowserExtensionDetector,
  createBrowserMeetingTracker,
  maxSources,
  presenceTimeoutMs,
  sourceTimeoutMs,
} from '../src/main/mute/browser-extension-detector';
import type { MuteDetectorEvent } from '../src/main/mute/detector';
import { createRecordingPolicyController } from '../src/main/mute/policy-controller';
import { createScriptedDetector } from '../src/main/mute/scripted-detector';
import { FakeExtensionLink } from './fakes/extension-link';
import { describeMuteDetectorConformance } from './mute/detector-conformance';

const clock = Date.parse('2026-12-10T09:00:00.000Z');

function setup() {
  const link = new FakeExtensionLink();
  const tracker = createBrowserMeetingTracker({ link });
  const detector = createBrowserExtensionDetector({ tracker });
  const events: MuteDetectorEvent[] = [];
  detector.subscribe((event) => events.push(event));
  return { link, tracker, detector, events };
}

describeMuteDetectorConformance('Browser extension (Google Meet)', () => {
  const { link, detector } = setup();
  return { detector, trigger: () => link.report('muted') };
});

describe('browser meeting tracker', () => {
  beforeEach(() => vi.useFakeTimers({ now: clock }));
  afterEach(() => vi.useRealTimers());

  it('is unknown until a paired extension reports', () => {
    const { tracker } = setup();
    expect(tracker.current()).toEqual({
      state: 'unknown',
      reason: browserReasons.notConnected,
      controlText: null,
    });
    expect(tracker.status()).toEqual({
      link: 'running',
      connected: false,
      meeting: 'none',
      lastSeenAt: null,
    });
  });

  it('reads muted and unmuted from the tab in a call, with its control text', () => {
    const { link, tracker } = setup();
    link.report('unmuted');
    expect(tracker.current()).toEqual({
      state: 'unmuted',
      reason: browserReasons.unmuted,
      controlText: 'Turn off microphone (ctrl + d)',
    });
    link.report('muted');
    expect(tracker.current()).toMatchObject({
      state: 'muted',
      controlText: 'Turn on microphone (ctrl + d)',
    });
    expect(tracker.status()).toMatchObject({
      connected: true,
      meeting: 'in-call',
    });
  });

  it.each([
    ['control-not-found', browserReasons['control-not-found']],
    ['ambiguous', browserReasons.ambiguous],
    ['unreadable', browserReasons.unreadable],
  ] as const)('maps %s to unknown', (detail, reason) => {
    const { link, tracker } = setup();
    link.report('unknown', { detail });
    expect(tracker.current()).toMatchObject({ state: 'unknown', reason });
  });

  it('is unknown when Meet is open but not in a call, or no tab reports', () => {
    const { link, tracker } = setup();
    link.report('unknown', { detail: 'not-in-call' });
    expect(tracker.current()).toMatchObject({
      reason: browserReasons.notInCall,
    });
    expect(tracker.status().meeting).toBe('not-in-call');
    link.closed();
    expect(tracker.current()).toMatchObject({ reason: browserReasons.noTab });
    expect(tracker.status()).toMatchObject({
      connected: true,
      meeting: 'none',
    });
  });

  it('becomes unknown when the tab closes', () => {
    const { link, tracker } = setup();
    link.report('unmuted');
    link.closed();
    expect(tracker.current().state).toBe('unknown');
  });

  it('times out a tab after three missed heartbeats', () => {
    const { link, tracker } = setup();
    const changes = vi.fn();
    tracker.subscribe(changes);
    link.report('unmuted');
    vi.advanceTimersByTime(sourceTimeoutMs - 1);
    expect(tracker.current().state).toBe('unmuted');
    changes.mockClear();
    vi.advanceTimersByTime(1);
    expect(changes).toHaveBeenCalled();
    expect(tracker.current()).toMatchObject({
      state: 'unknown',
      reason: browserReasons.stoppedReporting,
    });
  });

  it('shows the extension as disconnected as soon as a silent tab times out', () => {
    // Closing the tab or leaving Meet sends `closed`. Silence means the
    // extension or the browser stopped, so do not wait for the presence
    // timeout to say so.
    const { link, tracker } = setup();
    link.hello();
    link.report('unmuted');
    vi.advanceTimersByTime(sourceTimeoutMs);
    expect(tracker.status()).toMatchObject({
      connected: false,
      meeting: 'none',
    });
    link.hello();
    expect(tracker.status().connected).toBe(true);
    expect(tracker.current()).toMatchObject({
      state: 'unknown',
      reason: browserReasons.noTab,
    });
  });

  it('ignores a heartbeat that arrived before the silent tab timed out', () => {
    // Seen in Edge: the 30-second hello landed just before the extension was
    // removed, which kept the panel "connected" for the presence timeout.
    const { link, tracker } = setup();
    link.report('unmuted', { source: 'tab-1' });
    vi.advanceTimersByTime(3_000);
    link.hello();
    vi.advanceTimersByTime(sourceTimeoutMs - 3_000);
    expect(tracker.status().connected).toBe(false);
    expect(tracker.current()).toMatchObject({
      state: 'unknown',
      reason: browserReasons.stoppedReporting,
    });
    link.hello();
    expect(tracker.status().connected).toBe(true);
    expect(tracker.current()).toMatchObject({ reason: browserReasons.noTab });
  });

  it('keeps reading another tab that still reports when one goes silent', () => {
    const { link, tracker } = setup();
    link.report('unmuted', { source: 'tab-1' });
    for (let i = 0; i < 4; i += 1) {
      vi.advanceTimersByTime(2_000);
      link.report('unmuted', { source: 'tab-2' });
    }
    expect(tracker.status().connected).toBe(true);
    expect(tracker.current()).toMatchObject({ state: 'unmuted' });
  });

  it('stays known while heartbeats keep arriving', () => {
    const { link, tracker } = setup();
    for (let i = 0; i < 10; i += 1) {
      link.report('unmuted');
      vi.advanceTimersByTime(2_000);
    }
    expect(tracker.current().state).toBe('unmuted');
  });

  it('shows the extension as disconnected after the presence timeout', () => {
    const { link, tracker } = setup();
    link.hello();
    expect(tracker.status().connected).toBe(true);
    vi.advanceTimersByTime(presenceTimeoutMs);
    expect(tracker.status().connected).toBe(false);
    expect(tracker.current().reason).toBe(browserReasons.notConnected);
  });

  it('is unknown whenever the link is not running', () => {
    const { link, tracker } = setup();
    link.report('unmuted');
    link.setState('failed');
    expect(tracker.current()).toEqual({
      state: 'unknown',
      reason: browserReasons.linkDown,
      controlText: null,
    });
    expect(tracker.status()).toMatchObject({
      link: 'unavailable',
      connected: false,
      meeting: 'none',
    });
    link.setState('running');
    expect(tracker.current().state).toBe('unknown');
  });

  it('drops a reordered report older than the tab’s current one', () => {
    const { link, tracker } = setup();
    link.report('muted', { observedAt: clock + 10, now: clock + 10 });
    link.report('unmuted', { observedAt: clock + 5, now: clock + 10 });
    expect(tracker.current().state).toBe('muted');
  });

  it('agrees across tabs only when every call reads the same state', () => {
    const { link, tracker } = setup();
    link.report('unmuted', { source: 'tab-1' });
    link.report('unknown', { source: 'tab-2', detail: 'not-in-call' });
    expect(tracker.current().state).toBe('unmuted');
    link.report('unmuted', { source: 'tab-3' });
    expect(tracker.current().state).toBe('unmuted');
    link.report('muted', { source: 'tab-3' });
    expect(tracker.current()).toEqual({
      state: 'unknown',
      reason: browserReasons.severalCalls,
      controlText: null,
    });
  });

  it('keeps at most the newest tabs', () => {
    const { link, tracker } = setup();
    link.report('muted', { source: 'tab-0' });
    for (let i = 1; i <= maxSources; i += 1) {
      vi.advanceTimersByTime(1);
      link.report('unknown', { source: `tab-${i}`, detail: 'not-in-call' });
    }
    // tab-0 was the oldest and was dropped when the limit was reached.
    expect(tracker.current().reason).toBe(browserReasons.notInCall);
  });
});

describe('browser extension detector', () => {
  beforeEach(() => vi.useFakeTimers({ now: clock }));
  afterEach(() => vi.useRealTimers());

  it('is a browser-meeting-app check', () => {
    const { detector } = setup();
    expect(detector).toMatchObject({
      id: browserDetectorId,
      kind: 'browser-meeting-app',
    });
  });

  it('reports the current reading when it starts, then only changes', async () => {
    const { link, detector, events } = setup();
    link.report('unmuted');
    await detector.start();
    expect(events).toEqual([
      {
        type: 'observation',
        state: 'unmuted',
        reason: browserReasons.unmuted,
        observedAt: clock,
        controlText: 'Turn off microphone (ctrl + d)',
      },
    ]);
    link.report('unmuted');
    link.hello();
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(5);
    link.report('muted');
    expect(events.at(-1)).toMatchObject({
      state: 'muted',
      observedAt: clock + 5,
    });
  });

  it('reports unavailable, never unmuted, when nothing is connected', async () => {
    const { detector, events } = setup();
    await detector.start();
    expect(events).toEqual([
      {
        type: 'unavailable',
        reason: browserReasons.notConnected,
        observedAt: clock,
      },
    ]);
  });

  it('keeps the control text of an ambiguous reading for the local view', async () => {
    const { link, detector, events } = setup();
    await detector.start();
    link.report('unknown', { detail: 'ambiguous', controlText: 'Microphone' });
    expect(events.at(-1)).toMatchObject({
      type: 'observation',
      state: 'unknown',
      controlText: 'Microphone',
    });
  });

  it('registers only for a Google Meet participant', () => {
    const create = () =>
      createScriptedDetector({ id: 'b', kind: 'browser-meeting-app' });
    expect(browserDetectorsFor('google_meet', create)).toHaveLength(1);
    for (const app of ['zoom', 'teams', 'discord', 'other', null] as const) {
      expect(browserDetectorsFor(app, create)).toEqual([]);
    }
  });
});

describe('browser extension check under the recording policy', () => {
  beforeEach(() => vi.useFakeTimers({ now: clock }));
  afterEach(() => vi.useRealTimers());

  async function policy(mode: 'strict' | 'default') {
    const { link, detector } = setup();
    const mic = createScriptedDetector({
      id: 'os-mic',
      kind: 'system-microphone',
    });
    const controller = createRecordingPolicyController({
      detectors: [mic, detector],
      mode,
      consent: 'granted',
      resumeSettleMs: 250,
      unknownNoticeDelayMs: 0,
    });
    await controller.start();
    mic.report('unmuted');
    return { link, mic, controller };
  }

  it('Strict pauses on muted and on unknown, and resumes on unmuted', async () => {
    const { link, controller } = await policy('strict');
    expect(controller.snapshot().decision).toMatchObject({
      state: 'paused',
      pauseReason: 'mute_unavailable',
      blockers: [{ kind: 'unknown', detectorId: browserDetectorId }],
      meetingAppCheckMissing: false,
    });

    link.report('unmuted');
    await vi.advanceTimersByTimeAsync(250);
    expect(controller.snapshot().decision.state).toBe('recording');

    link.report('muted');
    // A pause applies at once.
    expect(controller.snapshot().decision).toMatchObject({
      state: 'paused',
      pauseReason: 'mute_detected',
    });
    const check = controller
      .snapshot()
      .checks.find((c) => c.detectorId === browserDetectorId);
    expect(check?.observation.controlText).toBe(
      'Turn on microphone (ctrl + d)',
    );

    link.report('unmuted');
    await vi.advanceTimersByTimeAsync(250);
    expect(controller.snapshot().decision.state).toBe('recording');

    // The extension dies: no heartbeat, so the tab times out to unknown.
    await vi.advanceTimersByTimeAsync(sourceTimeoutMs);
    expect(controller.snapshot().decision).toMatchObject({
      state: 'paused',
      pauseReason: 'mute_unavailable',
    });
  });

  it('Default records on unknown and discloses it, and pauses on muted', async () => {
    const { link, controller } = await policy('default');
    expect(controller.snapshot().decision).toMatchObject({
      state: 'recording',
      allowedUnknown: [browserDetectorId],
    });
    link.report('muted');
    expect(controller.snapshot().decision).toMatchObject({
      state: 'paused',
      pauseReason: 'mute_detected',
    });
    link.closed();
    await vi.advanceTimersByTimeAsync(250);
    expect(controller.snapshot().decision).toMatchObject({
      state: 'recording',
      allowedUnknown: [browserDetectorId],
    });
  });

  it('keeps the Task 2.14 override working on the browser check', async () => {
    const { link, controller } = await policy('strict');
    const started = controller.startOverride();
    expect(started.accepted).toBe(true);
    expect(started.snapshot.override?.checks).toEqual([
      { detectorId: browserDetectorId, basis: 'unavailable' },
    ]);
    expect(controller.snapshot().decision.state).toBe('recording');
    // A known state from the extension ends the override, and muted pauses.
    link.report('muted');
    expect(controller.snapshot()).toMatchObject({
      override: null,
      decision: { state: 'paused', pauseReason: 'mute_detected' },
    });
  });

  it('never resumes while the manual pause holds', async () => {
    const { link, controller } = await policy('strict');
    controller.applyIntent('pause');
    link.report('unmuted');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(controller.snapshot().decision.pauseReason).toBe('manual');
  });
});
