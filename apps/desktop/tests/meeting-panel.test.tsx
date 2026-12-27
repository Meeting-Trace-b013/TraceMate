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
import {
  MeetingPanel,
  MeetingPanelView,
  panelHost,
} from '../src/renderer/meetings/MeetingPanel';
import {
  initialsOf,
  matchesSearch,
  participantGroup,
  participantNote,
  type ParticipantGroupKey,
} from '../src/renderer/meetings/participant-groups';
import {
  useMicrophoneReadiness,
  type DeviceListLike,
} from '../src/renderer/meetings/useMicrophoneReadiness';
import { meetingId, rosterEntry, user } from './fakes/api';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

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
  return {
    meetingId,
    state,
    rows,
    lastUpdatedAt: Date.parse('2026-12-11T10:00:09.000Z'),
  };
}

/** When the Host started the recording that `presence()` reports to. */
const recordingOn = '2026-12-11T10:00:00.000Z';

/** Text content with tags removed, for reading what a person sees. */
const text = (markup: string) => markup.replace(/<[^>]+>/gu, ' ');

const markupOf = (
  value: LiveStatusSnapshot,
  recordingStartedAt: string | null = recordingOn,
  failed = false,
) =>
  renderToStaticMarkup(
    <MeetingPanelView
      snapshot={value}
      failed={failed}
      recordingStartedAt={recordingStartedAt}
    />,
  );

const noSignal = (lastHeartbeatAt = '2026-12-11T10:00:06.000Z') =>
  presence({ status: 'no_signal', lastHeartbeatAt });

describe('participant groups (FR-039)', () => {
  it.each<
    [
      string,
      Partial<MeetingRosterEntry>,
      string | null,
      ParticipantGroupKey | null,
      string | null,
    ]
  >([
    // name, roster entry, recording started at, group, note
    [
      'a recorder at work',
      { recorderPresence: presence() },
      recordingOn,
      'recording',
      null,
    ],
    [
      'a detected mute',
      {
        recorderPresence: presence({
          status: 'paused',
          pauseReason: 'mute_detected',
        }),
      },
      recordingOn,
      'paused',
      'Muted',
    ],
    ['someone waiting for the Host to record', {}, null, 'ready', null],
    [
      'an idle recorder before the recording',
      { recorderPresence: presence({ status: 'idle' }) },
      null,
      'ready',
      null,
    ],
    // A Privacy stop, or a desktop still starting.
    [
      'an idle recorder while recording is on',
      { recorderPresence: presence({ status: 'idle' }) },
      recordingOn,
      'ready',
      'Not recording',
    ],
    [
      'someone who never consented',
      { consent: 'no_consent' },
      recordingOn,
      'no_consent',
      null,
    ],
    // Whatever the laptop last said, a withdrawal comes first.
    [
      'someone who withdrew',
      { consent: 'withdrawn', recorderPresence: presence() },
      recordingOn,
      'no_consent',
      'Withdrawn',
    ],
    [
      'a recorder that went silent in this recording',
      { recorderPresence: noSignal() },
      recordingOn,
      'no_signal',
      'No recording report',
    ],
    // ADR 028: every normal stop turns into No signal after 20 seconds.
    [
      'the silence after the Host stopped recording',
      { recorderPresence: noSignal() },
      null,
      'ready',
      null,
    ],
    [
      'silence left over from the recording before this one',
      {
        recorderPresence: noSignal('2026-12-11T09:40:00.000Z'),
      },
      recordingOn,
      'ready',
      'Not recording',
    ],
    [
      'a missing microphone',
      { microphone: 'no_device' },
      null,
      'no_signal',
      'No microphone',
    ],
    [
      'a refused microphone',
      { microphone: 'no_permission' },
      null,
      'no_signal',
      'Microphone not allowed',
    ],
    [
      'a microphone not reported yet',
      { microphone: 'unknown' },
      null,
      'ready',
      null,
    ],
    [
      'a closed TraceMate',
      { online: false },
      null,
      'no_signal',
      'TraceMate closed',
    ],
    [
      'a connection just lost',
      { connectionLost: true },
      null,
      'no_signal',
      'Connection lost',
    ],
    // The server still says Recording, so the group does too.
    [
      'a connection lost while recording',
      { connectionLost: true, recorderPresence: presence() },
      recordingOn,
      'recording',
      'Connection lost',
    ],
    [
      'a member who has not joined',
      { participantId: null },
      recordingOn,
      null,
      null,
    ],
    [
      'someone who left',
      {
        present: false,
        intervals: [
          {
            joinedAt: '2026-12-11T09:00:00.000Z',
            leftAt: '2026-12-11T09:15:00.000Z',
            leaveReason: 'left',
          },
        ],
      },
      recordingOn,
      null,
      null,
    ],
    [
      'someone disconnected from the meeting',
      {
        present: false,
        recorderPresence: presence(),
        intervals: [
          {
            joinedAt: '2026-12-11T09:00:00.000Z',
            leftAt: '2026-12-11T09:15:00.000Z',
            leaveReason: 'disconnected',
          },
        ],
      },
      recordingOn,
      null,
      null,
    ],
  ])('groups %s', (_name, entry, startedAt, group, note) => {
    const row = member(0, entry);
    expect(participantGroup(row, startedAt)).toBe(group);
    if (group)
      expect(participantNote(row, group, startedAt)?.text ?? null).toBe(note);
  });

  it.each<[PauseReason, string]>([
    ['mute_detected', 'Muted'],
    ['mute_unavailable', 'Mute status unknown'],
    ['device_interrupted', 'Microphone disconnected'],
  ])('names the pause reason %s in words', (pauseReason, label) => {
    const markup = markupOf(
      snapshot([
        member(0, {
          recorderPresence: presence({ status: 'paused', pauseReason }),
        }),
      ]),
    );
    expect(text(markup)).toContain(label);
    expect(markup).not.toContain(pauseReason);
  });

  it.each([
    ['Mona Adel', 'MA'],
    ['mona', 'M'],
    ['Ana María de la Cruz', 'AC'],
    ['  Élodie   (QA) ', 'ÉQ'],
    ['أحمد سمير', 'أ\u200cس'],
    ['👩‍💻 Dana', 'D'],
    ['👩‍💻', '?'],
  ])('takes the initials of %s', (name, initials) => {
    expect(initialsOf(name).normalize('NFC')).toBe(initials);
  });

  it('searches names without regard to case, accents or spaces around', () => {
    expect(matchesSearch('José Álvarez', ' jose ')).toBe(true);
    expect(matchesSearch('أحمد سمير', 'احمد')).toBe(true);
    expect(matchesSearch('Mona Adel', 'adel')).toBe(true);
    expect(matchesSearch('Mona Adel', 'omar')).toBe(false);
  });
});

