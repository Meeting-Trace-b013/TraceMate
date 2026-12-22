// @vitest-environment happy-dom

import type { ProjectMember } from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountBridge, DesktopError, DesktopResult } from '../src/bridge';
import type { RealtimeSignal } from '../src/realtime';
import { App } from '../src/renderer/pages/App';
import {
  meeting,
  meetingId,
  otherUserId,
  project,
  projectId,
  user,
  answeredAgreements,
} from './fakes/api';
import { deferred } from './fakes/deferred';

type Role = 'leader' | 'co_leader' | 'member';

const ok = <T,>(value: T): DesktopResult<T> => ({ ok: true, value });
const fail = (
  kind: DesktopError['kind'],
  code?: string,
): DesktopResult<never> => ({
  ok: false,
  error: { kind, message: 'Failed.', code },
});
const page = <T,>(items: T[]) => ok({ items, nextCursor: null });
const first = project();
const other = project({
  id: '34567890-1234-4234-8234-123456789abc',
  name: 'Second project',
  createdAt: '2026-12-02T09:00:00.000Z',
});
const owner: ProjectMember = {
  projectId,
  userId: user.id,
  displayName: user.displayName,
  roleKey: 'leader',
  joinedAt: first.createdAt,
};
const newcomer: ProjectMember = {
  ...owner,
  userId: otherUserId,
  displayName: 'Nour Newcomer',
  roleKey: 'member',
};

/** A bridge whose server answers can be changed while the app is open. */
function makeServer(role: Role = 'member') {
  const state = {
    role: role as Role,
    projects: [first],
    meetings: [meeting({ status: 'scheduled', startedAt: null })],
    members: [owner] as ProjectMember[],
    accessLost: false,
    failReads: false,
  };
  const listeners = new Set<(signal: RealtimeSignal) => void>();
  const bridge = {
    getAgreements: vi.fn(async () => ok(answeredAgreements)),
    getSession: vi.fn<AccountBridge['getSession']>(async () => ({
      status: 'signed-in',
      session: {
        user,
        expiresAt: '2090-01-01T00:00:00.000Z',
        remembered: true,
      },
    })),
    listProjects: vi.fn<AccountBridge['listProjects']>(async () =>
      state.failReads
        ? fail('network')
        : page(
            state.projects.map((item) => ({ project: item, role: state.role })),
          ),
    ),
    listMeetings: vi.fn<AccountBridge['listMeetings']>(async () =>
      state.failReads ? fail('network') : page(state.meetings),
    ),
    listProjectMembers: vi.fn<AccountBridge['listProjectMembers']>(async () =>
      state.failReads ? fail('network') : page(state.members),
    ),
    getProjectSummary: vi.fn<AccountBridge['getProjectSummary']>(async () =>
      state.accessLost
        ? fail('not-found', 'project_not_found')
        : ok({ project: first, role: state.role }),
    ),
    onRealtimeSignal: vi.fn((next: (signal: RealtimeSignal) => void) => {
      listeners.add(next);
      return () => {
        listeners.delete(next);
      };
    }),
  };
  return {
    state,
    bridge,
    emit: async (signal: RealtimeSignal) => {
      await act(async () => {
        for (const listener of [...listeners]) listener(signal);
        await Promise.resolve();
      });
    },
    listening: () => listeners.size,
  };
}

const signal = (
  topic: 'projects' | 'members' | 'meetings' | 'attendance' | 'processing',
  scope: { projectId?: string; meetingId?: string } = {},
): RealtimeSignal => ({
  kind: 'signal',
  topic,
  projectId: scope.projectId ?? null,
  meetingId: scope.meetingId ?? null,
});

