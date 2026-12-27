// @vitest-environment happy-dom

import type {
  AttendanceInterval,
  Meeting,
  MeetingRosterPage,
  OwnAttendance,
  ProcessingJob,
  MeetingSummary,
  ProjectRoleKey,
  TranscriptSegmentPage,
} from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DesktopError,
  DesktopResult,
  MeetingResults,
  SummaryLanguageInput,
  TranscriptPageInput,
} from '../src/bridge';
import {
  createAuthController,
  type ControlledBridge,
} from '../src/renderer/auth/auth-controller';
import { ResultsPage } from '../src/renderer/pages/ResultsPage';
import {
  meeting,
  otherParticipantId,
  ownParticipant,
  participantId,
  processingJob,
  project,
  rosterEntry,
  user,
  answeredAgreements,
} from './fakes/api';
import { segment, segmentId, summaryFixture } from './fakes/results';

const ok = <T,>(value: T): DesktopResult<T> => ({ ok: true, value });
const fail = (
  kind: DesktopError['kind'],
  message: string,
  code?: string,
): DesktopResult<never> => ({ ok: false, error: { kind, message, code } });

const ended = meeting({
  status: 'ended',
  endedAt: '2026-12-06T12:00:00.000Z',
});
const succeeded = processingJob({ status: 'succeeded', progressPercent: 100 });

/** Mona left once and came back; Omar stayed until the end (FEAT-09). */
const monaStays: AttendanceInterval[] = [
  {
    joinedAt: '2026-12-06T11:05:00.000Z',
    leftAt: '2026-12-06T11:20:00.000Z',
    leaveReason: 'left',
  },
  {
    joinedAt: '2026-12-06T11:30:00.000Z',
    leftAt: '2026-12-06T12:00:00.000Z',
    leaveReason: 'meeting_ended',
  },
];
const roster: MeetingRosterPage = {
  items: [
    rosterEntry({
      displayName: 'Mona Adel',
      present: false,
      intervals: monaStays,
    }),
    rosterEntry({
      userId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      participantId: otherParticipantId,
      displayName: 'Omar Hany',
      present: false,
      intervals: [
        {
          joinedAt: '2026-12-06T11:06:00.000Z',
          leftAt: '2026-12-06T12:00:00.000Z',
          leaveReason: 'meeting_ended',
        },
      ],
    }),
    // A member who never joined is not part of the attendance.
    rosterEntry({
      userId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      participantId: null,
      displayName: 'Sara Absent',
    }),
  ],
  nextCursor: null,
};

function ready(
  overrides: Partial<MeetingResults> = {},
  page: TranscriptSegmentPage = {
    items: [segment(0), segment(1), segment(2)],
    nextCursor: null,
  },
): MeetingResults {
  return {
    job: succeeded,
    summary: { status: 'ready', value: summaryFixture() },
    transcript: { status: 'ready', value: page },
    ...overrides,
  };
}

function fakeBridge(
  results: DesktopResult<MeetingResults> = ok(ready()),
  pages: Record<string, DesktopResult<TranscriptSegmentPage>> = {},
) {
  return {
    getAgreements: vi.fn(async () => ok(answeredAgreements)),
    getSession: vi.fn(async () => ({
      status: 'signed-in' as const,
      session: {
        user,
        expiresAt: '2090-01-01T00:00:00.000Z',
        remembered: true,
      },
    })),
    getMeeting: vi.fn(async () => ok(ended)),
    getMeetingResults: vi.fn(
      async (): Promise<DesktopResult<MeetingResults>> => results,
    ),
    setSummaryLanguage: vi.fn(
      async (
        input: SummaryLanguageInput,
      ): Promise<DesktopResult<MeetingSummary>> =>
        ok(summaryFixture({ languageTag: input.language, summary: 'ملخص' })),
    ),
    listTranscriptSegments: vi.fn(
      async (
        input: TranscriptPageInput,
      ): Promise<DesktopResult<TranscriptSegmentPage>> =>
        pages[input.cursor] ?? fail('network', 'offline'),
    ),
    getLatestProcessingJob: vi.fn(
      async (): Promise<DesktopResult<ProcessingJob | null>> => ok(succeeded),
    ),
    resumeProcessing: vi.fn(async (): Promise<DesktopResult<ProcessingJob>> =>
      ok(processingJob()),
    ),
    listMeetingRoster: vi.fn(
      async (): Promise<DesktopResult<MeetingRosterPage>> => ok(roster),
    ),
    getOwnAttendance: vi.fn(async (): Promise<DesktopResult<OwnAttendance>> =>
      ok({
        meetingStatus: 'ended',
        recordingStartedAt: null,
        participant: ownParticipant({ present: false, intervals: monaStays }),
      } as OwnAttendance),
    ),
  };
}

