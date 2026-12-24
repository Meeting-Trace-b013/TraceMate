// @vitest-environment happy-dom

import type { Meeting } from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BackendHealth,
  DesktopResult,
  ProjectSummary,
  SessionSummary,
} from '../src/bridge';
import type { RecorderStatus } from '../src/recorder';
import { App } from '../src/renderer/pages/App';
import {
  completeEntry,
  coverage,
  meeting,
  participant,
  project,
  user,
  answeredAgreements,
} from './fakes/api';

// The real recorder needs Web Audio. This stand-in lets each test set the
// phase that RecordingPanel reports to the workspace.
const recorder = vi.hoisted(() => ({
  phase: 'idle' as RecorderStatus,
  set: null as null | ((phase: RecorderStatus) => void),
}));

vi.mock('../src/renderer/hooks/useRecorder', async () => {
  const { useEffect, useState } = await import('react');
  const { initialRecorderViewState } =
    await import('../src/renderer/audio/recorder-controller');
  return {
    useRecorder: () => {
      const [phase, setPhase] = useState(recorder.phase);
      useEffect(() => {
        recorder.set = setPhase;
        return () => {
          recorder.set = null;
        };
      }, []);
      return {
        state: { ...initialRecorderViewState, phase },
        start: () => undefined,
        pause: () => undefined,
        resume: () => undefined,
        stop: () => undefined,
      };
    },
  };
});

const session: SessionSummary = {
  user,
  expiresAt: '2090-01-01T00:00:00.000Z',
  remembered: true,
};
const ok = <T,>(value: T): DesktopResult<T> => ({ ok: true, value });

const longName = `مشروع التخرج · ${'Fieldwork'.repeat(10)}Studio`;

function bridge({
  projects = [{ project: project(), role: 'leader' }],
  meetings = [meeting()],
  health = { status: 'connected', version: '0.1.0' },
}: {
  projects?: ProjectSummary[];
  meetings?: Meeting[];
  health?: BackendHealth;
} = {}) {
  const attendance = {
    participant: participant({ consentState: 'granted' }),
    meetingStatus: 'in_progress' as const,
    recordingStartedAt: '2026-01-01T00:00:00.000Z',
  };
  return {
    getSession: vi.fn(async () => ({ status: 'signed-in' as const, session })),
    getAgreements: vi.fn(async () => ok(answeredAgreements)),
    signOut: vi.fn(async () => ok(null)),
    checkBackend: vi.fn(async () => health),
    listProjects: vi.fn(async () => ok({ items: projects, nextCursor: null })),
    listMeetings: vi.fn(async () => ok({ items: meetings, nextCursor: null })),
    getMeeting: vi.fn(async () => ok(meetings[0])),
    getRecordingConsent: vi.fn(async () =>
      ok({
        status: {
          noticeVersion: 'recording-v2',
          state: 'consented' as const,
          decidedAt: null,
        },
        withdrawalPending: false,
      }),
    ),
    getOwnAttendance: vi.fn(async () => ok(attendance)),
    onMicrophoneAuthorizationLost: () => () => undefined,
    // The room starts the microphone by itself (FR-040); the consent check
    // stays pending, as the shell tests are not about capture.
    enableMicrophone: vi.fn(
      () => new Promise<DesktopResult<null>>(() => undefined),
    ),
    recordAgain: vi.fn(async () => ok(null)),
    privacyStop: vi.fn(async () => undefined),
    onRealtimeSignal: () => () => undefined,
    disableMicrophone: vi.fn(async () => ok(null)),
    onRecordingPolicyChanged: () => () => undefined,
    getRecordingPolicy: vi.fn(async () => null),
    getUploadStatus: vi.fn(async () => ({ ok: false })),
    onUploadStatusChanged: () => () => undefined,
    reportNetworkOnline: vi.fn(async () => undefined),
    getInterruptedRecordings: vi.fn(async () => ok([])),
    watchLiveStatus: vi.fn(async () => ok(null)),
    unwatchLiveStatus: vi.fn(async () => ok(null)),
    onLiveStatusChanged: () => () => undefined,
    getFinalizeOverview: vi.fn(async () =>
      ok({
        coverage: coverage([completeEntry()]),
        names: {},
        latestJob: null,
      }),
    ),
    getMeetingResults: vi.fn(async () =>
      ok({ job: null, summary: null, transcript: null }),
    ),
  };
}

