import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMacOSSystemMuteDetector } from '../src/main/mute/macos-system-mute';
import type { MuteDetectorEvent } from '../src/main/mute/detector';
import { FakeMuteHelper } from './fakes/mute-helper';
import { describeMuteDetectorConformance } from './mute/detector-conformance';

it.runIf(process.platform === 'darwin')(
  'classifies real HAL property types with simulated mute and gain controls',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'tracemate-mac-input-'));
    const executable = join(directory, 'check-input-properties');
    const source = fileURLToPath(
      new URL('./native/macos-input-properties.test.c', import.meta.url),
    );
    try {
      execFileSync(
        'xcrun',
        [
          'clang',
          '-std=c11',
          '-fblocks',
          '-Wall',
          '-Wextra',
          '-Werror',
          source,
          '-framework',
          'CoreAudio',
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

function setup(
  overrides: Partial<Parameters<typeof createMacOSSystemMuteDetector>[0]> = {},
) {
  const helper = new FakeMuteHelper();
  const launch = vi.fn(() => helper);
  let allowed = true;
  const detector = createMacOSSystemMuteDetector({
    deviceId: 'default',
    helperPath: '/app/tracemate-macos-mute',
    microphoneAllowed: () => allowed,
    launch,
    monotonicNow: () => Date.now(),
    ...overrides,
  });
  const events: MuteDetectorEvent[] = [];
  detector.subscribe((event) => events.push(event));
  return {
    detector,
    helper,
    launch,
    events,
    deny: () => {
      allowed = false;
    },
  };
}

describeMuteDetectorConformance('macOS system mute', () => {
  const { detector, helper } = setup();
  return { detector, trigger: () => helper.output('muted\n') };
});

describe('macOS system mute helper transport', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reads only the default input and polls one request at a time', async () => {
    const { detector, helper, launch, events } = setup();
    helper.reply = null;
    const starting = detector.start();
    expect(launch).toHaveBeenCalledOnce();
    expect(helper.requests).toEqual(['r']);
    vi.advanceTimersByTime(150);
    expect(helper.requests).toHaveLength(1);
    helper.output('mu');
    expect(events).toHaveLength(0);
    helper.output('ted\n');
    await starting;
    expect(events.at(-1)).toMatchObject({ state: 'muted' });
    helper.reply = 'unmuted\n';
    vi.advanceTimersByTime(1);
    expect(helper.requests).toEqual(['r', 'r']);
    expect(events.at(-1)).toMatchObject({ state: 'unmuted' });
    await detector.stop();
    expect(helper.killed).toBe(true);
  });

  it('does not read the default device on behalf of an explicitly selected device', async () => {
    const { detector, launch, events } = setup({
      deviceId: 'opaque-device-id',
    });
    await detector.start();
    expect(launch).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('System default'),
    });
    await detector.stop();
  });

  it('reports exact input volume 0 as a known mute with its own reason', async () => {
    const { detector, helper, events } = setup();
    helper.reply = 'volume-zero\n';
    await detector.start();
    expect(events.at(-1)).toMatchObject({
      state: 'muted',
      reason: 'The macOS input volume is 0.',
    });
    await detector.stop();
  });

  it('reports unavailable permission before launch and after permission is revoked', async () => {
    const { detector, launch, events, deny } = setup();
    deny();
    await detector.start();
    expect(launch).not.toHaveBeenCalled();
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('permission'),
    });
    await detector.stop();

    const session = setup();
    await session.detector.start();
    session.deny();
    vi.advanceTimersByTime(150);
    expect(session.events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: expect.stringContaining('permission'),
    });
    expect(session.helper.killed).toBe(true);
    await session.detector.stop();
  });

  it.each(['unsupported', 'read-failed'])(
    'reports %s as unknown and accepts a subsequent good reading',
    async (reading) => {
      const { detector, helper, events } = setup();
      helper.reply = `${reading}\n`;
      await detector.start();
      expect(events.at(-1)).toMatchObject({ state: 'unknown' });
      helper.reply = 'muted\n';
      vi.advanceTimersByTime(150);
      expect(events.at(-1)).toMatchObject({ state: 'muted' });
      await detector.stop();
    },
  );

  it.each(['device-changed', 'device-unavailable'])(
    'invalidates the device binding on %s for the rest of the run',
    async (reading) => {
      const { detector, helper, launch, events } = setup();
      await detector.start();
      helper.reply = `${reading}\n`;
      vi.advanceTimersByTime(150);
      expect(events.at(-1)).toMatchObject({ state: 'unknown' });
      expect(helper.killed).toBe(true);
      helper.output('unmuted\n');
      vi.advanceTimersByTime(600);
      expect(launch).toHaveBeenCalledOnce();
      expect(events).toHaveLength(2);
      await detector.stop();
    },
  );

  it.each(['unmuted\nmuted\n', '0\n', 'a'.repeat(33)])(
    'rejects malformed helper output %j',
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

  it('discards a cold-start response and requires a fresh CoreAudio reading', async () => {
    let monotonicTime = 0;
    const { detector, helper, events } = setup({
      monotonicNow: () => monotonicTime,
    });
    helper.reply = null;
    const first = detector.start();
    monotonicTime = 412;
    helper.output('unmuted\n');
    await first;
    expect(events).toEqual([expect.objectContaining({ state: 'unknown' })]);
    expect(helper.killed).toBe(false);

    helper.reply = 'unmuted\n';
    vi.advanceTimersByTime(1);
    expect(helper.requests).toEqual(['r', 'r']);
    expect(events.at(-1)).toMatchObject({ state: 'unmuted' });
    await detector.stop();
    await detector.stop();
  });

  it('replaces the last known state if the helper stops replying', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = null;
    vi.advanceTimersByTime(299);
    expect(events.at(-1)).toMatchObject({ state: 'unmuted' });
    vi.advanceTimersByTime(1);
    expect(events.map((event) => 'state' in event && event.state)).toEqual([
      'unmuted',
      'unknown',
    ]);
    helper.output('muted\n');
    expect(events).toHaveLength(2);
    await detector.stop();
  });

  it.each(['error', 'close'])(
    'replaces a known reading if the process emits %s',
    async (event) => {
      const { detector, helper, events } = setup();
      await detector.start();
      helper.emit(event, new Error('private output'));
      expect(events.at(-1)).toMatchObject({
        state: 'unknown',
        reason: 'The macOS microphone check stopped.',
      });
      await detector.stop();
    },
  );

  it('cancels an in-flight startup when stopped and ignores any late output', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    await detector.stop();
    await first;
    helper.output('muted\n');
    vi.advanceTimersByTime(600);
    expect(events).toHaveLength(0);
    expect(helper.killed).toBe(true);
  });

  it('finishes startup as unknown if the executable is missing', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    helper.emit('error', new Error('private path'));
    await first;
    expect(events.at(-1)).toMatchObject({ state: 'unknown' });
    await detector.stop();
  });
});
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
