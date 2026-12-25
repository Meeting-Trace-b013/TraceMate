// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  microphoneReportIntervalMs,
  type MeetingRosterEntry,
  type PauseReason,
  type RecorderPresence,
} from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  toLiveStatusRow,
  type LiveStatusSnapshot,
  type LiveStatusState,
} from '../src/live-status';
import type { AuthController } from '../src/renderer/auth/auth-controller';
import { RecorderStatus } from '../src/renderer/components/RecorderStatus';
import {
  MeetingPanel,
  MeetingPanelView,
  panelHost,
} from '../src/renderer/meetings/MeetingPanel';
import {
  useMicrophoneReadiness,
  type DeviceListLike,
} from '../src/renderer/meetings/useMicrophoneReadiness';
import { meetingId, rosterEntry, user } from './fakes/api';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

const nowMs = Date.parse('2026-12-11T10:00:10.000Z');
const presence = (over: Partial<RecorderPresence> = {}): RecorderPresence =>
  ({
    status: 'recording',
    pauseReason: null,
    muteMode: 'default',
    chunksSaved: 9,
    chunksUploaded: 7,
    chunksWaiting: 2,
    lastHeartbeatAt: '2026-12-11T10:00:06.000Z',
    ...over,
  }) as RecorderPresence;

const member = (index: number, over: Partial<MeetingRosterEntry> = {}) =>
  toLiveStatusRow(
    rosterEntry({
      userId: `77777777-7777-4777-8777-${String(index).padStart(12, '0')}`,
      participantId: `66666666-6666-4666-8666-${String(index).padStart(12, '0')}`,
      displayName: `Person ${String(index).padStart(2, '0')}`,
      ...over,
    }),
  );

function snapshot(
  rows: ReturnType<typeof member>[],
  state: LiveStatusState = 'live',
): LiveStatusSnapshot {
  return { meetingId, state, rows, lastUpdatedAt: nowMs - 1_000 };
}

const html = (value: LiveStatusSnapshot, failed = false) =>
  renderToStaticMarkup(
    <MeetingPanelView snapshot={value} failed={failed} nowMs={nowMs} />,
  );

/** Text content with tags removed, for reading what a person sees. */
const text = (markup: string) => markup.replace(/<[^>]+>/gu, ' ');

