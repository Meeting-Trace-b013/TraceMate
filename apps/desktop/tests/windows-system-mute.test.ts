import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWindowsSystemMuteDetector } from '../src/main/mute/windows-system-mute';
import type { MuteDetectorEvent } from '../src/main/mute/detector';
import type { Helper } from '../src/main/mute/system-mute-helper';
import { FakeMuteHelper } from './fakes/mute-helper';
import { describeMuteDetectorConformance } from './mute/detector-conformance';

const helperPath = 'C:\\Program Files\\TraceMate\\tracemate-windows-mute.exe';

function setup(
  overrides: Partial<
    Parameters<typeof createWindowsSystemMuteDetector>[0]
  > = {},
) {
  // helpers[n] serves the nth launch. The next one exists before it starts
  // so a test can script its first reply.
  const helpers: FakeMuteHelper[] = [new FakeMuteHelper()];
  const launch = vi.fn<(path: string, args: readonly string[]) => Helper>(
    () => {
      const helper = helpers.at(-1)!;
      helpers.push(new FakeMuteHelper());
      return helper;
    },
  );
  let allowed = true;
  const detector = createWindowsSystemMuteDetector({
    deviceId: 'default',
    helperPath,
    microphoneAllowed: () => allowed,
    launch,
    monotonicNow: () => Date.now(),
    ...overrides,
  });
  const events: MuteDetectorEvent[] = [];
  detector.subscribe((event) => events.push(event));
  return {
    detector,
    /** The first helper. */
    helper: helpers[0]!,
    /** The helper the next start will launch. */
    next: () => helpers.at(-1)!,
    helpers,
    launch,
    events,
    deny: () => {
      allowed = false;
    },
  };
}

function states(events: MuteDetectorEvent[]) {
  return events.map((event) => ('state' in event ? event.state : event.type));
}

describeMuteDetectorConformance('Windows system mute', () => {
  const session = setup();
  return {
    detector: session.detector,
    trigger: () => {
      for (const helper of session.helpers) helper.output('muted\n');
    },
  };
});