describe('meeting results screen', () => {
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
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.IS_REACT_ACT_ENVIRONMENT = undefined;
  });

  async function show(
    fake: ReturnType<typeof fakeBridge>,
    {
      role = 'member',
      shown = ended,
      onFinalize,
    }: {
      role?: ProjectRoleKey | null;
      shown?: Meeting;
      onFinalize?: (meeting: Meeting) => void;
    } = {},
  ) {
    fake.getMeeting.mockResolvedValue(
      ok(role === 'member' ? { ...shown, hostUserId: 'another-host' } : shown),
    );
    const controller = createAuthController(
      fake as unknown as ControlledBridge,
    );
    await controller.restore();
    await act(async () =>
      root.render(
        <ResultsPage
          controller={controller}
          summary={{ project: project(), role }}
          meeting={shown}
          onFinalize={onFinalize}
        />,
      ),
    );
  }

  const text = () => container.textContent ?? '';
  const button = (name: string) =>
    [...container.querySelectorAll('button')].find(
      (element) =>
        element.textContent?.trim() === name ||
        element.getAttribute('aria-label') === name,
    );
  const segments = () => [
    ...container.querySelectorAll<HTMLLIElement>('.results-segment'),
  ];

  const time = (value: string) =>
    new Intl.DateTimeFormat(undefined, { timeStyle: 'short' }).format(
      new Date(value),
    );
  const monaTimeline = `Joined ${time('2026-12-06T11:05:00.000Z')} · left ${time('2026-12-06T11:20:00.000Z')} · rejoined ${time('2026-12-06T11:30:00.000Z')}`;
  const attendanceSection = () =>
    container.querySelector('[aria-labelledby="results-attendance"]');

  it.each(['leader', 'co_leader'] as const)(
    'shows a %s when each participant joined and left (FEAT-09)',
    async (role) => {
      const fake = fakeBridge();
      await show(fake, {
        role,
        shown: { ...ended, hostUserId: 'another-host' },
      });
      expect(attendanceSection()?.querySelector('h2')?.textContent).toBe(
        'Attendance',
      );
      const rows = [...(attendanceSection()?.querySelectorAll('li') ?? [])].map(
        (row) => row.textContent,
      );
      expect(rows).toEqual([
        `Mona Adel${monaTimeline}`,
        `Omar HanyJoined ${time('2026-12-06T11:06:00.000Z')}`,
      ]);
      expect(fake.listMeetingRoster).toHaveBeenCalledWith(ended.id, null);
      expect(fake.getOwnAttendance).not.toHaveBeenCalled();
    },
  );

  it('shows a Member only their own joins and leaves (FEAT-09)', async () => {
    const fake = fakeBridge();
    await show(fake);
    expect(attendanceSection()?.querySelector('h2')?.textContent).toBe(
      'Your attendance',
    );
    expect(attendanceSection()?.textContent).toContain(monaTimeline);
    expect(attendanceSection()?.textContent).not.toContain('Omar');
    expect(fake.listMeetingRoster).not.toHaveBeenCalled();

    fake.getOwnAttendance.mockResolvedValue(
      ok({
        meetingStatus: 'ended',
        recordingStartedAt: null,
        participant: null,
      } as unknown as OwnAttendance),
    );
    await act(async () => root.unmount());
    root = createRoot(container);
    await show(fake);
    expect(attendanceSection()?.textContent).toContain(
      'You did not join this meeting.',
    );
  });

  it('shows the summary, key topics, next steps and the speaker-attributed transcript', async () => {
    await show(fakeBridge());

    expect(text()).toContain('Synthetic overview');
    expect(text()).toContain('AI-generated · English');
    expect(container.querySelector('h3')?.textContent).toBe('Key topics');
    expect(text()).toContain('Demo plan');
    expect(text()).toContain('Share the build (synthetic).');
    expect(text()).toContain('They are not tasks until they are reviewed.');
    expect(segments()).toHaveLength(3);
    const first = segments()[0]!;
    expect(first.querySelector('time')?.getAttribute('datetime')).toBe('PT0S');
    expect(first.querySelector('.results-speaker')?.textContent).toBe(
      'منى (تجريبي)',
    );
    // Evidence names the time once the cited segment is on screen.
    expect(button('0:04')?.getAttribute('aria-label')).toBe(
      'Show in transcript: Omar (synthetic) at 4 seconds, for “Demo plan”',
    );
    expect(text()).toContain('3 segments shown');
  });

  it('switches the summary language and leaves the transcript as it is (ADR 041)', async () => {
    const fake = fakeBridge();
    await show(fake);
    const group = container.querySelector('[aria-label="Summary language"]');
    expect(group?.querySelectorAll('button')).toHaveLength(2);
    expect(button('English')?.getAttribute('aria-pressed')).toBe('true');
    expect(button('Arabic')?.getAttribute('aria-pressed')).toBe('false');

    // The language on screen is not saved again.
    await act(async () => button('English')!.click());
    expect(fake.setSummaryLanguage).not.toHaveBeenCalled();

    await act(async () => button('Arabic')!.click());
    expect(fake.setSummaryLanguage).toHaveBeenCalledWith({
      meetingId: succeeded.meetingId,
      jobId: succeeded.id,
      language: 'ar',
    });
    expect(text()).toContain('AI-generated · Arabic');
    expect(container.querySelector('.results-overview')?.textContent).toBe(
      'ملخص',
    );
    expect(
      container.querySelector('.results-summary')?.getAttribute('lang'),
    ).toBe('ar');
    expect(button('Arabic')?.getAttribute('aria-pressed')).toBe('true');
    expect(fake.getMeetingResults).toHaveBeenCalledTimes(1);
    expect(segments()).toHaveLength(3);
  });

  it('keeps the summary on screen when the language cannot be saved', async () => {
    const fake = fakeBridge();
    fake.setSummaryLanguage.mockResolvedValue(
      fail('network', 'TraceMate cannot reach the server.'),
    );
    await show(fake);
    await act(async () => button('Arabic')!.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'TraceMate cannot reach the server.',
    );
    expect(text()).toContain('Synthetic overview');
    expect(button('English')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('offers no switch when the meeting has a summary in one language', async () => {
    await show(
      fakeBridge(
        ok(
          ready({
            summary: {
              status: 'ready',
              value: summaryFixture({ availableLanguages: ['en'] }),
            },
          }),
        ),
      ),
    );
    expect(container.querySelector('.results-language')).toBeNull();
    expect(text()).toContain('AI-generated · English');
  });

  it('lays out the summary by its language and each transcript line by its text', async () => {
    const lines = [
      segment(0, { text: 'سنراجع الخطة غداً', languageTag: 'ar' }),
      segment(1, { text: 'We review the plan tomorrow.', languageTag: 'en' }),
      segment(3, { text: 'نراجع the demo غداً', languageTag: null }),
      // The first word is English, but the sentence is Arabic.
      segment(4, { text: 'Omar هيراجع the demo بكرة.', languageTag: null }),
    ];
    await show(
      fakeBridge(
        ok(
          ready(
            {
              summary: {
                status: 'ready',
                value: summaryFixture({
                  summary: 'Omar سيراجع خطة العرض.',
                  languageTag: 'ar',
                }),
              },
            },
            { items: lines, nextCursor: null },
          ),
        ),
      ),
    );
    const texts = [
      ...container.querySelectorAll<HTMLParagraphElement>('.results-text'),
    ];
    expect(texts.map((element) => element.getAttribute('dir'))).toEqual([
      'rtl',
      'ltr',
      'rtl',
      'rtl',
    ]);
    expect(texts.map((element) => element.getAttribute('lang'))).toEqual([
      'ar',
      'en',
      null,
      null,
    ]);
    expect(
      container.querySelector('.results-summary')?.getAttribute('lang'),
    ).toBe('ar');
    expect(
      container.querySelector('.results-summary')?.getAttribute('dir'),
    ).toBe('rtl');
    // No line inside may go back to following its first word.
    expect(container.querySelector('.results-summary [dir="auto"]')).toBeNull();
    // The app's own English note keeps its word order.
    expect(
      container.querySelector('.results-summary .finalize-footnote bdi[dir]')
        ?.textContent,
    ).toContain('Next steps are suggestions');
    expect(text()).toContain('AI-generated · Arabic');
  });

  it('hides a repeated speaker name visually but keeps it for assistive technology', async () => {
    const lines = [
      segment(0, { participantId }),
      segment(2, { participantId }),
      segment(1, { participantId: otherParticipantId }),
    ];
    await show(fakeBridge(ok(ready({}, { items: lines, nextCursor: null }))));
    expect(segments().map((element) => element.dataset.turn)).toEqual([
      'start',
      'continued',
      'start',
    ]);
    expect(
      segments()[1]!
        .querySelector('.results-speaker')
        ?.classList.contains('results-visually-hidden'),
    ).toBe(true);
  });

  it('loads later transcript pages and stops when the server has no more', async () => {
    const fake = fakeBridge(
      ok(ready({}, { items: [segment(0)], nextCursor: 'p2' })),
      { p2: ok({ items: [segment(0), segment(1)], nextCursor: null }) },
    );
    await show(fake);
    expect(text()).toContain('1 segment shown · more available');

    await act(async () => button('Load more')!.click());

    expect(fake.listTranscriptSegments).toHaveBeenCalledWith({
      meetingId: succeeded.meetingId,
      jobId: succeeded.id,
      cursor: 'p2',
    });
    expect(segments()).toHaveLength(2);
    expect(button('Load more')).toBeUndefined();
    expect(text()).toContain('2 segments shown');
  });

  it('keeps shown segments when a later page fails and retries the same cursor', async () => {
    const pages: Record<string, DesktopResult<TranscriptSegmentPage>> = {
      p2: fail('network', 'TraceMate cannot reach the server.'),
    };
    const fake = fakeBridge(
      ok(ready({}, { items: [segment(0)], nextCursor: 'p2' })),
      pages,
    );
    await show(fake);
    await act(async () => button('Load more')!.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'TraceMate cannot reach the server.',
    );
    expect(segments()).toHaveLength(1);

    pages.p2 = ok({ items: [segment(1)], nextCursor: null });
    await act(async () => button('Try again')!.click());
    expect(fake.listTranscriptSegments).toHaveBeenCalledTimes(2);
    expect(segments()).toHaveLength(2);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('opens cited evidence on a later page, highlights it and returns to the summary', async () => {
    const fake = fakeBridge(
      ok(
        ready(
          {
            summary: {
              status: 'ready',
              value: summaryFixture({
                nextSteps: [
                  { text: 'Late step', evidenceSegmentIds: [segmentId(7)] },
                ],
              }),
            },
          },
          { items: [segment(0), segment(1)], nextCursor: 'p2' },
        ),
      ),
      {
        p2: ok({ items: [segment(2)], nextCursor: 'p3' }),
        p3: ok({ items: [segment(7)], nextCursor: null }),
      },
    );
    await show(fake);
    const source = button('Source 1')!;
    expect(source.getAttribute('aria-label')).toBe(
      'Show source 1 in transcript, for “Late step”',
    );

    await act(async () => source.click());

    expect(fake.listTranscriptSegments).toHaveBeenCalledTimes(2);
    const cited = container.querySelector<HTMLLIElement>('[data-highlighted]');
    expect(cited?.id).toBe(`results-segment-${segmentId(7)}`);
    expect(document.activeElement).toBe(cited);
    // The evidence button now names the time it points to.
    expect(button('0:28')).toBeDefined();

    await act(async () => button('Back to summary')!.click());
    expect(container.querySelector('[data-highlighted]')).toBeNull();
    expect(document.activeElement).toBe(button('0:28'));

    // The same source can be opened again.
    await act(async () => button('0:28')!.click());
    expect(document.activeElement).toBe(
      container.querySelector('[data-highlighted]'),
    );
    expect(fake.listTranscriptSegments).toHaveBeenCalledTimes(2);
  });

  it('says so when cited evidence is not in the transcript', async () => {
    const fake = fakeBridge(
      ok(
        ready({
          summary: {
            status: 'ready',
            value: summaryFixture({
              topics: [
                {
                  title: 'Gone',
                  summary: '',
                  evidenceSegmentIds: [segmentId(99)],
                },
              ],
              nextSteps: [],
            }),
          },
        }),
      ),
    );
    await show(fake);
    await act(async () => button('Source 1')!.click());
    expect(fake.listTranscriptSegments).not.toHaveBeenCalled();
    expect(
      container.querySelector('.results-evidence-notice')?.textContent,
    ).toBe('This source is not in the transcript of this job.');
  });

  it('states plainly that this server does not provide results yet', async () => {
    await show(
      fakeBridge(
        ok(
          ready({
            summary: { status: 'unavailable' },
            transcript: { status: 'unavailable' },
          }),
        ),
      ),
    );
    expect(text()).toContain(
      'This server does not provide meeting results yet',
    );
    expect(container.querySelector('.results-body')).toBeNull();
    expect(segments()).toHaveLength(0);
  });

  it('shows partial results with the failure and coverage warnings', async () => {
    await show(
      fakeBridge(
        ok(
          ready({
            job: processingJob({
              status: 'failed',
              inputCoverage: 'partial',
              omissions: [
                {
                  participantId: otherParticipantId,
                  sessionId: null,
                  reason: 'participant_omitted',
                },
              ],
              failure: {
                stage: 'summarizing',
                code: 'model_unavailable',
                message: 'The model did not answer.',
              },
            }),
            summary: { status: 'not-ready' },
          }),
        ),
      ),
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Processing failed while writing the summary',
    );
    expect(text()).toContain('Processed without 1 participant');
    expect(text()).toContain('Reason: left out by choice.');
    expect(text()).toContain(
      'Processing failed before the summary was produced.',
    );
    expect(segments()).toHaveLength(3);
  });

  it('lets only the Host retry a failed job, and then follows it', async () => {
    const failed = processingJob({
      status: 'failed',
      failure: {
        stage: 'summarizing',
        code: 'summary_failed',
        message: 'The model did not answer.',
      },
    });
    const results = ok(
      ready({ job: failed, summary: { status: 'not-ready' } }),
    );
    await show(fakeBridge(results));
    expect(text()).toContain('Processing failed while writing the summary');
    expect(button('Retry processing')).toBeUndefined();

    await act(() => root.unmount());
    root = createRoot(container);
    const fake = fakeBridge(results);
    await show(fake, { role: 'leader' });
    fake.getMeetingResults.mockResolvedValue(
      ok({
        job: processingJob({ status: 'summarizing' }),
        summary: null,
        transcript: null,
      }),
    );
    await act(async () => button('Retry processing')!.click());
    expect(fake.resumeProcessing).toHaveBeenCalledWith({
      meetingId: failed.meetingId,
      jobId: failed.id,
      requestId: expect.any(String),
    });
    expect(text()).toContain('Writing the summary');
    expect(button('Retry processing')).toBeUndefined();
  });

  it('shows incomplete coverage when audio was missing (FIX-04)', async () => {
    await show(
      fakeBridge(
        ok(
          ready({
            job: processingJob({
              status: 'succeeded',
              progressPercent: 100,
              inputCoverage: 'partial',
              partialInputs: [
                {
                  participantId: otherParticipantId,
                  sessionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
                  includedChunkCount: 3,
                  expectedChunkCount: 4,
                  missingSequenceRanges: [{ first: 1, last: 1 }],
                  missingIntervals: [
                    { startOffsetMs: 10_000, endOffsetMs: 20_000 },
                  ],
                },
              ],
            }),
          }),
        ),
      ),
    );
    expect(text()).toContain('Audio is missing for 1 participant');
    expect(text()).toContain('Parts of their audio never reached the server');
    expect(segments()).toHaveLength(3);
  });

  it('shows an empty transcript and an empty summary as such', async () => {
    await show(
      fakeBridge(
        ok(
          ready(
            {
              summary: {
                status: 'ready',
                value: summaryFixture({
                  summary: ' ',
                  topics: [],
                  nextSteps: [],
                }),
              },
            },
            { items: [], nextCursor: null },
          ),
        ),
      ),
    );
    expect(text()).toContain('No speech was transcribed');
    expect(text()).toContain('The summary is empty');
  });

  it('offers Finalize & process to managers when the meeting was never processed', async () => {
    const onFinalize = vi.fn();
    await show(fakeBridge(ok({ job: null, summary: null, transcript: null })), {
      role: 'leader',
      onFinalize,
    });
    expect(text()).toContain('This meeting has not been processed');
    await act(async () => button('Finalize & process')!.click());
    expect(onFinalize).toHaveBeenCalledWith(ended);
  });

  it('tells members who processes the meeting and offers them no action', async () => {
    await show(fakeBridge(ok({ job: null, summary: null, transcript: null })), {
      role: 'member',
      onFinalize: vi.fn(),
    });
    expect(text()).toContain(
      'Results appear here after the Host processes the meeting.',
    );
    expect(button('Finalize & process')).toBeUndefined();
  });

  it('follows a running job and reads the results once it finishes', async () => {
    vi.useFakeTimers();
    const running = processingJob({
      status: 'transcribing',
      progressPercent: 40,
    });
    const fake = fakeBridge(
      ok({ job: running, summary: null, transcript: null }),
    );
    await show(fake);
    expect(text()).toContain('Transcribing');
    expect(container.querySelector('progress')?.getAttribute('value')).toBe(
      '40',
    );
    expect(text()).toContain('This page updates on its own.');

    fake.getMeetingResults.mockResolvedValue(ok(ready()));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });

    expect(fake.getLatestProcessingJob).toHaveBeenCalled();
    expect(fake.getMeetingResults).toHaveBeenCalledTimes(2);
    expect(segments()).toHaveLength(3);
  });

  it('refuses without a retry when the role or meeting is not available', async () => {
    await show(
      fakeBridge(
        fail(
          'forbidden',
          'Your project role does not allow this.',
          'forbidden',
        ),
      ),
    );
    expect(text()).toContain('You cannot view these results');
    expect(button('Try again')).toBeUndefined();
  });

  it('retries a temporary failure', async () => {
    const fake = fakeBridge(
      fail('network', 'TraceMate cannot reach the server.'),
    );
    await show(fake);
    expect(text()).toContain('The results could not be loaded');
    fake.getMeetingResults.mockResolvedValue(ok(ready()));
    await act(async () => button('Try again')!.click());
    expect(segments()).toHaveLength(3);
  });

  it('shows a refused part next to the parts that loaded', async () => {
    await show(
      fakeBridge(
        ok(
          ready({
            summary: {
              status: 'failed',
              error: {
                kind: 'forbidden',
                message: 'Your project role does not allow this.',
              },
            },
          }),
        ),
      ),
    );
    expect(text()).toContain('Your project role cannot read the summary');
    expect(segments()).toHaveLength(3);
  });
});
