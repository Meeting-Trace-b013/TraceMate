// @vitest-environment happy-dom

import type {
  ApprovedProjectItem,
  ExtractedItem,
  ProjectMember,
  RejectedProjectItem,
  ReviewQueueItem,
  ReviewResult,
  Task,
  TranscriptSegment,
} from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountBridge,
  DesktopError,
  DesktopResult,
  ResultsBridge,
  ReviewsBridge,
  TasksBridge,
} from '../src/bridge';
import type { RealtimeSignal } from '../src/realtime';
import { App } from '../src/renderer/pages/App';
import {
  groupByMeeting,
  taskSuggestion,
} from '../src/renderer/review/review-model';
import { deadlineFromDate } from '../src/renderer/tasks/task-model';
import {
  answeredAgreements,
  jobId,
  meeting,
  meetingId,
  otherUserId,
  processingJob,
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
const otherMeetingId = '45454545-4545-4545-8545-454545454545';
const otherJobId = 'bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc';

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

const lineId = (n: number) =>
  `f0f0f0f0-f0f0-4f0f-8f0f-${String(n).padStart(12, '0')}`;

function segment(n: number, text: string, speakerName = 'Sara Ahmed') {
  return {
    id: lineId(n),
    meetingId,
    processingJobId: jobId,
    participantId: '55555555-5555-4555-8555-555555555555',
    startMs: n * 10_000,
    endMs: n * 10_000 + 4_000,
    clockUncertaintyMs: 0,
    speakerName,
    originalText: text,
    text,
    languageTag: null,
    revision: 1,
  } satisfies TranscriptSegment;
}

let nextItem = 0;
function item(overrides: Partial<ExtractedItem> = {}): ExtractedItem {
  nextItem += 1;
  const evidence = overrides.evidenceSegmentIds ?? [lineId(1)];
  return {
    id: `eeeeeeee-eeee-4eee-8eee-${String(nextItem).padStart(12, '0')}`,
    meetingId,
    processingJobId: jobId,
    typeKey: 'task',
    title: `Suggestion ${nextItem}`,
    details: {},
    revision: 1,
    duplicateOfTaskId: null,
    original: { title: 'Original', details: {}, evidenceSegmentIds: evidence },
    reviewStatus: 'pending',
    warnings: evidence.length ? [] : ['missing_evidence'],
    ...overrides,
    evidenceSegmentIds: evidence,
  } as ExtractedItem;
}

const existingTask: Task = {
  id: 'cccccccc-cccc-4ccc-8ccc-000000000001',
  projectId,
  sourceItemId: null,
  sourceMeetingId: null,
  evidenceSegmentIds: [],
  title: 'Book the usability lab',
  description: null,
  assigneeId: null,
  dueAt: null,
  status: 'todo',
  priority: null,
  overdue: false,
  revision: 1,
};

function makeServer(role: Role, { grant = false } = {}) {
  const state = {
    role,
    grant,
    queue: [] as ReviewQueueItem[],
    approved: [] as ApprovedProjectItem[],
    rejected: [] as RejectedProjectItem[],
    transcript: [
      segment(1, 'I will review the survey by Friday.'),
      segment(2, 'سأراجع الاستبيان يوم الجمعة', 'كريم فتحي'),
      segment(3, 'We agreed to keep the lab booking.'),
    ],
    failNext: null as DesktopResult<never> | null,
  };
  const listeners = new Set<(signal: RealtimeSignal) => void>();
  const tasks: Task[] = [existingTask];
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
      page([
        member(user.id, user.displayName, role),
        member(otherUserId, 'سارة أحمد', 'member'),
      ]),
    ),
    listTasks: vi.fn<TasksBridge['listTasks']>(async () => page(tasks)),
    listReviewQueue: vi.fn<ReviewsBridge['listReviewQueue']>(async () =>
      state.role === 'member' && !state.grant
        ? fail(
            'forbidden',
            'forbidden',
            'Your project role does not allow this action.',
          )
        : page(state.queue),
    ),
    listApprovedItems: vi.fn<ReviewsBridge['listApprovedItems']>(
      async (_project, { types }) =>
        page(
          state.approved.filter((entry) => types.includes(entry.item.typeKey)),
        ),
    ),
    listRejectedItems: vi.fn<ReviewsBridge['listRejectedItems']>(async () =>
      page([...state.rejected]),
    ),
    reviewItem: vi.fn<ReviewsBridge['reviewItem']>(async (itemId, input) => {
      if (state.failNext) {
        const failure = state.failNext;
        state.failNext = null;
        return failure;
      }
      const index = state.queue.findIndex((entry) => entry.item.id === itemId);
      const current = state.queue[index]!.item;
      if (input.expectedRevision !== current.revision)
        return fail('conflict', 'revision_conflict', 'The item changed.');
      const revision = current.revision + 1;
      const status =
        input.action === 'edit'
          ? 'pending'
          : input.action === 'approve'
            ? 'approved'
            : 'rejected';
      const next = {
        ...current,
        revision,
        reviewStatus: status,
        ...(input.action === 'edit'
          ? {
              title: input.title,
              details: input.details,
              ...(input.evidenceSegmentIds
                ? {
                    evidenceSegmentIds: input.evidenceSegmentIds,
                    warnings: input.evidenceSegmentIds.length
                      ? []
                      : ['missing_evidence'],
                  }
                : {}),
            }
          : {}),
      } as ExtractedItem;
      if (status === 'pending')
        state.queue[index] = { ...state.queue[index]!, item: next };
      else state.queue.splice(index, 1);
      const task =
        input.action === 'approve' && current.typeKey === 'task'
          ? input.duplicate === 'link'
            ? existingTask
            : {
                ...existingTask,
                id: 'cccccccc-cccc-4ccc-8ccc-000000000002',
                sourceItemId: itemId,
                title: current.title,
              }
          : input.action === 'approve' && input.taskStatus === 'apply'
            ? {
                ...existingTask,
                status: current.suggestedTaskStatus!,
                revision: 2,
              }
            : null;
      const result: ReviewResult = {
        review: {
          id: 'dddddddd-dddd-4ddd-8ddd-000000000001',
          extractedItemId: itemId,
          reviewerId: user.id,
          action: input.action,
          resultingRevision: revision,
          recordedAt: '2026-12-23T10:00:00.000Z',
          reason: input.reason ?? null,
        },
        item: next,
        task,
      };
      return ok(result);
    }),
    getMeetingResults: vi.fn<ResultsBridge['getMeetingResults']>(async () =>
      ok({
        job: processingJob({ status: 'succeeded' }),
        summary: { status: 'not-ready' },
        transcript: {
          status: 'ready',
          value: { items: state.transcript.slice(0, 2), nextCursor: 'more' },
        },
      }),
    ),
    listTranscriptSegments: vi.fn<ResultsBridge['listTranscriptSegments']>(
      async () => page(state.transcript.slice(2)),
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

function entry(
  value: ExtractedItem,
  evidence = value.evidenceSegmentIds.map((id) => {
    const n = Number(id.slice(-12));
    return {
      segmentId: id,
      speakerName: n === 2 ? 'كريم فتحي' : 'Sara Ahmed',
      startMs: n * 10_000,
      text:
        n === 2
          ? 'سأراجع الاستبيان يوم الجمعة'
          : 'I will review the survey by Friday.',
    };
  }),
  meetingTitle = 'Weekly sync',
): ReviewQueueItem {
  return { item: value, meetingTitle, evidence };
}

const decidedBy = {
  reviewerName: 'سارة أحمد',
  recordedAt: '2026-12-23T10:00:00.000Z',
};
function approved(
  value: ExtractedItem,
  decision: ApprovedProjectItem['decision'] = decidedBy,
) {
  return {
    ...entry(value),
    item: { ...value, reviewStatus: 'approved' },
    decision,
  } as ApprovedProjectItem;
}
function rejected(value: ExtractedItem, reason: string | null) {
  return {
    ...entry(value),
    item: { ...value, reviewStatus: 'rejected' },
    decision: { ...decidedBy, reason },
  } as RejectedProjectItem;
}

describe('review model (FR-015)', () => {
  it('groups by meeting in the server’s order and reads task details safely', () => {
    const a = item({ title: 'A' });
    const b = item({ title: 'B', meetingId: otherMeetingId });
    const c = item({ title: 'C' });
    expect(
      groupByMeeting([entry(a), entry(b, [], 'Kickoff'), entry(c)]).map(
        (group) => [group.meetingTitle, group.entries.map((e) => e.item.title)],
      ),
    ).toEqual([
      ['Weekly sync', ['A', 'C']],
      ['Kickoff', ['B']],
    ]);
    expect(
      taskSuggestion(
        item({
          details: {
            assigneeId: otherUserId.toUpperCase(),
            dueAt: 'soon',
            priority: 'urgent',
            deadline: '2026-02-30',
            deadlineText: ' by Friday ',
            ownerMention: 7,
          },
        }),
      ),
    ).toEqual({
      description: null,
      assigneeId: otherUserId,
      dueAt: null,
      priority: null,
      suggestedDate: null,
      deadlineText: 'by Friday',
      ownerMention: null,
    });
  });
});

describe('Insights page (FR-015, FR-017)', () => {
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
  const cards = () => [...main().querySelectorAll<HTMLElement>('.review-card')];
  const card = (title: string) =>
    cards().find((element) => element.textContent?.includes(title))!;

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

  async function openProject(server: ReturnType<typeof makeServer>) {
    vi.stubGlobal('traceMate', server.bridge);
    await act(() => root.render(<App />));
    const row = main().querySelector<HTMLButtonElement>('.project-open')!;
    await act(() => row.click());
  }

  const reviewEntry = () =>
    [...nav().querySelectorAll('button')].find((element) =>
      element.textContent?.startsWith('Insights'),
    );

  async function openReview(server: ReturnType<typeof makeServer>) {
    await openProject(server);
    await act(async () => reviewEntry()!.click());
  }

  it('shows suggestions in the reader’s language and approves the same item (ADR 041)', async () => {
    const server = makeServer('leader');
    const titles = { ar: 'تعديل الـ menu', en: 'Edit the menu' };
    Object.assign(server.bridge, {
      getReadingLanguage: vi.fn(async () => ok({ language: 'ar' })),
      setReadingLanguage: vi.fn(async (language: string) => ok({ language })),
    });
    const entry = (overrides: Partial<ExtractedItem>) => ({
      item: item(overrides),
      meetingTitle: 'Weekly sync',
      evidence: [],
    });
    server.state.queue = [entry({ title: titles.en, titles })];
    server.state.approved = [
      entry({
        typeKey: 'decision',
        title: titles.ar,
        titles,
        reviewStatus: 'approved',
      }),
    ].map((value) => ({ ...value, decision: null })) as ApprovedProjectItem[];
    await openReview(server);
    expect(card(titles.ar)).toBeDefined();
    await click('English');
    expect(card(titles.en)).toBeDefined();
    // The choice holds in the other sections of the page.
    await openTab('Decisions');
    expect(card(titles.en)).toBeDefined();
    expect(card(titles.ar)).toBeUndefined();
  });

  const tabs = () => [
    ...main().querySelectorAll<HTMLButtonElement>('[role=tab]'),
  ];
  const tab = (label: string) =>
    tabs().find((element) => element.textContent?.startsWith(label))!;
  const activeTab = () =>
    tabs().find((element) => element.getAttribute('aria-selected') === 'true');
  const openTab = (label: string) => act(async () => tab(label).click());

  it('shows Insights to every member, with the number waiting for reviewers', async () => {
    const leader = makeServer('leader');
    leader.state.queue = [entry(item()), entry(item())];
    await openProject(leader);
    expect(reviewEntry()?.textContent).toBe('Insights2 waiting');
    // The queue has no entry of its own any more.
    expect(button('Review', nav())).toBeUndefined();
    await act(() => root.unmount());

    root = createRoot(container);
    const plain = makeServer('member');
    plain.state.queue = [entry(item())];
    await openProject(plain);
    expect(reviewEntry()?.textContent).toBe('Insights');
    await act(() => root.unmount());

    root = createRoot(container);
    const granted = makeServer('member', { grant: true });
    granted.state.queue = [];
    await openProject(granted);
    // An empty queue shows the entry without a number.
    expect(reviewEntry()?.textContent).toBe('Insights');
    await act(async () => reviewEntry()!.click());
    expect(tabs()).toHaveLength(4);
  });

  it('groups suggestions by meeting and shows what a reviewer needs to decide', async () => {
    const server = makeServer('co_leader');
    const owned = item({
      title: 'مراجعة الاستبيان — review the survey',
      details: {
        ownerMention: 'Sara',
        deadline: '2026-12-26',
        deadlineText: 'by Friday',
      },
      evidenceSegmentIds: [lineId(1), lineId(2), lineId(9)],
      warnings: ['unclear_owner'],
    });
    const repeat = item({
      title: 'Book the lab',
      duplicateOfTaskId: existingTask.id,
    });
    const unsupported = item({
      title: 'Hire a designer',
      typeKey: 'decision',
      evidenceSegmentIds: [],
      meetingId: otherMeetingId,
      processingJobId: otherJobId,
    });
    server.state.queue = [
      entry(owned, entry(owned).evidence.slice(0, 2)),
      entry(repeat),
      entry(unsupported, [], 'Kickoff'),
    ];
    await openReview(server);

    expect(main().querySelector('h1')?.textContent).toBe('Insights');
    expect(activeTab()?.textContent).toBe('Review Queue3 waiting');
    expect(
      [...main().querySelectorAll('.review-meeting-title')].map(
        (heading) => heading.textContent,
      ),
    ).toEqual(['Weekly sync 2', 'Kickoff 1']);
    const first = card('review the survey');
    expect(first.querySelector('h3')?.getAttribute('dir')).toBe('rtl');
    expect(
      card('Hire a designer').querySelector('h3')?.getAttribute('dir'),
    ).toBe('ltr');
    expect(first.textContent).toContain('Owner unclear');
    expect(first.textContent).toContain('the meeting said “Sara”');
    expect(first.querySelector('time[datetime="2026-12-26"]')).not.toBeNull();
    expect(first.textContent).toContain('(from the meeting, “by Friday”)');
    expect(first.textContent).toContain('سأراجع الاستبيان يوم الجمعة');
    expect(first.textContent).toContain('0:10');
    expect(first.textContent).toContain('1 cited line can’t be shown.');
    expect(card('Book the lab').textContent).toContain(
      'May repeat the task “Book the usability lab”.',
    );
    const blocked = card('Hire a designer');
    expect(blocked.textContent).toContain('Decision');
    expect(blocked.textContent).toContain('No evidence');
    const approve = button('Approve', blocked)!;
    expect(approve.disabled).toBe(true);
    expect(approve.getAttribute('aria-describedby')).toContain('review-hint-');
    expect(blocked.textContent).toContain(
      'Choose evidence with Edit before approving.',
    );
  });

  it('approves a task once, with the same key on a retry, and points to Tasks', async () => {
    const server = makeServer('leader');
    const suggestion = item({ title: 'Order two microphones' });
    server.state.queue = [entry(suggestion)];
    await openReview(server);

    server.state.failNext = fail(
      'network',
      undefined,
      'The server is unreachable.',
    );
    await click('Approve', card('Order two microphones'));
    expect(card('Order two microphones').textContent).toContain(
      'The server is unreachable.',
    );
    await click('Approve', card('Order two microphones'));
    const [firstCall, retry] = server.bridge.reviewItem.mock.calls;
    expect(firstCall).toEqual([
      suggestion.id,
      expect.objectContaining({ action: 'approve', expectedRevision: 1 }),
    ]);
    expect(retry![1].requestId).toBe(firstCall![1].requestId);
    expect(cards()).toHaveLength(0);
    expect(text()).toContain(
      'Approved. “Order two microphones” is on the Tasks page.',
    );
    // The approved card is gone, so focus moves to the section.
    expect(document.activeElement?.getAttribute('role')).toBe('tabpanel');
    expect(reviewEntry()?.textContent).toBe('Insights');

    await click('Open Tasks', main());
    expect(main().querySelector('h1')?.textContent).toBe('Tasks');
  });

  it('approves with the day the meeting named as the deadline', async () => {
    const server = makeServer('leader');
    const details = { deadline: '2026-12-26', deadlineText: 'by Friday' };
    const dated = item({ title: 'Review the survey', details });
    const decided = item({
      title: 'Send the slides',
      details: { ...details, dueAt: '2027-01-05T12:00:00.000Z' },
    });
    const decision = item({
      title: 'Use Figma',
      typeKey: 'decision',
      details,
    });
    server.state.queue = [entry(dated), entry(decided), entry(decision)];
    await openReview(server);
    await click('Approve', card('Review the survey'));
    await click('Approve', card('Send the slides'));
    await click('Approve', card('Use Figma'));
    const sent = server.bridge.reviewItem.mock.calls.map(([, input]) => input);
    expect(sent).toHaveLength(3);
    expect(sent[0]).toMatchObject({
      action: 'approve',
      dueAt: deadlineFromDate('2026-12-26'),
    });
    // A saved deadline stays as it is, and only a task has one.
    expect(sent[1]).not.toHaveProperty('dueAt');
    expect(sent[2]).not.toHaveProperty('dueAt');
  });

  it('keeps a deadline the reviewer cleared cleared', async () => {
    const server = makeServer('leader');
    const dated = item({
      title: 'Review the survey',
      details: { deadline: '2026-12-26' },
    });
    server.state.queue = [entry(dated)];
    await openReview(server);
    await click('Edit', card('Review the survey'));
    await type(
      dialog()!.querySelector<HTMLInputElement>('input[name="deadline"]')!,
      '',
    );
    await submit();
    expect(server.bridge.reviewItem).toHaveBeenLastCalledWith(
      dated.id,
      expect.objectContaining({
        details: { deadline: '2026-12-26', dueAt: null },
      }),
    );
    expect(
      card('Review the survey').querySelector('time[datetime="2026-12-26"]'),
    ).toBeNull();
    await click('Approve', card('Review the survey'));
    expect(server.bridge.reviewItem.mock.lastCall![1]).toMatchObject({
      action: 'approve',
    });
    expect(server.bridge.reviewItem.mock.lastCall![1]).not.toHaveProperty(
      'dueAt',
    );
  });

  it.each(['link', 'separate'] as const)(
    'sends the deadline of a possible repeat only for a new task (%s)',
    async (choice) => {
      const server = makeServer('leader');
      server.state.queue = [
        entry(
          item({
            title: 'Book the lab',
            details: { deadline: '2026-12-26' },
            duplicateOfTaskId: existingTask.id,
          }),
        ),
      ];
      await openReview(server);
      await click('Approve', card('Book the lab'));
      await act(async () =>
        dialog()!
          .querySelector<HTMLInputElement>(`input[value="${choice}"]`)!
          .click(),
      );
      await submit();
      const sent = server.bridge.reviewItem.mock.lastCall![1];
      expect(sent).toMatchObject({ action: 'approve', duplicate: choice });
      expect('dueAt' in sent ? sent.dueAt : null).toBe(
        choice === 'separate' ? deadlineFromDate('2026-12-26') : null,
      );
    },
  );

  it('asks how to approve a possible repeat and sends the choice', async () => {
    const server = makeServer('leader');
    const repeat = item({
      title: 'Book the lab',
      duplicateOfTaskId: existingTask.id,
    });
    server.state.queue = [entry(repeat)];
    await openReview(server);
    await click('Approve', card('Book the lab'));
    expect(server.bridge.reviewItem).not.toHaveBeenCalled();
    expect(dialog()?.textContent).toContain(
      '“Book the lab” may be the same as the open task “Book the usability lab”.',
    );
    const choices = [
      ...dialog()!.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
    ];
    expect(choices.map((choice) => [choice.value, choice.checked])).toEqual([
      ['link', true],
      ['separate', false],
    ]);
    await submit();
    expect(server.bridge.reviewItem).toHaveBeenCalledWith(
      repeat.id,
      expect.objectContaining({ action: 'approve', duplicate: 'link' }),
    );
    expect(text()).toContain('Approved and added to “Book the usability lab”.');
  });

  it.each([
    ['apply', 'Approved. “Book the usability lab” is now Completed.'],
    ['keep', 'Approved progress.'],
  ])(
    'asks whether a progress report updates its task and sends the choice (%s)',
    async (choice, notice) => {
      const server = makeServer('leader');
      const report = item({
        title: 'The lab is booked',
        typeKey: 'progress',
        progressOfTaskId: existingTask.id,
        suggestedTaskStatus: 'done',
      });
      server.state.queue = [entry(report)];
      await openReview(server);
      expect(card('The lab is booked').textContent).toContain(
        'May change the task “Book the usability lab” to Completed.',
      );
      await click('Approve', card('The lab is booked'));
      expect(server.bridge.reviewItem).not.toHaveBeenCalled();
      expect(dialog()?.textContent).toContain('It is To do now.');
      const choices = [
        ...dialog()!.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
      ];
      expect(choices.map((option) => [option.value, option.checked])).toEqual([
        ['apply', true],
        ['keep', false],
      ]);
      if (choice === 'keep') await act(async () => choices[1]!.click());
      await submit();
      expect(server.bridge.reviewItem).toHaveBeenCalledWith(
        report.id,
        expect.objectContaining({ action: 'approve', taskStatus: choice }),
      );
      expect(text()).toContain(notice);
    },
  );

  it('approves a progress report without a suggestion at once', async () => {
    const server = makeServer('leader');
    const report = item({ title: 'The lab is booked', typeKey: 'progress' });
    server.state.queue = [entry(report)];
    await openReview(server);
    await click('Approve', card('The lab is booked'));
    expect(dialog()).toBeNull();
    expect(server.bridge.reviewItem).toHaveBeenCalledOnce();
  });

  it('rejects with a reason and leaves the other suggestions', async () => {
    const server = makeServer('leader');
    const dropped = item({ title: 'Buy a new projector', typeKey: 'decision' });
    const kept = item({ title: 'Keep the lab booking', typeKey: 'agreement' });
    server.state.queue = [entry(dropped), entry(kept)];
    await openReview(server);
    await click('Reject', card('Buy a new projector'));
    await type(
      dialog()!.querySelector('textarea')!,
      '  Nobody agreed to this.  ',
    );
    await submit();
    expect(server.bridge.reviewItem).toHaveBeenCalledWith(
      dropped.id,
      expect.objectContaining({
        action: 'reject',
        expectedRevision: 1,
        reason: 'Nobody agreed to this.',
      }),
    );
    expect(
      cards().map((element) => element.querySelector('h3')?.textContent),
    ).toEqual(['Keep the lab booking']);
    expect(text()).toContain('Suggestion rejected.');
  });

  it('edits a task suggestion: owner, the meeting’s date and new evidence', async () => {
    const server = makeServer('leader');
    const suggestion = item({
      title: 'Review the survey',
      details: {
        ownerMention: 'Sara',
        deadline: '2026-12-26',
        deadlineText: 'by Friday',
        confidence: 0.7,
      },
      evidenceSegmentIds: [],
      warnings: ['missing_evidence', 'unclear_owner'],
    });
    server.state.queue = [entry(suggestion)];
    await openReview(server);
    await click('Edit', card('Review the survey'));

    const form = dialog()!;
    expect(form.textContent).toContain('The meeting said “Sara”.');
    const deadline = form.querySelector<HTMLInputElement>(
      'input[name="deadline"]',
    )!;
    expect(deadline.value).toBe('2026-12-26');
    expect(form.textContent).toContain(
      'From the meeting (“by Friday”). Saving sets it.',
    );
    await choose(
      form.querySelector<HTMLSelectElement>('select[name="owner"]')!,
      otherUserId,
    );
    // The transcript of the item's own job lists the lines to cite.
    expect(server.bridge.getMeetingResults).toHaveBeenCalledWith(meetingId);
    const options = () => [
      ...form.querySelectorAll<HTMLInputElement>(
        '.review-evidence-option input',
      ),
    ];
    expect(options()).toHaveLength(2);
    await click('Show more lines', form);
    expect(server.bridge.listTranscriptSegments).toHaveBeenCalledWith({
      meetingId,
      jobId,
      cursor: 'more',
    });
    expect(options()).toHaveLength(3);
    await act(async () => options()[1]!.click());
    expect(options()[1]!.getAttribute('aria-label')).toBe(
      'كريم فتحي at 20 seconds: سأراجع الاستبيان يوم الجمعة',
    );
    await submit();

    expect(server.bridge.reviewItem).toHaveBeenCalledWith(suggestion.id, {
      action: 'edit',
      expectedRevision: 1,
      title: 'Review the survey',
      details: {
        ownerMention: 'Sara',
        deadline: '2026-12-26',
        deadlineText: 'by Friday',
        confidence: 0.7,
        assigneeId: otherUserId,
        dueAt: deadlineFromDate('2026-12-26'),
      },
      evidenceSegmentIds: [lineId(2)],
      requestId: expect.any(String),
    });
    expect(dialog()).toBeNull();
    expect(text()).toContain('Suggestion saved.');
    // The saved item now has evidence, so it can be approved.
    expect(button('Approve', card('Review the survey'))?.disabled).toBe(false);
  });

  it('edits only the title of another type, and sends nothing unchanged', async () => {
    const server = makeServer('leader');
    const decision = item({
      title: 'Use Figma',
      typeKey: 'decision',
      details: { note: 'x' },
    });
    server.state.queue = [entry(decision)];
    await openReview(server);
    await click('Edit', card('Use Figma'));
    const form = dialog()!;
    expect(form.querySelector('select[name="owner"]')).toBeNull();
    expect(button('Save changes', form)?.disabled).toBe(true);
    await type(
      form.querySelector('input[name="title"]')!,
      'Use Figma for the mock-ups',
    );
    await submit();
    expect(server.bridge.reviewItem).toHaveBeenCalledWith(decision.id, {
      action: 'edit',
      expectedRevision: 1,
      title: 'Use Figma for the mock-ups',
      details: { note: 'x' },
      requestId: expect.any(String),
    });
  });

  it('refreshes and says so when a suggestion changed or was decided elsewhere', async () => {
    const server = makeServer('leader');
    const suggestion = item({ title: 'Plan the demo' });
    server.state.queue = [entry(suggestion)];
    await openReview(server);
    const reads = server.bridge.listReviewQueue.mock.calls.length;
    server.state.failNext = fail(
      'conflict',
      'review_already_decided',
      'Decided.',
    );
    server.state.queue = [];
    await click('Approve', card('Plan the demo'));
    expect(text()).toContain(
      'Someone already decided this suggestion. TraceMate refreshed the list.',
    );
    expect(server.bridge.listReviewQueue.mock.calls.length).toBeGreaterThan(
      reads,
    );
    expect(cards()).toHaveLength(0);
  });

  it('follows another reviewer’s decisions without pressing Refresh', async () => {
    const server = makeServer('leader');
    server.state.queue = [
      entry(item({ title: 'First' })),
      entry(item({ title: 'Second' })),
    ];
    await openReview(server);
    expect(reviewEntry()?.textContent).toBe('Insights2 waiting');
    server.state.queue = server.state.queue.slice(1);
    await server.emit({
      kind: 'signal',
      topic: 'reviews',
      projectId,
      meetingId: null,
    });
    expect(cards()).toHaveLength(1);
    expect(reviewEntry()?.textContent).toBe('Insights1 waiting');
    expect(tab('Review Queue').textContent).toBe('Review Queue1 waiting');
  });

  it('takes the reviewer’s sections away when the review access ends', async () => {
    const server = makeServer('member', { grant: true });
    server.state.queue = [entry(item({ title: 'Mine to review' }))];
    await openReview(server);
    expect(text()).toContain('Mine to review');
    server.state.grant = false;
    await server.emit({
      kind: 'signal',
      topic: 'members',
      projectId,
      meetingId: null,
    });
    expect(reviewEntry()?.textContent).toBe('Insights');
    expect(tabs().map((element) => element.textContent)).toEqual([
      'Decisions & Questions',
      'Issues',
    ]);
    expect(activeTab()?.textContent).toBe('Decisions & Questions');
    expect(text()).not.toContain('Mine to review');
  });

  it('gives a Member the approved items only, and never asks for the rest', async () => {
    const server = makeServer('member');
    server.state.approved = [
      approved(item({ typeKey: 'decision', title: 'استخدام Figma' })),
      approved(item({ typeKey: 'question', title: 'Who books the lab?' })),
      approved(
        item({
          typeKey: 'problem',
          title: 'The projector is broken',
          details: { severity: 'high' },
        }),
        null,
      ),
    ];
    await openReview(server);
    expect(tabs().map((element) => element.textContent)).toEqual([
      'Decisions & Questions',
      'Issues',
    ]);
    expect(cards()).toHaveLength(2);
    expect(card('Figma').querySelector('h3')?.getAttribute('dir')).toBe('rtl');
    expect(card('Figma').textContent).toContain('Approved by سارة أحمد · ');
    expect(card('Figma').textContent).toContain(
      'I will review the survey by Friday.',
    );
    expect(button('Approve')).toBeUndefined();

    await openTab('Issues');
    expect(cards()).toHaveLength(1);
    expect(card('projector').textContent).toContain('Severity: high');
    // No review was recorded, so nobody is named.
    expect(card('projector').textContent).not.toContain('Approved by');
    expect(
      server.bridge.listApprovedItems.mock.calls.map(([, input]) => input),
    ).toEqual([
      { types: ['decision', 'agreement', 'question'], cursor: null },
      { types: ['problem'], cursor: null },
    ]);
    expect(server.bridge.listRejectedItems).not.toHaveBeenCalled();
  });

  it('keeps the rejection history with who, when and why', async () => {
    const server = makeServer('leader');
    server.state.queue = [entry(item({ title: 'Off topic' }))];
    server.state.rejected = [
      rejected(item({ title: 'Old idea' }), 'خارج الموضوع'),
      rejected(item({ title: 'Unclear note' }), null),
    ];
    await openReview(server);
    await openTab('Rejected Items');
    expect(cards()).toHaveLength(2);
    expect(card('Old idea').textContent).toContain('Reason: خارج الموضوع');
    expect(card('Old idea').textContent).toContain('Rejected by سارة أحمد · ');
    expect(card('Unclear note').textContent).toContain('No reason was given.');

    // Rejected elsewhere: it appears without Refresh.
    server.state.rejected.unshift(rejected(item({ title: 'Just now' }), null));
    await server.emit({
      kind: 'signal',
      topic: 'reviews',
      projectId,
      meetingId: null,
    });
    expect(cards()).toHaveLength(3);
    // The queue is as it was.
    await openTab('Review Queue');
    expect(cards()).toHaveLength(1);
  });

  it('moves between the sections with the keyboard', async () => {
    await openReview(makeServer('leader'));
    const press = (key: string) =>
      act(async () => {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true }),
        );
      });
    activeTab()!.focus();
    const visited: (string | null | undefined)[] = [];
    for (const key of [
      'ArrowRight',
      'End',
      'ArrowRight',
      'ArrowLeft',
      'Home',
    ]) {
      await press(key);
      expect(document.activeElement).toBe(activeTab());
      visited.push(activeTab()?.textContent);
    }
    expect(visited).toEqual([
      'Decisions & Questions',
      'Rejected Items',
      'Review Queue',
      'Rejected Items',
      'Review Queue',
    ]);
    // One tab stop, and the panel names its tab.
    expect(tabs().filter((element) => element.tabIndex === 0)).toHaveLength(1);
    const panel = main().querySelector('[role=tabpanel]')!;
    expect(panel.getAttribute('aria-labelledby')).toBe(activeTab()?.id);
    expect(activeTab()?.getAttribute('aria-controls')).toBe(panel.id);
  });

  it('says what is missing when a section is empty or cannot be read', async () => {
    const server = makeServer('leader');
    await openReview(server);
    expect(text()).toContain('Nothing to review');
    await openTab('Issues');
    expect(text()).toContain('No issues yet');
    server.bridge.listRejectedItems.mockResolvedValueOnce(
      fail('network', undefined, 'Cannot reach the server.'),
    );
    await openTab('Rejected Items');
    expect(text()).toContain('Could not refresh rejected items');
    await click('Try again');
    expect(text()).toContain('No rejected items');
  });
});
