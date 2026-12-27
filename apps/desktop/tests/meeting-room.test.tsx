// @vitest-environment happy-dom

import type {
  AttendanceInterval,
  Meeting,
  MeetingParticipant,
  OwnParticipant,
  ProjectRoleKey,
  RecordingConsentStatus,
} from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountBridge,
  DesktopError,
  DesktopResult,
  SessionSummary,
} from '../src/bridge';
import { toLiveStatusRow, type LiveStatusSnapshot } from '../src/live-status';
import type { RealtimeSignal } from '../src/realtime';
import type { RecorderStatus } from '../src/recorder';
import { App } from '../src/renderer/pages/App';
import {
  grantId,
  meeting,
  otherParticipantId,
  otherUserId,
  ownParticipant,
  participant as listedParticipant,
  policySet,
  project,
  projectId,
  rosterEntry,
  user,
  answeredAgreements,
} from './fakes/api';
import { deferred } from './fakes/deferred';

// The real recorder needs Web Audio. This stand-in renders the recording
// panel without capture.
const recorder = vi.hoisted(() => ({ phase: 'idle' as RecorderStatus }));

vi.mock('../src/renderer/hooks/useRecorder', async () => {
  const { initialRecorderViewState } =
    await import('../src/renderer/audio/recorder-controller');
  return {
    useRecorder: () => ({
      state: { ...initialRecorderViewState, phase: recorder.phase },
      start: () => undefined,
      pause: () => undefined,
      resume: () => undefined,
      stop: () => undefined,
    }),
  };
});

const session: SessionSummary = {
  user,
  expiresAt: '2090-01-01T00:00:00.000Z',
  remembered: true,
};
const ok = <T,>(value: T): DesktopResult<T> => ({ ok: true, value });
const fail = (
  kind: DesktopError['kind'],
  message: string,
  code?: string,
): DesktopResult<never> => ({ ok: false, error: { kind, message, code } });

const id = (n: number) =>
  `44444444-4444-4444-8444-${String(n).padStart(12, '0')}`;
const stamp = '2026-12-06T12:00:00.000Z';
const live = meeting({ id: id(1), title: 'Weekly sync' });
const scheduled = meeting({
  id: id(2),
  title: 'Sprint planning',
  status: 'scheduled',
  startsAt: '2090-01-02T09:00:00.000Z',
  startedAt: null,
});
const ended = meeting({
  id: id(3),
  title: 'Kickoff',
  status: 'ended',
  endedAt: '2026-12-01T10:00:00.000Z',
});
const roles = ['leader', 'co_leader', 'member'] as const;

const laterGrant = '77777777-7777-4777-8777-77777777aaaa';

/** One join and leave (FEAT-09). */
const joinedAt = '2026-12-06T11:05:00.000Z';
const leftAt = '2026-12-06T11:20:00.000Z';
const rejoinedAt = '2026-12-06T11:30:00.000Z';
const openStay: AttendanceInterval = {
  joinedAt,
  leftAt: null,
  leaveReason: null,
};
const closedStay = (
  leaveReason: 'left' | 'disconnected',
): AttendanceInterval => ({ joinedAt, leftAt, leaveReason });
const stayTime = (value: string) =>
  new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(
    new Date(value),
  );
const consentSignal: RealtimeSignal = {
  kind: 'signal',
  topic: 'consent',
  projectId: null,
  meetingId: null,
};

/**
 * A small stateful API: meeting state only moves forward, and recording
 * consent belongs to the account (ADR 037). Joining copies it into the
 * meeting, and a change in Settings reaches every live meeting.
 */
function server({
  role = 'leader' as ProjectRoleKey,
  meetings = [live, scheduled, ended] as Meeting[],
  attendance = [] as OwnParticipant[],
  consent = 'consented' as RecordingConsentStatus['state'],
  others = [] as MeetingParticipant[],
} = {}) {
  const state = {
    /** The caller's role on the server. An owner may change it mid-test. */
    role,
    meetings: new Map(meetings.map((item) => [item.id, item])),
    attendance: new Map(attendance.map((item) => [item.meetingId, item])),
    account: {
      status: {
        noticeVersion: 'recording-v2',
        state: consent,
        decidedAt: consent === 'never_asked' ? null : stamp,
      } as RecordingConsentStatus,
      withdrawalPending: false,
    },
    grants: 0,
    authorizationLost: new Set<(message: string) => void>(),
    liveStatus: new Set<(snapshot: LiveStatusSnapshot) => void>(),
    realtime: new Set<(signal: RealtimeSignal) => void>(),
    /** The server sees the Host's TraceMate running (FEAT-08). */
    hostActive: false,
  };
  /** Sets the account's consent as Settings or another device would. */
  const setConsent = (next: 'consented' | 'withdrawn') => {
    state.account.status = {
      ...state.account.status,
      state: next,
      decidedAt: stamp,
    };
    if (next === 'consented') state.grants += 1;
    for (const [meetingId, item] of state.attendance) {
      if (state.meetings.get(meetingId)?.status !== 'in_progress') continue;
      state.attendance.set(meetingId, {
        ...item,
        consentState: next === 'consented' ? 'granted' : 'withdrawn',
        consentId:
          next === 'consented'
            ? state.grants > 1
              ? laterGrant
              : grantId
            : null,
      });
    }
  };
  const view = () => ({
    status: state.account.status,
    withdrawalPending: state.account.withdrawalPending,
  });
  const find = (meetingId: string) => state.meetings.get(meetingId);
  const missing = () =>
    fail('not-found', 'This meeting was not found.', 'meeting_not_found');

  const fake = {
    getSession: vi.fn(async () => ({ status: 'signed-in' as const, session })),
    getAgreements: vi.fn(async () => ok(answeredAgreements)),
    signOut: vi.fn(async () => ok(null)),
    checkBackend: vi.fn(async () => ({
      status: 'connected' as const,
      version: '0.1.0',
    })),
    listProjects: vi.fn(async () =>
      ok({
        items: [{ project: project(), role: state.role }],
        nextCursor: null,
      }),
    ),
    getProjectSummary: vi.fn<AccountBridge['getProjectSummary']>(async () =>
      ok({ project: project(), role: state.role }),
    ),
    listMeetings: vi.fn<AccountBridge['listMeetings']>(async () =>
      ok({ items: [...state.meetings.values()], nextCursor: null }),
    ),
    getMeeting: vi.fn<AccountBridge['getMeeting']>(async (meetingId) => {
      const found = find(meetingId);
      return found ? ok(found) : missing();
    }),
    transferMeetingHost: vi.fn<AccountBridge['transferMeetingHost']>(
      async (meetingId, userId) => {
        const current = find(meetingId);
        if (!current) return missing();
        if (state.hostActive)
          return fail(
            'conflict',
            'The Host is still connected. Ask them to transfer hosting.',
            'host_active',
          );
        const updated = { ...current, hostUserId: userId };
        state.meetings.set(meetingId, updated);
        return ok(updated);
      },
    ),
    getPolicies: vi.fn(async () => ok(policySet)),
    getRecordingConsent: vi.fn<AccountBridge['getRecordingConsent']>(async () =>
      ok(view()),
    ),
    changeRecordingConsent: vi.fn<AccountBridge['changeRecordingConsent']>(
      async (input) => {
        if (
          input.decision === 'granted' &&
          input.noticeVersion !== state.account.status.noticeVersion
        )
          return fail(
            'conflict',
            'The recording consent changed. Read the current text again.',
            'policy_version_stale',
          );
        setConsent(input.decision === 'granted' ? 'consented' : 'withdrawn');
        return ok(view());
      },
    ),
    onRealtimeSignal: (listener: (signal: RealtimeSignal) => void) => {
      state.realtime.add(listener);
      return () => state.realtime.delete(listener);
    },
    getOwnAttendance: vi.fn<AccountBridge['getOwnAttendance']>(
      async (meetingId) => {
        const found = find(meetingId);
        if (!found) return missing();
        return ok({
          participant: state.attendance.get(meetingId) ?? null,
          meetingStatus: found.status,
          recordingStartedAt: found.recordingStartedAt,
        });
      },
    ),
    createMeeting: vi.fn<AccountBridge['createMeeting']>(
      async (_project, input) => {
        const created = meeting({
          id: id(90 + state.meetings.size),
          title: input.title,
          status: 'scheduled',
          startsAt: input.startsAt,
          startedAt: null,
          recordingStartedAt: null,
        });
        state.meetings.set(created.id, created);
        return ok(created);
      },
    ),
    transitionMeeting: vi.fn<AccountBridge['transitionMeeting']>(
      async (meetingId, status) => {
        const current = find(meetingId);
        if (!current) return missing();
        if (current.status === status) return ok(current);
        const next =
          current.status === 'scheduled'
            ? 'in_progress'
            : current.status === 'in_progress'
              ? 'ended'
              : null;
        if (next !== status) {
          return fail(
            'conflict',
            'This meeting has already moved to another state. Refresh to see its current status.',
            'invalid_meeting_transition',
          );
        }
        const updated: Meeting = {
          ...current,
          status,
          startedAt: current.startedAt ?? stamp,
          endedAt: status === 'ended' ? stamp : null,
        };
        state.meetings.set(meetingId, updated);
        return ok(updated);
      },
    ),
    attendMeeting: vi.fn<AccountBridge['attendMeeting']>(
      async (meetingId, conferenceApp) => {
        const current = find(meetingId);
        if (!current) return missing();
        const existing = state.attendance.get(meetingId);
        if (existing && existing.present === false) {
          if (current.status !== 'in_progress')
            return fail('conflict', 'Not live.', 'meeting_not_live');
          // Joining again opens a new stay (FEAT-09).
          const back: OwnParticipant = {
            ...existing,
            present: true,
            intervals: [
              ...(existing.intervals ?? []),
              { joinedAt: rejoinedAt, leftAt: null, leaveReason: null },
            ],
          };
          state.attendance.set(meetingId, back);
          return ok(back);
        }
        if (existing) return ok(existing);
        if (current.status !== 'in_progress') {
          return fail(
            'conflict',
            'This meeting is not live. Refresh the meeting list.',
            'meeting_not_live',
          );
        }
        // Joining copies the account's consent (ADR 037).
        const joined = ownParticipant({
          meetingId,
          conferenceApp,
          consentState:
            state.account.status.state === 'consented' ? 'granted' : 'pending',
        });
        state.attendance.set(meetingId, joined);
        return ok(joined);
      },
    ),
    leaveMeeting: vi.fn<AccountBridge['leaveMeeting']>(async (meetingId) => {
      const current = find(meetingId);
      if (!current) return missing();
      if (current.status !== 'in_progress')
        return fail('conflict', 'Not live.', 'meeting_not_live');
      if (current.hostUserId === user.id)
        return fail(
          'conflict',
          'Transfer hosting or end the meeting before you leave.',
          'host_must_transfer',
        );
      const existing = state.attendance.get(meetingId);
      if (!existing)
        return fail('not-found', 'Not joined.', 'participant_not_found');
      const stays = existing.intervals ?? [openStay];
      const latest = stays.at(-1)!;
      if (latest.leftAt === null)
        state.attendance.set(meetingId, {
          ...existing,
          present: false,
          intervals: [
            ...stays.slice(0, -1),
            { ...latest, leftAt, leaveReason: 'left' },
          ],
        });
      return ok(null);
    }),
    listMeetingParticipants: vi.fn<AccountBridge['listMeetingParticipants']>(
      async (meetingId) => {
        const own = state.attendance.get(meetingId);
        return ok({
          items: [...(own ? [own] : []), ...others],
          nextCursor: null,
        });
      },
    ),
    onMicrophoneAuthorizationLost: (listener: (message: string) => void) => {
      state.authorizationLost.add(listener);
      return () => state.authorizationLost.delete(listener);
    },
    // The room enables the microphone by itself once group recording is on
    // (FR-040). These tests stop at main's answer: no device opens.
    enableMicrophone: vi.fn(
      async (): Promise<DesktopResult<null>> => new Promise(() => undefined),
    ),
    disableMicrophone: vi.fn(async () => ok(null)),
    privacyStop: vi.fn(async () => undefined),
    recordAgain: vi.fn(async () => ok(null)),
    onRecordingPolicyChanged: () => () => undefined,
    getRecordingPolicy: vi.fn(async () => null),
    getUploadStatus: vi.fn(async () => ({ ok: false })),
    onUploadStatusChanged: () => () => undefined,
    reportNetworkOnline: vi.fn(async () => undefined),
    getInterruptedRecordings: vi.fn(async () => ok([])),
    reportMicrophoneReadiness: vi.fn(async () => ok(null)),
    watchLiveStatus: vi.fn(async () => ok(null)),
    unwatchLiveStatus: vi.fn(async () => ok(null)),
    onLiveStatusChanged: (listener: (snapshot: LiveStatusSnapshot) => void) => {
      state.liveStatus.add(listener);
      return () => state.liveStatus.delete(listener);
    },
  };
  /** Another device or Settings changed consent: the server's signal. */
  const changedElsewhere = async (next: 'consented' | 'withdrawn') => {
    setConsent(next);
    await act(async () =>
      state.realtime.forEach((listener) => listener(consentSignal)),
    );
  };
  return { fake, state, changedElsewhere };
}

