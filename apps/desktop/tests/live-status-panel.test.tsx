// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  PauseReason,
  ProjectRoleKey,
  RecorderPresence,
} from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSummary } from '../src/bridge';
import {
  toLiveStatusRow,
  type LiveStatusSnapshot,
  type LiveStatusState,
} from '../src/live-status';
import type { AuthController } from '../src/renderer/auth/auth-controller';
import {
  LiveStatusPage,
  LiveStatusView,
} from '../src/renderer/pages/LiveStatusPage';
import { RecorderStatus } from '../src/renderer/components/RecorderStatus';
import { MeetingsPage } from '../src/renderer/pages/MeetingsPage';
import type { RealtimeSignal } from '../src/realtime';
import {
  meeting,
  meetingId,
  otherUserId,
  participant,
  project,
  projectId,
  user,
} from './fakes/api';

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

function snapshot(
  presences: (RecorderPresence | null)[],
  state: LiveStatusState = 'live',
): LiveStatusSnapshot {
  return {
    meetingId,
    state,
    rows: presences.map((value, index) =>
      toLiveStatusRow(
        participant({
          id: `66666666-6666-4666-8666-${String(index).padStart(12, '0')}`,
          displayName: `Person ${String(index).padStart(2, '0')}`,
          consentState: value ? 'granted' : 'pending',
          recorderPresence: value,
        }),
      ),
    ),
    lastUpdatedAt: nowMs - 1_000,
  };
}

const html = (value: LiveStatusSnapshot, failed = false) =>
  renderToStaticMarkup(
    <LiveStatusView snapshot={value} failed={failed} nowMs={nowMs} />,
  );

/** Text content with tags removed, for reading what a person sees. */
const text = (markup: string) => markup.replace(/<[^>]+>/gu, ' ');