describe('meeting panel view (FR-039)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const show = (
    rows: ReturnType<typeof member>[],
    state: LiveStatusState = 'live',
    recordingStartedAt: string | null = recordingOn,
  ) =>
    act(() =>
      root.render(
        <MeetingPanelView
          snapshot={snapshot(rows, state)}
          recordingStartedAt={recordingStartedAt}
        />,
      ),
    );
  /** Each group as its heading and the names under it, or null if closed. */
  const groups = () =>
    [...container.querySelectorAll('.meeting-panel-group')].map((group) => [
      group.querySelector('h3')!.textContent,
      group.querySelector('ul')
        ? [
            ...group.querySelectorAll('.meeting-panel-name bdi:first-child'),
          ].map((name) => name.textContent)
        : null,
    ]);
  const toggle = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('h3 button')].find(
      (button) => button.textContent?.startsWith(label),
    )!;
  const click = (label: string) => act(() => toggle(label).click());
  const search = (value: string) =>
    act(() => {
      const field = container.querySelector<HTMLInputElement>(
        'input[type="search"]',
      )!;
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });

  const everyStatus = () => [
    member(0, { isHost: true, recorderPresence: presence() }),
    member(1, { recorderPresence: presence() }),
    member(2, { recorderPresence: presence({ status: 'idle' }) }),
    member(3, {
      recorderPresence: presence({
        status: 'paused',
        pauseReason: 'mute_detected',
      }),
    }),
    member(4, { consent: 'no_consent' }),
    member(5, { recorderPresence: noSignal() }),
    member(6, { participantId: null }),
  ];

  it('groups who is in the meeting by status, with a count for each and in total', () => {
    show(everyStatus());
    expect(container.querySelector('h2')!.textContent).toBe('In this meeting');
    expect(container.querySelector('.meeting-panel-total')!.textContent).toBe(
      '6 joined',
    );
    expect(groups()).toEqual([
      ['Recording 2', ['Person 00', 'Person 01']],
      ['Ready 1', ['Person 02']],
      ['Paused 1', ['Person 03']],
      ['No consent 1', ['Person 04']],
      ['No signal 1', ['Person 05']],
    ]);
    // Only people who joined, never the rest of the project.
    expect(container.textContent).not.toContain('Person 06');
  });

  it('hides empty groups', () => {
    show([member(0, { recorderPresence: presence() })]);
    expect(groups()).toEqual([['Recording 1', ['Person 00']]]);
  });

  it('shows initials, the name in its own direction and Host on the Host only', () => {
    show([
      member(0, { isHost: true, displayName: 'Mona Adel' }),
      member(1, { displayName: 'أحمد سمير' }),
    ]);
    const rows = [...container.querySelectorAll('.meeting-panel-member')];
    expect(rows).toHaveLength(2);
    const avatar = rows[0]!.querySelector('.meeting-panel-avatar')!;
    expect(avatar.textContent).toBe('MA');
    // The name follows, so the initials are not read out as well.
    expect(avatar.getAttribute('aria-hidden')).toBe('true');
    expect(rows[0]!.querySelector('.tm-badge')?.textContent).toBe('Host');
    expect(rows[1]!.querySelector('.tm-badge')).toBeNull();
    expect(rows[1]!.querySelector('bdi')!.getAttribute('dir')).toBe('auto');
  });

  it('collapses and expands each group on its own', () => {
    show(everyStatus());
    const heading = toggle('Recording');
    expect(heading.getAttribute('aria-expanded')).toBe('true');
    expect(
      document.getElementById(heading.getAttribute('aria-controls')!)?.tagName,
    ).toBe('UL');
    click('Recording');
    expect(heading.getAttribute('aria-expanded')).toBe('false');
    expect(groups()[0]).toEqual(['Recording 2', null]);
    expect(groups()[1]).toEqual(['Ready 1', ['Person 02']]);
    click('Paused');
    click('Recording');
    expect(groups()[0]![1]).toHaveLength(2);
    expect(groups()[2]).toEqual(['Paused 1', null]);
  });

  it('moves people as their status changes and keeps what was collapsed', () => {
    show([member(0), member(1)], 'live', null);
    expect(groups()).toEqual([['Ready 2', ['Person 00', 'Person 01']]]);
    click('Ready');
    show([member(0, { recorderPresence: presence() }), member(1)]);
    expect(groups()).toEqual([
      ['Recording 1', ['Person 00']],
      ['Ready 1', null],
    ]);
    // One leaves, one joins.
    show([
      member(0, { present: false, recorderPresence: presence() }),
      member(1, { recorderPresence: presence() }),
      member(2, { consent: 'no_consent' }),
    ]);
    expect(groups()).toEqual([
      ['Recording 1', ['Person 01']],
      ['No consent 1', ['Person 02']],
    ]);
    expect(container.querySelector('.meeting-panel-total')!.textContent).toBe(
      '2 joined',
    );
  });

  it('searches every group, collapsed or not, and restores them after', () => {
    show([
      member(0, { displayName: 'Mona Adel', recorderPresence: presence() }),
      member(1, { displayName: 'Omar Said', recorderPresence: presence() }),
      member(2, { displayName: 'Mona Zaki', consent: 'no_consent' }),
    ]);
    click('No consent');
    search('mona');
    expect(groups()).toEqual([
      ['Recording 1', ['Mona Adel']],
      ['No consent 1', ['Mona Zaki']],
    ]);
    // The total stays the meeting's.
    expect(container.querySelector('.meeting-panel-total')!.textContent).toBe(
      '3 joined',
    );
    // Groups still collapse while searching.
    click('Recording');
    expect(groups()[0]).toEqual(['Recording 1', null]);
    search('nobody');
    expect(groups()).toEqual([]);
    expect(container.querySelector('[role="status"]')!.textContent).toBe(
      'No participant matches this search.',
    );
    search('');
    expect(groups()).toEqual([
      ['Recording 2', ['Mona Adel', 'Omar Said']],
      ['No consent 1', null],
    ]);
  });

  it('says when nobody is in the meeting, without a search or groups', () => {
    show([member(0, { participantId: null }), member(1, { present: false })]);
    expect(container.textContent).toContain('0 joined');
    expect(container.textContent).toContain('Nobody is in the meeting');
    expect(container.querySelector('input')).toBeNull();
    expect(groups()).toEqual([]);
  });

  it('does not claim an empty meeting before the first read', () => {
    const markup = markupOf({
      meetingId,
      state: 'stale',
      rows: [],
      lastUpdatedAt: null,
    });
    expect(text(markup)).toContain('Cannot reach the server yet');
    expect(text(markup)).not.toMatch(/Nobody|joined/u);
  });

  it('lists a large meeting in full, with one live region for the state only', () => {
    const markup = markupOf(
      snapshot(
        Array.from({ length: 60 }, (_, index) =>
          member(index, { recorderPresence: presence() }),
        ),
      ),
    );
    expect(markup.match(/<li class="meeting-panel-member"/gu)).toHaveLength(60);
    const live = [
      ...markup.matchAll(/<div[^>]*role="status"[^>]*>(.*?)<\/div>/gu),
    ];
    expect(live).toHaveLength(1);
    expect(live[0]![1]).toBe('');
  });

  it('never shows audio levels, modes or other private details', () => {
    const words = text(
      markupOf(
        snapshot([
          // A heartbeat stored before ADR 042 retired Strict.
          member(0, { recorderPresence: presence({ muteMode: 'strict' }) }),
        ]),
      ),
    );
    expect(words).not.toMatch(/level|dB|transcript|audio file|Strict/iu);
  });

  it('marks stale data with the last read time and keeps the groups', () => {
    const markup = markupOf(snapshot([member(0)], 'stale'));
    expect(text(markup)).toMatch(
      /Cannot reach the server\. Showing what was known at/u,
    );
    expect(markup.match(/<li class="meeting-panel-member"/gu)).toHaveLength(1);
  });

  it.each([
    ['loading', /Loading participants/u],
    ['ended', /meeting has ended\. The participant list has stopped updating/u],
    [
      'forbidden',
      /Only the current Meeting Host, the project Leader and its Co-Leaders can see the participant list/u,
    ],
    ['not_found', /no longer available to you/u],
    ['signed_out', /session has ended/u],
  ] as const)('says %s plainly', (state, message) => {
    expect(text(markupOf(snapshot([member(0)], state)))).toMatch(message);
  });

  it('hides everyone when the server refuses the list', () => {
    const markup = markupOf(snapshot([member(0)], 'forbidden'));
    expect(markup).not.toContain('meeting-panel-member');
    expect(text(markup)).not.toMatch(/joined|Nobody/u);
    expect(markup).not.toContain('role="alert"');
  });

  it('reports a failed start', () => {
    expect(text(markupOf(snapshot([], 'loading'), null, true))).toMatch(
      /could not start/u,
    );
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

  it('uses logical CSS only, scrolls its own list and wraps below the room', () => {
    const css = readFileSync(
      join(
        process.cwd(),
        'apps/desktop/src/renderer/meetings/meeting-panel.css',
      ),
      'utf8',
    );
    expect(css).toContain('padding-inline');
    expect(css).not.toMatch(
      /\b(margin-left|margin-right|padding-left|padding-right|border-left|border-right|text-align:\s*(left|right))\b/u,
    );
    expect(css).toMatch(/\.meeting-layout \{[^}]*flex-wrap:\s*wrap;/u);
    expect(css).toMatch(/\.meeting-panel \{[^}]*max-block-size:/u);
    expect(css).toMatch(/\.meeting-panel-groups \{[^}]*overflow-y:\s*auto;/u);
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
        <MeetingPanel
          controller={controller}
          meetingId={meetingId}
          recordingStartedAt={null}
        />,
      );
    });
    expect(bridge.watchLiveStatus).toHaveBeenCalledWith(meetingId);
    expect(container.textContent).toContain('Loading participants');
    await act(async () => {
      listeners[0]!({ ...snapshot([member(0)]), meetingId: 'other' });
    });
    expect(container.querySelector('.meeting-panel-member')).toBeNull();
    await act(async () => {
      listeners[0]!(snapshot([member(0), member(1, { participantId: null })]));
    });
    expect(container.querySelectorAll('.meeting-panel-member')).toHaveLength(1);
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
          recordingStartedAt={null}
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
          recordingStartedAt={null}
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
        <MeetingPanel
          controller={controller}
          meetingId={meetingId}
          recordingStartedAt={null}
        />,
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
