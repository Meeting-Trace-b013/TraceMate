// @vitest-environment happy-dom

import type { Meeting } from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DesktopResult,
  LocalRemoval,
  ProjectSummary,
  SessionSummary,
} from '../src/bridge';
import type { RealtimeSignal } from '../src/realtime';
import { App } from '../src/renderer/pages/App';
import {
  answeredAgreements,
  meeting,
  meetingId,
  project,
  projectId,
  user,
} from './fakes/api';

// The meeting room is not under test here; it must not start Web Audio.
vi.mock('../src/renderer/hooks/useRecorder', async () => {
  const { initialRecorderViewState } =
    await import('../src/renderer/audio/recorder-controller');
  return {
    useRecorder: () => ({
      state: initialRecorderViewState,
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
const gone: DesktopResult<never> = {
  ok: false,
  error: {
    kind: 'gone',
    code: 'meeting_deleted',
    message: 'The project Leader deleted this meeting.',
  },
};
const scheduledId = '66666666-6666-4666-8666-666666666666';
const ended = meeting({
  status: 'ended',
  endedAt: '2026-12-06T12:00:00.000Z',
});
const scheduled = meeting({
  id: scheduledId,
  title: 'Design review',
  status: 'scheduled',
  startedAt: null,
  recordingStartedAt: null,
  startsAt: '2026-12-30T11:00:00.000Z',
});
const live = meeting({
  id: '77777777-7777-4777-8777-777777777777',
  title: 'Live standup',
});

function makeServer(role: ProjectSummary['role'] = 'leader') {
  const state = {
    meetings: [ended, scheduled, live] as Meeting[],
    deleted: new Set<string>(),
    removals: [] as LocalRemoval[],
    deleteAnswer: null as DesktopResult<null> | null,
  };
  const signals = new Set<(signal: RealtimeSignal) => void>();
  const removalListeners = new Set<() => void>();
  const bridge = {
    getSession: vi.fn(async () => ({ status: 'signed-in' as const, session })),
    getAgreements: vi.fn(async () => ok(answeredAgreements)),
    checkBackend: vi.fn(async () => ({
      status: 'connected' as const,
      version: '0.1.0',
    })),
    listProjects: vi.fn(async () =>
      ok({ items: [{ project: project(), role }], nextCursor: null }),
    ),
    getProjectSummary: vi.fn(async () => ok({ project: project(), role })),
    listMeetings: vi.fn(async () =>
      ok({
        items: state.meetings.filter((item) => !state.deleted.has(item.id)),
        nextCursor: null,
      }),
    ),
    getMeeting: vi.fn(async (id: string) => {
      if (state.deleted.has(id)) return gone;
      return ok(state.meetings.find((item) => item.id === id)!);
    }),
    deleteMeeting: vi.fn(async (id: string) => {
      if (state.deleteAnswer) return state.deleteAnswer;
      state.deleted.add(id);
      return ok(null);
    }),
    getMeetingResults: vi.fn(async () =>
      ok({ job: null, summary: null, transcript: null }),
    ),
    onRealtimeSignal: vi.fn((next: (signal: RealtimeSignal) => void) => {
      signals.add(next);
      return () => {
        signals.delete(next);
      };
    }),
    listLocalRemovals: vi.fn(async () => ok([...state.removals])),
    dismissLocalRemoval: vi.fn(async (id: string) => {
      state.removals = state.removals.filter((row) => row.meetingId !== id);
      return ok(null);
    }),
    onLocalRemovalsChanged: vi.fn((next: () => void) => {
      removalListeners.add(next);
      return () => {
        removalListeners.delete(next);
      };
    }),
  };
  return {
    state,
    bridge,
    signal: async (signal: RealtimeSignal) => {
      await act(async () => {
        for (const listener of [...signals]) listener(signal);
        await Promise.resolve();
      });
    },
    removalsChanged: async () => {
      await act(async () => {
        for (const listener of [...removalListeners]) listener();
        await Promise.resolve();
      });
    },
  };
}

describe('deleting a meeting (FR-048, ADR 043)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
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

  const text = () => container.textContent ?? '';
  const heading = () => container.querySelector('h1')?.textContent;
  const dialog = () => container.querySelector('dialog[open]');
  const deleteButtons = () =>
    [...container.querySelectorAll('button')]
      .filter((item) => item.textContent === 'Delete')
      .map((item) => item.getAttribute('aria-label'));

  function button(label: string, scope: ParentNode = container) {
    const found = [...scope.querySelectorAll('button')].find(
      (item) =>
        item.getAttribute('aria-label') === label ||
        item.textContent?.trim().startsWith(label),
    );
    if (!found) throw new Error(`Missing button ${label}`);
    return found;
  }

  async function click(label: string, scope?: ParentNode) {
    await act(async () => button(label, scope).click());
  }

  async function openProject(server: ReturnType<typeof makeServer>) {
    vi.stubGlobal('traceMate', server.bridge);
    await act(async () => root.render(<App />));
    await click('Graduation project');
    expect(heading()).toBe('Graduation project');
  }

  it('offers Delete only to the Leader, on scheduled and ended meetings', async () => {
    const member = makeServer('member');
    await openProject(member);
    expect(deleteButtons()).toEqual([]);
    await act(() => root.unmount());

    root = createRoot(container);
    const leader = makeServer('leader');
    await openProject(leader);
    // Scheduled meetings are listed first; the live one has no Delete.
    expect(deleteButtons()).toEqual([
      'Delete Design review',
      'Delete Weekly sync',
    ]);
  });

  it('confirms, starts on Keep meeting and removes the row when deleted', async () => {
    const server = makeServer();
    await openProject(server);
    await click('Delete Weekly sync');
    expect(dialog()?.textContent).toContain('Delete this meeting?');
    expect(dialog()?.textContent).toContain(
      'Tasks already approved from it stay.',
    );
    expect(document.activeElement?.textContent).toBe('Keep meeting');

    await click('Keep meeting', dialog()!);
    expect(dialog()).toBeNull();
    expect(server.bridge.deleteMeeting).not.toHaveBeenCalled();

    await click('Delete Design review');
    expect(dialog()?.textContent).toContain(
      'The meeting is removed for everyone in the project.',
    );
    await click('Delete meeting', dialog()!);
    expect(server.bridge.deleteMeeting).toHaveBeenCalledWith(scheduledId);
    expect(dialog()).toBeNull();
    expect(text()).toContain('Deleted Design review.');
    expect(deleteButtons()).toEqual(['Delete Weekly sync']);
    // The Leader who deleted it is not told it was deleted by the Leader.
    expect(text()).not.toContain('was deleted by the project Leader');
  });

  it('keeps the dialog open with the reason when the server refuses', async () => {
    const server = makeServer();
    server.state.deleteAnswer = {
      ok: false,
      error: {
        kind: 'conflict',
        code: 'meeting_live',
        message: 'This meeting is live. End it before you delete it.',
      },
    };
    await openProject(server);
    await click('Delete Weekly sync');
    await click('Delete meeting', dialog()!);
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
      'This meeting is live. End it before you delete it.',
    );
    expect(deleteButtons()).toContain('Delete Weekly sync');
  });

  it('returns a viewer to the meetings with a notice when the Leader deletes it', async () => {
    const server = makeServer('member');
    await openProject(server);
    await click('Results of Weekly sync');
    expect(heading()).toBe('Meeting results');

    server.state.deleted.add(meetingId);
    await server.signal({
      kind: 'signal',
      topic: 'meetings',
      projectId,
      meetingId,
    });
    await act(async () => Promise.resolve());

    expect(heading()).toBe('Graduation project');
    expect(text()).toContain('Weekly sync was deleted by the project Leader.');
  });

  it('ignores a signal about another meeting', async () => {
    const server = makeServer('member');
    await openProject(server);
    await click('Results of Weekly sync');
    server.state.deleted.add(scheduledId);
    await server.signal({
      kind: 'signal',
      topic: 'meetings',
      projectId,
      meetingId: scheduledId,
    });
    expect(heading()).toBe('Meeting results');
  });

  it('tells once that a recording on this computer was removed, until dismissed', async () => {
    const server = makeServer('member');
    await openProject(server);
    expect(text()).not.toContain('Its recording on this computer was removed');

    server.state.removals = [
      { meetingId, removedAt: '2026-12-25T10:00:00.000Z' },
    ];
    await server.removalsChanged();
    const banner = container.querySelector(
      '[aria-label="Recordings removed from this computer"]',
    )!;
    expect(banner.textContent).toContain(
      'A meeting you recorded was deleted by the project Leader. Its recording on this computer was removed.',
    );

    await click('Dismiss', banner);
    expect(server.bridge.dismissLocalRemoval).toHaveBeenCalledWith(meetingId);
    expect(
      container.querySelector(
        '[aria-label="Recordings removed from this computer"]',
      ),
    ).toBeNull();
  });
});