describe('meeting panel view (FR-039)', () => {
  it('lists every member with attendance, consent, microphone and recording in words', () => {
    const markup = html(
      snapshot([
        member(0, { isHost: true, recorderPresence: presence() }),
        member(1, {
          recorderPresence: presence({
            status: 'paused',
            pauseReason: 'mute_detected',
            // A heartbeat stored before ADR 042 retired Strict.
            muteMode: 'strict',
          }),
        }),
        member(2, { microphone: 'no_permission' }),
        member(3, { participantId: null, consent: 'withdrawn' }),
        member(4, {
          participantId: null,
          consent: 'no_consent',
          projectRole: 'leader',
        }),
      ]),
    );
    const words = text(markup);
    expect(markup).toContain('Members (5)');
    expect(markup.match(/<li class="meeting-panel-member"/gu)).toHaveLength(5);
    for (const label of [
      'Host',
      'Joined · Zoom',
      'Not joined',
      'Consented',
      'Withdrawn',
      'No consent',
      'Ready',
      'No permission',
      'Recording',
      'Paused · Muted',
      'Not reported yet',
      'Saved 9 · uploaded 7 · waiting 2',
      'Leader',
    ])
      expect(words).toContain(label);
    // One Smart Mute behaviour, so the panel names no mode (ADR 042).
    expect(words).not.toMatch(/Strict|Default mode/u);
    expect(words).toContain(
      '3 of 5 in the meeting. Recording consent: 3 consented, 1 no consent, 1 withdrawn.',
    );
    // Names keep their own direction.
    expect(markup).toContain('<bdi dir="auto">Person 00</bdi>');
  });

  it('says who left or was disconnected, when, and shows each join and leave (FEAT-09)', () => {
    const joinedAt = '2026-12-11T09:00:00.000Z';
    const leftAt = '2026-12-11T09:15:00.000Z';
    const backAt = '2026-12-11T09:20:00.000Z';
    const markup = html(
      snapshot([
        member(0, {
          present: false,
          intervals: [{ joinedAt, leftAt, leaveReason: 'left' }],
        }),
        member(1, {
          present: false,
          intervals: [{ joinedAt, leftAt, leaveReason: 'disconnected' }],
          recorderPresence: presence(),
        }),
        member(2, {
          present: true,
          intervals: [
            { joinedAt, leftAt, leaveReason: 'left' },
            { joinedAt: backAt, leftAt: null, leaveReason: null },
          ],
        }),
        member(3, {
          present: true,
          intervals: [{ joinedAt, leftAt: null, leaveReason: null }],
        }),
      ]),
    );
    const rows = markup.match(/<li class="meeting-panel-member".*?<\/li>/gu)!;
    const time = (value: string) =>
      new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(
        new Date(value),
      );
    expect(text(rows[0]!)).toContain(`Left at ${time(leftAt)} · Zoom`);
    expect(rows[0]).toContain('data-tone="absent"');
    // A disconnected desktop may still be recording, so it says so.
    expect(text(rows[1]!)).toContain(`Disconnected at ${time(leftAt)} · Zoom`);
    expect(text(rows[1]!)).toContain('Recording');
    expect(text(rows[2]!)).toContain('Joined · Zoom');
    expect(text(rows[2]!)).toContain(
      `Joined ${time(joinedAt)} · left ${time(leftAt)} · rejoined ${time(backAt)}`,
    );
    // One open stay has nothing to tell.
    expect(rows[3]).not.toContain('meeting-panel-stays');
    expect(text(markup)).toContain('2 of 4 in the meeting.');
    expect(text(markup)).toMatch(/Left\s+They selected Leave meeting/u);
  });

  it('shows only consent for a member who has not joined', () => {
    const markup = html(snapshot([member(0, { participantId: null })]));
    expect(markup).toContain('data-tone="absent"');
    const row = /<li class="meeting-panel-member".*?<\/li>/u.exec(markup)![0];
    expect(text(row)).toMatch(/Consent\s+Consented/u);
    expect(text(row)).not.toMatch(/Microphone|Recording|Not reported yet/u);
  });

  it('says whose TraceMate is closed, joined or not, in words (FEAT-08)', () => {
    const markup = html(
      snapshot([
        member(0, { online: false }),
        member(1, { participantId: null, online: false }),
        member(2),
      ]),
    );
    const rows = markup.match(/<li class="meeting-panel-member".*?<\/li>/gu)!;
    expect(text(rows[0]!)).toContain('TraceMate closed');
    expect(text(rows[1]!)).toMatch(/Not joined\s+·\s+TraceMate closed/u);
    expect(text(rows[2]!)).not.toContain('TraceMate closed');
    expect(text(markup)).toMatch(
      /TraceMate closed\s+Their TraceMate is closed, signed out, or has not reached the server for over 45 seconds\./u,
    );
  });

  it('says whose connection was just lost, before their TraceMate counts as closed', () => {
    const markup = html(
      snapshot([
        member(0, { connectionLost: true }),
        member(1, { online: false, connectionLost: false }),
        member(2),
      ]),
    );
    const rows = markup.match(/<li class="meeting-panel-member".*?<\/li>/gu)!;
    expect(text(rows[0]!)).toContain('Connection lost');
    expect(text(rows[0]!)).not.toContain('TraceMate closed');
    expect(text(rows[1]!)).toContain('TraceMate closed');
    expect(text(rows[1]!)).not.toContain('Connection lost');
    expect(text(rows[2]!)).not.toMatch(/Connection lost|TraceMate closed/u);
    expect(text(markup)).toMatch(/Connection lost\s+Their TraceMate stopped/u);
  });

  it('knows the Host only from a current read (FEAT-08)', () => {
    const rows = [
      member(0, { isHost: true, online: false, displayName: 'Hana' }),
      member(1),
    ];
    expect(panelHost(snapshot(rows))).toEqual({
      displayName: 'Hana',
      online: false,
    });
    for (const state of [
      'loading',
      'stale',
      'ended',
      'forbidden',
      'not_found',
      'signed_out',
    ] as const)
      expect(panelHost(snapshot(rows, state))).toBeNull();
    expect(panelHost(snapshot([member(1)]))).toBeNull();
  });

  it('marks each row by attendance, consent and recorder state apart', () => {
    const markup = html(
      snapshot([
        member(0, { recorderPresence: presence() }),
        member(1, {
          recorderPresence: presence({
            status: 'paused',
            pauseReason: 'mute_unavailable',
          }),
        }),
        member(2, { recorderPresence: presence({ status: 'idle' }) }),
        member(3, { recorderPresence: presence({ status: 'no_signal' }) }),
        member(4),
        member(5, { consent: 'withdrawn', recorderPresence: presence() }),
        member(6, { participantId: null }),
      ]),
    );
    const tones = [...markup.matchAll(/data-tone="([a-z]+)"/gu)].map(
      (match) => match[1],
    );
    expect(tones).toEqual([
      'recording',
      'paused',
      'connected',
      'stale',
      'waiting',
      'unavailable',
      'absent',
    ]);
    // A member who withdrew is named as not recorded, whatever the laptop said.
    expect(text(markup)).toMatch(/Withdrawn · not recorded/u);
  });

  it('totals waiting uploads only once a laptop reports, and says it is not final', () => {
    expect(html(snapshot([member(0)]))).not.toContain('Waiting uploads');
    const words = text(
      html(
        snapshot([
          member(0, { recorderPresence: presence() }),
          member(1, {
            recorderPresence: presence({ status: 'idle', chunksWaiting: 5 }),
          }),
        ]),
      ),
    );
    expect(words).toMatch(/Waiting uploads across reporting laptops:\s+7/u);
    expect(words).toMatch(/heartbeats, not a final count/u);
  });

  it('counts recorders and ready microphones over joined members only', () => {
    const markup = html(
      snapshot([
        member(0, { recorderPresence: presence() }),
        member(1, { microphone: 'no_device' }),
        member(2, { participantId: null }),
      ]),
    );
    expect(text(markup)).toMatch(/Recording\s+1/u);
    expect(text(markup)).toMatch(/Microphones ready\s+1/u);
  });

  it.each<[PauseReason, string]>([
    ['mute_detected', 'Paused · Muted'],
    ['mute_unavailable', 'Paused · Mute status unknown'],
    ['device_interrupted', 'Paused · Microphone disconnected'],
  ])(
    'names the pause reason %s and explains it in the key',
    (reason, label) => {
      const markup = html(
        snapshot([
          member(0, {
            recorderPresence: presence({
              status: 'paused',
              pauseReason: reason,
            }),
          }),
        ]),
      );
      expect(text(markup)).toContain(label);
      expect(markup).toContain(`<dt>${label}</dt>`);
      expect(markup).not.toContain(`>${reason}<`);
    },
  );

  it('never shows audio levels or other private details', () => {
    const words = text(
      html(snapshot([member(0, { recorderPresence: presence() })])),
    );
    expect(words).not.toMatch(/level|dB|transcript|audio file/iu);
  });

  it('keeps one live region, holding only the state line', () => {
    const markup = html(
      snapshot(
        Array.from({ length: 24 }, (_, index) =>
          member(index, { recorderPresence: presence() }),
        ),
      ),
    );
    expect(markup.match(/<li class="meeting-panel-member"/gu)).toHaveLength(24);
    const live = [
      ...markup.matchAll(/<div[^>]*role="status"[^>]*>(.*?)<\/div>/gu),
    ];
    expect(live).toHaveLength(1);
    expect(live[0]![1]).toBe('');
  });

  it('marks stale data with the last updated time and keeps the rows', () => {
    const markup = html(snapshot([member(0)], 'stale'));
    expect(text(markup)).toMatch(
      /Cannot reach the server\. Showing what was known at/u,
    );
    expect(text(markup)).toMatch(/Last updated .* \(stale\)/u);
    expect(markup.match(/<li class="meeting-panel-member"/gu)).toHaveLength(1);
  });

  it.each([
    ['loading', /Loading members/u],
    ['ended', /meeting has ended\. The member list has stopped updating/u],
    [
      'forbidden',
      /Only the current Meeting Host, the project Leader and its Co-Leaders can see the member list/u,
    ],
    ['not_found', /no longer available to you/u],
    ['signed_out', /session has ended/u],
  ] as const)('says %s plainly', (state, message) => {
    expect(text(html(snapshot([member(0)], state)))).toMatch(message);
  });

  it('hides the rows when the server refuses them', () => {
    const markup = html(snapshot([member(0)], 'forbidden'));
    expect(markup).not.toContain('meeting-panel-member');
    expect(markup).not.toContain('role="alert"');
  });

  it('reports a failed start', () => {
    expect(text(html(snapshot([], 'loading'), true))).toMatch(
      /could not start/u,
    );
  });

  it('shows a recorder status alone when a paused row has no reason', () => {
    const markup = renderToStaticMarkup(
      <RecorderStatus status="paused" pauseReason={null} />,
    );
    expect(text(markup).trim()).toBe('Paused');
  });

  it('uses logical CSS only, and wraps below the room in a narrow window', () => {
    const css = readFileSync(
      join(
        process.cwd(),
        'apps/desktop/src/renderer/meetings/meeting-panel.css',
      ),
      'utf8',
    );
    expect(css).toContain('inset-inline-start');
    expect(css).not.toMatch(
      /\b(margin-left|margin-right|padding-left|padding-right|border-left|border-right|text-align:\s*(left|right))\b/u,
    );
    expect(css).toMatch(/\.meeting-layout \{[^}]*flex-wrap:\s*wrap;/u);
  });
});