describe('meetings and the meeting room', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    recorder.phase = 'idle';
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  const main = () => container.querySelector('main')!;
  const text = () => main().textContent ?? '';
  const heading = () => container.querySelector('h1')?.textContent;
  /** The member panel beside the live meeting room (FR-039). */
  const panel = () => main().querySelector<HTMLElement>('.meeting-panel');
  const breadcrumbs = () =>
    container.querySelector<HTMLElement>('.workspace-breadcrumbs')!;
  const dialog = () =>
    container.querySelector<HTMLDialogElement>('dialog[open]');
  const actions = () => main().querySelector<HTMLElement>('.tm-page-actions')!;
  const step = (name: string) =>
    main().querySelector<HTMLElement>(`[data-step="${name}"]`)!;
  const recorderPanel = () =>
    main().querySelector('section[aria-label="Local recording"]');

  function buttons(within: ParentNode = container) {
    return [...within.querySelectorAll<HTMLButtonElement>('button')];
  }

  function find(label: string, within: ParentNode = container) {
    return buttons(within).find(
      (item) =>
        item.textContent?.trim() === label ||
        item.getAttribute('aria-label') === label,
    );
  }

  function button(label: string, within?: ParentNode) {
    const found = find(label, within);
    if (!found) throw new Error(`Missing button: ${label}`);
    return found;
  }

  async function click(label: string, within?: ParentNode) {
    await act(async () => button(label, within).click());
  }

  async function submit(form: HTMLFormElement) {
    await act(async () => {
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      );
    });
  }

  async function enter(selector: string, value: string) {
    const field = container.querySelector<HTMLInputElement>(selector)!;
    await act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  async function start(fake: ReturnType<typeof server>['fake']) {
    vi.stubGlobal('traceMate', fake);
    await act(async () => root.render(<App />));
    await openProject();
  }

  async function openProject() {
    const row = container.querySelector<HTMLButtonElement>(
      'button.project-open',
    );
    if (row) await act(async () => row.click());
    else await click('Graduation project', breadcrumbs());
    expect(heading()).toBe('Graduation project');
  }

  async function openMeeting(title: string) {
    const row = [
      ...main().querySelectorAll<HTMLButtonElement>('button.meeting-open'),
    ].find(
      (item) => item.querySelector('.meeting-title')?.textContent === title,
    );
    if (!row) throw new Error(`Missing meeting: ${title}`);
    await act(async () => row.click());
    expect(heading()).toBe(title);
  }

  /** Back to the meeting room from Privacy & recording, opened from it. */
  async function backToRoom(title = 'Weekly sync') {
    await click(`Back to ${title}`, main());
    expect(heading()).toBe(title);
  }

  /** Withdraw or agree in Privacy & recording, the only place to change it. */
  async function inSettings(change: () => Promise<void>) {
    await click('Privacy & recording settings', step('consent'));
    expect(heading()).toBe('Privacy & recording');
    await change();
    await backToRoom();
  }

  async function chooseApp(value: string) {
    const radio = main().querySelector<HTMLInputElement>(
      `input[name="conference-app"][value="${value}"]`,
    )!;
    await act(async () => radio.click());
  }

  const joinForm = () =>
    main().querySelector<HTMLFormElement>('.meeting-join')!;

  describe('meeting list', () => {
    it('orders live, then upcoming, then recent meetings and isolates long titles', async () => {
      const arabic = `مراجعة المقابلات · ${'Interview'.repeat(20)}`;
      const meetings = [
        ended,
        scheduled,
        meeting({
          id: id(4),
          title: 'Standup',
          startedAt: '2026-12-06T09:00:00.000Z',
        }),
        meeting({
          id: id(5),
          title: arabic,
          status: 'scheduled',
          startsAt: '2090-01-01T09:00:00.000Z',
          startedAt: null,
        }),
        meeting({
          id: id(6),
          title: 'Review',
          status: 'ended',
          endedAt: '2026-12-05T10:00:00.000Z',
        }),
        live,
      ];
      await start(server({ meetings }).fake);
      const titles = [...main().querySelectorAll('.meeting-title')];
      expect(titles.map((item) => item.textContent)).toEqual([
        'Weekly sync',
        'Standup',
        arabic,
        'Sprint planning',
        'Review',
        'Kickoff',
      ]);
      // Isolated so an Arabic-first title wraps in full, never clipped mid-run.
      expect(
        titles.every(
          (item) => item.querySelector('bdi')?.getAttribute('dir') === 'auto',
        ),
      ).toBe(true);
      const rows = [...main().querySelectorAll('.meeting-row')];
      expect(rows.map((row) => row.getAttribute('data-status'))).toEqual([
        'in_progress',
        'in_progress',
        'scheduled',
        'scheduled',
        'ended',
        'ended',
      ]);
      expect(rows[0]?.querySelector('.meeting-state')?.textContent).toMatch(
        /^LiveStarted /u,
      );
      expect(rows[3]?.querySelector('.meeting-state')?.textContent).toMatch(
        /^ScheduledStarts /u,
      );
      expect(
        rows[5]?.querySelector('.meeting-state')?.textContent,
      ).not.toContain('Scheduled');
      // Only live meetings have a Join shortcut; every row opens the room.
      expect(
        buttons(main()).filter((item) => item.textContent === 'Join'),
      ).toHaveLength(2);
      expect(find(`Join ${arabic}`)).toBeUndefined();
    });

    it.each(roles)(
      'offers Member scheduling and Host controls for the %s project role',
      async (role) => {
        const { fake } = server({ role });
        await start(fake);
        expect(!!find('New meeting', main())).toBe(true);
        expect(!!find('Join Weekly sync')).toBe(true);
        // FR-039 retired the Live status page: the panel is in the room.
        expect(text()).not.toContain('Live status');
      },
    );

    it.each(roles)('explains an empty project to the %s', async (role) => {
      await start(server({ role, meetings: [] }).fake);
      expect(text()).toContain('No meetings yet');
      expect(text()).toContain(
        'Start the first meeting when the team is ready.',
      );
      expect(
        buttons(main()).filter((item) => item.textContent === 'New meeting'),
      ).toHaveLength(2);
    });
  });

  describe('meeting panel (FR-039) and role changes (FIX-06)', () => {
    const sidebarRole = () =>
      container.querySelector('.workspace-project-role')?.textContent;
    const otherHost = { ...live, hostUserId: 'another-host' };

    it.each([
      ['the Host who is a Leader', 'leader', live, true],
      ['the Host who is a Member', 'member', live, true],
      ['a Leader who is not the Host', 'leader', otherHost, true],
      // FEAT-08: the Co-Leader sees it as the Leader does.
      ['a Co-Leader who is not the Host', 'co_leader', otherHost, true],
      ['a Member who is not the Host', 'member', otherHost, false],
    ] as const)(
      'shows the panel beside the live room to %s: %s',
      async (_name, role, meetingValue, shown) => {
        const { fake } = server({
          role,
          meetings: [meetingValue, scheduled, ended],
        });
        await start(fake);
        await openMeeting('Weekly sync');
        expect(!!panel()).toBe(shown);
        expect(fake.watchLiveStatus).toHaveBeenCalledTimes(shown ? 1 : 0);
        if (shown) {
          expect(panel()!.tagName).toBe('ASIDE');
          expect(panel()!.querySelector('h2')?.textContent).toBe(
            'In this meeting',
          );
          // The room keeps the main task; the panel sits beside it.
          expect(
            main().querySelector('.meeting-layout')?.firstElementChild
              ?.className,
          ).toBe('meeting-room');
          expect(
            main()
              .querySelector('.workspace-content')
              ?.getAttribute('data-width') ??
              container
                .querySelector('.workspace-content')
                ?.getAttribute('data-width'),
          ).toBe('wide');
        }
      },
    );

    it('closes the panel when hosting moves to someone else (ADR 040)', async () => {
      const { fake, state } = server({ role: 'member' });
      await start(fake);
      await openMeeting('Weekly sync');
      expect(panel()).not.toBeNull();
      state.meetings.set(live.id, otherHost);
      await act(async () =>
        state.realtime.forEach((listener) =>
          listener({
            kind: 'signal',
            topic: 'meetings',
            projectId,
            meetingId: live.id,
          }),
        ),
      );
      expect(panel()).toBeNull();
      expect(fake.unwatchLiveStatus).toHaveBeenCalledTimes(1);
    });

    it('regroups people as the Host starts and stops recording, without a refresh', async () => {
      const { fake, state } = server();
      const startedAt = '2026-12-06T11:10:00.000Z';
      state.meetings.set(live.id, { ...live, recordingStartedAt: startedAt });
      await start(fake);
      await openMeeting('Weekly sync');
      // A recorder that stopped reads No signal 20 seconds later (ADR 028).
      const silent = toLiveStatusRow(
        rosterEntry({
          recorderPresence: {
            status: 'no_signal',
            pauseReason: null,
            muteMode: 'default',
            chunksSaved: 1,
            chunksUploaded: 1,
            chunksWaiting: 0,
            lastHeartbeatAt: '2026-12-06T11:20:00.000Z',
          },
        }),
      );
      await act(async () => {
        for (const listener of state.liveStatus)
          listener({
            meetingId: live.id,
            state: 'live',
            rows: [silent],
            lastUpdatedAt: Date.parse(stamp),
          });
      });
      const groupNames = () =>
        [...panel()!.querySelectorAll('h3')].map((item) => item.textContent);
      expect(groupNames()).toEqual(['No signal 1']);
      state.meetings.set(live.id, { ...live, recordingStartedAt: null });
      await act(async () =>
        state.realtime.forEach((listener) =>
          listener({
            kind: 'signal',
            topic: 'meetings',
            projectId,
            meetingId: live.id,
          }),
        ),
      );
      expect(groupNames()).toEqual(['Ready 1']);
    });

    it('shows no panel before the meeting starts or after it ends', async () => {
      const { fake } = server({ role: 'leader' });
      await start(fake);
      await openMeeting('Sprint planning');
      expect(panel()).toBeNull();
      await openProject();
      await openMeeting('Kickoff');
      expect(panel()).toBeNull();
      expect(fake.watchLiveStatus).not.toHaveBeenCalled();
    });

    it('keeps the panel for the Host after the Leader is demoted', async () => {
      const { fake, state } = server({ role: 'leader' });
      await start(fake);
      expect(sidebarRole()).toBe('Leader');

      // The new Leader makes them a member. The project list read earlier
      // still says leader.
      state.role = 'member';
      await openMeeting('Weekly sync');
      expect(fake.getProjectSummary).toHaveBeenCalledWith(projectId);
      expect(sidebarRole()).toBe('Member');
      expect(panel()).not.toBeNull();
    });

    it('reads the role again and closes the panel when the server refuses it', async () => {
      const { fake, state } = server({ role: 'leader' });
      state.meetings.set(live.id, otherHost);
      await start(fake);
      await openMeeting('Weekly sync');
      expect(fake.watchLiveStatus).toHaveBeenCalledWith(live.id);
      const reads = fake.getProjectSummary.mock.calls.length;
      const focused = document.activeElement;

      state.role = 'member';
      await act(async () => {
        for (const listener of state.liveStatus)
          listener({
            meetingId: live.id,
            state: 'forbidden',
            rows: [],
            lastUpdatedAt: null,
          });
      });
      expect(fake.getProjectSummary.mock.calls.length).toBeGreaterThan(reads);
      expect(sidebarRole()).toBe('Member');
      // The room stays as it was: reading the role again does not move focus.
      expect(heading()).toBe('Weekly sync');
      expect(document.activeElement).toBe(focused);
      // With the new role, the panel goes away.
      expect(panel()).toBeNull();
      expect(fake.unwatchLiveStatus).toHaveBeenCalled();
    });
  });

  describe('a Host change seen in the open room (FR-049)', () => {
    async function changeHost(
      state: ReturnType<typeof server>['state'],
      hostUserId: string,
    ) {
      state.meetings.set(live.id, { ...live, hostUserId });
      await act(async () => {
        for (const listener of state.realtime)
          listener({
            kind: 'signal',
            topic: 'meetings',
            projectId: live.projectId,
            meetingId: live.id,
          } as RealtimeSignal);
      });
    }

    it('tells a Member that hosting moved to them and gives them the controls', async () => {
      const { fake, state } = server({
        role: 'member',
        meetings: [{ ...live, hostUserId: 'another-host' }, scheduled, ended],
        attendance: [ownParticipant({ meetingId: live.id })],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      expect(text()).not.toContain('You are now the Meeting Host.');
      expect(panel()).toBeNull();
      // Hosting moving between two other people says nothing here.
      await changeHost(state, 'third-person');
      expect(text()).not.toContain('Meeting Host.');

      await changeHost(state, user.id);
      expect(
        main().querySelector('.meeting-live-region')?.textContent,
      ).toContain('You are now the Meeting Host.');
      expect(text()).toContain('Meeting role: Host');
      expect(panel()).not.toBeNull();
      expect(find('End meeting')).toBeTruthy();
    });

    it('tells a Host who was disconnected that hosting moved on', async () => {
      const { fake, state } = server({
        role: 'member',
        attendance: [ownParticipant({ meetingId: live.id })],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      expect(text()).toContain('Meeting role: Host');
      expect(text()).not.toContain('You are now the Meeting Host.');
      await changeHost(state, 'another-host');
      expect(main().querySelector('[role="alert"]')?.textContent).toContain(
        'You are no longer the Meeting Host.',
      );
      expect(text()).toContain('Meeting role: Participant');
      expect(find('End meeting')).toBeUndefined();
    });
  });

  describe('emergency Host takeover (FEAT-08)', () => {
    const otherHost = { ...live, hostUserId: 'another-host' };
    const note = () =>
      main().querySelector<HTMLElement>('section.meeting-takeover');
    const joined = [ownParticipant({ meetingId: live.id })];

    /** The panel's read with the Host's TraceMate running or not. */
    async function panelReads(
      state: ReturnType<typeof server>['state'],
      hostOnline: boolean,
      readState: LiveStatusSnapshot['state'] = 'live',
    ) {
      const rows = [
        toLiveStatusRow(
          rosterEntry({
            userId: 'another-host',
            displayName: 'Hana Host',
            isHost: true,
            online: hostOnline,
          }),
        ),
        toLiveStatusRow(rosterEntry({ displayName: user.displayName })),
      ];
      await act(async () => {
        for (const listener of state.liveStatus)
          listener({
            meetingId: live.id,
            state: readState,
            rows,
            lastUpdatedAt: Date.now(),
          });
      });
    }

    it.each(['leader', 'co_leader'] as const)(
      'lets a %s who joined take over from a Host whose TraceMate is closed',
      async (role) => {
        const { fake, state } = server({
          role,
          meetings: [otherHost, scheduled, ended],
          attendance: joined,
        });
        await start(fake);
        await openMeeting('Weekly sync');
        await panelReads(state, true);
        expect(note()).toBeNull();
        expect(find('Take over hosting')).toBeUndefined();

        await panelReads(state, false);
        expect(note()?.querySelector('h2')?.textContent).toBe(
          'The Host is disconnected',
        );
        expect(note()?.textContent).toContain(
          'Hana Host’s TraceMate is closed',
        );
        expect(note()?.querySelector('bdi')?.textContent).toBe('Hana Host');
        await click('Take over hosting', note()!);
        expect(dialog()?.textContent).toContain(
          'Recording continues as it is, nobody’s consent changes',
        );
        expect(fake.transferMeetingHost).not.toHaveBeenCalled();
        await click('Take over hosting', dialog()!);
        expect(fake.transferMeetingHost).toHaveBeenCalledTimes(1);
        expect(fake.transferMeetingHost).toHaveBeenCalledWith(live.id, user.id);
        expect(dialog()).toBeNull();
        expect(text()).toContain('You are now the Meeting Host.');
        expect(text()).toContain('Meeting role: Host');
        expect(note()).toBeNull();
        // The new Host keeps the panel and gains the Host controls.
        expect(panel()).not.toBeNull();
        expect(find('Stop recording') ?? find('Start recording')).toBeTruthy();
        expect(document.activeElement?.id).toBe('join-title');
      },
    );

    it('cancels without asking the server', async () => {
      const { fake, state } = server({
        role: 'co_leader',
        meetings: [otherHost, scheduled, ended],
        attendance: joined,
      });
      await start(fake);
      await openMeeting('Weekly sync');
      await panelReads(state, false);
      await click('Take over hosting', note()!);
      await click('Cancel', dialog()!);
      expect(dialog()).toBeNull();
      expect(fake.transferMeetingHost).not.toHaveBeenCalled();
    });

    it('asks someone who has not joined to join first', async () => {
      const { fake, state } = server({
        role: 'co_leader',
        meetings: [otherHost, scheduled, ended],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      await panelReads(state, false);
      expect(note()?.textContent).toContain(
        'Join the meeting below, then you can take over hosting.',
      );
      expect(find('Take over hosting', note()!)).toBeUndefined();
    });

    it('offers nothing on old rows, to the Host, or to a Member', async () => {
      const coLeader = server({
        role: 'co_leader',
        meetings: [otherHost, scheduled, ended],
        attendance: joined,
      });
      await start(coLeader.fake);
      await openMeeting('Weekly sync');
      await panelReads(coLeader.state, false, 'stale');
      expect(note()).toBeNull();
      await act(() => root.unmount());
      root = createRoot(container);

      // The Host is this account: there is nobody to take over from.
      const hosting = server({ role: 'leader', attendance: joined });
      await start(hosting.fake);
      await openMeeting('Weekly sync');
      await panelReads(hosting.state, false);
      expect(note()).toBeNull();
      await act(() => root.unmount());
      root = createRoot(container);

      // A Member sees no panel, so no takeover either.
      const member = server({
        role: 'member',
        meetings: [otherHost, scheduled, ended],
        attendance: joined,
      });
      await start(member.fake);
      await openMeeting('Weekly sync');
      expect(panel()).toBeNull();
      expect(note()).toBeNull();
    });

    it('explains a Host who came back before the takeover reached the server', async () => {
      const { fake, state } = server({
        role: 'leader',
        meetings: [otherHost, scheduled, ended],
        attendance: joined,
      });
      await start(fake);
      await openMeeting('Weekly sync');
      await panelReads(state, false);
      await click('Take over hosting', note()!);
      state.hostActive = true;
      const reads = fake.getMeeting.mock.calls.length;
      await click('Take over hosting', dialog()!);
      expect(dialog()).toBeNull();
      expect(main().querySelector('[role="alert"]')?.textContent).toBe(
        'Hana Host is connected again, so they are still the Host. Ask them to transfer hosting.',
      );
      expect(fake.getMeeting.mock.calls.length).toBeGreaterThan(reads);
      expect(text()).toContain('Meeting role: Participant');
      // The next read shows them back: the offer goes and does not return.
      await panelReads(state, true);
      expect(note()).toBeNull();
      await panelReads(state, false);
      expect(dialog()).toBeNull();
    });
  });

  describe('starting a meeting', () => {
    const newTitle = 'مراجعة Design review';

    it('asks only for a title, creates and starts the meeting once, and opens its live room', async () => {
      const { fake, state } = server({ meetings: [] });
      const waiting = deferred<DesktopResult<Meeting>>();
      const create = fake.createMeeting.getMockImplementation()!;
      // The server stamps the start on its own clock, moments after create.
      const transition = fake.transitionMeeting.getMockImplementation()!;
      fake.transitionMeeting.mockImplementation(async (meetingId, status) => {
        const result = await transition(meetingId, status);
        if (!result.ok) return result;
        const started = {
          ...result.value,
          startedAt: new Date().toISOString(),
        };
        state.meetings.set(meetingId, started);
        return ok(started);
      });
      fake.createMeeting
        .mockResolvedValueOnce(fail('network', 'Check the connection.'))
        .mockImplementationOnce(() => waiting.promise);
      await start(fake);
      await click('New meeting', main().querySelector('header')!);
      expect(dialog()?.textContent).toContain('Start a meeting');
      expect(document.activeElement?.getAttribute('name')).toBe('title');
      // No date or time: it starts now.
      expect(
        [...dialog()!.querySelectorAll('input')].map((input) => input.name),
      ).toEqual(['title']);
      const form = dialog()!.querySelector('form')!;

      await submit(form);
      expect(dialog()?.textContent).toContain('Enter a meeting title.');
      await enter('dialog[open] input[name="title"]', 'x'.repeat(201));
      await submit(form);
      expect(dialog()?.textContent).toContain('Use 200 characters or fewer.');
      expect(fake.createMeeting).not.toHaveBeenCalled();

      const before = Date.now();
      await enter('dialog[open] input[name="title"]', `  ${newTitle}  `);
      await submit(form);
      expect(dialog()?.textContent).toContain('Check the connection.');
      expect(fake.transitionMeeting).not.toHaveBeenCalled();

      // A retry resends the same create; presses while it is pending send
      // nothing more.
      await submit(form);
      await submit(form);
      expect(fake.createMeeting).toHaveBeenCalledTimes(2);
      const [first, second] = fake.createMeeting.mock.calls;
      expect(second).toEqual(first);
      expect(first?.[0]).toBe(projectId);
      expect(first?.[1].title).toBe(newTitle);
      const startsAt = Date.parse(first![1].startsAt);
      expect(startsAt).toBeGreaterThanOrEqual(before - 1000);
      expect(startsAt).toBeLessThanOrEqual(Date.now() + 1000);
      expect(button('Starting…', dialog()!).disabled).toBe(false);
      expect(button('Cancel', dialog()!).disabled).toBe(true);

      await act(async () =>
        waiting.resolve(await create(projectId, first![1])),
      );
      expect(fake.transitionMeeting).toHaveBeenCalledTimes(1);
      const createdId = fake.transitionMeeting.mock.calls[0]![0];
      expect(fake.transitionMeeting).toHaveBeenCalledWith(
        createdId,
        'in_progress',
      );
      expect(dialog()).toBeNull();
      expect(heading()).toBe(newTitle);
      expect(state.meetings.get(createdId)?.status).toBe('in_progress');
      expect(text()).toContain('Meeting role: Host');
      // It was never scheduled, so the room shows only when it started.
      const facts = main().querySelector('.meeting-facts')?.textContent;
      expect(facts).toContain('Started');
      expect(facts).not.toContain('Scheduled');
      // Group recording stays a separate Host press (ADR 040).
      expect(state.meetings.get(createdId)?.recordingStartedAt).toBeNull();
      expect(find('Start recording')).toBeTruthy();
    });

    it('retries only the start when the meeting was created but did not start', async () => {
      const { fake, state } = server({ meetings: [] });
      fake.transitionMeeting.mockResolvedValueOnce(
        fail('network', 'Check the connection.'),
      );
      await start(fake);
      await click('New meeting', main().querySelector('header')!);
      await enter('dialog[open] input[name="title"]', 'Standup');
      const form = dialog()!.querySelector('form')!;
      await submit(form);
      expect(dialog()?.textContent).toContain(
        'The meeting was created but has not started. Check the connection.',
      );
      // The title belongs to the meeting that now exists.
      expect(
        dialog()!.querySelector<HTMLInputElement>('input[name="title"]')
          ?.readOnly,
      ).toBe(true);

      await click('Try again', dialog()!);
      expect(fake.createMeeting).toHaveBeenCalledTimes(1);
      expect(fake.transitionMeeting).toHaveBeenCalledTimes(2);
      expect(dialog()).toBeNull();
      expect(heading()).toBe('Standup');
      expect([...state.meetings.values()].map((item) => item.status)).toEqual([
        'in_progress',
      ]);
    });

    it.each([
      ['conflict', 'invalid_meeting_transition'],
      ['forbidden', undefined],
    ] as const)(
      'opens the room when the server refuses the start (%s)',
      async (kind, code) => {
        const { fake } = server({ meetings: [] });
        fake.transitionMeeting.mockResolvedValueOnce(
          fail(kind, 'Refused.', code),
        );
        await start(fake);
        await click('New meeting', main().querySelector('header')!);
        await enter('dialog[open] input[name="title"]', 'Standup');
        await submit(dialog()!.querySelector('form')!);
        expect(fake.createMeeting).toHaveBeenCalledTimes(1);
        expect(dialog()).toBeNull();
        expect(heading()).toBe('Standup');
        // The room shows the meeting as the server has it: still waiting,
        // with Start meeting for its Host.
        expect(find('Start meeting', actions())).toBeTruthy();
      },
    );

    it('uses a new key for a changed meeting and explains a lost role', async () => {
      const { fake } = server({ meetings: [] });
      fake.createMeeting
        .mockResolvedValueOnce(fail('network', 'Check the connection.'))
        .mockResolvedValueOnce(fail('forbidden', 'Forbidden.'));
      await start(fake);
      await click('New meeting', main().querySelector('header')!);
      const form = dialog()!.querySelector('form')!;
      await enter('dialog[open] input[name="title"]', 'First');
      await submit(form);
      await enter('dialog[open] input[name="title"]', 'Second');
      await submit(form);
      const [first, second] = fake.createMeeting.mock.calls;
      expect(first?.[1].requestId).not.toBe(second?.[1].requestId);
      expect(dialog()?.textContent).toContain(
        'Your project role no longer allows starting meetings.',
      );
      expect(fake.transitionMeeting).not.toHaveBeenCalled();
    });
  });

  describe('lifecycle', () => {
    it.each(roles)(
      'shows Start and End only to meeting managers (%s)',
      async (role) => {
        await start(server({ role }).fake);
        const manage = true;

        await openMeeting('Sprint planning');
        expect(!!find('Start meeting', actions())).toBe(manage);
        expect(find('End meeting', actions())).toBeUndefined();
        expect(text()).toContain('Not started yet');
        expect(text()).toContain(
          manage
            ? 'Start the meeting when the team is ready.'
            : 'You can join after the Host starts this meeting.',
        );
        // Nobody joins a meeting that has not started.
        expect(main().querySelector('.meeting-steps')).toBeNull();

        await openProject();
        await openMeeting('Weekly sync');
        expect(!!find('End meeting', actions())).toBe(manage);
        expect(find('Start meeting', actions())).toBeUndefined();
        // The fixture meeting's Host is this account, so the panel shows.
        expect(!!panel()).toBe(manage);

        await openProject();
        await openMeeting('Kickoff');
        expect(find('Start meeting', actions())).toBeUndefined();
        expect(find('End meeting', actions())).toBeUndefined();
        expect(text()).toContain('This meeting has ended');
        expect(text()).toContain(
          'You did not join it, so nothing was recorded for you.',
        );
        expect(main().querySelector('.meeting-join')).toBeNull();
      },
    );

    it('confirms a start once, then opens joining and returns focus to the title', async () => {
      const { fake } = server({ role: 'leader' });
      const waiting = deferred<DesktopResult<Meeting>>();
      const transition = fake.transitionMeeting.getMockImplementation()!;
      fake.transitionMeeting.mockImplementationOnce(() => waiting.promise);
      await start(fake);
      await openMeeting('Sprint planning');

      await click('Start meeting', actions());
      expect(dialog()?.textContent).toContain('Start this meeting?');
      expect(dialog()?.textContent).toContain(
        'Recording starts only when you select Start recording',
      );
      expect(dialog()?.textContent).toContain('cannot go back to scheduled');
      expect(document.activeElement).toBe(button('Start meeting', dialog()!));
      expect(fake.transitionMeeting).not.toHaveBeenCalled();

      await act(async () => {
        button('Start meeting', dialog()!).click();
        button('Start meeting', dialog()!).click();
      });
      expect(fake.transitionMeeting).toHaveBeenCalledTimes(1);
      expect(button('Starting…', dialog()!)).toBeTruthy();
      expect(button('Cancel', dialog()!).disabled).toBe(true);

      await act(async () =>
        waiting.resolve(await transition(scheduled.id, 'in_progress')),
      );
      expect(dialog()).toBeNull();
      expect(fake.transitionMeeting).toHaveBeenCalledWith(
        scheduled.id,
        'in_progress',
      );
      expect(main().querySelector('[role="status"]')?.textContent).toBe(
        'Meeting started.',
      );
      expect(document.activeElement?.id).toBe('join-title');
      expect(find('End meeting', actions())).toBeTruthy();
      expect(joinForm()).toBeTruthy();
      // A meeting planned for another time keeps both times.
      expect(main().querySelector('.meeting-facts')?.textContent).toContain(
        'Scheduled',
      );
      expect(main().querySelector('.tm-page-heading')?.textContent).toContain(
        'Live',
      );
    });

    it('keeps the dialog for a retry after a network failure', async () => {
      const { fake } = server({ role: 'leader' });
      fake.transitionMeeting.mockResolvedValueOnce(
        fail('network', 'TraceMate could not reach the server.'),
      );
      await start(fake);
      await openMeeting('Sprint planning');
      await click('Start meeting', actions());
      await click('Start meeting', dialog()!);
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
        'TraceMate could not reach the server.',
      );
      await click('Start meeting', dialog()!);
      expect(dialog()).toBeNull();
      expect(fake.transitionMeeting).toHaveBeenCalledTimes(2);
      expect(text()).toContain('Meeting started.');
    });

    it('shows where a meeting moved after someone else changed it', async () => {
      const { fake, state } = server({ role: 'leader' });
      await start(fake);
      await openMeeting('Sprint planning');
      // Another leader starts and ends it meanwhile.
      state.meetings.set(scheduled.id, {
        ...scheduled,
        status: 'ended',
        startedAt: stamp,
        endedAt: stamp,
      });
      await click('Start meeting', actions());
      await click('Start meeting', dialog()!);
      expect(dialog()).toBeNull();
      expect(main().querySelector('[role="alert"]')?.textContent).toContain(
        'This meeting had already changed.',
      );
      expect(main().querySelector('.tm-page-heading')?.textContent).toContain(
        'Ended',
      );
      expect(find('Start meeting', actions())).toBeUndefined();
      expect(find('End meeting', actions())).toBeUndefined();
    });

    it('ends a live meeting from the safe default and turns the microphone step off', async () => {
      const { fake } = server({
        attendance: [
          ownParticipant({ meetingId: live.id, consentState: 'granted' }),
        ],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      expect(recorderPanel()).toBeTruthy();

      await click('End meeting', actions());
      expect(dialog()?.textContent).toContain('End this meeting?');
      expect(dialog()?.textContent).toContain(
        'recording stops on every computer in this meeting',
      );
      expect(document.activeElement).toBe(
        button('Keep meeting live', dialog()!),
      );
      await click('Keep meeting live', dialog()!);
      expect(fake.transitionMeeting).not.toHaveBeenCalled();
      expect(recorderPanel()).toBeTruthy();

      await click('End meeting', actions());
      await click('End meeting', dialog()!);
      expect(fake.transitionMeeting).toHaveBeenCalledWith(live.id, 'ended');
      expect(recorderPanel()).toBeNull();
      expect(find('End meeting', actions())).toBeUndefined();
      expect(text()).toContain('Meeting ended.');
      expect(step('consent').textContent).toContain(
        'You consented to recording in this meeting. The meeting has ended, so your microphone is off.',
      );
      expect(step('recording').textContent).toContain(
        'The meeting has ended, so your microphone is off.',
      );
      // Regression (#57): nothing points at a microphone control that is gone.
      expect(text()).not.toMatch(
        /enable your microphone|below when you are ready/iu,
      );
      // Consent is the account's, changed in Privacy & recording: an ended
      // meeting's room no longer offers it.
      expect(find('Withdraw recording consent', main())).toBeUndefined();
    });

    it('never moves the page back when a read that started earlier returns late', async () => {
      const { fake } = server();
      const stale = deferred<DesktopResult<Meeting>>();
      const staleAttendance =
        deferred<Awaited<ReturnType<AccountBridge['getOwnAttendance']>>>();
      await start(fake);
      await openMeeting('Weekly sync');
      fake.getMeeting.mockImplementationOnce(() => stale.promise);
      fake.getOwnAttendance.mockImplementationOnce(
        () => staleAttendance.promise,
      );
      await click('Refresh', main());

      await click('End meeting', actions());
      await click('End meeting', dialog()!);
      expect(main().querySelector('.tm-page-heading')?.textContent).toContain(
        'Ended',
      );
      await act(async () => {
        stale.resolve(ok(live));
        staleAttendance.resolve(
          ok({
            participant: null,
            meetingStatus: 'in_progress',
            recordingStartedAt: live.recordingStartedAt,
          }),
        );
      });
      expect(main().querySelector('.tm-page-heading')?.textContent).toContain(
        'Ended',
      );
      expect(find('End meeting', actions())).toBeUndefined();
      expect(main().querySelector('.meeting-join')).toBeNull();
    });
  });

  describe('joining and recording consent', () => {
    it.each(roles)(
      'lets the %s join with account consent, withdraw and agree again as separate steps',
      async (role) => {
        const { fake } = server({ role });
        const joining =
          deferred<Awaited<ReturnType<AccountBridge['attendMeeting']>>>();
        const attend = fake.attendMeeting.getMockImplementation()!;
        fake.attendMeeting.mockImplementationOnce(() => joining.promise);
        await start(fake);
        await openMeeting('Weekly sync');

        // Step 1 first: no microphone before joining. The account's consent
        // shows already.
        expect(step('join').getAttribute('aria-current')).toBe('step');
        expect(step('consent').textContent).toContain('Consented');
        expect(recorderPanel()).toBeNull();
        expect(step('recording').textContent).toContain(
          'Join the meeting first.',
        );

        await submit(joinForm());
        expect(step('join').textContent).toContain(
          'Choose the app you are using for this meeting.',
        );
        expect(document.activeElement?.getAttribute('value')).toBe('teams');
        expect(fake.attendMeeting).not.toHaveBeenCalled();

        await chooseApp('zoom');
        await submit(joinForm());
        await submit(joinForm());
        expect(fake.attendMeeting).toHaveBeenCalledTimes(1);
        expect(fake.attendMeeting).toHaveBeenCalledWith(live.id, 'zoom');
        expect(button('Joining…', main()).getAttribute('aria-busy')).toBe(
          'true',
        );
        await act(async () => joining.resolve(await attend(live.id, 'zoom')));

        // Joining copied the account's consent: no decision to make here.
        expect(step('join').getAttribute('data-progress')).toBe('done');
        expect(document.activeElement?.id).toBe('meeting-step-consent');
        expect(step('join').textContent).toContain('Zoom');
        expect(step('consent').getAttribute('data-consent')).toBe('granted');
        expect(step('consent').getAttribute('data-progress')).toBe('done');
        expect(recorderPanel()).toBeTruthy();
        expect(fake.changeRecordingConsent).not.toHaveBeenCalled();
        // The Host's start is the only press: joining while group recording
        // is on asks main for the microphone at once, with no click (FR-040).
        expect(fake.enableMicrophone).toHaveBeenCalledTimes(1);
        expect(fake.enableMicrophone).toHaveBeenCalledWith({
          meetingId: live.id,
          participantId: expect.any(String),
        });
        expect(find('Enable microphone', recorderPanel()!)).toBeUndefined();
        expect(find('Privacy stop', recorderPanel()!)).toBeDefined();

        // The room shows consent in words, with no consent button: it is
        // changed only in Privacy & recording (ADR 037 C1, FR-008).
        expect(step('consent').textContent).toContain('Consented');
        expect(step('consent').textContent).toContain(
          'You change this in Privacy & recording. To stop recording now, use Privacy stop.',
        );
        expect(find('Withdraw recording consent', main())).toBeUndefined();
        expect(find('Agree to recording', main())).toBeUndefined();
        expect(find('Read the recording notice', step('consent'))).toBeTruthy();

        // Withdrawing in Settings asks once, and keeps consent by default.
        await inSettings(async () => {
          await click('Withdraw recording consent', main());
          expect(dialog()?.textContent).toContain(
            'Withdraw recording consent?',
          );
          expect(dialog()?.textContent).toContain(
            'Audio already recorded is kept and processed.',
          );
          expect(document.activeElement).toBe(
            button('Keep consent', dialog()!),
          );
          await click('Keep consent', dialog()!);
          expect(fake.changeRecordingConsent).not.toHaveBeenCalled();
          await click('Withdraw recording consent', main());
          const confirm = button('Withdraw', dialog()!);
          await act(async () => {
            confirm.click();
            confirm.click();
          });
          expect(fake.changeRecordingConsent).toHaveBeenCalledTimes(1);
          expect(dialog()).toBeNull();
        });
        expect(step('consent').getAttribute('data-consent')).toBe('withdrawn');
        expect(step('consent').textContent).toContain('Withdrawn');
        expect(recorderPanel()).toBeNull();
        expect(step('recording').textContent).toContain(
          'Recording is off because you withdrew consent. If you agree again in Privacy & recording, recording starts here by itself while the Host has recording on.',
        );

        // Agreeing again in Settings opens a new window in the same meeting,
        // and the room starts the microphone by itself.
        await inSettings(() => click('Agree to recording', main()));
        expect(step('consent').getAttribute('data-consent')).toBe('granted');
        expect(recorderPanel()).toBeTruthy();
        expect(fake.enableMicrophone).toHaveBeenCalledTimes(2);

        expect(
          fake.changeRecordingConsent.mock.calls.map(([input]) => input),
        ).toEqual([
          { decision: 'withdrawn', requestId: expect.any(String) },
          {
            decision: 'granted',
            noticeVersion: 'recording-v2',
            requestId: expect.any(String),
          },
        ]);
        const keys = fake.changeRecordingConsent.mock.calls.map(
          ([input]) => input.requestId,
        );
        expect(new Set(keys).size).toBe(2);
      },
    );

    it('joins an account without consent without recording, and records once it agrees in Settings', async () => {
      const { fake } = server({ consent: 'declined' });
      await start(fake);
      await openMeeting('Weekly sync');
      expect(step('consent').textContent).toContain('No consent');
      await chooseApp('teams');
      await submit(joinForm());
      expect(step('consent').getAttribute('data-consent')).toBe('pending');
      expect(step('consent').getAttribute('aria-current')).toBe('step');
      expect(recorderPanel()).toBeNull();
      expect(step('recording').textContent).toContain(
        'your account has not agreed to recording. If you agree in Privacy & recording',
      );
      expect(find('Agree to recording', main())).toBeUndefined();
      expect(step('consent').textContent).toContain(
        'You change this in Privacy & recording.',
      );

      await click('Read the recording notice', step('consent'));
      expect(dialog()?.textContent).toContain('Recording and AI processing');
      expect(dialog()?.textContent).toContain(
        'TraceMate records your own microphone.',
      );
      await click('Close', dialog()!);

      await inSettings(async () => {
        expect(text()).toContain(
          'In a live meeting where the Host has recording on, recording starts when you open its meeting room.',
        );
        await click('Agree to recording', main());
      });
      expect(step('consent').getAttribute('data-consent')).toBe('granted');
      expect(recorderPanel()).toBeTruthy();
      expect(fake.enableMicrophone).toHaveBeenCalledTimes(1);
    });

    it('shows a consent change made on another device at once, without a refresh', async () => {
      const { fake, changedElsewhere } = server({
        attendance: [
          ownParticipant({ meetingId: live.id, consentState: 'granted' }),
        ],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      expect(recorderPanel()).toBeTruthy();

      await changedElsewhere('withdrawn');
      expect(step('consent').getAttribute('data-consent')).toBe('withdrawn');
      expect(step('consent').textContent).toContain('Withdrawn');
      expect(recorderPanel()).toBeNull();

      await changedElsewhere('consented');
      expect(step('consent').getAttribute('data-consent')).toBe('granted');
      expect(recorderPanel()).toBeTruthy();
      expect(find('Refresh', main())).toBeTruthy();
    });

    it('retries a failed withdrawal with the same key and keeps the recorder off while it is sent', async () => {
      const { fake, state } = server({
        attendance: [
          ownParticipant({ meetingId: live.id, consentState: 'granted' }),
        ],
      });
      const change = fake.changeRecordingConsent.getMockImplementation()!;
      const read = fake.getRecordingConsent.getMockImplementation()!;
      const writing =
        deferred<
          Awaited<ReturnType<AccountBridge['changeRecordingConsent']>>
        >();
      // Like main: a withdrawal is kept on this computer before it is sent,
      // and reads as pending until the server has it.
      let sending = false;
      fake.getRecordingConsent.mockImplementation(async () =>
        sending ? ok({ status: null, withdrawalPending: true }) : read(),
      );
      fake.changeRecordingConsent
        .mockResolvedValueOnce(fail('server-unavailable', 'Try again later.'))
        .mockImplementationOnce(() => {
          sending = true;
          return writing.promise;
        });
      await start(fake);
      await openMeeting('Weekly sync');
      expect(recorderPanel()).toBeTruthy();

      await click('Privacy & recording settings', step('consent'));
      await click('Withdraw recording consent', main());
      await click('Withdraw', dialog()!);
      expect(main().querySelector('[role="alert"]')?.textContent).toBe(
        'Try again later.',
      );

      await click('Withdraw recording consent', main());
      await click('Withdraw', dialog()!);
      // Back in the room before the server answers: the recorder is gone.
      await backToRoom();
      expect(recorderPanel()).toBeNull();
      const [first, second] = fake.changeRecordingConsent.mock.calls;
      expect(second?.[0].requestId).toBe(first?.[0].requestId);
      const answer = await change(second![0]);
      sending = false;
      await act(async () => writing.resolve(answer));
      await act(async () =>
        state.realtime.forEach((listener) => listener(consentSignal)),
      );
      expect(step('consent').getAttribute('data-consent')).toBe('withdrawn');
      expect(recorderPanel()).toBeNull();
    });

    it('keeps recording off while a withdrawal made offline waits on this computer', async () => {
      const { fake, state } = server({
        attendance: [
          ownParticipant({ meetingId: live.id, consentState: 'granted' }),
        ],
      });
      fake.changeRecordingConsent.mockImplementationOnce(async () => {
        state.account.withdrawalPending = true;
        return ok({ status: null, withdrawalPending: true });
      });
      // Offline: the server cannot be read, and main reports the withdrawal
      // kept here.
      fake.getRecordingConsent.mockImplementation(async () =>
        ok(
          state.account.withdrawalPending
            ? { status: null, withdrawalPending: true }
            : { status: state.account.status, withdrawalPending: false },
        ),
      );
      await start(fake);
      await openMeeting('Weekly sync');
      await inSettings(async () => {
        await click('Withdraw recording consent', main());
        await click('Withdraw', dialog()!);
      });
      expect(step('consent').textContent).toContain(
        'Your withdrawal is saved on this computer and is sent when TraceMate reaches the server.',
      );
      // The server still shows consent in this meeting: this computer does not.
      expect(step('consent').getAttribute('data-consent')).toBe('granted');
      expect(recorderPanel()).toBeNull();
      expect(step('recording').textContent).toContain(
        'Recording is off on this computer.',
      );
      expect(find('Agree to recording', main())).toBeUndefined();
    });

    it('asks to read the notice again when it changed before agreeing', async () => {
      const { fake, state } = server({ consent: 'withdrawn' });
      await start(fake);
      await openMeeting('Weekly sync');
      const shown = state.account.status;
      state.account.status = { ...shown, noticeVersion: 'recording-v3' };
      fake.getRecordingConsent.mockImplementationOnce(async () =>
        ok({ status: shown, withdrawalPending: false }),
      );
      await click('Privacy & recording settings', step('consent'));
      await click('Agree to recording', main());
      expect(main().querySelector('[role="alert"]')?.textContent).toBe(
        'The recording notice has changed. Read the new version, then agree again.',
      );
      expect(fake.getRecordingConsent.mock.calls.length).toBeGreaterThan(1);
    });

    it('keeps the recorder mounted through a refresh and its failure', async () => {
      const { fake } = server({
        attendance: [
          ownParticipant({ meetingId: live.id, consentState: 'granted' }),
        ],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      const panel = recorderPanel();
      const reading = deferred<DesktopResult<Meeting>>();
      fake.getMeeting.mockImplementationOnce(() => reading.promise);
      await click('Refresh', main());
      expect(recorderPanel()).toBe(panel);
      await act(async () => reading.resolve(fail('network', 'Offline.')));
      expect(recorderPanel()).toBe(panel);
      expect(text()).toContain('Could not refresh this meeting');
      await click('Try again', main());
      expect(text()).not.toContain('Could not refresh this meeting');
      expect(recorderPanel()).toBe(panel);
    });

    it('explains the end of a meeting reached while choosing an app', async () => {
      const { fake, state } = server();
      await start(fake);
      await openMeeting('Weekly sync');
      state.meetings.set(live.id, { ...live, status: 'ended', endedAt: stamp });
      await chooseApp('teams');
      await submit(joinForm());
      expect(fake.attendMeeting).toHaveBeenCalledTimes(1);
      expect(main().querySelector('.tm-page-heading')?.textContent).toContain(
        'Ended',
      );
      expect(text()).toContain('This meeting has ended');
      expect(main().querySelector('.meeting-join')).toBeNull();
    });

    it('shows why recording stopped when main revokes authorization', async () => {
      const { fake, state } = server({
        attendance: [
          ownParticipant({ meetingId: live.id, consentState: 'granted' }),
        ],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      const reads = fake.getOwnAttendance.mock.calls.length;
      state.meetings.set(live.id, { ...live, status: 'ended', endedAt: stamp });
      await act(async () =>
        state.authorizationLost.forEach((listener) =>
          listener('The meeting ended. Recording stopped.'),
        ),
      );
      expect(fake.getOwnAttendance.mock.calls.length).toBeGreaterThan(reads);
      expect(recorderPanel()).toBeNull();
      expect(step('recording').textContent).toContain(
        'The meeting has ended, so your microphone is off.',
      );
    });
  });

  describe('authorization loss while the recorder is open (FE-07)', () => {
    it('reports it once, in the recorder, not again in the step', async () => {
      const { fake, state } = server({
        attendance: [
          ownParticipant({ meetingId: live.id, consentState: 'granted' }),
        ],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      expect(recorderPanel()).not.toBeNull();
      await act(async () =>
        state.authorizationLost.forEach((listener) =>
          listener(
            'TraceMate could not reach the server to verify recording consent. Reconnect and enable the microphone again.',
          ),
        ),
      );
      expect(recorderPanel()).not.toBeNull();
      expect(step('recording').querySelector('.meeting-step-alert')).toBeNull();
      expect(
        recorderPanel()!.querySelector('[role="status"]')?.textContent,
      ).toContain('TraceMate could not reach the server');
      expect(
        step('recording').textContent!.match(/could not reach the server/gu),
      ).toHaveLength(1);
    });
  });

  describe('Privacy & recording (ADR 037, FEAT-03)', () => {
    it('shows the account consent with its one action, and follows changes made elsewhere', async () => {
      const { fake, changedElsewhere } = server();
      await start(fake);
      await click('Privacy & recording');
      expect(heading()).toBe('Privacy & recording');
      expect(text()).toContain('Consented');
      expect(text()).toContain('Version recording-v2');
      expect(text()).toContain('Audio recorded before you withdrew is kept');
      expect(find('Agree to recording', main())).toBeUndefined();

      await click('Withdraw recording consent', main());
      await click('Withdraw', dialog()!);
      expect(text()).toContain('Withdrawn');
      expect(fake.changeRecordingConsent.mock.calls.at(-1)?.[0]).toMatchObject({
        decision: 'withdrawn',
      });
      expect(find('Agree to recording', main())).toBeTruthy();

      // Given again on another device: shown at once.
      await changedElsewhere('consented');
      expect(text()).toContain('Consented');
      expect(find('Withdraw recording consent', main())).toBeTruthy();
    });

    it('opens from the meeting room, and leads back to it', async () => {
      const { fake } = server();
      await start(fake);
      await openMeeting('Weekly sync');
      await click('Privacy & recording settings', main());
      expect(heading()).toBe('Privacy & recording');
      expect(find('Withdraw recording consent', main())).toBeTruthy();
      await click('Back to Weekly sync', main());
      expect(heading()).toBe('Weekly sync');

      // Opened from the navigation, it offers no way back to a meeting.
      await click('Privacy & recording');
      expect(heading()).toBe('Privacy & recording');
      expect(
        buttons(main()).some((item) =>
          item.textContent?.trim().startsWith('Back to'),
        ),
      ).toBe(false);
    });

    it.each([
      ['consented', 'Consented'],
      ['withdrawn', 'Withdrawn'],
      ['declined', 'No consent'],
    ] as const)(
      'shows %s in the meeting room in words, with no consent button (ADR 037 C1)',
      async (consent, label) => {
        const { fake } = server({ consent });
        await start(fake);
        await openMeeting('Weekly sync');
        expect(step('consent').textContent).toContain(label);
        expect(step('consent').textContent).toContain(
          'You change this in Privacy & recording. To stop recording now, use Privacy stop.',
        );
        for (const label of [
          'Withdraw recording consent',
          'Agree to recording',
          'Agree to the new notice',
        ])
          expect(find(label, step('consent'))).toBeUndefined();
        expect(find('Read the recording notice', step('consent'))).toBeTruthy();
        expect(
          find('Privacy & recording settings', step('consent')),
        ).toBeTruthy();
        expect(dialog()).toBeNull();
      },
    );
  });

  describe('leaving a live meeting (FEAT-09)', () => {
    /** The caller is a Member who joined someone else's live meeting. */
    const hostedElsewhere = { ...live, hostUserId: otherUserId };
    const joined = (over: Partial<OwnParticipant> = {}) =>
      ownParticipant({
        meetingId: live.id,
        consentState: 'granted',
        conferenceApp: 'zoom',
        present: true,
        intervals: [openStay],
        ...over,
      });

    it('confirms from the safe choice, closes the microphone, leaves and goes back to the meetings', async () => {
      const { fake } = server({
        role: 'member',
        meetings: [hostedElsewhere],
        attendance: [joined()],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      expect(recorderPanel()).toBeTruthy();

      await click('Leave meeting', actions());
      expect(dialog()?.textContent).toContain('Leave this meeting?');
      expect(dialog()?.textContent).toContain(
        'You can join again while the meeting is live.',
      );
      expect(document.activeElement).toBe(button('Stay in meeting', dialog()!));
      await click('Stay in meeting', dialog()!);
      expect(dialog()).toBeNull();
      expect(fake.leaveMeeting).not.toHaveBeenCalled();

      await click('Leave meeting', actions());
      const before = fake.disableMicrophone.mock.calls.length;
      await click('Leave meeting', dialog()!);
      expect(fake.leaveMeeting).toHaveBeenCalledTimes(1);
      expect(fake.leaveMeeting).toHaveBeenCalledWith(live.id);
      // The normal stop comes first, so no Privacy stop hold is written.
      expect(fake.disableMicrophone.mock.calls[before]).toEqual([
        { meetingId: live.id, participantId: joined().id },
      ]);
      expect(
        fake.disableMicrophone.mock.invocationCallOrder[before]!,
      ).toBeLessThan(fake.leaveMeeting.mock.invocationCallOrder[0]!);
      expect(fake.privacyStop).not.toHaveBeenCalled();
      expect(heading()).toBe('Graduation project');
    });

    it('keeps the recorder off after a leave until Join again, with the same app', async () => {
      const { fake } = server({
        role: 'member',
        meetings: [hostedElsewhere],
        attendance: [
          joined({ present: false, intervals: [closedStay('left')] }),
        ],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      expect(find('Leave meeting', actions())).toBeUndefined();
      expect(step('join').textContent).toContain(
        `You left at ${stayTime(leftAt)}. Join again to take part and record.`,
      );
      expect(step('join').textContent).toContain('With Zoom, as before.');
      expect(recorderPanel()).toBeNull();
      expect(step('recording').textContent).toContain(
        'Recording is off because you left the meeting.',
      );
      expect(fake.enableMicrophone).not.toHaveBeenCalled();
      // Leaving is a choice: the room never joins again by itself.
      expect(fake.attendMeeting).not.toHaveBeenCalled();

      await click('Join again', step('join'));
      expect(fake.attendMeeting).toHaveBeenCalledWith(live.id, 'zoom');
      expect(recorderPanel()).toBeTruthy();
      expect(step('join').textContent).toContain(
        `Joined ${stayTime(joinedAt)} · left ${stayTime(leftAt)} · rejoined ${stayTime(rejoinedAt)}`,
      );
      expect(find('Leave meeting', actions())).toBeTruthy();
    });

    it('joins again by itself, once, after this computer was disconnected', async () => {
      const { fake } = server({
        role: 'member',
        meetings: [hostedElsewhere],
        attendance: [
          joined({ present: false, intervals: [closedStay('disconnected')] }),
        ],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      expect(fake.attendMeeting).toHaveBeenCalledTimes(1);
      expect(fake.attendMeeting).toHaveBeenCalledWith(live.id, 'zoom');
      expect(step('join').textContent).not.toContain('Disconnected at');
      expect(recorderPanel()).toBeTruthy();
      await click('Refresh', actions());
      expect(fake.attendMeeting).toHaveBeenCalledTimes(1);
    });

    it('offers the Host a handover or the end instead of a plain leave', async () => {
      const present = listedParticipant({
        id: otherParticipantId,
        userId: otherUserId,
        meetingId: live.id,
        displayName: 'Omar Hany',
        present: true,
        intervals: [openStay],
      });
      const gone = listedParticipant({
        id: id(70),
        userId: id(71),
        meetingId: live.id,
        displayName: 'Sara Left',
        present: false,
        intervals: [closedStay('left')],
      });
      const { fake } = server({
        attendance: [joined()],
        others: [present, gone],
      });
      await start(fake);
      await openMeeting('Weekly sync');

      await click('Leave meeting', actions());
      expect(dialog()?.textContent).toContain('You are the Meeting Host.');
      expect(find('Leave meeting', dialog()!)).toBeUndefined();
      expect(document.activeElement).toBe(button('Stay in meeting', dialog()!));

      // Ending uses the usual confirmation, from its safe default.
      await click('End meeting for everyone', dialog()!);
      expect(dialog()?.textContent).toContain('End this meeting?');
      await click('Keep meeting live', dialog()!);
      expect(fake.transitionMeeting).not.toHaveBeenCalled();

      await click('Leave meeting', actions());
      await click('Transfer hosting and leave', dialog()!);
      expect(dialog()?.textContent).toContain(
        'Then you leave the meeting, and recording stops on this computer.',
      );
      const select = dialog()!.querySelector('select')!;
      const offered = [...select.options].map((option) => option.textContent);
      // Only someone in the meeting now can take hosting.
      expect(offered.join(' ')).toContain('Omar Hany');
      expect(offered.join(' ')).not.toContain('Sara Left');
      expect(offered.join(' ')).not.toContain('Mona');
      await act(async () => {
        select.value = otherUserId;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await click('Transfer and leave', dialog()!);
      expect(fake.transferMeetingHost).toHaveBeenCalledWith(
        live.id,
        otherUserId,
      );
      expect(fake.leaveMeeting).toHaveBeenCalledWith(live.id);
      expect(
        fake.transferMeetingHost.mock.invocationCallOrder[0]!,
      ).toBeLessThan(fake.leaveMeeting.mock.invocationCallOrder[0]!);
      expect(heading()).toBe('Graduation project');
    });

    it('keeps the transfer when the leave after it fails', async () => {
      const { fake } = server({
        attendance: [joined()],
        others: [
          listedParticipant({
            id: otherParticipantId,
            userId: otherUserId,
            meetingId: live.id,
            displayName: 'Omar Hany',
            present: true,
            intervals: [openStay],
          }),
        ],
      });
      fake.leaveMeeting.mockResolvedValueOnce(fail('network', 'Offline.'));
      await start(fake);
      await openMeeting('Weekly sync');
      await click('Leave meeting', actions());
      await click('Transfer hosting and leave', dialog()!);
      const select = dialog()!.querySelector('select')!;
      await act(async () => {
        select.value = otherUserId;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await click('Transfer and leave', dialog()!);
      expect(heading()).toBe('Weekly sync');
      expect(text()).toContain(
        'Hosting transferred, but you are still in the meeting. Offline. Select Leave meeting to try again.',
      );
      expect(find('Leave meeting', actions())).toBeTruthy();
    });
  });

  describe('loading and availability', () => {
    it('retries a failed first load', async () => {
      const { fake } = server();
      fake.getMeeting.mockResolvedValueOnce(fail('network', 'Offline.'));
      await start(fake);
      await openMeeting('Weekly sync');
      expect(text()).toContain('Could not load this meeting');
      expect(main().querySelector('.meeting-steps')).toBeNull();
      await click('Try again', main());
      expect(text()).not.toContain('Could not load this meeting');
      expect(joinForm()).toBeTruthy();
    });

    it('offers a way back from a meeting that is gone', async () => {
      const { fake, state } = server();
      await start(fake);
      state.meetings.delete(live.id);
      await openMeeting('Weekly sync');
      expect(text()).toContain('This meeting is unavailable');
      expect(main().querySelector('.meeting-state')).toBeNull();
      expect(main().querySelector('.meeting-facts')).toBeNull();
      expect(find('End meeting', actions())).toBeUndefined();
      await click('Back to meetings');
      expect(heading()).toBe('Graduation project');
    });
  });
});
