// @vitest-environment happy-dom

import type { ProjectMember, Task, TaskChange } from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountBridge,
  DesktopError,
  DesktopResult,
  TasksBridge,
} from '../src/bridge';
import type { RealtimeSignal } from '../src/realtime';
import { App } from '../src/renderer/pages/App';
import {
  allowedStatuses,
  deadlineFromDate,
  dateFromDeadline,
  describeChange,
  groupByStatus,
  memberNames,
} from '../src/renderer/tasks/task-model';
import {
  answeredAgreements,
  meeting,
  otherUserId,
  project,
  projectId,
  user,
} from './fakes/api';

type Role = 'leader' | 'co_leader' | 'member';

const ok = <T,>(value: T): DesktopResult<T> => ({ ok: true, value });
const fail = (
  kind: DesktopError['kind'],
  code?: string,
  message = 'Failed.',
): DesktopResult<never> => ({ ok: false, error: { kind, message, code } });
const page = <T,>(items: T[]) => ok({ items, nextCursor: null });
const first = project();
const thirdUserId = '12121212-1212-4212-8212-121212121212';

const member = (
  userId: string,
  displayName: string,
  roleKey: Role,
): ProjectMember => ({
  projectId,
  userId,
  displayName,
  roleKey,
  canReview: false,
  joinedAt: first.createdAt,
});

let nextTask = 0;
function task(overrides: Partial<Task> = {}): Task {
  nextTask += 1;
  return {
    id: `cccccccc-cccc-4ccc-8ccc-${String(nextTask).padStart(12, '0')}`,
    projectId,
    sourceItemId: null,
    sourceMeetingId: null,
    evidenceSegmentIds: [],
    title: `Task ${nextTask}`,
    description: null,
    assigneeId: null,
    dueAt: null,
    status: 'todo',
    priority: null,
    overdue: false,
    revision: 1,
    ...overrides,
  };
}

function makeServer(role: Role) {
  const state = {
    role,
    tasks: [] as Task[],
    history: [] as TaskChange[],
    members: [
      member(user.id, user.displayName, role),
      member(otherUserId, 'سارة أحمد', 'member'),
      member(thirdUserId, 'Omar Leader', 'leader'),
    ],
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
      page([{ project: first, role: state.role }]),
    ),
    getProjectSummary: vi.fn<AccountBridge['getProjectSummary']>(async () =>
      ok({ project: first, role: state.role }),
    ),
    listMeetings: vi.fn<AccountBridge['listMeetings']>(async () =>
      page([meeting({ title: 'Weekly sync' })]),
    ),
    listProjectMembers: vi.fn<AccountBridge['listProjectMembers']>(async () =>
      page(state.members),
    ),
    listTasks: vi.fn<TasksBridge['listTasks']>(async (_project, input) =>
      page(
        state.tasks.filter(
          (item) =>
            (!input.mine || item.assigneeId === user.id) &&
            (input.includeCancelled || item.status !== 'cancelled'),
        ),
      ),
    ),
    createTask: vi.fn<TasksBridge['createTask']>(async (_project, input) => {
      const created = task({
        title: input.title,
        assigneeId: input.assigneeId ?? null,
        dueAt: input.dueAt ?? null,
        priority: input.priority ?? null,
        description: input.description ?? null,
      });
      state.tasks.push(created);
      return ok(created);
    }),
    updateTask: vi.fn<TasksBridge['updateTask']>(async (taskId, input) => {
      const index = state.tasks.findIndex((item) => item.id === taskId);
      const current = state.tasks[index]!;
      if (input.expectedRevision !== current.revision)
        return fail('conflict', 'revision_conflict', 'The task changed.');
      const changed: Task = { ...current, revision: current.revision + 1 };
      for (const key of [
        'status',
        'title',
        'description',
        'assigneeId',
        'dueAt',
        'priority',
      ] as const)
        if (key in input) Object.assign(changed, { [key]: input[key] });
      state.tasks[index] = changed;
      return ok(changed);
    }),
    listTaskHistory: vi.fn<TasksBridge['listTaskHistory']>(async () =>
      page(state.history),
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
  };
}