describe('meeting panel watching', () => {
  let container: HTMLDivElement;
  let root: Root;
  type Listener = (value: LiveStatusSnapshot) => void;
  let listeners: Listener[];
  const bridge = {
    getSession: vi.fn(),
    watchLiveStatus: vi.fn(async () => ({ ok: true, value: null })),
    unwatchLiveStatus: vi.fn(async () => ({ ok: true, value: null })),
    onLiveStatusChanged: vi.fn((listener: Listener) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    }),
  };
  const controller = {
    getState: vi.fn(() => ({
      status: 'signed-in',
      session: { user, expiresAt: '2026-12-11T12:00:00.000Z' },
      generation: 1,
    })),
    run: vi.fn((request: (b: typeof bridge) => Promise<unknown>) =>
      request(bridge),
    ),
  } as unknown as AuthController & { run: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    listeners = [];
    bridge.getSession.mockResolvedValue({ status: 'signed-out' });
    Object.assign(window, { traceMate: bridge });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    Reflect.deleteProperty(window, 'traceMate');
    vi.clearAllMocks();
  });

  it('watches while open, follows its own meeting and unwatches on close', async () => {
    await act(async () => {
      root.render(
        <MeetingPanel controller={controller} meetingId={meetingId} />,
      );
    });
    expect(bridge.watchLiveStatus).toHaveBeenCalledWith(meetingId);
    expect(container.textContent).toContain('Loading members');
    await act(async () => {
      listeners[0]!({ ...snapshot([member(0)]), meetingId: 'other' });
    });
    expect(container.querySelector('.meeting-panel-member')).toBeNull();
    await act(async () => {
      listeners[0]!(snapshot([member(0), member(1, { participantId: null })]));
    });
    expect(container.querySelectorAll('.meeting-panel-member')).toHaveLength(2);
    act(() => root.unmount());
    expect(bridge.unwatchLiveStatus).toHaveBeenCalledTimes(1);
    expect(listeners).toHaveLength(0);
    root = createRoot(container);
  });

  it('asks for the role again when the server refuses the list', async () => {
    const onAccessLost = vi.fn();
    await act(async () => {
      root.render(
        <MeetingPanel
          controller={controller}
          meetingId={meetingId}
          onAccessLost={onAccessLost}
        />,
      );
    });
    await act(async () => {
      listeners[0]!(snapshot([], 'forbidden'));
    });
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });

  it('tells the room about the Host, and forgets them when it closes (FEAT-08)', async () => {
    const onHost = vi.fn();
    await act(async () => {
      root.render(
        <MeetingPanel
          controller={controller}
          meetingId={meetingId}
          onHost={onHost}
        />,
      );
    });
    expect(onHost).toHaveBeenLastCalledWith(null);
    const host = (online: boolean) =>
      member(0, { isHost: true, online, displayName: 'Hana' });
    await act(async () => {
      listeners[0]!(snapshot([host(true), member(1)]));
    });
    expect(onHost).toHaveBeenLastCalledWith({
      displayName: 'Hana',
      online: true,
    });
    await act(async () => {
      listeners[0]!(snapshot([host(false), member(1)]));
    });
    expect(onHost).toHaveBeenLastCalledWith({
      displayName: 'Hana',
      online: false,
    });
    // Old rows offer nothing.
    await act(async () => {
      listeners[0]!(snapshot([host(false)], 'stale'));
    });
    expect(onHost).toHaveBeenLastCalledWith(null);
    await act(async () => {
      listeners[0]!(snapshot([host(false)]));
    });
    act(() => root.unmount());
    expect(onHost).toHaveBeenLastCalledWith(null);
    root = createRoot(container);
  });

  it('returns the app to sign-in when main reports the session ended', async () => {
    await act(async () => {
      root.render(
        <MeetingPanel controller={controller} meetingId={meetingId} />,
      );
    });
    await act(async () => {
      listeners[0]!(snapshot([], 'signed_out'));
    });
    expect(controller.run).toHaveBeenCalled();
    const result = await controller.run.mock.results.at(-1)!.value;
    expect(result).toMatchObject({ ok: false, error: { kind: 'signed-out' } });
  });
});

