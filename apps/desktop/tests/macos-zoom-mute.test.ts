import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MuteDetectorEvent } from '../src/main/mute/detector';
import {
  createMacOSZoomMuteDetector,
  developmentZoomDetectors,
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

  it('invalidates a changed process or window binding for the rest of the session', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = 'binding-changed\n';
    vi.advanceTimersByTime(150);
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('changed'),
    });
    vi.advanceTimersByTime(600);
    expect(helper.requests).toEqual(['r', 'r']);
    expect(helper.killed).toBe(true);
    await detector.stop();
  });

  it('invalidates the check when the kernel confirms the bound Zoom process ended', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = 'app-terminated\n';
    vi.advanceTimersByTime(150);
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('ended'),
    });
    expect(events.at(-1)).not.toHaveProperty('controlText');
    helper.reply = 'unmuted\n';
    vi.advanceTimersByTime(600);
    expect(helper.requests).toEqual(['r', 'r']);
    expect(helper.killed).toBe(true);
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

describe('macOS Zoom development gate', () => {
  const eligible = {
    platform: 'darwin',
    developmentRenderer: true,
    optIn: '1',
    conferenceApp: 'zoom',
    mainDirectory: '/development',
    microphoneAllowed: () => true,
  } as const;

  // The gate never reads a mute mode: Default is the only one (ADR 042).
  it('adds one desktop meeting check for an explicit macOS Zoom development session', () => {
    expect(developmentZoomDetectors(eligible)).toEqual([
      expect.objectContaining({
        id: 'macos-zoom-mute',
        kind: 'desktop-meeting-app',
      }),
    ]);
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
    expect(developmentZoomDetectors({ ...eligible, ...change })).toEqual([]);
  });
});