describe('task model (FR-016, FR-030)', () => {
  it('lets managers choose any state and the owner four, never Cancelled', () => {
    const own = task({ assigneeId: user.id });
    expect(allowedStatuses(own, 'leader', user.id)).toHaveLength(5);
    expect(allowedStatuses(own, 'co_leader', user.id)).toHaveLength(5);
    expect(allowedStatuses(own, 'member', user.id)).toEqual([
      'todo',
      'in_progress',
      'blocked',
      'done',
    ]);
    expect(
      allowedStatuses(task({ assigneeId: otherUserId }), 'member', user.id),
    ).toEqual([]);
    expect(
      allowedStatuses(
        task({ assigneeId: user.id.toUpperCase(), status: 'cancelled' }),
        'member',
        user.id,
      ),
    ).toEqual([]);
  });

  it('stores a deadline as the end of the chosen local day', () => {
    const stored = deadlineFromDate('2026-12-24')!;
    const day = new Date(stored);
    expect([day.getDate(), day.getHours(), day.getMinutes()]).toEqual([
      24, 23, 59,
    ]);
    expect(dateFromDeadline(stored)).toBe('2026-12-24');
    expect(deadlineFromDate('2026-02-30')).toBeNull();
    expect(deadlineFromDate('tomorrow')).toBeNull();
  });

  it('puts overdue tasks first, then the nearest deadline', () => {
    const later = task({ dueAt: '2090-02-01T00:00:00.000Z' });
    const sooner = task({ dueAt: '2090-01-01T00:00:00.000Z' });
    const none = task();
    const late = task({ dueAt: '2020-01-01T00:00:00.000Z', overdue: true });
    expect(
      groupByStatus([none, later, late, sooner])
        .get('todo')!
        .map((item) => item.id),
    ).toEqual([late.id, sooner.id, later.id, none.id]);
  });

  it('describes a change in words, with a former member named as such', () => {
    const names = memberNames([member(otherUserId, 'Sara', 'member')]);
    const change: TaskChange = {
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      taskId: task().id,
      actorId: user.id,
      actorName: 'Mona',
      recordedAt: '2026-12-23T10:00:00.000Z',
      note: null,
      changes: {
        status: { from: 'todo', to: 'done' },
        assigneeId: { from: otherUserId, to: thirdUserId },
        priority: { from: null, to: 'high' },
        description: { from: null, to: 'Text' },
      },
    };
    expect(describeChange(change, names)).toEqual([
      { field: 'status', text: 'Status', from: 'To do', to: 'Completed' },
      { field: 'description', text: 'Changed the description' },
      { field: 'assigneeId', text: 'Owner', from: 'Sara', to: 'Former member' },
      { field: 'priority', text: 'Priority', from: 'None', to: 'High' },
    ]);
  });
});

