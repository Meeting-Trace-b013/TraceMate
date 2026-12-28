import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MuteDetectorEvent } from '../src/main/mute/detector';
import {
  createRecordingPolicyController,
  defaultResumeSettleMs,
  type RecordingPolicyController,
} from '../src/main/mute/policy-controller';
import {
  createWindowsZoomMuteDetector,
  windowsZoomDetectors,
} from '../src/main/mute/windows-zoom-mute';
import { FakeMuteHelper } from './fakes/mute-helper';
import { describeMuteDetectorConformance } from './mute/detector-conformance';

const framework = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'Microsoft.NET',
  'Framework64',
  'v4.0.30319',
);

it.runIf(process.platform === 'win32')(
  'maps only the verified Zoom toolbar labels and binding decisions natively',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'tracemate-zoom-selector-'));
    const executable = join(directory, 'check-zoom-selector.exe');
    try {
      execFileSync(
        join(framework, 'csc.exe'),
        [
          '-nologo',
          '-noconfig',
          '-warnaserror+',
          '-target:exe',
          '-platform:anycpu',
          `-r:${join(framework, 'System.dll')}`,
          `-r:${join(framework, 'Accessibility.dll')}`,
          '-main:TraceMate.WindowsZoomMute.SelectorTests',
          `-out:${executable}`,
          fileURLToPath(
            new URL('../native/windows-zoom-mute.cs', import.meta.url),
          ),
          fileURLToPath(
            new URL('./native/windows-zoom-mute.test.cs', import.meta.url),
          ),
        ],
        { timeout: 60_000, windowsHide: true },
      );
      expect(
        execFileSync(executable, { timeout: 10_000, windowsHide: true })
          .toString()
          .trim(),
      ).toBe('ok');
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  90_000,
);