describe('Windows system mute helper transport', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('launches one helper with a fixed role and polls one request at a time', async () => {
    const pending = setup();
    const helper = pending.helper;
    const starting = pending.detector.start();
    expect(pending.launch).toHaveBeenCalledExactlyOnceWith(helperPath, [
      'console',
    ]);
    expect(helper.requests).toEqual(['r']);
    await starting;
    expect(pending.events.at(-1)).toMatchObject({
      state: 'unmuted',
      reason: 'The Windows input is unmuted.',
    });
    helper.reply = null;
    vi.advanceTimersByTime(150);
    expect(helper.requests).toEqual(['r', 'r']);
    vi.advanceTimersByTime(150);
    expect(helper.requests).toHaveLength(2);
    helper.output('mu');
    expect(pending.events).toHaveLength(1);
    helper.output('ted\n');
    expect(pending.events.at(-1)).toMatchObject({
      state: 'muted',
      reason: 'The Windows input is muted.',
    });
    await pending.detector.stop();
    expect(helper.killed).toBe(true);
  });

  it('reports master volume 0 as muted with its own reason', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.reply = 'volume-zero\n';
    vi.advanceTimersByTime(150);
    expect(events.at(-1)).toMatchObject({
      state: 'muted',
      reason: 'The Windows input volume is 0.',
    });
    helper.reply = 'unmuted\n';
    vi.advanceTimersByTime(150);
    expect(states(events)).toEqual(['unmuted', 'muted', 'unmuted']);
    await detector.stop();
  });

  it('maps Chromium communications to the eCommunications role', async () => {
    const { detector, launch } = setup({ deviceId: 'communications' });
    await detector.start();
    expect(launch).toHaveBeenCalledWith(helperPath, ['communications']);
    await detector.stop();
  });

  it.each(['3f1c9a0e5b7d', 'Default', 'console', '', '__proto__'])(
    'keeps an unmappable selection %j unknown without reading another device',
    async (deviceId) => {
      const { detector, launch, events } = setup({ deviceId });
      await detector.start();
      expect(launch).not.toHaveBeenCalled();
      expect(events).toEqual([
        expect.objectContaining({
          state: 'unknown',
          reason: 'Select System default to check Windows input mute.',
        }),
      ]);
      await detector.stop();
    },
  );

  it('allows a slow first start but enforces 300 ms on later requests', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    vi.advanceTimersByTime(4_000);
    expect(events).toHaveLength(0);
    helper.output('unmuted\n');
    await first;
    expect(states(events)).toEqual(['unmuted']);
    vi.advanceTimersByTime(150 + 299);
    expect(events).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'The Windows microphone check did not respond in time.',
    });
    expect(helper.killed).toBe(true);
    await detector.stop();
  });

  it('finishes startup as unknown when the helper never replies', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    vi.advanceTimersByTime(5_000);
    await first;
    expect(events).toEqual([
      expect.objectContaining({ state: 'unknown', reason: expect.any(String) }),
    ]);
    expect(helper.killed).toBe(true);
    await detector.stop();
  });

  it('rejects a late reply that arrives before the timeout handler runs', async () => {
    let monotonicTime = 0;
    const { detector, helper, events } = setup({
      monotonicNow: () => monotonicTime,
    });
    await detector.start();
    helper.reply = null;
    vi.advanceTimersByTime(150);
    monotonicTime = 300;
    helper.output('unmuted\n');
    expect(states(events)).toEqual(['unmuted', 'unknown']);
    expect(helper.killed).toBe(true);
    helper.output('muted\n');
    expect(events).toHaveLength(2);
    await detector.stop();
  });

  it.each([
    'unmuted\nmuted\n',
    'unmuted\r\n',
    'Unmuted\n',
    'muted',
    'muted \n',
    '0\n',
    'constructor\n',
    'a'.repeat(33),
  ])('rejects malformed or oversized output %j', async (reply) => {
    const { detector, helper, events } = setup();
    helper.reply = reply;
    const first = detector.start();
    vi.advanceTimersByTime(5_000);
    await first;
    expect(events).toEqual([
      expect.objectContaining({
        state: 'unknown',
        reason: expect.stringMatching(/invalid|in time/u),
      }),
    ]);
    expect(helper.killed).toBe(true);
    await detector.stop();
  });

  it('rejects output that arrives without a request', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.output('muted\n');
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'The Windows microphone check sent an invalid reading.',
    });
    expect(helper.killed).toBe(true);
    await detector.stop();
  });

  it.each(['unsupported', 'read-failed'])(
    'reports %s as unknown and accepts a later reading',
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
    'invalidates the binding on %s for the rest of the run and rebinds on the next start',
    async (reading) => {
      const session = setup();
      await session.detector.start();
      const first = session.helper;
      first.reply = `${reading}\n`;
      vi.advanceTimersByTime(150);
      expect(session.events.at(-1)).toMatchObject({
        state: 'unknown',
        reason: 'The Windows default input changed or became unavailable.',
      });
      expect(first.killed).toBe(true);
      first.output('unmuted\n');
      vi.advanceTimersByTime(600);
      expect(session.launch).toHaveBeenCalledOnce();
      expect(session.events).toHaveLength(2);
      await session.detector.stop();

      const second = session.next();
      await session.detector.start();
      expect(session.launch).toHaveBeenCalledTimes(2);
      expect(second).not.toBe(first);
      expect(second.killed).toBe(false);
      expect(session.events.at(-1)).toMatchObject({ state: 'unmuted' });
      await session.detector.stop();
    },
  );

  it('reports unavailable permission before launch and after it is revoked', async () => {
    const denied = setup();
    denied.deny();
    await denied.detector.start();
    expect(denied.launch).not.toHaveBeenCalled();
    expect(denied.events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'Windows microphone permission is unavailable.',
    });
    await denied.detector.stop();

    const session = setup();
    await session.detector.start();
    session.deny();
    vi.advanceTimersByTime(150);
    expect(session.events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'Windows microphone permission is unavailable.',
    });
    expect(session.helper.killed).toBe(true);
    await session.detector.stop();
  });

  it('discards a reading that arrives after permission is revoked', async () => {
    const { detector, helper, events, deny } = setup();
    await detector.start();
    helper.reply = null;
    vi.advanceTimersByTime(150);
    deny();
    helper.output('unmuted\n');
    expect(states(events)).toEqual(['unmuted', 'unknown']);
    await detector.stop();
  });

  it.each(['error', 'close'])(
    'replaces a known reading with unknown if the process emits %s',
    async (event) => {
      const { detector, helper, events } = setup();
      await detector.start();
      helper.emit(event, new Error('C:\\Users\\private\\details'));
      expect(events.at(-1)).toMatchObject({
        state: 'unknown',
        reason: 'The Windows microphone check stopped.',
      });
      expect(JSON.stringify(events)).not.toContain('private');
      await detector.stop();
    },
  );

  it('treats a broken stdin pipe as a stopped helper', async () => {
    const { detector, helper, events } = setup();
    await detector.start();
    helper.stdin.emit('error', new Error('EPIPE'));
    expect(events.at(-1)).toMatchObject({
      state: 'unknown',
      reason: 'The Windows microphone check stopped.',
    });
    await detector.stop();
  });

  it('finishes startup as unknown if the executable is missing', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    helper.emit('error', Object.assign(new Error('spawn ENOENT'), {}));
    await first;
    expect(events).toEqual([
      expect.objectContaining({
        state: 'unknown',
        reason: 'The Windows microphone check stopped.',
      }),
    ]);
    await detector.stop();
  });

  it('finishes startup as unknown if launching throws', async () => {
    const { detector, events } = setup({
      launch: () => {
        throw new Error('spawn EACCES');
      },
    });
    await detector.start();
    expect(events).toEqual([
      expect.objectContaining({
        state: 'unknown',
        reason: 'The Windows microphone check could not start.',
      }),
    ]);
    await detector.stop();
  });

  it('cancels an in-flight startup when stopped and ignores late output', async () => {
    const { detector, helper, events } = setup();
    helper.reply = null;
    const first = detector.start();
    await detector.stop();
    await first;
    helper.output('muted\n');
    vi.advanceTimersByTime(6_000);
    expect(events).toHaveLength(0);
    expect(helper.killed).toBe(true);
  });

  it('stops and restarts with a fresh helper and fresh deadlines', async () => {
    const session = setup();
    await session.detector.start();
    await session.detector.stop();
    expect(session.helpers[0]!.killed).toBe(true);
    session.helpers[0]!.output('muted\n');
    expect(states(session.events)).toEqual(['unmuted']);

    const second = session.next();
    expect(second).not.toBe(session.helpers[0]);
    await session.detector.start();
    second.reply = 'muted\n';
    vi.advanceTimersByTime(150);
    expect(states(session.events)).toEqual(['unmuted', 'unmuted', 'muted']);
    await session.detector.stop();
  });
});