describe('Tasks page (FR-016, FR-030)', () => {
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
  const dialog = () => container.querySelector('dialog[open]');

  function button(label: string, within: ParentNode = container) {
    return [...within.querySelectorAll<HTMLButtonElement>('button')].find(
      (element) => element.textContent?.trim() === label,
    );
  }

  async function click(label: string, within: ParentNode = container) {
    const found = button(label, within);
    if (!found) throw new Error(`Missing button: ${label}`);
    await act(async () => {
      found.click();
      await Promise.resolve();
    });
  }

  async function type(field: Element, value: string) {
    await act(async () => {
      const prototype =
        field instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(
        field,
        value,
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  async function choose(field: HTMLSelectElement, value: string) {
    await act(async () => {
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  async function submit() {
    const form = dialog()!.querySelector('form')!;
    await act(async () => {
      form.requestSubmit();
      await Promise.resolve();
    });
  }

  async function openTasks(server: ReturnType<typeof makeServer>) {
    vi.stubGlobal('traceMate', server.bridge);
    await act(() => root.render(<App />));
    const row = main().querySelector<HTMLButtonElement>('.project-open')!;
    await act(() => row.click());
    await click('Tasks', nav());
  }

  const statusButton = (title: string) =>
    [...main().querySelectorAll<HTMLButtonElement>('.task-status-button')].find(
      (element) => element.getAttribute('aria-label')?.includes(title),
    );

  it('shows a Member every task, but a status button only on their own', async () => {
    const server = makeServer('member');
    server.state.tasks = [
      task({ title: 'Mine', assigneeId: user.id }),
      task({ title: 'مراجعة الاستبيان', assigneeId: otherUserId }),
      task({ title: 'Nobody', status: 'blocked' }),
    ];
    await openTasks(server);

    expect(main().querySelector('h1')?.textContent).toBe('Tasks');
    expect(text()).toContain('Mine');
    expect(text()).toContain('مراجعة الاستبيان');
    expect(text()).toContain('سارة أحمد');
    expect(text()).toContain('Unassigned');
    expect(button('New task')).toBeUndefined();
    expect(statusButton('Mine')).toBeDefined();
    expect(statusButton('مراجعة')).toBeUndefined();
    expect(statusButton('Nobody')).toBeUndefined();
    // A user-authored title keeps its own direction.
    const titles = [...main().querySelectorAll('.task-title')];
    expect(titles.every((title) => title.getAttribute('dir') === 'auto')).toBe(
      true,
    );
  });

  it('lets a Member move their own task with a note, without Cancelled', async () => {
    const server = makeServer('member');
    const own = task({ title: 'Draft chapter 4', assigneeId: user.id });
    server.state.tasks = [own];
    await openTasks(server);

    await act(async () => statusButton('Draft chapter 4')!.click());
    const choices = [
      ...dialog()!.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    ];
    expect(choices.map((choice) => choice.value)).toEqual([
      'todo',
      'in_progress',
      'blocked',
      'done',
    ]);
    expect(button('Save status', dialog()!)?.disabled).toBe(true);
    await act(async () => choices[1]!.click());
    await type(
      dialog()!.querySelector('textarea')!,
      '  Started the outline.  ',
    );
    await submit();

    expect(server.bridge.updateTask).toHaveBeenCalledTimes(1);
    expect(server.bridge.updateTask).toHaveBeenCalledWith(
      own.id,
      expect.objectContaining({
        expectedRevision: 1,
        status: 'in_progress',
        note: 'Started the outline.',
        requestId: expect.any(String),
      }),
    );
    expect(dialog()).toBeNull();
    expect(text()).toContain('Moved to In progress.');
  });

  it('refreshes and says so when the task changed on the server', async () => {
    const server = makeServer('member');
    const own = task({ title: 'Draft chapter 4', assigneeId: user.id });
    server.state.tasks = [own];
    await openTasks(server);
    await act(async () => statusButton('Draft chapter 4')!.click());
    // Someone else moved it meanwhile.
    server.state.tasks = [{ ...own, status: 'blocked', revision: 2 }];
    const reads = server.bridge.listTasks.mock.calls.length;
    const choices = dialog()!.querySelectorAll<HTMLInputElement>(
      'input[type="radio"]',
    );
    await act(async () => choices[3]!.click());
    await submit();

    expect(text()).toContain('This task changed. TraceMate refreshed it.');
    expect(server.bridge.listTasks.mock.calls.length).toBeGreaterThan(reads);
    expect(dialog()).toBeNull();
    expect(
      statusButton('Draft chapter 4')?.getAttribute('aria-label'),
    ).toContain('now Blocked');
  });

  it('lets the Leader create a task once, with the same key on a retry', async () => {
    const server = makeServer('leader');
    await openTasks(server);
    expect(text()).toContain('No tasks yet');

    await click('New task');
    await submit();
    expect(dialog()!.textContent).toContain('Enter a title.');
    expect(server.bridge.createTask).not.toHaveBeenCalled();

    const fields = dialog()!;
    await type(fields.querySelector('input[name="title"]')!, ' Book the lab ');
    await choose(
      fields.querySelector<HTMLSelectElement>('select[name="owner"]')!,
      otherUserId,
    );
    await type(fields.querySelector('input[name="deadline"]')!, '2090-01-02');
    await choose(
      fields.querySelector<HTMLSelectElement>('select[name="priority"]')!,
      'high',
    );
    server.bridge.createTask.mockResolvedValueOnce(fail('network'));
    await submit();
    expect(dialog()!.textContent).toContain('Failed.');
    await submit();

    expect(server.bridge.createTask).toHaveBeenCalledTimes(2);
    const [firstCall, secondCall] = server.bridge.createTask.mock.calls;
    expect(firstCall![1]).toEqual({
      title: 'Book the lab',
      description: null,
      assigneeId: otherUserId,
      dueAt: deadlineFromDate('2090-01-02'),
      priority: 'high',
      requestId: expect.any(String),
    });
    expect(secondCall![1].requestId).toBe(firstCall![1].requestId);
    expect(dialog()).toBeNull();
    expect(text()).toContain('Task created.');
    expect(text()).toContain('Book the lab');
    expect(text()).toContain('High priority');
  });

  it('gives managers every status and an edit that sends only what changed', async () => {
    const server = makeServer('co_leader');
    const item = task({
      title: 'Book the lab',
      assigneeId: otherUserId,
      priority: 'low',
    });
    server.state.tasks = [item];
    await openTasks(server);

    await act(async () => statusButton('Book the lab')!.click());
    expect(dialog()!.querySelectorAll('input[type="radio"]')).toHaveLength(5);
    await click('Cancel', dialog()!);

    await click('Book the lab');
    await click('Edit task', dialog()!);
    expect(button('Save changes', dialog()!)?.disabled).toBe(true);
    await choose(
      dialog()!.querySelector<HTMLSelectElement>('select[name="priority"]')!,
      'medium',
    );
    await submit();
    expect(server.bridge.updateTask).toHaveBeenCalledWith(item.id, {
      expectedRevision: 1,
      priority: 'medium',
      requestId: expect.any(String),
    });
  });

  it('shows one board column per status, overdue first, Cancelled only on request', async () => {
    const server = makeServer('member');
    server.state.tasks = [
      task({ title: 'Later', dueAt: '2099-02-01T00:00:00.000Z' }),
      task({ title: 'Sooner', dueAt: '2099-01-01T00:00:00.000Z' }),
      task({
        title: 'Late',
        dueAt: '2020-01-01T00:00:00.000Z',
        overdue: true,
      }),
      task({ title: 'Finished', status: 'done' }),
      task({ title: 'Dropped', status: 'cancelled' }),
    ];
    await openTasks(server);
    const columns = () =>
      [...main().querySelectorAll<HTMLElement>('.task-column')].map(
        (column) => ({
          heading: column.querySelector('h2')?.textContent,
          titles: [...column.querySelectorAll('.task-title')].map(
            (title) => title.textContent,
          ),
        }),
      );
    expect(columns()).toEqual([
      { heading: 'To do 3', titles: ['Late', 'Sooner', 'Later'] },
      { heading: 'In progress 0', titles: [] },
      { heading: 'Blocked 0', titles: [] },
      { heading: 'Completed 1', titles: ['Finished'] },
    ]);
    // Each column is a region named by its heading.
    const first = main().querySelector('.task-column')!;
    expect(
      document.getElementById(first.getAttribute('aria-labelledby')!)
        ?.textContent,
    ).toBe('To do 3');

    const cancelled = main().querySelectorAll<HTMLInputElement>(
      '.task-filters input[type="checkbox"]',
    )[1]!;
    await act(async () => cancelled.click());
    expect(columns().at(-1)).toEqual({
      heading: 'Cancelled 1',
      titles: ['Dropped'],
    });
  });

  it('flags overdue tasks and filters My tasks and cancelled ones', async () => {
    const server = makeServer('member');
    server.state.tasks = [
      task({
        title: 'Late report',
        assigneeId: user.id,
        dueAt: '2020-01-01T00:00:00.000Z',
        overdue: true,
      }),
      task({ title: 'Theirs', assigneeId: otherUserId }),
      task({ title: 'Dropped', assigneeId: user.id, status: 'cancelled' }),
    ];
    await openTasks(server);
    const late = [...main().querySelectorAll('.task-card')].find((card) =>
      card.textContent?.includes('Late report'),
    )!;
    expect(late.getAttribute('data-overdue')).toBe('true');
    expect(late.textContent).toContain('Overdue');
    expect(text()).not.toContain('Dropped');

    const [mine, cancelled] = main().querySelectorAll<HTMLInputElement>(
      '.task-filters input[type="checkbox"]',
    );
    await act(async () => mine!.click());
    expect(server.bridge.listTasks).toHaveBeenLastCalledWith(projectId, {
      mine: true,
      includeCancelled: false,
      cursor: null,
    });
    expect(text()).not.toContain('Theirs');
    await act(async () => cancelled!.click());
    expect(server.bridge.listTasks).toHaveBeenLastCalledWith(projectId, {
      mine: true,
      includeCancelled: true,
      cursor: null,
    });
    expect(text()).toContain('Cancelled');
    expect(text()).toContain('Dropped');
    // The owning Member cannot move a cancelled task.
    expect(statusButton('Dropped')).toBeUndefined();
  });

  it('shows a task created on another device without pressing Refresh', async () => {
    const server = makeServer('member');
    await openTasks(server);
    server.state.tasks = [task({ title: 'Arrived live' })];
    await server.emit({
      kind: 'signal',
      topic: 'tasks',
      projectId,
      meetingId: null,
    });
    expect(text()).toContain('Arrived live');
    expect(main().querySelector('[aria-busy="true"]')).toBeNull();
  });

  it('shows the history of a task with who, what and the note', async () => {
    const server = makeServer('member');
    const item = task({ title: 'Draft chapter 4', assigneeId: user.id });
    server.state.tasks = [item];
    server.state.history = [
      {
        id: 'dddddddd-dddd-4ddd-8ddd-000000000001',
        taskId: item.id,
        actorId: thirdUserId,
        actorName: 'Omar Leader',
        recordedAt: '2026-12-22T10:00:00.000Z',
        note: null,
        changes: { created: { from: null, to: { title: item.title } } },
      },
      {
        id: 'dddddddd-dddd-4ddd-8ddd-000000000002',
        taskId: item.id,
        actorId: user.id,
        actorName: user.displayName,
        recordedAt: '2026-12-23T10:00:00.000Z',
        note: 'بدأت العمل',
        changes: { status: { from: 'todo', to: 'in_progress' } },
      },
    ];
    await openTasks(server);
    await click('Draft chapter 4');

    const history = dialog()!.querySelector('.task-history')!;
    expect(history.textContent).toContain('Omar Leader');
    expect(history.textContent).toContain('Created the task');
    expect(history.textContent).toContain('Status: To do → In progress');
    expect(history.querySelector('blockquote')?.textContent).toBe('بدأت العمل');
    expect(button('Edit task', dialog()!)).toBeUndefined();
    expect(server.bridge.listTaskHistory).toHaveBeenCalledTimes(1);
  });

  it('says when the meeting a task came from was deleted (FR-048)', async () => {
    const server = makeServer('member');
    server.state.tasks = [
      task({
        title: 'Book the lab',
        sourceMeetingDeletedAt: '2026-12-25T10:00:00.000Z',
      }),
    ];
    await openTasks(server);
    await click('Book the lab');
    expect(dialog()!.textContent).toContain(
      'Approved AI suggestion. Source meeting deleted, so its transcript lines are no longer available.',
    );
  });
});