describe('microphone readiness reports (FR-039)', () => {
  let container: HTMLDivElement;
  let root: Root;
  const report = vi.fn(async () => ({ ok: true, value: null }));
  let inputs: { kind: string }[];
  let changed: (() => void) | null;
  const devices: DeviceListLike = {
    enumerateDevices: vi.fn(async () => inputs),
    addEventListener: vi.fn((_type, listener) => {
      changed = listener;
    }),
    removeEventListener: vi.fn(() => {
      changed = null;
    }),
  };

  function Probe({ id }: { id: string | null }) {
    useMicrophoneReadiness(id, devices);
    return null;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    inputs = [{ kind: 'videoinput' }, { kind: 'audioinput' }];
    changed = null;
    Object.assign(window, { traceMate: { reportMicrophoneReadiness: report } });
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    Reflect.deleteProperty(window, 'traceMate');
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('reports nothing outside a live meeting the person joined', async () => {
    await act(async () => root.render(<Probe id={null} />));
    expect(devices.enumerateDevices).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('reports at once, on a timer and when a device changes, and stops on leave', async () => {
    await act(async () => root.render(<Probe id={meetingId} />));
    expect(report).toHaveBeenLastCalledWith(meetingId, true);

    inputs = [{ kind: 'videoinput' }];
    await act(async () => changed!());
    expect(report).toHaveBeenLastCalledWith(meetingId, false);

    inputs = [{ kind: 'audioinput' }];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(microphoneReportIntervalMs);
    });
    expect(report).toHaveBeenLastCalledWith(meetingId, true);
    expect(report).toHaveBeenCalledTimes(3);

    await act(async () => root.render(<Probe id={null} />));
    expect(changed).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(microphoneReportIntervalMs * 2);
    });
    expect(report).toHaveBeenCalledTimes(3);
  });

  it('keeps going after a failed device list', async () => {
    vi.mocked(devices.enumerateDevices).mockRejectedValueOnce(new Error('x'));
    await act(async () => root.render(<Probe id={meetingId} />));
    expect(report).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(microphoneReportIntervalMs);
    });
    expect(report).toHaveBeenCalledWith(meetingId, true);
  });
});
