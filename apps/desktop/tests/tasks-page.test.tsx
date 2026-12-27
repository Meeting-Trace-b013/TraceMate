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

  describe('title language (ADR 041)', () => {
    const titles = { ar: 'تعديل الـ menu', en: 'Edit the menu' };
    const reading = (saved: 'ar' | 'en' | null) => ({
      getReadingLanguage: vi.fn(async () => ok({ language: saved })),
      setReadingLanguage: vi.fn<
        (
          language: 'ar' | 'en',
        ) => Promise<DesktopResult<{ language: 'ar' | 'en' }>>
      >(async (language) => ok({ language })),
    });
    const pressed = () =>
      [...main().querySelectorAll('[aria-pressed=true]')].map(
        (element) => element.textContent,
      );

    it('shows titles in the saved language and changes it for this person', async () => {
      const server = makeServer('leader');
      const languages = reading('ar');
      Object.assign(server.bridge, languages);
      server.state.tasks = [
        task({ title: titles.en, titles }),
        task({ title: 'Made by hand' }),
      ];
      await openTasks(server);
      expect(text()).toContain(titles.ar);
      expect(text()).toContain('Made by hand');
      expect(text()).not.toContain(titles.en);
      expect(pressed()).toEqual(['Arabic']);

      await click('English');
      expect(languages.setReadingLanguage).toHaveBeenCalledWith('en');
      expect(text()).toContain(titles.en);
      expect(text()).not.toContain(titles.ar);
      expect(pressed()).toEqual(['English']);
    });

    it('keeps the shown language and says so when the choice is not saved', async () => {
      const server = makeServer('leader');
      const languages = reading('ar');
      languages.setReadingLanguage.mockResolvedValue(
        fail('network', undefined, 'The server cannot be reached.'),
      );
      Object.assign(server.bridge, languages);
      server.state.tasks = [task({ title: titles.en, titles })];
      await openTasks(server);
      await click('English');
      expect(text()).toContain(titles.ar);
      expect(main().querySelector('[role=alert]')?.textContent).toBe(
        'The server cannot be reached.',
      );
    });

    it('edits the title that is shown and sends it only when it changed', async () => {
      const server = makeServer('leader');
      Object.assign(server.bridge, reading('ar'));
      server.state.tasks = [task({ title: titles.en, titles })];
      await openTasks(server);
      await click(titles.ar);
      await click('Edit task', dialog()!);
      const field =
        dialog()!.querySelector<HTMLInputElement>('input[name=title]')!;
      expect(field.value).toBe(titles.ar);
      expect(dialog()!.textContent).toContain('both languages');
      await type(dialog()!.querySelector('textarea')!, 'More detail');
      await submit();
      const [, sent] = server.bridge.updateTask.mock.calls[0]!;
      expect(sent).not.toHaveProperty('title');
    });

    it('offers no switch when no title has two languages', async () => {
      const server = makeServer('leader');
      Object.assign(server.bridge, reading(null));
      server.state.tasks = [task({ title: 'Made by hand' })];
      await openTasks(server);
      expect(button('Arabic', main())).toBeUndefined();
    });
  });

  it('shows a Member every task, but a status button only on their own', async () => {
    const server = makeServer('member');
    server.state.tasks = [
      task({ title: 'Mine', assigneeId: user.id }),
      task({ title: 'مراجعة الاستبيان', assigneeId: otherUserId }),
      task({ title: 'Nobody', status: 'blocked' }),
      task({ title: 'Menu screen يخلص يوم الخميس', status: 'blocked' }),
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
    // An Arabic title stays right to left when it starts with an English word.
    const directions = Object.fromEntries(
      [...main().querySelectorAll('.task-title')].map((title) => [
        title.textContent,
        title.getAttribute('dir'),
      ]),
    );
    expect(directions).toEqual({
      Mine: 'ltr',
      'مراجعة الاستبيان': 'rtl',
      Nobody: 'ltr',
      'Menu screen يخلص يوم الخميس': 'rtl',
    });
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

  describe('dragging a card to another column', () => {
    const cardOf = (title: string) =>
      [...main().querySelectorAll<HTMLElement>('.task-card')].find((element) =>
        element.textContent?.includes(title),
      )!;
    const column = (status: string) =>
      main()
        .querySelector(`#task-column-${status}`)!
        .closest<HTMLElement>('section')!;
    const columnOf = (title: string) =>
      cardOf(title).closest('section')!.querySelector('h2')!.textContent;

    const draggable = (title: string) =>
      cardOf(title).getAttribute('draggable') === 'true';

    /** Sends one drag event. True when the page prevented its default. */
    async function send(target: Element, name: string) {
      const event = new Event(name, { bubbles: true, cancelable: true });
      Object.assign(event, {
        dataTransfer: { setData: vi.fn(), effectAllowed: '', dropEffect: '' },
        relatedTarget: null,
      });
      await act(async () => {
        target.dispatchEvent(event);
        await Promise.resolve();
      });
      return event.defaultPrevented;
    }
    /** Drags as a browser does: a drop only where dragover accepted it. */
    async function drag(title: string, status: string) {
      const card = cardOf(title);
      await send(card, 'dragstart');
      const accepted = await send(column(status), 'dragover');
      if (accepted) await send(column(status), 'drop');
      if (card.isConnected) await send(card, 'dragend');
      return accepted;
    }
    const taskSignal: RealtimeSignal = {
      kind: 'signal',
      topic: 'tasks',
      projectId,
      meetingId: null,
    };

    it('moves the card at once, saves only the status and keeps the rest', async () => {
      const server = makeServer('leader');
      const moving = task({
        title: 'مراجعة the survey',
        assigneeId: otherUserId,
        dueAt: '2090-01-01T00:00:00.000Z',
        priority: 'high',
        revision: 4,
      });
      server.state.tasks = [moving, task({ title: 'Other' })];
      await openTasks(server);
      let answer!: () => void;
      const update = server.bridge.updateTask.getMockImplementation()!;
      server.bridge.updateTask.mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve) => (answer = resolve));
        return update(...args);
      });

      expect(await drag('survey', 'in_progress')).toBe(true);
      // Shown before the server answers, and not movable until it does.
      expect(columnOf('survey')).toBe('In progress 1');
      expect(draggable('survey')).toBe(false);
      expect(statusButton('survey')?.disabled).toBe(true);
      // An older list read meanwhile does not take the card back.
      await server.emit(taskSignal);
      expect(columnOf('survey')).toBe('In progress 1');

      await act(async () => answer());
      expect(server.bridge.updateTask.mock.calls).toEqual([
        [
          moving.id,
          {
            expectedRevision: 4,
            status: 'in_progress',
            requestId: expect.any(String),
          },
        ],
      ]);
      expect(text()).toContain('Moved “مراجعة the survey” to In progress.');
      expect(columnOf('survey')).toBe('In progress 1');
      expect(draggable('survey')).toBe(true);
      expect(server.state.tasks[0]).toEqual({
        ...moving,
        status: 'in_progress',
        revision: 5,
      });
    });

    it('puts the card back and says so when the move is not saved', async () => {
      const server = makeServer('leader');
      server.state.tasks = [task({ title: 'Draft' })];
      await openTasks(server);
      server.bridge.updateTask.mockResolvedValueOnce(
        fail('network', undefined, 'Cannot reach the server.'),
      );
      await drag('Draft', 'done');
      expect(columnOf('Draft')).toBe('To do 1');
      expect(text()).toContain(
        '“Draft” was not moved. Cannot reach the server.',
      );
      expect(main().querySelector('[data-drop]')).toBeNull();
      // It can be dragged again, as a new request.
      await drag('Draft', 'done');
      expect(columnOf('Draft')).toBe('Completed 1');
      const [lost, saved] = server.bridge.updateTask.mock.calls;
      expect(saved![1].requestId).not.toBe(lost![1].requestId);
    });

    it('shows another person’s change instead of overwriting it', async () => {
      const server = makeServer('leader');
      const shared = task({ title: 'Shared' });
      server.state.tasks = [shared];
      await openTasks(server);
      server.state.tasks = [{ ...shared, status: 'blocked', revision: 2 }];
      await drag('Shared', 'done');
      expect(columnOf('Shared')).toBe('Blocked 1');
      expect(text()).toContain('This task changed. TraceMate refreshed it.');

      // A later change arrives over the realtime connection as before.
      server.state.tasks = [{ ...shared, status: 'todo', revision: 3 }];
      await server.emit(taskSignal);
      expect(columnOf('Shared')).toBe('To do 1');
    });

    it('lets a Member drag only their own tasks, and only where they may go', async () => {
      const server = makeServer('member');
      server.state.tasks = [
        task({ title: 'Mine', assigneeId: user.id }),
        task({ title: 'Theirs', assigneeId: otherUserId }),
        task({ title: 'Dropped', assigneeId: user.id, status: 'cancelled' }),
      ];
      await openTasks(server);
      const cancelled = [
        ...main().querySelectorAll<HTMLInputElement>('.task-filters input'),
      ][1]!;
      await act(async () => cancelled.click());
      expect(draggable('Mine')).toBe(true);
      expect(draggable('Theirs')).toBe(false);
      expect(draggable('Dropped')).toBe(false);

      await send(cardOf('Mine'), 'dragstart');
      expect(
        [...main().querySelectorAll('.task-column[data-drop] h2')].map(
          (heading) => heading.textContent,
        ),
      ).toEqual(['In progress 0', 'Blocked 0', 'Completed 0']);
      await send(cardOf('Mine'), 'dragend');
      // Neither Cancelled nor its own column takes it.
      expect(await drag('Mine', 'cancelled')).toBe(false);
      expect(await drag('Mine', 'todo')).toBe(false);
      expect(server.bridge.updateTask).not.toHaveBeenCalled();
    });

    it('keeps the filters after a move, and drags nothing in an archived project', async () => {
      const server = makeServer('leader');
      server.state.tasks = [
        task({ title: 'Mine', assigneeId: user.id }),
        task({ title: 'Theirs', assigneeId: otherUserId }),
      ];
      await openTasks(server);
      const mine = main().querySelector<HTMLInputElement>(
        '.task-filters input',
      )!;
      await act(async () => mine.click());
      await drag('Mine', 'blocked');
      expect(mine.checked).toBe(true);
      expect(text()).not.toContain('Theirs');
      expect(columnOf('Mine')).toBe('Blocked 1');
      await act(() => root.unmount());

      root = createRoot(container);
      const closed = makeServer('leader');
      const archived = { ...first, archivedAt: '2026-12-26T10:00:00.000Z' };
      closed.bridge.listProjects.mockResolvedValue(
        page([{ project: archived, role: 'leader' }]),
      );
      closed.bridge.getProjectSummary.mockResolvedValue(
        ok({ project: archived, role: 'leader' }),
      );
      closed.state.tasks = [task({ title: 'Old' })];
      await openTasks(closed);
      expect(draggable('Old')).toBe(false);
      expect(statusButton('Old')).toBeUndefined();
    });

    it('ends a drag whose card was replaced, at the next pointer movement', async () => {
      const server = makeServer('leader');
      server.state.tasks = [task({ title: 'Gone' })];
      await openTasks(server);
      await send(cardOf('Gone'), 'dragstart');
      expect(main().querySelector('[data-drop]')).not.toBeNull();
      await act(async () => window.dispatchEvent(new Event('pointermove')));
      expect(main().querySelector('[data-drop]')).toBeNull();
    });
  });

  it('keeps focus on the task after Change status moved it', async () => {
    const server = makeServer('leader');
    server.state.tasks = [task({ title: 'By keyboard' })];
    await openTasks(server);
    statusButton('By keyboard')!.focus();
    await act(async () => statusButton('By keyboard')!.click());
    await act(async () =>
      dialog()!.querySelector<HTMLInputElement>('input[value=done]')!.click(),
    );
    await submit();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(statusButton('By keyboard'));
    expect(
      statusButton('By keyboard')!.closest('section')!.textContent,
    ).toContain('Completed');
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