function setup() {
  const helper = new FakeMuteHelper();
  const launch = vi.fn(() => helper);
  let monotonicOffset = 0;
  const detector = createWindowsZoomMuteDetector({
    helperPath: 'C:\\development\\tracemate-windows-zoom-mute.exe',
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
  const detector = createWindowsZoomMuteDetector({
    helperPath: 'C:\\development\\tracemate-windows-zoom-mute.exe',
    microphoneAllowed: () => permission.allowed,
    monotonicNow: () => Date.now(),
    launch,
  });
  const events: MuteDetectorEvent[] = [];
  detector.subscribe((event) => events.push(event));
  return { detector, helpers, launch, events, permission };
}

describeMuteDetectorConformance('Windows Zoom Desktop', () => {
  const { detector, helper } = setup();
  return { detector, trigger: () => helper.output('muted\n') };
});

describe('Windows Zoom helper', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reports the verified labels as desktop meeting checks and polls every 150 ms after a reply', async () => {
    const { detector, helper, launch, events } = setup();
    expect(detector).toMatchObject({
      id: 'windows-zoom-mute',
      kind: 'desktop-meeting-app',
      label: 'Zoom Desktop',
    });
    await detector.start();
    expect(launch).toHaveBeenCalledWith(
      'C:\\development\\tracemate-windows-zoom-mute.exe',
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
    'unrecognized',
    'untrusted-app',
  ])('clears the known state and text when Zoom reports %s', async (code) => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = `${code}\n`;
    vi.advanceTimersByTime(150);
    expect(events.at(-1)).toMatchObject({ state: 'unknown' });
    expect(events.at(-1)).not.toHaveProperty('controlText');
    expect(helper.killed).toBe(false);
    await detector.stop();
  });

  it('holds a known reading through failed reads for one second from its request', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = 'read-failed\n';
    vi.advanceTimersByTime(999);
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('expired'),
    });
    expect(helper.killed).toBe(false);
    await detector.stop();
  });

  it('holds a known reading for three seconds while the window is being moved', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = 'moving\n';
    vi.advanceTimersByTime(2_999);
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(events[1]).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('expired'),
    });
    await detector.stop();
  });

  it('reads a mute at once while the window is being moved', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = 'moving\n';
    vi.advanceTimersByTime(1_500);
    helper.reply = 'muted\n';
    vi.advanceTimersByTime(150);
    expect(events.at(-1)).toMatchObject({ state: 'muted' });
    await detector.stop();
  });

  it('does not treat a move as unmuted without a known reading', async () => {
    const { detector, helper, events } = setup();
    helper.reply = 'moving\n';
    await detector.start();
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'The Zoom window is being moved.',
    });
    await detector.stop();
  });

  it('does not let repeated failures extend a held reading, and reads a mute at once', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = 'read-failed\n';
    vi.advanceTimersByTime(300);
    helper.reply = 'muted\n';
    vi.advanceTimersByTime(150);
    expect(events.map((event) => 'state' in event && event.state)).toEqual([
      'unmuted',
      'muted',
    ]);
    await detector.stop();
  });

  it('accepts a late mute but never a late unmute', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = null;
    vi.advanceTimersByTime(500);
    helper.output('muted\n');
    expect(events.at(-1)).toMatchObject({ state: 'muted' });
    vi.advanceTimersByTime(1_300);
    helper.output('unmuted\n');
    expect(events.at(-1)).not.toMatchObject({ state: 'unmuted' });
    await detector.stop();
  });

  it('keeps reading after a transient read failure', async () => {
    const { detector, helper, events } = setup();
    helper.reply = 'read-failed\n';
    await detector.start();
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'Windows could not read the Zoom microphone control.',
    });
    helper.reply = 'muted\n';
    vi.advanceTimersByTime(150);
    expect(events.at(-1)).toMatchObject({ state: 'muted' });
    await detector.stop();
  });

  it('asks to keep the meeting controls visible when the toolbar is hidden', async () => {
    const { detector, helper, events } = setup();
    helper.reply = 'missing-control\n';
    await detector.start();
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('Keep meeting controls visible'),
    });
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

  it.each([
    'unmuted\r\n',
    'unmuted\nmuted\n',
    'toString\n',
    'permission-denied\n',
    'x'.repeat(33),
  ])(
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

  it('accepts a cold-start starting reply within five seconds, then reads with 300 ms deadlines', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    vi.advanceTimersByTime(4_999);
    expect(events).toEqual([]);
    helper.output('starting\n');
    await first;
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'The Zoom check is starting.',
    });
    expect(helper.killed).toBe(false);
    vi.advanceTimersByTime(150);
    expect(helper.requests).toEqual(['r', 'r']);
    helper.output('read-failed\n');
    vi.advanceTimersByTime(150);
    expect(helper.requests).toEqual(['r', 'r', 'r']);
    vi.advanceTimersByTime(299);
    expect(events.at(-1)).not.toMatchObject({
      reason: expect.stringContaining('did not respond'),
    });
    vi.advanceTimersByTime(1);
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('did not respond'),
    });
    expect(helper.killed).toBe(false);
    await detector.stop();
  });

  it('accepts the first known reading after starting', async () => {
    const { detector, helper, events } = setup();
    helper.reply = 'starting\n';
    await detector.start();
    helper.reply = null;
    vi.advanceTimersByTime(150);
    vi.advanceTimersByTime(100);
    helper.output('muted\n');
    expect(events.at(-1)).toMatchObject({
      state: 'muted',
      controlText: 'Unmute my audio',
    });
    expect(helper.killed).toBe(false);
    await detector.stop();
  });

  it('discards a known first reading that arrives after 300 ms, which is why the helper starts with starting', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    vi.advanceTimersByTime(300);
    helper.output('unmuted\n');
    await first;
    expect(events).toEqual([
      expect.objectContaining({
        state: 'unknown',
        reason: 'The Zoom mute reading expired.',
      }),
    ]);
    expect(helper.killed).toBe(false);
    vi.advanceTimersByTime(150);
    helper.output('unmuted\n');
    expect(events.at(-1)).toMatchObject({ state: 'unmuted' });
    await detector.stop();
  });

  it('ends a stalled first read after the startup deadline', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    vi.advanceTimersByTime(5_000);
    await first;
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'The Zoom accessibility helper did not respond in time.',
    });
    expect(helper.killed).toBe(true);
    await detector.stop();
  });

  it('expires an unrefreshed reading after one second, then recovers', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = null;
    vi.advanceTimersByTime(999);
    expect(helper.requests).toEqual(['r', 'r']);
    expect(events.at(-1)).toMatchObject({ state: 'unmuted' });
    vi.advanceTimersByTime(1);
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('expired'),
    });
    // The request sent at 150 ms is late, but a mute always applies.
    helper.output('muted\n');
    expect(events.at(-1)).toMatchObject({ state: 'muted' });
    expect(helper.killed).toBe(false);
    await detector.stop();
  });

  it('discards a reply later than 300 ms and keeps polling the same helper', async () => {
    const { detector, helper, launch, events } = setup();
    await detector.start();
    helper.reply = null;
    vi.advanceTimersByTime(1_450);
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('expired'),
    });
    const before = events.length;
    helper.output('unmuted\n');
    expect(events).toHaveLength(before);
    expect(helper.requests).toHaveLength(2);
    helper.reply = 'muted\n';
    vi.advanceTimersByTime(150);
    expect(helper.requests).toHaveLength(3);
    expect(events.at(-1)).toMatchObject({ state: 'muted' });
    expect(launch).toHaveBeenCalledTimes(1);
    await detector.stop();
  });

  it('honours an ended binding in a late reply', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = null;
    vi.advanceTimersByTime(1_000);
    helper.output('binding-changed\n');
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'The observed Zoom meeting window changed.',
    });
    expect(helper.killed).toBe(true);
    await detector.stop();
  });

  it('ends a helper that stays silent for five seconds', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = null;
    vi.advanceTimersByTime(150 + 4_999);
    expect(helper.killed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(helper.killed).toBe(true);
    expect(events.at(-1)).toMatchObject({ state: 'unknown' });
    await detector.stop();
  });

  it('reports an expired reading before accepting the next one when the expiration timer is late', async () => {
    const { detector, helper, events, jumpMonotonicClock } = setup();
    await detector.start();
    helper.reply = 'read-failed\n';
    vi.advanceTimersByTime(899);
    helper.reply = null;
    vi.advanceTimersByTime(1);
    jumpMonotonicClock(100);
    helper.output('unmuted\n');
    expect(events.slice(-2)).toEqual([
      expect.objectContaining({
        state: 'unknown',
        reason: expect.stringContaining('expired'),
      }),
      expect.objectContaining({ state: 'unmuted' }),
    ]);
    expect(helper.killed).toBe(false);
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
      reason: 'The observed Zoom meeting window changed.',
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
    'minimized',
    'disconnected',
    'read-failed',
    'moving',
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
      vi.advanceTimersByTime(3_200);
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
    for (const code of ['missing-window', 'app-closed', 'app-terminated']) {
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
      helpers[0]!.reply = 'missing-window\n';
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

  it('reports lost microphone permission without asking the helper', async () => {
    const helper = new FakeMuteHelper();
    const launch = vi.fn(() => helper);
    const detector = createWindowsZoomMuteDetector({
      helperPath: 'C:\\development\\tracemate-windows-zoom-mute.exe',
      microphoneAllowed: () => false,
      launch,
    });
    const events: MuteDetectorEvent[] = [];
    detector.subscribe((event) => events.push(event));
    await detector.start();
    expect(launch).not.toHaveBeenCalled();
    expect(events).toEqual([
      expect.objectContaining({
        state: 'unknown',
        reason: 'Windows microphone permission is unavailable.',
      }),
    ]);
    await detector.stop();
  });

  it('clears a known observation when the helper exits unexpectedly', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.emit('close');
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'The Zoom accessibility helper stopped.',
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
    vi.advanceTimersByTime(6_000);
    expect(helper.killed).toBe(true);
    expect(helper.requests).toEqual(['r']);
    expect(events).toEqual([]);
  });
});

