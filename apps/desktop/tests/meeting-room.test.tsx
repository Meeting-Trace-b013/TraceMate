// @vitest-environment happy-dom

import type {
  ConsentNotice,
  Meeting,
  MeetingParticipant,
  ProjectRoleKey,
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
import type { LiveStatusSnapshot } from '../src/live-status';
import type { RecorderStatus } from '../src/recorder';
import { App } from '../src/renderer/pages/App';
import {
  consentRecord,
  meeting,
  participant,
  project,
  projectId,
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
const roles = ['owner', 'leader', 'reviewer', 'member'] as const;
const managers = new Set<ProjectRoleKey>(['owner', 'leader']);

const anyMeetingId = (input: { meetingId: string }) => input.meetingId;

/**
 * A small stateful API: meeting state only moves forward, attendance is
 * created without consent, and decisions follow ADR 015.
 */
function server({
  role = 'owner' as ProjectRoleKey,
  meetings = [live, scheduled, ended] as Meeting[],
  attendance = [] as MeetingParticipant[],
} = {}) {
  const state = {
    /** The caller's role on the server. An owner may change it mid-test. */
    role,
    meetings: new Map(meetings.map((item) => [item.id, item])),
    attendance: new Map(attendance.map((item) => [item.meetingId, item])),
    notice: {
      version: '2026-12-05',
      text: 'Synthetic recording notice.\nTraceMate records only your own microphone.',
    } as ConsentNotice,
    authorizationLost: new Set<(message: string) => void>(),
    liveStatus: new Set<(snapshot: LiveStatusSnapshot) => void>(),
  };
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
    getConsentNotice: vi.fn<AccountBridge['getConsentNotice']>(async () =>
      ok(state.notice),
    ),
    getOwnAttendance: vi.fn<AccountBridge['getOwnAttendance']>(
      async (meetingId) => {
        const found = find(meetingId);
        if (!found) return missing();
        return ok({
          participant: state.attendance.get(meetingId) ?? null,
          meetingStatus: found.status,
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
        if (existing) return ok(existing);
        if (current.status !== 'in_progress') {
          return fail(
            'conflict',
            'This meeting is not live. Refresh the meeting list.',
            'meeting_not_live',
          );
        }
        const joined = participant({
          meetingId,
          conferenceApp,
          consentState: 'pending',
        });
        state.attendance.set(meetingId, joined);
        return ok(joined);
      },
    ),
    joinMeeting: vi.fn<AccountBridge['joinMeeting']>(async (input) => {
      const meetingId = anyMeetingId(input);
      const current = find(meetingId);
      if (!current) return missing();
      if (current.status !== 'in_progress' && input.decision !== 'withdrawn') {
        return fail(
          'conflict',
          'This meeting is not live. Refresh the meeting list.',
          'meeting_not_live',
        );
      }
      if (input.noticeVersion !== state.notice.version) {
        return fail(
          'conflict',
          'The recording notice changed.',
          'stale_consent_notice',
        );
      }
      const existing =
        state.attendance.get(meetingId) ??
        participant({ meetingId, conferenceApp: input.conferenceApp });
      if (
        existing.consentState === 'withdrawn' ||
        existing.consentState === input.decision
      ) {
        state.attendance.set(meetingId, existing);
        return ok({ participant: existing, consent: null });
      }
      const decided = { ...existing, consentState: input.decision };
      state.attendance.set(meetingId, decided);
      return ok({
        participant: decided,
        consent: consentRecord({
          decision: input.decision,
          noticeVersion: input.noticeVersion,
        }),
      });
    }),
    onMicrophoneAuthorizationLost: (listener: (message: string) => void) => {
      state.authorizationLost.add(listener);
      return () => state.authorizationLost.delete(listener);
    },
    disableMicrophone: vi.fn(async () => ok(null)),
    onRecordingPolicyChanged: () => () => undefined,
    getRecordingPolicy: vi.fn(async () => null),
    getUploadStatus: vi.fn(async () => ({ ok: false })),
    onUploadStatusChanged: () => () => undefined,
    reportNetworkOnline: vi.fn(async () => undefined),
    getInterruptedRecordings: vi.fn(async () => ok([])),
    watchLiveStatus: vi.fn(async () => ok(null)),
    unwatchLiveStatus: vi.fn(async () => ok(null)),
    onLiveStatusChanged: (listener: (snapshot: LiveStatusSnapshot) => void) => {
      state.liveStatus.add(listener);
      return () => state.liveStatus.delete(listener);
    },
  };
  return { fake, state };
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
  const breadcrumbs = () =>
    container.querySelector<HTMLElement>('.workspace-breadcrumbs')!;
  const dialog = () =>
    container.querySelector<HTMLDialogElement>('dialog[open]');
  const actions = () => main().querySelector<HTMLElement>('.tm-page-actions')!;
  const step = (name: string) =>
    main().querySelector<HTMLElement>(`[data-step="${name}"]`)!;
  const recorderPanel = () =>
    main().querySelector('section[aria-label="Local recording"]');
  const decision = (value: string) =>
    main().querySelector<HTMLButtonElement>(`[data-decision="${value}"]`);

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
      'offers scheduling only where the %s role allows it',
      async (role) => {
        const { fake } = server({ role });
        await start(fake);
        const manage = managers.has(role);
        expect(!!find('New meeting', main())).toBe(manage);
        expect(!!find('Live status for Weekly sync')).toBe(manage);
        expect(!!find('Join Weekly sync')).toBe(true);
      },
    );

    it.each(roles)('explains an empty project to the %s', async (role) => {
      await start(server({ role, meetings: [] }).fake);
      expect(text()).toContain('No meetings yet');
      expect(text()).toContain(
        role === 'leader'
          ? 'Schedule the first meeting, then start it'
          : role === 'owner'
            ? 'The project leader starts it when the team is ready.'
            : 'Owners and leaders schedule meetings.',
      );
      expect(
        buttons(main()).filter((item) => item.textContent === 'New meeting'),
      ).toHaveLength(managers.has(role) ? 2 : 0);
    });
  });

  describe('Live status after a role change (FIX-06)', () => {
    const sidebarRole = () =>
      container.querySelector('.workspace-project-role')?.textContent;

    it('hides Live status from a demoted leader on the next project page', async () => {
      const { fake, state } = server({ role: 'leader' });
      await start(fake);
      expect(find('Live status for Weekly sync')).toBeDefined();
      expect(sidebarRole()).toBe('Leader');

      // The owner makes them a member. The project list read earlier still
      // says leader.
      state.role = 'member';
      await openMeeting('Weekly sync');
      expect(fake.getProjectSummary).toHaveBeenCalledWith(projectId);
      expect(sidebarRole()).toBe('Member');
      expect(find('Live status for Weekly sync')).toBeUndefined();
      await click('Graduation project', breadcrumbs());
      expect(find('Live status for Weekly sync')).toBeUndefined();
      expect(find('Join Weekly sync')).toBeDefined();
      expect(sidebarRole()).toBe('Member');
    });

    it('closes an open Live status view when the server refuses it', async () => {
      const { fake, state } = server({ role: 'leader' });
      await start(fake);
      await click('Live status for Weekly sync');
      expect(heading()).toBe('Live status');
      expect(fake.watchLiveStatus).toHaveBeenCalledWith(live.id);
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
      expect(text()).toContain(
        'Live status is not available for your role in this project.',
      );
      expect(sidebarRole()).toBe('Member');
      // The view is gone, so main stops polling for it.
      expect(fake.unwatchLiveStatus).toHaveBeenCalled();
      expect(main().querySelector('table')).toBeNull();
      // Reading the role again does not move focus or the page.
      expect(document.activeElement).toBe(focused);
      await click('Graduation project', breadcrumbs());
      expect(find('Live status for Weekly sync')).toBeUndefined();
    });

    it('keeps Live status for a member promoted to leader', async () => {
      const { fake, state } = server({ role: 'member' });
      await start(fake);
      expect(find('Live status for Weekly sync')).toBeUndefined();
      state.role = 'leader';
      await openMeeting('Weekly sync');
      expect(sidebarRole()).toBe('Leader');
      await click('Graduation project', breadcrumbs());
      expect(find('Live status for Weekly sync')).toBeDefined();
    });
  });

  describe('scheduling', () => {
    it('validates, sends one request per submission, reuses its key on retry and adds the row', async () => {
      const { fake } = server({ meetings: [] });
      const waiting = deferred<DesktopResult<Meeting>>();
      const create = fake.createMeeting.getMockImplementation()!;
      fake.createMeeting
        .mockResolvedValueOnce(fail('network', 'Check the connection.'))
        .mockImplementationOnce(() => waiting.promise);
      await start(fake);
      await click('New meeting', main().querySelector('header')!);
      expect(dialog()?.textContent).toContain('Schedule meeting');
      expect(document.activeElement?.getAttribute('name')).toBe('title');
      const form = dialog()!.querySelector('form')!;

      await submit(form);
      expect(dialog()?.textContent).toContain('Enter a meeting title.');
      await enter('dialog[open] input[name="title"]', 'x'.repeat(201));
      await submit(form);
      expect(dialog()?.textContent).toContain('Use 200 characters or fewer.');
      await enter('dialog[open] input[name="title"]', '  Design review  ');
      await enter('dialog[open] input[name="date"]', '');
      await submit(form);
      expect(dialog()?.textContent).toContain('Choose a date.');
      expect(document.activeElement?.getAttribute('name')).toBe('date');
      expect(fake.createMeeting).not.toHaveBeenCalled();

      await enter('dialog[open] input[name="date"]', '2090-03-04');
      await enter('dialog[open] input[name="time"]', '09:30');
      await submit(form);
      expect(dialog()?.textContent).toContain('Check the connection.');

      // A retry while the first is pending sends nothing more.
      await submit(form);
      await submit(form);
      expect(fake.createMeeting).toHaveBeenCalledTimes(2);
      const [first, second] = fake.createMeeting.mock.calls;
      expect(second).toEqual(first);
      expect(first?.[0]).toBe(projectId);
      expect(first?.[1]).toMatchObject({
        title: 'Design review',
        startsAt: new Date('2090-03-04T09:30').toISOString(),
      });
      expect(button('Scheduling…', dialog()!).disabled).toBe(false);
      expect(button('Cancel', dialog()!).disabled).toBe(true);

      await act(async () =>
        waiting.resolve(await create(projectId, first![1])),
      );
      expect(dialog()).toBeNull();
      expect(main().querySelector('[role="status"]')?.textContent).toBe(
        'Meeting scheduled.',
      );
      expect(
        [...main().querySelectorAll('.meeting-title')].map(
          (item) => item.textContent,
        ),
      ).toEqual(['Design review']);
    });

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
        'Your project role no longer allows scheduling meetings.',
      );
    });
  });

  describe('lifecycle', () => {
    it.each(roles)(
      'shows Start only to the leader and End to managers (%s, FIX-05)',
      async (role) => {
        await start(server({ role }).fake);
        const manage = managers.has(role);

        await openMeeting('Sprint planning');
        expect(!!find('Start meeting', actions())).toBe(role === 'leader');
        expect(find('End meeting', actions())).toBeUndefined();
        expect(text()).toContain('Not started yet');
        expect(text()).toContain(
          role === 'leader'
            ? 'Start the meeting when the team is ready.'
            : role === 'owner'
              ? 'Only the project leader starts meetings.'
              : 'You can join after the project leader starts this meeting.',
        );
        // Nobody joins a meeting that has not started.
        expect(main().querySelector('.meeting-steps')).toBeNull();

        await openProject();
        await openMeeting('Weekly sync');
        expect(!!find('End meeting', actions())).toBe(manage);
        expect(find('Start meeting', actions())).toBeUndefined();
        expect(!!find('Live status for Weekly sync')).toBe(manage);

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
          participant({ meetingId: live.id, consentState: 'granted' }),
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
        'You agreed to recording. The meeting has ended, so your microphone is off.',
      );
      expect(step('recording').textContent).toContain(
        'The meeting has ended, so your microphone is off.',
      );
      // Regression (#57): nothing points at a microphone control that is gone.
      expect(text()).not.toMatch(
        /enable your microphone|below when you are ready/iu,
      );
      expect(find('Withdraw recording consent')).toBeTruthy();
      expect(step('consent').textContent).toContain(
        'Withdrawing is final for this meeting.',
      );
      expect(step('consent').textContent).not.toContain(
        'turns recording off on this computer',
      );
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
          ok({ participant: null, meetingStatus: 'in_progress' }),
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
      'lets the %s join, decline, review, agree and withdraw as separate steps',
      async (role) => {
        const { fake } = server({ role });
        const joining =
          deferred<Awaited<ReturnType<AccountBridge['attendMeeting']>>>();
        const attend = fake.attendMeeting.getMockImplementation()!;
        fake.attendMeeting.mockImplementationOnce(() => joining.promise);
        await start(fake);
        await openMeeting('Weekly sync');

        // Step 1 first: no decision and no microphone before joining.
        expect(step('join').getAttribute('aria-current')).toBe('step');
        expect(step('consent').textContent).toContain('After you join');
        expect(decision('granted')).toBeNull();
        expect(recorderPanel()).toBeNull();
        expect(step('recording').textContent).toContain(
          'Available after you agree to recording.',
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
        expect(fake.joinMeeting).not.toHaveBeenCalled();

        expect(step('join').getAttribute('data-progress')).toBe('done');
        // The Join button is gone, so focus continues at the consent step.
        expect(document.activeElement?.id).toBe('meeting-step-consent');
        expect(step('join').textContent).toContain('Zoom');
        expect(step('consent').getAttribute('data-consent')).toBe('pending');
        expect(step('consent').getAttribute('aria-current')).toBe('step');
        expect(step('consent').textContent).toContain(
          'Synthetic recording notice.',
        );
        expect(step('consent').textContent).toContain('version 2026-12-05');
        expect(recorderPanel()).toBeNull();

        await act(async () => {
          decision('declined')!.click();
          decision('declined')?.click();
        });
        expect(fake.joinMeeting).toHaveBeenCalledTimes(1);
        expect(step('consent').getAttribute('data-consent')).toBe('declined');
        expect(
          step('consent').querySelector('[role="status"]')?.textContent,
        ).toBe(
          'You declined recording. TraceMate will not use your microphone in this meeting.',
        );
        expect(step('recording').getAttribute('data-progress')).toBe('off');
        expect(step('recording').textContent).toContain(
          'Available only if you agree to recording.',
        );
        expect(recorderPanel()).toBeNull();
        expect(document.activeElement?.id).toBe('meeting-step-consent');

        await click('Review recording consent');
        expect(document.activeElement?.id).toBe('meeting-step-consent');
        expect(decision('granted')).toBeTruthy();
        await click('Keep my decision');
        expect(decision('granted')).toBeNull();
        await click('Review recording consent');
        await act(async () => decision('granted')!.click());
        expect(step('consent').getAttribute('data-consent')).toBe('granted');
        expect(recorderPanel()).toBeTruthy();
        expect(step('consent').textContent).toContain(
          'only after you enable it in Local recording',
        );

        await click('Withdraw recording consent');
        expect(step('consent').getAttribute('data-consent')).toBe('withdrawn');
        expect(recorderPanel()).toBeNull();
        expect(step('consent').textContent).toContain('You remain joined.');
        expect(step('recording').textContent).toContain(
          'Recording stays off for the rest of this meeting.',
        );
        expect(decision('granted')).toBeNull();
        expect(find('Review recording consent')).toBeUndefined();

        expect(
          fake.joinMeeting.mock.calls.map(([input]) => [
            input.decision,
            input.conferenceApp,
            input.noticeVersion,
          ]),
        ).toEqual([
          ['declined', 'zoom', '2026-12-05'],
          ['granted', 'zoom', '2026-12-05'],
          ['withdrawn', 'zoom', '2026-12-05'],
        ]);
        const keys = fake.joinMeeting.mock.calls.map(
          ([input]) => input.requestId,
        );
        expect(new Set(keys).size).toBe(3);
      },
    );

    it('retries a failed decision with the same key and hides the recorder at once', async () => {
      const { fake } = server({
        attendance: [
          participant({ meetingId: live.id, consentState: 'granted' }),
        ],
      });
      const writing =
        deferred<Awaited<ReturnType<AccountBridge['joinMeeting']>>>();
      fake.joinMeeting
        .mockResolvedValueOnce(fail('network', 'Check the connection.'))
        .mockImplementationOnce(() => writing.promise);
      await start(fake);
      await openMeeting('Weekly sync');
      expect(recorderPanel()).toBeTruthy();

      await click('Withdraw recording consent');
      expect(step('consent').querySelector('[role="alert"]')?.textContent).toBe(
        'Check the connection.',
      );
      // Asking to stop never lets capture resume without a new grant.
      expect(recorderPanel()).toBeNull();
      expect(step('recording').textContent).toContain(
        'Recording is off on this computer.',
      );

      await click('Withdraw recording consent');
      expect(recorderPanel()).toBeNull();
      expect(button('Withdrawing…', main())).toBeTruthy();
      const [first, second] = fake.joinMeeting.mock.calls;
      expect(second?.[0].requestId).toBe(first?.[0].requestId);
      await act(async () =>
        writing.resolve(
          ok({
            participant: participant({
              meetingId: live.id,
              consentState: 'withdrawn',
            }),
            consent: consentRecord({ decision: 'withdrawn' }),
          }),
        ),
      );
      expect(step('consent').getAttribute('data-consent')).toBe('withdrawn');
    });

    it('asks for a new choice when the notice changed, and keeps a decision made during a read', async () => {
      const { fake, state } = server({
        attendance: [participant({ meetingId: live.id })],
      });
      await start(fake);
      await openMeeting('Weekly sync');
      state.notice = { version: '2026-12-10', text: 'Updated notice.' };
      await act(async () => decision('granted')!.click());
      expect(step('consent').querySelector('[role="alert"]')?.textContent).toBe(
        'The recording notice has changed. Read the new notice, then choose again.',
      );
      expect(step('consent').textContent).toContain('Updated notice.');
      expect(step('consent').getAttribute('data-consent')).toBe('pending');

      // A read that started before the decision returns the old attendance.
      const stale =
        deferred<Awaited<ReturnType<AccountBridge['getOwnAttendance']>>>();
      fake.getOwnAttendance.mockImplementationOnce(() => stale.promise);
      await click('Refresh', main());
      await act(async () => decision('granted')!.click());
      expect(fake.joinMeeting.mock.calls.at(-1)?.[0].noticeVersion).toBe(
        '2026-12-10',
      );
      await act(async () =>
        stale.resolve(
          ok({
            participant: participant({ meetingId: live.id }),
            meetingStatus: 'in_progress',
          }),
        ),
      );
      expect(step('consent').getAttribute('data-consent')).toBe('granted');
      expect(recorderPanel()).toBeTruthy();
    });

    it('keeps the recorder mounted through a refresh and its failure', async () => {
      const { fake } = server({
        attendance: [
          participant({ meetingId: live.id, consentState: 'granted' }),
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
          participant({ meetingId: live.id, consentState: 'granted' }),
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
          participant({ meetingId: live.id, consentState: 'granted' }),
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