describe('live status view', () => {
  it('shows one row per participant with every column', () => {
    const markup = html(
      snapshot([
        presence(),
        presence({
          status: 'paused',
          pauseReason: 'manual',
          muteMode: 'strict',
        }),
        presence({ status: 'idle' }),
        presence({ status: 'no_signal' }),
        null,
      ]),
    );
    const words = text(markup);
    for (const label of [
      'Recording',
      'Paused',
      'Idle',
      'No signal',
      'Not reported yet',
      'Consented',
      'No consent',
      'Zoom',
      'Default',
      'Strict',
      '9 / 7 / 2',
      // FE-07 moves the note under the counts instead of after them.
      'Last known',
      '4 s ago',
      'Over 20 s ago',
      'Never',
    ])
      expect(words).toContain(label);
    expect(markup.match(/<tr data-recorder=/gu)).toHaveLength(5);
    expect(markup).toContain('<th scope="row"><bdi dir="auto">Person 00');
    expect(markup).toContain('Participants (5)');
    // FE-07: the meeting app and mute mode sit under the name and the
    // recorder status, so five columns fit a compact window.
    expect(markup.match(/<th scope="col">/gu)).toHaveLength(5);
    expect(words).toMatch(/Person 00\s+Zoom\s+Recording\s+Default mode/u);
    expect(words).toMatch(/Paused · By participant\s+Strict mode/u);
  });

  it('marks recording, paused, connected, stale, waiting and unavailable rows apart (FE-07)', () => {
    const value = snapshot([
      presence(),
      presence({ status: 'paused', pauseReason: 'mute_detected' }),
      presence({ status: 'idle' }),
      presence({ status: 'no_signal' }),
      null,
      presence({ status: 'idle' }),
    ]);
    value.rows[5] = { ...value.rows[5]!, consentState: 'withdrawn' };
    // Joined with consent, and this laptop has not reported yet.
    value.rows[4] = { ...value.rows[4]!, consentState: 'granted' };
    const markup = html(value);
    const tones = [
      ...markup.matchAll(/<tr data-recorder="[^"]+" data-tone="([^"]+)"/gu),
    ].map((match) => match[1]);
    expect(tones).toEqual([
      'recording',
      'paused',
      'connected',
      'stale',
      'waiting',
      'unavailable',
    ]);
    // Words carry each state, not the bar alone.
    expect(text(markup)).toMatch(/Withdrawn\s+Not recorded/u);
    expect(markup).toContain('<dt>Not recorded</dt>');
    expect(markup).toContain('<dt>Idle</dt>');
  });

  it('never shows audio levels or other private details to the leader (FE-07)', () => {
    const markup = html(
      snapshot([
        presence(),
        presence({ status: 'paused', pauseReason: 'manual' }),
      ]),
    );
    expect(markup).not.toMatch(
      /\d\s?dB\b|class="level|role="meter"|<audio|transcript/u,
    );
    expect(text(markup)).not.toMatch(/\blevel\b|microphone input/iu);
  });

  // Task 3.9 replaces the Task 3.8 check that a reason was never shown: the
  // leader now sees it next to "Paused", in words and never as the wire code.
  it.each<[PauseReason, string, RegExp]>([
    ['mute_detected', 'Muted', /unmute/u],
    ['mute_unavailable', 'Mute status unknown', /Strict mode/u],
    ['manual', 'By participant', /paused recording themselves/u],
    ['device_interrupted', 'Microphone disconnected', /microphone/u],
    [
      'permission_lost',
      'Recording permission lost or can’t be verified',
      /could not confirm/u,
    ],
  ])(
    'shows the pause reason %s as "Paused · %s" with a hint (Task 3.9)',
    (reason, label, hint) => {
      const markup = html(
        snapshot([presence({ status: 'paused', pauseReason: reason })]),
      );
      const cell = markup.match(/<span class="recorder-status"[^>]*>[^<]*/u);
      expect(cell?.[0]).toContain(`>Paused · ${label}`);
      expect(cell?.[0]).toMatch(new RegExp(`title="[^"]*${hint.source}`, 'u'));
      expect(text(markup)).not.toContain(reason);
      expect(text(markup)).toContain(`Paused · ${label}`);
      expect(markup).toContain('<dt>Paused · ');
    },
  );

  it.each(['recording', 'idle', 'no_signal'] as const)(
    'never shows a reason next to %s, even a stale one (Task 3.9)',
    (status) => {
      const markup = html(
        snapshot([presence({ status, pauseReason: 'mute_detected' })]),
      );
      expect(text(markup)).not.toMatch(/·|Muted/u);
      expect(markup).not.toContain('data-pause-reason');
    },
  );

  it.each(['recording', 'idle', 'no_signal', 'not_reported'] as const)(
    'RecorderStatus ignores a reason passed with %s (Task 3.9)',
    (status) => {
      const markup = renderToStaticMarkup(
        <RecorderStatus status={status} pauseReason="manual" />,
      );
      expect(markup).not.toContain('·');
      expect(markup).not.toMatch(/by participant/iu);
    },
  );

  it('shows Paused alone when a paused row has no reason (Task 3.9)', () => {
    const markup = renderToStaticMarkup(
      <RecorderStatus status="paused" pauseReason={null} />,
    );
    expect(markup).toMatch(/>Paused<\/span>$/u);
    expect(markup).not.toContain('title=');
  });

  it('shows an unknown reason as "Other reason" without its code (Task 3.9)', () => {
    const markup = html(
      snapshot([
        presence({
          status: 'paused',
          pauseReason: 'coffee_break' as PauseReason,
        }),
      ]),
    );
    expect(markup).not.toContain('coffee_break');
    expect(text(markup)).toContain('Paused · Other reason');
    expect(text(markup)).toMatch(/Paused:\s+1 other reason\./u);
  });

  it('breaks the paused count down by reason, leaving out empty ones (Task 3.9)', () => {
    const markup = html(
      snapshot([
        presence({ status: 'paused', pauseReason: 'mute_detected' }),
        presence({ status: 'paused', pauseReason: 'manual' }),
        presence({ status: 'paused', pauseReason: 'mute_detected' }),
        presence(),
      ]),
    );
    expect(text(markup)).toMatch(
      /Recording\s+1\s+Paused\s+3\s+Idle\s+0\s+No signal\s+0/u,
    );
    expect(text(markup)).toMatch(/Paused:\s+2 muted, 1 by participant\./u);
    expect(text(markup)).not.toMatch(
      /0 (mute status|microphone|permission|other)/u,
    );
    expect(markup.match(/<dt>Paused · /gu)).toHaveLength(2);
  });

  it('summarises counts above the table and labels the upload total as not authoritative', () => {
    const markup = html(
      snapshot([
        presence({ chunksWaiting: 2 }),
        presence({ status: 'no_signal', chunksWaiting: 5 }),
        null,
      ]),
    );
    expect(markup.indexOf('live-status-summary')).toBeLessThan(
      markup.indexOf('<table'),
    );
    expect(text(markup)).toMatch(
      /Recording\s+1\s+Paused\s+0\s+Idle\s+0\s+No signal\s+1\s+Not reported yet\s+1/u,
    );
    expect(text(markup)).toContain(
      '3 joined. Recording consent: 2 consented, 1 no consent.',
    );
    // Nobody is paused, so there is no paused line.
    expect(text(markup)).not.toContain('Paused:');
    expect(text(markup)).toMatch(
      /Waiting uploads across reporting laptops:\s+7/u,
    );
    expect(text(markup)).toMatch(/heartbeats, not a final count/u);
  });

  it('explains No signal in a tooltip and in the legend', () => {
    const markup = html(snapshot([presence({ status: 'no_signal' })]));
    expect(markup).toContain(
      'title="No report in 20 s: stopped, closed the app or lost connection."',
    );
    expect(markup).toContain('<dt>No signal</dt>');
  });

  it('keeps a 20+ row table in a labelled, keyboard-scrollable region', () => {
    const markup = html(snapshot(Array.from({ length: 24 }, () => presence())));
    expect(markup.match(/<tr data-recorder=/gu)).toHaveLength(24);
    expect(markup).toContain(
      'class="live-status-table" role="region" aria-labelledby="live-status-caption" tabindex="0"',
    );
    // Live regions hold the state line only, never the table or counts.
    const live = [
      ...markup.matchAll(/<div[^>]*role="status"[^>]*>(.*?)<\/div>/gu),
    ];
    expect(live).toHaveLength(1);
    expect(live[0]![1]).toBe('');
  });

  it('marks stale data with the last updated time and keeps the rows', () => {
    const markup = html(snapshot([presence()], 'stale'));
    expect(text(markup)).toMatch(
      /Cannot reach the server\. Showing what was known at/u,
    );
    expect(text(markup)).toMatch(/Last updated .* \(stale\)/u);
    expect(markup.match(/<tr data-recorder=/gu)).toHaveLength(1);
    expect(markup).toContain('data-tone="warning"');
  });

  it.each([
    ['loading', /Loading participants/u],
    ['ended', /meeting has ended\. Live status has stopped updating/u],
    [
      'forbidden',
      /Only the current Meeting Host can see consent and live status/u,
    ],
    ['not_found', /no longer available to you/u],
    ['signed_out', /session has ended/u],
  ] as const)('says %s plainly', (state, message) => {
    const value = snapshot([presence()], state);
    expect(text(html(value))).toMatch(message);
  });

  it('shows the role message instead of an error on 403 and hides the rows', () => {
    const markup = html(snapshot([presence()], 'forbidden'));
    expect(markup).not.toContain('<table');
    expect(markup).not.toContain('role="alert"');
  });

  it('shows an empty state when nobody has joined', () => {
    expect(text(html(snapshot([])))).toMatch(/Nobody has joined/u);
  });

  it('reports a failed start', () => {
    expect(text(html(snapshot([], 'loading'), true))).toMatch(
      /could not start/u,
    );
  });

  it('uses logical CSS only in the panel styles', () => {
    // FE-07 moved the panel styles from app.css into their own file.
    const block = readFileSync(
      join(process.cwd(), 'apps/desktop/src/renderer/meetings/live-status.css'),
      'utf8',
    );
    expect(block).toContain('border-inline-start');
    expect(block).toContain('inset-inline-start');
    expect(block).not.toMatch(
      /\b(margin-left|margin-right|padding-left|padding-right|border-left|border-right|text-align:\s*(left|right))\b/u,
    );
  });

  it('sizes each count to its label so narrow windows wrap whole counts', () => {
    // Regression: a fixed 6.5rem basis split the strip evenly and wrapped
    // "Not reported yet" onto three lines at the default window size.
    const css = readFileSync(
      join(process.cwd(), 'apps/desktop/src/renderer/meetings/live-status.css'),
      'utf8',
    );
    const rule = /\.live-status-count \{([^}]*)\}/u.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/flex:\s*1 1 auto;/u);
    expect(css).toMatch(/\.live-status-counts \{[^}]*flex-wrap:\s*wrap;/u);
  });
});