describe('Windows Zoom gate', () => {
  const eligible = {
    platform: 'win32',
    beta: false,
    developmentRenderer: true,
    optIn: '1',
    conferenceApp: 'zoom',
    mainDirectory: 'C:\\development',
    microphoneAllowed: () => true,
  } as const;

  // The gate never reads a mute mode: Default is the only one (ADR 042).
  it('adds one desktop meeting check for an explicit Windows Zoom development session', () => {
    expect(windowsZoomDetectors(eligible)).toEqual([
      expect.objectContaining({
        id: 'windows-zoom-mute',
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
    expect(windowsZoomDetectors(beta)).toHaveLength(1);
    expect(windowsZoomDetectors({ ...beta, conferenceApp: 'teams' })).toEqual(
      [],
    );
    expect(windowsZoomDetectors({ ...beta, conferenceApp: null })).toEqual([]);
    expect(windowsZoomDetectors({ ...beta, platform: 'darwin' })).toEqual([]);
  });

  it.each([
    { developmentRenderer: false },
    { optIn: undefined },
    { optIn: 'true' },
    { platform: 'darwin' as const },
    { platform: 'linux' as const },
    { conferenceApp: 'teams' as const },
    { conferenceApp: 'google_meet' as const },
    { conferenceApp: 'other' as const },
    { conferenceApp: null },
  ])('does not register the detector with %j', (change) => {
    expect(windowsZoomDetectors({ ...eligible, ...change })).toEqual([]);
  });
});

describe('Windows Zoom check under the recording policy', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function session() {
    const { detector, helper } = setup();
    const policy = createRecordingPolicyController({
      detectors: [detector],
      consent: 'granted',
      unknownNoticeDelayMs: 0,
    });
    await policy.start();
    // The first reply and the resume settle period.
    vi.advanceTimersByTime(defaultResumeSettleMs + 150);
    return { policy, helper };
  }

  function zoomCheck(policy: RecordingPolicyController) {
    return policy
      .snapshot()
      .checks.find((check) => check.detectorId === 'windows-zoom-mute');
  }

  it('records while Zoom is unmuted, pauses on a Zoom mute and resumes on unmute', async () => {
    const { policy, helper } = await session();
    expect(policy.snapshot().decision.state).toBe('recording');
    expect(zoomCheck(policy)).toMatchObject({
      label: 'Zoom Desktop',
      verdict: 'pass',
      observation: { state: 'unmuted', controlText: 'Mute my audio' },
    });

    helper.reply = 'muted\n';
    vi.advanceTimersByTime(150);
    expect(policy.snapshot().decision).toMatchObject({
      state: 'paused',
      pauseReason: 'mute_detected',
      blockers: [{ kind: 'muted', detectorId: 'windows-zoom-mute' }],
    });
    expect(zoomCheck(policy)).toMatchObject({
      verdict: 'block',
      observation: { state: 'muted', controlText: 'Unmute my audio' },
    });

    helper.reply = 'unmuted\n';
    vi.advanceTimersByTime(150);
    // A resume waits for the settle period, so a flapping control stays paused.
    expect(policy.snapshot().decision.state).toBe('paused');
    vi.advanceTimersByTime(defaultResumeSettleMs);
    expect(policy.snapshot().decision.state).toBe('recording');
    await policy.stop();
  });

  it('keeps recording through an unknown Zoom reading and discloses it', async () => {
    const { policy, helper } = await session();
    helper.reply = 'missing-control\n';
    vi.advanceTimersByTime(150);
    expect(policy.snapshot().decision).toMatchObject({
      state: 'recording',
      blockers: [],
      allowedUnknown: ['windows-zoom-mute'],
    });
    expect(zoomCheck(policy)).toMatchObject({
      verdict: 'allow-unknown',
      observation: { state: 'unknown', controlText: null },
    });
    await policy.stop();
  });
});
