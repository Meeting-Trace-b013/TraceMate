import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MuteDetectorEvent } from '../src/main/mute/detector';
import {
  createMacOSZoomMuteDetector,
  macOSZoomDetectors,
} from '../src/main/mute/macos-zoom-mute';
import { FakeMuteHelper } from './fakes/mute-helper';
import { describeMuteDetectorConformance } from './mute/detector-conformance';

it.runIf(process.platform === 'darwin')(
  'maps only the verified native Zoom AX descriptions',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'tracemate-zoom-selector-'));
    const executable = join(directory, 'check-zoom-selector');
    try {
      execFileSync(
        'xcrun',
        [
          'clang',
          '-fobjc-arc',
          '-Wall',
          '-Wextra',
          '-Werror',
          fileURLToPath(
            new URL('./native/macos-zoom-mute.test.m', import.meta.url),
          ),
          '-framework',
          'AppKit',
          '-framework',
          'ApplicationServices',
          '-framework',
          'Security',
          '-o',
          executable,
        ],
        { timeout: 30_000 },
      );
      execFileSync(executable, { timeout: 5_000 });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  40_000,
);

function setup() {
  const helper = new FakeMuteHelper();
  const launch = vi.fn(() => helper);
  let monotonicOffset = 0;
  const detector = createMacOSZoomMuteDetector({
    helperPath: '/development/tracemate-macos-zoom-mute',
    microphoneAllowed: () => true,
    monotonicNow: () => Date.now() + monotonicOffset,
    launch,
  });
  const events: MuteDetectorEvent[] = [];
  detector.subscribe((event) => events.push(event));
  return {
    detector,
    helper,
    launch,
    events,
    jumpMonotonicClock: (ms: number) => {
      monotonicOffset += ms;
    },
  };
}

/** The first reply of every helper started from now on. */
const nextReply = { value: 'unmuted\n' };

/** Every launch gets its own helper, as in the app. */
function setupRestarts() {
  nextReply.value = 'unmuted\n';
  const permission = { allowed: true };
  const helpers: FakeMuteHelper[] = [];
  const launch = vi.fn(() => {
    const helper = new FakeMuteHelper();
    helper.reply = nextReply.value;
    helpers.push(helper);
    return helper;
  });
  const detector = createMacOSZoomMuteDetector({
    helperPath: '/development/tracemate-macos-zoom-mute',
    microphoneAllowed: () => permission.allowed,
    monotonicNow: () => Date.now(),
    launch,
  });
  const events: MuteDetectorEvent[] = [];
  detector.subscribe((event) => events.push(event));
  return { detector, helpers, launch, events, permission };
}

describeMuteDetectorConformance('macOS Zoom Desktop', () => {
  const { detector, helper } = setup();
  return { detector, trigger: () => helper.output('muted\n') };
});