describe('live status entry point and page', () => {
  let container: HTMLDivElement;
  let root: Root;
  type Listener = (value: LiveStatusSnapshot) => void;
  let listeners: Listener[];
  let realtime: ((signal: RealtimeSignal) => void)[];
  const bridge = {
    listMeetings: vi.fn(),
    getSession: vi.fn(),
    getMeeting: vi.fn(),
    onRealtimeSignal: vi.fn((listener: (signal: RealtimeSignal) => void) => {
      realtime.push(listener);
      return () => realtime.splice(realtime.indexOf(listener), 1);
    }),
    watchLiveStatus: vi.fn(async () => ({ ok: true, value: null })),
    unwatchLiveStatus: vi.fn(async () => ({ ok: true, value: null })),
    onLiveStatusChanged: vi.fn((listener: Listener) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    }),
  };
  // Signed in as `user`. The fixture meeting names that account as its Host.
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
  const hostedByOther = () => meeting({ hostUserId: otherUserId });
  const summary = (role: ProjectRoleKey | null): ProjectSummary => ({
    project: project(),
    role,
  });

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    listeners = [];
    realtime = [];
    bridge.getMeeting.mockResolvedValue({ ok: true, value: meeting() });
    bridge.listMeetings.mockResolvedValue({
      ok: true,
      value: {
        items: [
          meeting(),
          meeting({ id: 'ended-1', status: 'ended', title: 'Old' }),
        ],
        nextCursor: null,
      },
    });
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

  async function renderMeetings(role: ProjectRoleKey | null, live = meeting()) {
    bridge.listMeetings.mockResolvedValue({
      ok: true,
      value: {
        items: [
          live,
          meeting({ id: 'ended-1', status: 'ended', title: 'Old' }),
        ],
        nextCursor: null,
      },
    });
    const onLiveStatus = vi.fn();
    await act(async () => {
      root.render(
        <MeetingsPage
          controller={controller}
          summary={summary(role)}
          onOpen={() => {}}
          onLiveStatus={onLiveStatus}
        />,
      );
    });
    return onLiveStatus;
  }

  const liveButtons = () =>
    [...container.querySelectorAll('button')].filter(
      (button) => button.textContent === 'Live status',
    );

  // ADR 040: the current Meeting Host sees live status whatever their project
  // role, and nobody else does, Leaders included.
  it.each(['leader', 'co_leader', 'member'] as const)(
    'offers Live status to the current Host (%s) on a live meeting only',
    async (role) => {
      const onLiveStatus = await renderMeetings(role);
      expect(liveButtons()).toHaveLength(1);
      act(() => liveButtons()[0]!.click());
      expect(onLiveStatus).toHaveBeenCalledWith(meeting());
    },
  );

  it.each(['leader', 'co_leader', 'member', null] as const)(
    'never shows Live status to a %s who is not the Host',
    async (role) => {
      await renderMeetings(role, hostedByOther());
      expect(container.textContent).toContain('Join');
      expect(liveButtons()).toHaveLength(0);
    },
  );

  it('watches while open, follows its own meeting and unwatches on close', async () => {
    await act(async () => {
      root.render(
        <LiveStatusPage
          controller={controller}
          summary={summary('leader')}
          meeting={meeting()}
        />,
      );
    });
    expect(bridge.watchLiveStatus).toHaveBeenCalledWith(meetingId);
    expect(container.textContent).toContain('Loading participants');
    await act(async () => {
      listeners[0]!({ ...snapshot([presence()]), meetingId: 'other' });
    });
    expect(container.querySelector('table')).toBeNull();
    await act(async () => {
      listeners[0]!(snapshot([presence(), null]));
    });
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2);
    act(() => root.unmount());
    expect(bridge.unwatchLiveStatus).toHaveBeenCalledTimes(1);
    expect(listeners).toHaveLength(0);
    root = createRoot(container);
  });

  it('shows the Host message to a non-Host who reaches the page, without polling', async () => {
    // The page rechecks the meeting, so a stale list row cannot open the view.
    bridge.getMeeting.mockResolvedValue({ ok: true, value: hostedByOther() });
    await act(async () => {
      root.render(
        <LiveStatusPage
          controller={controller}
          summary={summary('leader')}
          meeting={meeting()}
        />,
      );
    });
    expect(bridge.getMeeting).toHaveBeenCalledWith(meetingId);
    expect(container.textContent).toMatch(
      /Only the current Meeting Host can see consent and live status/u,
    );
    expect(bridge.watchLiveStatus).not.toHaveBeenCalled();
  });

  it('stops watching when hosting moves to someone else (ADR 040)', async () => {
    await act(async () => {
      root.render(
        <LiveStatusPage
          controller={controller}
          summary={summary('leader')}
          meeting={meeting()}
        />,
      );
    });
    expect(bridge.watchLiveStatus).toHaveBeenCalledWith(meetingId);
    bridge.getMeeting.mockResolvedValue({ ok: true, value: hostedByOther() });
    await act(async () => {
      for (const listener of [...realtime]) {
        listener({ kind: 'signal', topic: 'meetings', projectId, meetingId });
      }
    });
    expect(bridge.unwatchLiveStatus).toHaveBeenCalledTimes(1);
    expect(listeners).toHaveLength(0);
    expect(container.querySelector('table')).toBeNull();
    expect(container.textContent).toMatch(/Only the current Meeting Host/u);
  });

  it('returns the app to sign-in when main reports the session ended', async () => {
    await act(async () => {
      root.render(
        <LiveStatusPage
          controller={controller}
          summary={summary('leader')}
          meeting={meeting()}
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