describe('application shell', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    recorder.phase = 'idle';
    vi.spyOn(Date, 'now').mockReturnValue(
      Date.parse(session.expiresAt) - 60_000,
    );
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

  const query = <T extends Element>(selector: string) =>
    container.querySelector<T>(selector);
  const heading = () => query<HTMLHeadingElement>('h1')?.textContent;
  const sidebar = () => query<HTMLElement>('.workspace-sidebar')!;
  const breadcrumbs = () => query<HTMLElement>('.workspace-breadcrumbs');
  const currentNav = () =>
    [
      ...sidebar().querySelectorAll<HTMLButtonElement>(
        '.workspace-navigation [aria-current="page"]',
      ),
    ].map((item) => item.textContent);

  function button(label: string, scope: ParentNode = container) {
    const found = [...scope.querySelectorAll('button')].find((item) =>
      item.textContent?.trim().startsWith(label),
    );
    if (!found) throw new Error(`Missing button ${label}`);
    return found;
  }

  async function click(label: string, scope?: ParentNode) {
    await act(async () => button(label, scope).click());
  }

  async function start(fake = bridge()) {
    vi.stubGlobal('traceMate', fake);
    await act(async () => root.render(<App />));
    return fake;
  }

  async function openMeetingRoom() {
    await click('Graduation project');
    await click('Join');
    expect(heading()).toBe('Weekly sync');
  }

  it('navigates with the sidebar and breadcrumbs and moves focus to each page title', async () => {
    await start();
    expect(heading()).toBe('Projects');
    expect(document.activeElement).toBe(query('h1'));
    expect(currentNav()).toEqual(['Projects']);
    expect(breadcrumbs()).toBeNull();

    await click('Graduation project');
    expect(heading()).toBe('Graduation project');
    expect(document.activeElement).toBe(query('h1'));
    expect(currentNav()).toEqual(['Meetings']);
    expect(sidebar().textContent).toContain('Leader');
    expect(breadcrumbs()?.textContent).toBe('ProjectsGraduation project');

    await click('Join');
    expect(heading()).toBe('Weekly sync');
    expect(currentNav()).toEqual(['Weekly syncMeeting room']);
    expect(
      breadcrumbs()?.querySelector('[aria-current="page"]')?.textContent,
    ).toBe('Weekly sync');

    await click('Graduation project', breadcrumbs()!);
    expect(heading()).toBe('Graduation project');
    expect(document.activeElement).toBe(query('h1'));

    await click('Projects', sidebar());
    expect(heading()).toBe('Projects');
    expect(currentNav()).toEqual(['Projects']);
  });

  it('slides the tab with a hidden copy that adds no second destination (FE-09)', async () => {
    await start();
    await click('Graduation project');
    const copy = query<HTMLElement>('.workspace-nav-rail')!;
    expect(copy.getAttribute('aria-hidden')).toBe('true');
    expect(copy.querySelectorAll('button, [id], [aria-current]')).toHaveLength(
      0,
    );
    const names = (scope: ParentNode, selector: string) =>
      [...scope.querySelectorAll(selector)].map((item) => item.textContent);
    // Both copies list the same rows, so labels line up under the tab.
    expect(names(copy, '.workspace-nav-item')).toEqual(
      names(query('.workspace-nav-rows')!, 'button'),
    );
    expect(sidebar().querySelectorAll('[aria-current="page"]')).toHaveLength(1);
    expect(query<HTMLElement>('.workspace-nav-tab')!.hidden).toBe(false);
  });

  it('closes the sidebar to its icons and keeps every name (FE-09)', async () => {
    await start();
    const workspace = query<HTMLElement>('.workspace')!;
    expect(workspace.dataset.sidebar).toBe('open');
    const toggle = query<HTMLButtonElement>('.workspace-side-toggle')!;
    expect(toggle.getAttribute('aria-label')).toBe('Close the sidebar');
    await act(async () => toggle.click());
    expect(workspace.dataset.sidebar).toBe('closed');
    expect(toggle.getAttribute('aria-label')).toBe('Open the sidebar');
    expect(button('Projects', sidebar()).textContent).toBe('Projects');
    await act(async () => toggle.click());
    expect(workspace.dataset.sidebar).toBe('open');
  });

  it('offers the open page’s actions in the strip and guards its way back (FE-09)', async () => {
    const fake = await start();
    const strip = () =>
      [
        ...container.querySelectorAll<HTMLButtonElement>(
          '.workspace-strip button',
        ),
      ].map((item) => item.getAttribute('aria-label'));
    const press = (label: string) =>
      act(async () =>
        query<HTMLButtonElement>(
          `.workspace-strip button[aria-label="${label}"]`,
        )!.click(),
      );
    expect(strip()).toEqual(['New project', 'Refresh']);
    await press('Refresh');
    expect(fake.listProjects).toHaveBeenCalledTimes(2);

    await click('Graduation project');
    expect(strip()).toEqual(['New meeting', 'Refresh', 'All projects']);

    await click('Join');
    expect(strip()).toEqual(['Refresh', 'All meetings']);
    await act(async () => recorder.set?.('recording'));
    await press('All meetings');
    expect(query('dialog[open]')?.textContent).toContain(
      'Recording is still on',
    );
    expect(heading()).toBe('Weekly sync');
  });

  it('shows the member panel in the live room to the Host and widens the shell (FR-039)', async () => {
    const width = () =>
      query<HTMLElement>('.workspace-content')?.getAttribute('data-width');
    const liveStatus = () =>
      [...container.querySelectorAll('button')].some((item) =>
        item.textContent?.includes('Live status'),
      );
    await start(
      bridge({
        projects: [{ project: project(), role: 'member' }],
        meetings: [meeting({ hostUserId: 'different-host' })],
      }),
    );
    await click('Graduation project');
    expect(sidebar().textContent).toContain('Member');
    expect(liveStatus()).toBe(false);
    await click('Weekly sync');
    expect(query('.meeting-panel')).toBeNull();
    expect(width()).toBe('reading');
    await act(() => root.unmount());

    root = createRoot(container);
    await start(bridge({ projects: [{ project: project(), role: 'leader' }] }));
    await click('Graduation project');
    // FR-039 retired the separate Live status page.
    expect(liveStatus()).toBe(false);
    await click('Weekly sync');
    expect(heading()).toBe('Weekly sync');
    expect(query('.meeting-panel')).not.toBeNull();
    expect(width()).toBe('wide');
    // Leaving the room returns the shell to its reading width.
    await click('Graduation project');
    expect(width()).toBe('reading');
  });

  it('offers Finalize & process on ended meetings only to the current Host', async () => {
    const endedMeeting = meeting({
      status: 'ended',
      endedAt: '2026-12-06T12:00:00.000Z',
    });
    const finalizeButtons = () =>
      [...container.querySelectorAll('button')].filter(
        (item) => item.textContent === 'Finalize & process',
      );

    await start(
      bridge({
        projects: [{ project: project(), role: 'member' }],
        meetings: [{ ...endedMeeting, hostUserId: 'different-host' }],
      }),
    );
    await click('Graduation project');
    expect(finalizeButtons()).toHaveLength(0);
    await click('Weekly sync');
    expect(heading()).toBe('Weekly sync');
    expect(finalizeButtons()).toHaveLength(0);
    await act(() => root.unmount());

    // A live meeting offers no Finalize entry, even to a leader.
    root = createRoot(container);
    await start(bridge({ projects: [{ project: project(), role: 'leader' }] }));
    await click('Graduation project');
    expect(finalizeButtons()).toHaveLength(0);
    await act(() => root.unmount());

    root = createRoot(container);
    const fake = await start(
      bridge({
        projects: [{ project: project(), role: 'leader' }],
        meetings: [endedMeeting],
      }),
    );
    await click('Graduation project');
    expect(finalizeButtons()).toHaveLength(1);
    expect(finalizeButtons()[0]?.getAttribute('aria-label')).toBe(
      'Finalize & process Weekly sync',
    );
    await act(async () => finalizeButtons()[0]!.click());
    expect(heading()).toBe('Finalize & process');
    expect(document.activeElement).toBe(query('h1'));
    expect(currentNav()).toEqual(['Weekly syncFinalize & process']);
    expect(
      breadcrumbs()?.querySelector('[aria-current="page"]')?.textContent,
    ).toBe('Finalize & process');
    expect(fake.getFinalizeOverview).toHaveBeenCalledWith(endedMeeting.id);

    // The meeting room offers the same step once the meeting has ended.
    await click('Graduation project', breadcrumbs()!);
    await click('Weekly sync');
    expect(heading()).toBe('Weekly sync');
    await act(async () =>
      query<HTMLElement>('.tm-page-actions')!
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Finalize & process Weekly sync"]',
        )!
        .click(),
    );
    expect(heading()).toBe('Finalize & process');
  });

  it('opens the results of an ended meeting for every role', async () => {
    const endedMeeting = meeting({
      status: 'ended',
      endedAt: '2026-12-06T12:00:00.000Z',
    });
    const resultsButtons = () =>
      [...container.querySelectorAll('button')].filter(
        (item) => item.textContent === 'Results',
      );

    // A live meeting has no results yet.
    await start(bridge({ projects: [{ project: project(), role: 'member' }] }));
    await click('Graduation project');
    expect(resultsButtons()).toHaveLength(0);
    await act(() => root.unmount());

    root = createRoot(container);
    const fake = await start(
      bridge({
        projects: [{ project: project(), role: 'member' }],
        meetings: [{ ...endedMeeting, hostUserId: 'different-host' }],
      }),
    );
    await click('Graduation project');
    expect(resultsButtons()).toHaveLength(1);
    expect(resultsButtons()[0]?.getAttribute('aria-label')).toBe(
      'Results of Weekly sync',
    );
    await act(async () => resultsButtons()[0]!.click());
    expect(heading()).toBe('Meeting results');
    expect(document.activeElement).toBe(query('h1'));
    expect(currentNav()).toEqual(['Weekly syncResults']);
    expect(
      breadcrumbs()?.querySelector('[aria-current="page"]')?.textContent,
    ).toBe('Results');
    expect(fake.getMeetingResults).toHaveBeenCalledWith(endedMeeting.id);
    // A member is told who processes the meeting, with no action.
    expect(container.textContent).toContain(
      'Results appear here after the Host processes the meeting.',
    );

    // The meeting room offers the same destination.
    await click('Graduation project', breadcrumbs()!);
    await click('Weekly sync');
    await act(async () =>
      query<HTMLElement>('.tm-page-actions')!
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Results of Weekly sync"]',
        )!
        .click(),
    );
    expect(heading()).toBe('Meeting results');
  });

  it('keeps a recording participant in the meeting room until capture stops', async () => {
    const fake = await start();
    await openMeetingRoom();
    await act(async () => recorder.set?.('recording'));
    expect(sidebar().textContent).toContain('Recording');

    await click('Projects', sidebar());
    const dialog = query<HTMLDialogElement>('dialog[open]')!;
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('Recording is still on');
    expect(dialog.textContent).not.toContain('Sign out and stop');
    expect(document.activeElement?.textContent).toBe('Stay in meeting');
    expect(heading()).toBe('Weekly sync');

    await click('Graduation project', breadcrumbs()!);
    expect(heading()).toBe('Weekly sync');
    await click('Stay in meeting');
    expect(dialog.open).toBe(false);

    for (const destination of ['Members', 'Settings']) {
      await click(destination, sidebar());
      expect(dialog.open).toBe(true);
      expect(heading()).toBe('Weekly sync');
      await click('Stay in meeting');
    }

    await act(async () => recorder.set?.('paused'));
    expect(sidebar().textContent).toContain('Recording paused');
    await click('Meetings', sidebar());
    expect(dialog.open).toBe(true);
    await click('Stay in meeting');

    await act(async () => recorder.set?.('idle'));
    await click('Meetings', sidebar());
    expect(heading()).toBe('Graduation project');
    expect(fake.listMeetings).toHaveBeenCalledTimes(2);
  });

  it('asks before signing out during capture and never blocks sign-out', async () => {
    const fake = await start();
    await openMeetingRoom();
    await act(async () => recorder.set?.('recording'));

    await click('Sign out');
    expect(fake.signOut).not.toHaveBeenCalled();
    expect(query('dialog[open]')?.textContent).toContain(
      'Sign out while recording?',
    );

    await click('Sign out and stop recording');
    expect(fake.signOut).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Sign in to TraceMate');
    expect(container.textContent).not.toContain('Weekly sync');
  });

  it('isolates long Arabic and English names in the sidebar, breadcrumbs and title', async () => {
    await start(
      bridge({
        projects: [{ project: project({ name: longName }), role: 'leader' }],
      }),
    );
    await click(longName);
    expect(heading()).toBe(longName);
    for (const scope of [query('#workspace-project-name'), query('h1')]) {
      const isolated = scope?.querySelector('bdi');
      expect(isolated?.getAttribute('dir')).toBe('auto');
      expect(isolated?.textContent).toBe(longName);
    }
    // The breadcrumb isolates the name on its own truncating box.
    const crumb = breadcrumbs()?.querySelector('[aria-current="page"]');
    expect(crumb?.getAttribute('dir')).toBe('auto');
    expect(crumb?.textContent).toBe(longName);
    expect(query('#workspace-project-name')?.getAttribute('title')).toBe(
      longName,
    );
  });

  it('truncates Arabic-first breadcrumbs at their logical end', async () => {
    // A truncating box clips at the end of its own base direction. With the
    // name in a nested <bdi>, dir="auto" on the box skipped that text and the
    // box stayed LTR, so in Electron an Arabic-first name lost its beginning
    // and showed only its Latin tail. The box itself must detect the name.
    const longTitle = `مراجعة المقابلات · ${'Interview'.repeat(10)}`;
    await start(
      bridge({
        projects: [{ project: project({ name: longName }), role: 'leader' }],
        meetings: [meeting({ title: longTitle })],
      }),
    );
    await click(longName);
    const current = breadcrumbs()?.querySelector('[aria-current="page"]');
    expect(current?.getAttribute('dir')).toBe('auto');

    await click('Join');
    expect(heading()).toBe(longTitle);
    const items = [...breadcrumbs()!.querySelectorAll('li > *')];
    expect(items.map((item) => item.getAttribute('title'))).toEqual([
      null,
      longName,
      longTitle,
    ]);
    for (const item of items.slice(1)) {
      expect(item.getAttribute('dir')).toBe('auto');
      // dir="auto" ignores text inside descendants that set a direction.
      expect(item.querySelector('bdi, [dir]')).toBeNull();
    }
  });

  it('reports an unreachable server in the bar and checks again on request', async () => {
    const fake = bridge({
      health: { status: 'unavailable', message: 'Cannot reach the server.' },
    });
    await start(fake);
    expect(query('.workspace-bar-status')?.textContent).toBe(
      'Server unavailable',
    );
    expect(query('.workspace-connection')?.textContent).toContain(
      'Cannot reach the server.',
    );
    // The announcement is a sibling of the disclosure, never inside its trigger.
    expect(query('summary [role="status"]')).toBeNull();
    expect(query('.workspace-footer > [role="status"]')?.textContent).toBe(
      'Server unavailable',
    );

    fake.checkBackend.mockResolvedValueOnce({
      status: 'connected',
      version: '0.1.0',
    });
    await click('Check again');
    expect(fake.checkBackend).toHaveBeenCalledTimes(2);
    expect(query('.workspace-bar-status')).toBeNull();
    expect(query('.workspace-connection summary')?.textContent).toBe(
      'Server reachable',
    );
  });

  it('checks the server again when the network comes back', async () => {
    const fake = await start();
    expect(fake.checkBackend).toHaveBeenCalledTimes(1);
    await act(async () => window.dispatchEvent(new Event('online')));
    expect(fake.checkBackend).toHaveBeenCalledTimes(2);
  });

  it('opens and closes compact navigation from the keyboard and restores focus', async () => {
    await start();
    const toggle = query<HTMLButtonElement>('.workspace-nav-toggle')!;
    const workspace = query<HTMLElement>('.workspace')!;
    expect(toggle.getAttribute('aria-label')).toBe('Navigation');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(workspace.dataset.navOpen).toBe('true');

    const projects = button('Projects', sidebar());
    projects.focus();
    await act(async () =>
      projects.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    );
    expect(workspace.dataset.navOpen).toBe('false');
    expect(document.activeElement).toBe(toggle);

    await act(async () => toggle.click());
    await act(async () =>
      query('.workspace-main')!.dispatchEvent(
        new Event('pointerdown', { bubbles: true }),
      ),
    );
    expect(workspace.dataset.navOpen).toBe('false');

    await act(async () => toggle.click());
    await click('Graduation project');
    expect(workspace.dataset.navOpen).toBe('false');
    expect(document.activeElement).toBe(query('h1'));
  });

  it('closes an open account menu with Escape and returns focus to it', async () => {
    await start();
    const menu = query<HTMLDetailsElement>('.workspace-account')!;
    const trigger = menu.querySelector('summary')!;
    await act(async () => {
      menu.open = true;
      menu.dispatchEvent(new Event('toggle'));
    });
    expect(menu.textContent).toContain(user.email);
    expect(trigger.textContent).toContain(`Account: ${user.displayName}`);
    const signOut = button('Sign out', menu);
    signOut.focus();
    await act(async () =>
      signOut.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      ),
    );
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(trigger);
    expect(query<HTMLElement>('.workspace')!.dataset.navOpen).toBe('false');
  });
});