describe('macOS Zoom helper', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reports exact verified English action labels and polls every 150 ms after a reply', async () => {
    const { detector, helper, launch, events } = setup();
    await detector.start();
    expect(launch).toHaveBeenCalledWith(
      '/development/tracemate-macos-zoom-mute',
      [],
    );
    expect(events.at(-1)).toMatchObject({
      state: 'unmuted',
      controlText: 'Mute my audio',
    });
    vi.advanceTimersByTime(149);
    expect(helper.requests).toEqual(['r']);
    helper.reply = 'muted\n';
    vi.advanceTimersByTime(1);
    expect(helper.requests).toEqual(['r', 'r']);
    expect(events.at(-1)).toMatchObject({
      state: 'muted',
      controlText: 'Unmute my audio',
    });
    await detector.stop();
  });

  it.each([
    'ambiguous',
    'missing-control',
    'missing-window',
    'minimized',
    'app-closed',
    'permission-denied',
    'unrecognized',
    'untrusted-app',
    'read-failed',
  ])('clears the known state and text when Zoom reports %s', async (code) => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = `${code}\n`;
    vi.advanceTimersByTime(150);
    expect(events.at(-1)).toMatchObject({ state: 'unknown' });
    expect(events.at(-1)).not.toHaveProperty('controlText');
    await detector.stop();
  });

  it('keeps the verified Join audio label local with an unknown state', async () => {
    const { detector, helper, events } = setup();
    helper.reply = 'disconnected\n';
    await detector.start();
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      controlText: 'Join audio',
    });
    await detector.stop();
  });

  it.each(['unmuted\r\n', 'unmuted\nmuted\n', 'toString\n', 'x'.repeat(33)])(
    'rejects malformed replies before accepting an unmuted observation (%j)',
    async (reply) => {
      const { detector, helper, events } = setup();
      helper.reply = reply;
      await detector.start();
      expect(events).toEqual([
        expect.objectContaining({
          state: 'unknown',
          reason: expect.stringContaining('invalid'),
        }),
      ]);
      expect(helper.killed).toBe(true);
      await detector.stop();
    },
  );

  it('discards a cold-start reading and requires a fresh poll before reporting unmuted', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    vi.advanceTimersByTime(540);
    helper.output('unmuted\n');
    await first;
    expect(events).toEqual([expect.objectContaining({ state: 'unknown' })]);
    expect(helper.killed).toBe(false);

    helper.reply = 'unmuted\n';
    vi.advanceTimersByTime(1);
    expect(helper.requests).toEqual(['r', 'r']);
    expect(events.at(-1)).toMatchObject({ state: 'unmuted' });
    await detector.stop();
  });

  it('ends a stalled first read after the startup deadline', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    vi.advanceTimersByTime(1_499);
    expect(events).toEqual([]);
    expect(helper.requests).toEqual(['r']);
    vi.advanceTimersByTime(1);
    await first;
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('did not respond'),
    });
    expect(helper.killed).toBe(true);
    await detector.stop();
  });

  it('expires an unrefreshed reading before the next request deadline and ignores late replies', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = null;
    vi.advanceTimersByTime(299);
    expect(helper.requests).toEqual(['r', 'r']);
    expect(events.at(-1)).toMatchObject({ state: 'unmuted' });
    vi.advanceTimersByTime(1);
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('expired'),
    });
    helper.output('unmuted\n');
    expect(events).toHaveLength(2);
    expect(helper.killed).toBe(true);
    await detector.stop();
  });

  it('rejects a reply after freshness expired even before the expiration timer runs', async () => {
    const { detector, helper, events, jumpMonotonicClock } = setup();
    await detector.start();
    helper.reply = null;
    vi.advanceTimersByTime(150);
    jumpMonotonicClock(150);
    helper.output('unmuted\n');
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('expired'),
    });
    expect(helper.killed).toBe(true);
    await detector.stop();
  });

  it('binds the new meeting window after the first one was replaced', async () => {
    // Joining a call replaces Zoom's preview window (team test, 2026-12-25).
    const { detector, helpers, launch, events } = setupRestarts();
    await detector.start();
    helpers[0]!.reply = 'binding-changed\n';
    vi.advanceTimersByTime(150);
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'The observed Zoom process or meeting window changed.',
    });
    expect(helpers[0]!.killed).toBe(true);
    vi.advanceTimersByTime(249);
    expect(launch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(events.at(-1)).toMatchObject({ state: 'unmuted' });
    // Every later mute and unmute is seen again.
    for (const state of ['muted', 'unmuted', 'muted'] as const) {
      helpers[1]!.reply = `${state}\n`;
      vi.advanceTimersByTime(150);
      expect(events.at(-1)).toMatchObject({ state });
    }
    // The ended helper is never read again.
    const count = events.length;
    helpers[0]!.output('unmuted\n');
    expect(events).toHaveLength(count);
    await detector.stop();
  });

  it.each([
    'missing-control',
    'missing-window',
    'minimized',
    'disconnected',
    'read-failed',
    'unrecognized',
    'ambiguous',
  ])(
    'stays paused after a mute while Zoom answers %s, until it shows an unmute (ADR 042)',
    async (code) => {
      const { detector, helpers, events } = setupRestarts();
      nextReply.value = 'muted\n';
      await detector.start();
      helpers[0]!.reply = `${code}\n`;
      vi.advanceTimersByTime(60_000);
      expect(
        events.every((event) => 'state' in event && event.state === 'muted'),
      ).toBe(true);
      expect(events.at(-1)).toMatchObject({
        reason: expect.stringContaining('last read'),
      });
      expect(events.at(-1)).not.toHaveProperty('controlText');
      helpers[0]!.reply = 'unmuted\n';
      vi.advanceTimersByTime(150);
      expect(events.at(-1)).toMatchObject({ state: 'unmuted' });
      // An unmute is not kept: an unread app is unknown again.
      helpers[0]!.reply = `${code}\n`;
      vi.advanceTimersByTime(1_200);
      expect(events.at(-1)).toMatchObject({ state: 'unknown' });
      await detector.stop();
    },
  );

  it('keeps a mute across a helper that ended and restarted', async () => {
    const { detector, helpers, launch, events } = setupRestarts();
    nextReply.value = 'muted\n';
    await detector.start();
    nextReply.value = 'missing-control\n';
    helpers[0]!.reply = 'binding-changed\n';
    vi.advanceTimersByTime(5_000);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(
      events.every((event) => 'state' in event && event.state === 'muted'),
    ).toBe(true);
    await detector.stop();
  });

  it('forgets a mute two seconds after the user left the call or closed Zoom', async () => {
    for (const code of ['not-in-meeting', 'app-closed', 'app-terminated']) {
      const { detector, helpers, events } = setupRestarts();
      nextReply.value = 'muted\n';
      await detector.start();
      nextReply.value = 'app-closed\n';
      helpers[0]!.reply = `${code}\n`;
      vi.advanceTimersByTime(1_900);
      expect(events.at(-1)).toMatchObject({ state: 'muted' });
      vi.advanceTimersByTime(600);
      expect(events.at(-1)).toMatchObject({ state: 'unknown' });
      await detector.stop();
    }
  });

  it('does not forget a mute for a window that is gone only briefly', async () => {
    const { detector, helpers, events } = setupRestarts();
    nextReply.value = 'muted\n';
    await detector.start();
    for (let round = 0; round < 5; round++) {
      helpers[0]!.reply = 'not-in-meeting\n';
      vi.advanceTimersByTime(1_500);
      helpers[0]!.reply = 'missing-control\n';
      vi.advanceTimersByTime(300);
    }
    expect(
      events.every((event) => 'state' in event && event.state === 'muted'),
    ).toBe(true);
    await detector.stop();
  });

  it('follows Zoom when it is closed and opened again', async () => {
    const { detector, helpers, events } = setupRestarts();
    await detector.start();
    helpers[0]!.reply = 'app-terminated\n';
    vi.advanceTimersByTime(150);
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'The observed Zoom Desktop process ended.',
    });
    expect(events.at(-1)).not.toHaveProperty('controlText');
    nextReply.value = 'app-closed\n';
    vi.advanceTimersByTime(250);
    expect(events.at(-1)).toMatchObject({ state: 'unknown' });
    helpers[1]!.reply = 'muted\n';
    vi.advanceTimersByTime(150);
    expect(events.at(-1)).toMatchObject({ state: 'muted' });
    await detector.stop();
  });

  it('waits longer after each helper that never answered, and starts over after a reading', async () => {
    const { detector, helpers, launch } = setupRestarts();
    await detector.start();
    nextReply.value = 'binding-changed\n';
    helpers[0]!.emit('close');
    let launches = 1;
    for (const wait of [250, 500, 1_000, 2_000, 5_000, 5_000]) {
      vi.advanceTimersByTime(wait - 1);
      expect(launch).toHaveBeenCalledTimes(launches);
      vi.advanceTimersByTime(1);
      launches += 1;
      expect(launch).toHaveBeenCalledTimes(launches);
    }
    nextReply.value = 'unmuted\n';
    vi.advanceTimersByTime(5_000);
    launches += 1;
    helpers.at(-1)!.emit('close');
    vi.advanceTimersByTime(250);
    expect(launch).toHaveBeenCalledTimes(launches + 1);
    await detector.stop();
  });

  it('starts no helper after a stop or without the microphone permission', async () => {
    const { detector, helpers, launch, permission } = setupRestarts();
    await detector.start();
    helpers[0]!.emit('close');
    await detector.stop();
    vi.advanceTimersByTime(60_000);
    expect(launch).toHaveBeenCalledTimes(1);

    await detector.start();
    expect(launch).toHaveBeenCalledTimes(2);
    permission.allowed = false;
    vi.advanceTimersByTime(60_000);
    expect(helpers[1]!.killed).toBe(true);
    expect(launch).toHaveBeenCalledTimes(2);
    await detector.stop();
  });

  it('keeps polling after an unbound app-closed reading without trusting a stale state', async () => {
    const { detector, helper, events } = setup();
    helper.reply = 'app-closed\n';
    await detector.start();
    expect(events.at(-1)).toMatchObject({ state: 'unknown' });
    helper.reply = 'muted\n';
    vi.advanceTimersByTime(150);
    expect(events.at(-1)).toMatchObject({ state: 'muted' });
    expect(helper.killed).toBe(false);
    await detector.stop();
  });

  it('clears a known observation when the helper exits unexpectedly', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.emit('close');
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('stopped'),
    });
    await detector.stop();
  });

  it('stops a pending read, cancels timers and ignores data after shutdown', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    await detector.stop();
    await first;
    helper.output('unmuted\n');
    vi.advanceTimersByTime(1000);
    expect(helper.killed).toBe(true);
    expect(helper.requests).toEqual(['r']);
    expect(events).toEqual([]);
  });
});