describe('screens follow realtime signals (ADR 038, FIX-07)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  const main = () => container.querySelector('main')!;
  const text = () => main().textContent ?? '';
  const nav = () => container.querySelector('nav[aria-label="Workspace"]')!;

  async function click(label: string, within: ParentNode = container) {
    const found = [
      ...within.querySelectorAll<HTMLButtonElement>('button'),
    ].find((element) => element.textContent?.trim() === label);
    if (!found) throw new Error(`Missing button: ${label}`);
    await act(() => found.click());
  }

  async function start(server: ReturnType<typeof makeServer>) {
    vi.stubGlobal('traceMate', server.bridge);
    await act(() => root.render(<App />));
  }

  async function openProject(name = first.name) {
    const row = [
      ...main().querySelectorAll<HTMLButtonElement>('.project-open'),
    ].find((item) => item.querySelector('strong')?.textContent === name);
    if (!row) throw new Error(`Missing project: ${name}`);
    await act(() => row.click());
  }

  it('shows a project you were just added to without pressing Refresh', async () => {
    const server = makeServer();
    await start(server);
    expect(text()).toContain(first.name);
    expect(text()).not.toContain(other.name);

    server.state.projects = [first, other];
    await server.emit(signal('projects', { projectId: other.id }));

    expect(text()).toContain(other.name);
    // No spinner and no banner: it was a quiet read.
    expect(main().querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('shows a new role in the project list at once', async () => {
    const server = makeServer('member');
    await start(server);
    expect(text()).toContain('Member');
    server.state.role = 'leader';
    await server.emit(signal('members', { projectId }));
    expect(text()).toContain('Leader');
  });

  it('shows a meeting that was started on another device without pressing Refresh', async () => {
    const server = makeServer('member');
    await start(server);
    await openProject();
    expect(text()).toContain('Weekly sync');
    expect(server.bridge.listMeetings).toHaveBeenCalledTimes(1);

    server.state.meetings = [meeting({ title: 'Design review' })];
    await server.emit(signal('meetings', { projectId, meetingId }));

    expect(server.bridge.listMeetings).toHaveBeenCalledTimes(2);
    expect(text()).toContain('Design review');
  });

  it('refreshes Host controls after transfer without changing the project role', async () => {
    const server = makeServer('member');
    server.state.meetings = [meeting()];
    await start(server);
    await openProject();
    expect(text()).toContain('Host');
    expect(
      main().querySelector('[aria-label="Live status for Weekly sync"]'),
    ).not.toBeNull();

    server.state.meetings = [meeting({ hostUserId: otherUserId })];
    await server.emit(signal('meetings', { projectId, meetingId }));

    expect(text()).toContain('Participant');
    expect(nav().textContent).toContain('Member');
    expect(
      main().querySelector('[aria-label="Live status for Weekly sync"]'),
    ).toBeNull();
  });

  it('ignores a meeting signal about another project', async () => {
    const server = makeServer('member');
    await start(server);
    await openProject();
    await server.emit(signal('meetings', { projectId: other.id }));
    expect(server.bridge.listMeetings).toHaveBeenCalledTimes(1);
  });

  it('shows a member who was added on the Members page of every device', async () => {
    const server = makeServer('leader');
    await start(server);
    await openProject();
    await click('Members', nav());
    expect(text()).not.toContain('Nour Newcomer');

    server.state.members = [owner, newcomer];
    await server.emit(signal('members', { projectId }));

    expect(text()).toContain('Nour Newcomer');
  });

  it('updates the role in the navigation and hides what the new role does not allow', async () => {
    const server = makeServer('leader');
    await start(server);
    await openProject();
    expect(nav().textContent).toContain('Settings');
    await click('Members', nav());

    server.state.role = 'co_leader';
    await server.emit(signal('members', { projectId }));
    expect(nav().textContent).toContain('Co-Leader');
    expect(nav().textContent).not.toContain('Settings');
    expect(text()).toContain('Add member');

    server.state.role = 'member';
    await server.emit(signal('members', { projectId }));

    expect(nav().textContent).not.toContain('Settings');
    expect(nav().textContent).toContain('Member');
    expect(text()).not.toContain('Add member');

    server.state.role = 'leader';
    await server.emit(signal('projects', { projectId }));
    expect(nav().textContent).toContain('Leader');
    expect(nav().textContent).toContain('Settings');
  });

  it('returns to the project list with a notice when access to the open project is lost', async () => {
    const server = makeServer('member');
    await start(server);
    await openProject();
    expect(text()).toContain('Weekly sync');

    server.state.accessLost = true;
    server.state.projects = [];
    await server.emit(signal('members', { projectId }));

    expect(nav().textContent).not.toContain('Current project');
    expect(text()).toContain('You no longer have access to that project.');
    expect(text()).toContain('No projects yet');
  });

  it('keeps the list and shows no error when a signal read fails', async () => {
    const server = makeServer('member');
    await start(server);
    await openProject();
    server.state.failReads = true;
    await server.emit(signal('meetings', { projectId }));
    expect(text()).toContain('Weekly sync');
    expect(main().querySelector('[role="alert"]')).toBeNull();
  });

  it('reads once more, not once per signal, when signals arrive during a read', async () => {
    const server = makeServer('member');
    await start(server);
    await openProject();
    const slow =
      deferred<DesktopResult<{ items: unknown[]; nextCursor: null }>>();
    server.bridge.listMeetings.mockImplementationOnce(
      () => slow.promise as never,
    );
    await server.emit(signal('meetings', { projectId }));
    await server.emit(signal('meetings', { projectId }));
    await server.emit(signal('meetings', { projectId }));
    expect(server.bridge.listMeetings).toHaveBeenCalledTimes(2);
    server.state.meetings = [meeting({ title: 'Latest title' })];
    await act(async () => {
      slow.resolve(page([meeting({ title: 'Stale title' })]));
      await Promise.resolve();
    });
    expect(server.bridge.listMeetings).toHaveBeenCalledTimes(3);
    expect(text()).toContain('Latest title');
  });

  it('reads everything again when the stream reconnects', async () => {
    const server = makeServer('leader');
    await start(server);
    await openProject();
    await click('Members', nav());
    const reads = server.bridge.listProjectMembers.mock.calls.length;
    server.state.members = [owner, newcomer];
    await server.emit({ kind: 'resync' });
    expect(server.bridge.listProjectMembers.mock.calls.length).toBe(reads + 1);
    expect(text()).toContain('Nour Newcomer');
  });

  it('stops listening when a screen closes', async () => {
    const server = makeServer('member');
    await start(server);
    await act(() => root.unmount());
    expect(server.listening()).toBe(0);
    root = createRoot(container);
  });
});
