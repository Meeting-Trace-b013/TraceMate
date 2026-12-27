// @vitest-environment happy-dom

import type { Meeting, ProcessingJob, Task } from '@tracemate/contracts';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DesktopResult } from '../src/bridge';
import type { RealtimeSignal, RealtimeTopic } from '../src/realtime';
import type { RecorderStatus } from '../src/recorder';
import { App } from '../src/renderer/pages/App';
import {
  answeredAgreements,
  completeEntry,
  coverage,
  meeting,
  ownParticipant,
  processingJob,
  project,
  projectId,
  user,
} from './fakes/api';

/** What the pages tell BLIP. The real provider is tested in companion.test. */
const told = vi.hoisted(() => ({
  holding: new Set<string>(),
  moments: [] as { type: string }[],
  anchors: new Map<string, Element>(),
}));

vi.mock('../src/renderer/companion/CompanionProvider', async () => {
  const { CompanionContext } = await import('../src/renderer/companion/link');
  const link = {
    hold(condition: string) {
      told.holding.add(condition);
      return () => told.holding.delete(condition);
    },
    announce: (moment: { type: string }) => void told.moments.push(moment),
    register(name: string, element: Element) {
      told.anchors.set(name, element);
      return () => {
        if (told.anchors.get(name) === element) told.anchors.delete(name);
      };
    },
  };
  return {
    CompanionProvider: ({ children }: { children: ReactNode }) => (
      <CompanionContext value={link}>{children}</CompanionContext>
    ),
  };
});

const recorder = vi.hoisted(() => ({
  set: null as null | ((phase: RecorderStatus) => void),
}));