describe('macOS Zoom gate', () => {
  const eligible = {
    platform: 'darwin',
    beta: false,
    developmentRenderer: true,
    optIn: '1',
    conferenceApp: 'zoom',
    mainDirectory: '/development',
    microphoneAllowed: () => true,
  } as const;

  // The gate never reads a mute mode: Default is the only one (ADR 042).
  it('adds one desktop meeting check for an explicit macOS Zoom development session', () => {
    expect(macOSZoomDetectors(eligible)).toEqual([
      expect.objectContaining({
        id: 'macos-zoom-mute',
        kind: 'desktop-meeting-app',
      }),
    ]);
  });

  it('adds the check in a beta build with no development setting (ADR 045)', () => {
    const beta = {
      ...eligible,
      beta: true,
      developmentRenderer: false,
      optIn: undefined,
    };
    expect(macOSZoomDetectors(beta)).toHaveLength(1);
    expect(macOSZoomDetectors({ ...beta, conferenceApp: 'teams' })).toEqual([]);
    expect(macOSZoomDetectors({ ...beta, conferenceApp: null })).toEqual([]);
    expect(macOSZoomDetectors({ ...beta, platform: 'win32' })).toEqual([]);
  });

  it.each([
    { developmentRenderer: false },
    { optIn: undefined },
    { optIn: 'true' },
    { platform: 'win32' as const },
    { platform: 'linux' as const },
    { conferenceApp: 'teams' as const },
    { conferenceApp: null },
  ])('does not register the detector with %j', (change) => {
    expect(macOSZoomDetectors({ ...eligible, ...change })).toEqual([]);
  });
});