vi.mock('../src/renderer/hooks/useRecorder', async () => {
  const { useEffect, useState } = await import('react');
  const { initialRecorderViewState } =
    await import('../src/renderer/audio/recorder-controller');
  return {
    useRecorder: () => {
      const [phase, setPhase] = useState<RecorderStatus>('idle');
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

const ok = <T,>(value: T): DesktopResult<T> => ({ ok: true, value });
const page = <T,>(items: T[]) => ok({ items, nextCursor: null });
const never = () => () => undefined;

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  projectId,
  sourceItemId: null,
  sourceMeetingId: null,
  evidenceSegmentIds: [],
  title: `Task ${id}`,
  description: null,
  assigneeId: user.id,
  dueAt: null,
  status: 'todo',
  priority: null,
  overdue: false,
  revision: 1,
  ...over,
});

describe('what the app tells BLIP (FE-10)', () => {
  let container: HTMLDivElement;
  let root: Root;
  const listeners = new Set<(signal: RealtimeSignal) => void>();
  const server = {
    meetings: [] as Meeting[],
    tasks: [] as Task[],
    reviews: 0,
    job: null as ProcessingJob | null,
  };

  const bridge = () => ({
    getSession: async () => ({
      status: 'signed-in',
      session: {
        user,
        expiresAt: '2090-01-01T00:00:00.000Z',
        remembered: true,
      },
    }),
    getAgreements: async () => ok(answeredAgreements),
    checkBackend: async () => ({ status: 'connected', version: '0.1.0' }),
    listProjects: async () => page([{ project: project(), role: 'leader' }]),
    getProjectSummary: async () => ok({ project: project(), role: 'leader' }),
    listProjectMembers: async () => page([]),
    listMeetings: async () => page(server.meetings),
    getMeeting: async () => ok(server.meetings[0]),
    listReviewQueue: async () =>
      page(Array.from({ length: server.reviews }, (_, id) => ({ id }))),
    listTasks: async () => page(server.tasks),
    updateTask: async (id: string, change: Partial<Task>) => {
      const index = server.tasks.findIndex((one) => one.id === id);
      const changed = {
        ...server.tasks[index]!,
        status: change.status!,
        revision: 2,
      };
      server.tasks[index] = changed;
      return ok(changed);
    },
    getRecordingConsent: async () =>
      ok({
        status: {
          noticeVersion: 'recording-v2',
          state: 'consented',
          decidedAt: null,
        },
        withdrawalPending: false,
      }),
    getOwnAttendance: async () =>
      ok({
        participant: ownParticipant({ consentState: 'granted' }),
        meetingStatus: server.meetings[0]!.status,
        recordingStartedAt: '2026-01-01T00:00:00.000Z',
      }),
    enableMicrophone: () => new Promise(() => undefined),
    disableMicrophone: async () => ok(null),
    recordAgain: async () => ok(null),
    privacyStop: async () => undefined,
    onMicrophoneAuthorizationLost: never,
    onRecordingPolicyChanged: never,
    getRecordingPolicy: async () => null,
    getUploadStatus: async () => ({ ok: false }),
    onUploadStatusChanged: never,
    reportNetworkOnline: async () => undefined,
    getInterruptedRecordings: async () => ok([]),
    watchLiveStatus: async () => ok(null),
    unwatchLiveStatus: async () => ok(null),
    onLiveStatusChanged: never,
    getFinalizeOverview: async () =>
      ok({
        coverage: coverage([completeEntry()]),
        names: {},
        latestJob: server.job,
      }),
    getLatestProcessingJob: async () => ok(server.job),
    onRealtimeSignal: (listener: (signal: RealtimeSignal) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });

  const settle = () => act(() => vi.advanceTimersByTimeAsync(0));

  async function emit(topic: RealtimeTopic) {
    await act(async () => {
      for (const listener of [...listeners])
        listener({ kind: 'signal', topic, projectId: null, meetingId: null });
      await vi.advanceTimersByTimeAsync(3_000);
    });
  }

  function find(label: string, scope: ParentNode = document) {
    const found = [...scope.querySelectorAll<HTMLElement>('button')].find(
      (one) =>
        (one.getAttribute('aria-label') ?? one.textContent)!
          .trim()
          .startsWith(label),
    );
    if (!found) throw new Error(`Missing button ${label}`);
    return found;
  }

  async function click(label: string, scope?: ParentNode) {
    await act(async () => find(label, scope).click());
    await settle();
  }

  async function open() {
    vi.stubGlobal('traceMate', bridge());
    await act(async () => root.render(<App />));
    await settle();
    await click('Graduation project');
  }

  const types = () => told.moments.map(({ type }) => type);

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-12-06T12:00:00.000Z') });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    told.holding.clear();
    told.moments.length = 0;
    told.anchors.clear();
    listeners.clear();
    Object.assign(server, {
      meetings: [meeting()],
      tasks: [],
      reviews: 0,
      job: null,
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  it('reports each opened page and offers the meeting cards', async () => {
    await open();
    expect(told.moments).toEqual([{ type: 'page-opened', page: 'meetings' }]);
    expect(told.anchors.has(`card:meeting:${meeting().id}`)).toBe(true);
    expect(told.anchors.has('wall:sidebar')).toBe(true);
    await click('Tasks');
    expect(told.moments.at(-1)).toEqual({ type: 'page-opened', page: 'tasks' });
    expect(told.anchors.has(`card:meeting:${meeting().id}`)).toBe(false);
  });

  it('reports a joined meeting, its recording and a pause', async () => {
    await open();
    await click('Join');
    expect([...told.holding]).toEqual(['in-meeting']);
    await act(async () => recorder.set?.('recording'));
    expect([...told.holding].sort()).toEqual(['in-meeting', 'recording']);
    await act(async () => recorder.set?.('paused'));
    expect([...told.holding].sort()).toEqual([
      'in-meeting',
      'recording-paused',
    ]);
    await act(async () => recorder.set?.('idle'));
    expect([...told.holding]).toEqual(['in-meeting']);
  });

  it('reports the end of the meeting once, and not one that was over', async () => {
    await open();
    await click('Join');
    server.meetings = [
      meeting({ status: 'ended', endedAt: '2026-12-06T12:30:00.000Z' }),
    ];
    await emit('meetings');
    expect(types().filter((type) => type === 'meeting-ended')).toHaveLength(1);
    expect(told.holding.has('in-meeting')).toBe(false);
    await emit('meetings');
    expect(types().filter((type) => type === 'meeting-ended')).toHaveLength(1);

    told.moments.length = 0;
    await click('Projects');
    await click('Graduation project');
    await click(meeting().title);
    expect(types()).not.toContain('meeting-ended');
  });

  it('reports waiting reviews until none are left', async () => {
    server.reviews = 2;
    await open();
    expect(told.holding.has('review-pending')).toBe(true);
    expect(told.anchors.get('nav:insights')?.textContent).toContain('Insights');
    // The hidden copy of the menu is not something to point at.
    expect(
      told.anchors.get('nav:insights')?.closest('[aria-hidden="true"]'),
    ).toBeNull();
    server.reviews = 0;
    await emit('reviews');
    expect(told.holding.has('review-pending')).toBe(false);
  });

  it('reports a task this person finished, and no other change', async () => {
    server.tasks = [task('one'), task('two')];
    await open();
    await click('Tasks');
    const change = async (title: string, status: string) => {
      await click(`Change status of ${title}`);
      const dialog = document.querySelector('dialog[open]')!;
      const radio = dialog.querySelector<HTMLInputElement>(
        `input[value="${status}"]`,
      )!;
      await act(async () => radio.click());
      await act(async () => dialog.querySelector('form')!.requestSubmit());
      await settle();
    };
    await change('Task one', 'in_progress');
    expect(types()).not.toContain('task-completed');
    await change('Task two', 'done');
    expect(told.moments.at(-1)).toEqual({
      type: 'task-completed',
      anchor: 'card:task:two',
    });
    expect(told.anchors.has('card:task:two')).toBe(true);

    // A teammate's change arrives by itself, and is not this person's news.
    told.moments.length = 0;
    server.tasks[0] = { ...server.tasks[0]!, status: 'done', revision: 3 };
    await emit('tasks');
    expect(told.moments).toEqual([]);
  });

  it.each([
    ['succeeded', 'results-ready'],
    ['failed', 'processing-failed'],
  ] as const)(
    'reports running AI processing, then that it %s',
    async (status, moment) => {
      server.meetings = [
        meeting({ status: 'ended', endedAt: '2026-12-06T11:30:00.000Z' }),
      ];
      server.job = processingJob({ status: 'transcribing' });
      await open();
      await click('Finalize');
      expect(told.holding.has('processing')).toBe(true);
      expect(types()).not.toContain(moment);
      server.job = processingJob({ status });
      await emit('processing');
      expect(told.holding.has('processing')).toBe(false);
      expect(types().filter((type) => type === moment)).toHaveLength(1);
    },
  );

  it('opens App settings from the account menu, for this computer', async () => {
    await open();
    await click('App settings');
    expect(container.querySelector('h1')?.textContent).toBe('App settings');
    expect(container.querySelector('h2')?.textContent).toBe('Companion');
    expect(told.moments.at(-1)).toEqual({
      type: 'page-opened',
      page: 'app-settings',
    });
  });
});
