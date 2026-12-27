// @vitest-environment happy-dom

import type { ProcessingJob, ProjectRoleKey } from '@tracemate/contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DesktopError,
  DesktopResult,
  FinalizeOverview,
  RequestProcessingInput,
  ResumeProcessingInput,
} from '../src/bridge';
import {
  createAuthController,
  type ControlledBridge,
} from '../src/renderer/auth/auth-controller';
import { FinalizePage } from '../src/renderer/pages/FinalizePage';
import {
  completeEntry,
  coverage,
  incompleteEntry,
  meeting,
  missingEntry,
  otherParticipantId,
  otherSessionId,
  participantId,
  processingJob,
  project,
  thirdParticipantId,
  user,
  answeredAgreements,
} from './fakes/api';
import { deferred } from './fakes/deferred';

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
const names = {
  [participantId]: 'Mona Adel',
  [otherParticipantId]: 'Omar',
  [thirdParticipantId]: 'سارة',
};

function overview(overrides: Partial<FinalizeOverview> = {}): FinalizeOverview {
  return {
    coverage: coverage([completeEntry(), incompleteEntry(), missingEntry()]),
    names,
    latestJob: null,
    ...overrides,
  };
}

function fakeBridge(initial: FinalizeOverview = overview()) {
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
    getFinalizeOverview: vi.fn(
      async (): Promise<DesktopResult<FinalizeOverview>> => ok(initial),
    ),
    getLatestProcessingJob: vi.fn(
      async (): Promise<DesktopResult<ProcessingJob | null>> => ok(null),
    ),
    requestProcessing: vi.fn(
      async (
        input: RequestProcessingInput,
      ): Promise<DesktopResult<ProcessingJob>> =>
        ok(
          input.omitParticipantIds.length ||
            input.processAvailableParticipantIds.length
            ? processingJob({
                inputCoverage: 'partial',
                omissions: input.omitParticipantIds.map((id) => ({
                  participantId: id,
                  sessionId: null,
                  reason: 'no_audio' as const,
                })),
                partialInputs: input.processAvailableParticipantIds.map(
                  (id) => ({
                    participantId: id,
                    sessionId: otherSessionId,
                    includedChunkCount: 7,
                    expectedChunkCount: 10,
                    missingSequenceRanges: [
                      { first: 3, last: 4 },
                      { first: 9, last: 9 },
                    ],
                    missingIntervals: [
                      { startOffsetMs: 30_000, endOffsetMs: 50_000 },
                      { startOffsetMs: 90_000, endOffsetMs: null },
                    ],
                  }),
                ),
              })
            : processingJob(),
        ),
    ),
    resumeProcessing: vi.fn(
      async (
        input: ResumeProcessingInput,
      ): Promise<DesktopResult<ProcessingJob>> =>
        ok(
          processingJob({
            id: '99999999-9999-4999-8999-999999999999',
            previousJobId: input.jobId,
            rerunMode: 'resume_from_checkpoint',
            progressPercent: 90,
          }),
        ),
    ),
  };
}

describe('Finalize & process screen (Task 3.21)', () => {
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
    role: ProjectRoleKey | null = 'leader',
  ) {
    if (role === 'member')
      fake.getMeeting.mockResolvedValue(
        ok({ ...ended, hostUserId: 'another-host' }),
      );
    const controller = createAuthController(
      fake as unknown as ControlledBridge,
    );
    await controller.restore();
    await act(async () =>
      root.render(
        <FinalizePage
          controller={controller}
          summary={{ project: project(), role }}
          meeting={ended}
        />,
      ),
    );
    return controller;
  }

  const text = () => container.textContent ?? '';
  const dialog = () =>
    container.querySelector<HTMLDialogElement>('dialog[open]');
  const notice = () =>
    container.querySelector('.finalize-notice')?.textContent ?? '';

  function button(label: string, within: ParentNode = container) {
    const found = [
      ...within.querySelectorAll<HTMLButtonElement>('button'),
    ].find(
      (item) =>
        item.textContent?.trim() === label ||
        item.getAttribute('aria-label') === label,
    );
    if (!found) throw new Error(`Missing button ${label}`);
    return found;
  }

  function choice(label: string, name: string) {
    const radio = container.querySelector<HTMLInputElement>(
      `input[aria-label="${label}: ${name}"]`,
    );
    if (!radio) throw new Error(`No "${label}" choice for ${name}`);
    return radio;
  }
  const leaveOut = (name: string) => choice('Leave out of processing', name);
  const processAvailable = (name: string) =>
    choice('Process available audio', name);
  const wait = (name: string) => choice('Wait for remaining uploads', name);

  const primary = () => button('Finalize & process');

  async function click(element: HTMLElement) {
    await act(async () => element.click());
  }

  it('shows the server coverage per participant and session, outstanding first', async () => {
    await show(fakeBridge());
    const rows = [...container.querySelectorAll('.finalize-row')];
    expect(rows.map((row) => row.getAttribute('data-upload'))).toEqual([
      'missing',
      'incomplete',
      'complete',
    ]);
    expect(rows[0]?.textContent).toContain('سارة');
    expect(rows[0]?.textContent).toContain('No recording received');
    expect(rows[1]?.textContent).toContain(
      '7 of 10 chunks received · missing chunks 3–4, 9',
    );
    expect(rows[2]?.textContent).toContain('12 of 12 chunks received');
    expect(rows[2]?.querySelector('input')).toBeNull();
    expect(text()).toContain(
      '3 expected · 1 complete · 1 incomplete · 1 missing',
    );
    expect(notice()).toContain(
      '1 recording is missing and 1 recording is incomplete',
    );
    expect(primary().disabled).toBe(true);
    expect(text()).toContain('Decide about 2 more participants');
  });

  it('needs every outstanding participant chosen, then an acknowledgement', async () => {
    const fake = fakeBridge();
    await show(fake);

    await click(leaveOut('Omar'));
    expect(button('Finalize & process').disabled).toBe(true);
    expect(text()).toContain('Decide about 1 more participant');

    await click(leaveOut('سارة'));
    const process = button('Process without 2 participants');
    expect(process.disabled).toBe(false);
    expect(notice()).toContain('Ready without 2 participants');

    await click(process);
    expect(dialog()?.textContent).toContain('Process without 2 participants?');
    expect(dialog()?.textContent).toContain('Omar');
    expect(dialog()?.textContent).toContain('سارة');
    // The irreversible choice starts on Cancel.
    expect(document.activeElement?.textContent).toBe('Cancel');
    const confirm = button('Process without them', dialog()!);
    expect(confirm.disabled).toBe(true);
    await click(confirm);
    expect(fake.requestProcessing).not.toHaveBeenCalled();

    await click(
      dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!,
    );
    expect(confirm.disabled).toBe(false);
    await click(confirm);

    expect(fake.requestProcessing).toHaveBeenCalledTimes(1);
    const sent = fake.requestProcessing.mock.calls[0]![0];
    expect(new Set(sent.omitParticipantIds)).toEqual(
      new Set([otherParticipantId, thirdParticipantId]),
    );
    expect(sent.requestId).toMatch(/\S/u);
    expect(dialog()).toBeNull();
    expect(text()).toContain('Waiting for a processing worker');
    expect(text()).toContain('Processed without the participants below.');
    expect(text()).toContain('Omar');
  });

  it('asks for a lighter confirmation when every recording is in', async () => {
    const fake = fakeBridge(
      overview({ coverage: coverage([completeEntry()]) }),
    );
    await show(fake);
    expect(notice()).toContain('All expected recordings are in');
    expect(container.querySelector('.finalize-row input')).toBeNull();

    await click(primary());
    expect(dialog()?.textContent).toContain('Start processing?');
    expect(dialog()?.querySelector('input[type="checkbox"]')).toBeNull();
    await click(button('Start processing', dialog()!));
    expect(fake.requestProcessing).toHaveBeenCalledWith({
      meetingId: ended.id,
      omitParticipantIds: [],
      processAvailableParticipantIds: [],
      requestId: expect.any(String),
    });
    expect(text()).toContain('Every expected recording is included.');
  });

  it('offers three choices to each outstanding participant and waits by default (FIX-04)', async () => {
    await show(fakeBridge());
    for (const name of ['Omar', 'سارة']) {
      expect(wait(name).checked).toBe(true);
      expect(processAvailable(name).checked).toBe(false);
      expect(leaveOut(name).checked).toBe(false);
      expect(wait(name).type).toBe('radio');
    }
    // Omar has 7 of 10 chunks; nothing of سارة's reached the server.
    expect(processAvailable('Omar').disabled).toBe(false);
    const none = processAvailable('سارة');
    expect(none.disabled).toBe(true);
    expect(
      document.getElementById(none.getAttribute('aria-describedby')!)
        ?.textContent,
    ).toBe('No usable audio has reached the server to process.');
    expect(
      container.querySelector('.finalize-row[data-upload="complete"] input'),
    ).toBeNull();

    await click(processAvailable('Omar'));
    expect(text()).toContain('Decide about 1 more participant');
    // Back to waiting undoes the choice.
    await click(wait('Omar'));
    expect(text()).toContain('Decide about 2 more participants');
  });

  it('confirms processing the audio that arrived with counts and warnings (FIX-04)', async () => {
    const fake = fakeBridge();
    await show(fake);
    await click(processAvailable('Omar'));
    await click(leaveOut('سارة'));
    expect(notice()).toContain(
      'Ready with 1 incomplete recording and without 1 participant',
    );

    await click(button('Review and process'));
    const shown = dialog()!;
    expect(shown.textContent).toContain('Process incomplete recordings?');
    expect(shown.textContent).toContain('Processed with the audio received');
    expect(shown.textContent).toContain('7 of 10 chunks received · 3 missing');
    expect(shown.textContent).toContain('The missing parts stay missing');
    expect(shown.textContent).toContain('never joined');
    expect(shown.textContent).toContain(
      'Recordings that arrive later cannot be added to this job.',
    );
    expect(shown.textContent).toContain('Left out');
    expect(shown.textContent).toContain('سارة');
    expect(document.activeElement?.textContent).toBe('Cancel');
    const confirm = button('Process available audio', shown);
    expect(confirm.disabled).toBe(true);
    await click(
      shown.querySelector<HTMLInputElement>('input[type="checkbox"]')!,
    );
    await click(confirm);

    expect(fake.requestProcessing).toHaveBeenCalledTimes(1);
    expect(fake.requestProcessing.mock.calls[0]![0]).toMatchObject({
      omitParticipantIds: [thirdParticipantId],
      processAvailableParticipantIds: [otherParticipantId],
    });
    // The job says what it lacks.
    expect(text()).toContain('Processed with missing audio.');
    expect(text()).toContain(
      '7 of 10 chunks processed · no audio 0:30–0:50, from 1:30 to the end',
    );
    expect(text()).toContain('Processed without the participants below.');
  });

  it('sends one request for repeated clicks and reuses the key after a network failure', async () => {
    const fake = fakeBridge(
      overview({ coverage: coverage([completeEntry()]) }),
    );
    const slow = deferred<DesktopResult<ProcessingJob>>();
    fake.requestProcessing
      .mockResolvedValueOnce(
        fail('network', 'TraceMate cannot reach the server.'),
      )
      .mockImplementationOnce(() => slow.promise);
    await show(fake);
    await click(primary());

    await click(button('Start processing', dialog()!));
    expect(dialog()?.textContent).toContain(
      'TraceMate cannot reach the server.',
    );
    const retry = button('Try again', dialog()!);
    await act(async () => {
      retry.click();
      retry.click();
      retry.click();
    });
    expect(fake.requestProcessing).toHaveBeenCalledTimes(2);
    const [firstKey, secondKey] = fake.requestProcessing.mock.calls.map(
      ([input]) => input.requestId,
    );
    expect(secondKey).toBe(firstKey);
    // The dialog cannot be dismissed while the request is in flight.
    expect(retry.getAttribute('aria-busy')).toBe('true');

    await act(async () => slow.resolve(ok(processingJob())));
    expect(fake.requestProcessing).toHaveBeenCalledTimes(2);
    expect(dialog()).toBeNull();
  });

  it('uses a new key for a changed choice and re-reads coverage after a refusal', async () => {
    const fake = fakeBridge(
      overview({ coverage: coverage([completeEntry(), incompleteEntry()]) }),
    );
    fake.requestProcessing.mockResolvedValueOnce(
      fail(
        'conflict',
        'Someone you chose to leave out is no longer missing or incomplete.',
        'invalid_omission',
      ),
    );
    await show(fake);
    // Omar's upload completes after the first read.
    fake.getFinalizeOverview.mockResolvedValue(
      ok(
        overview({
          coverage: coverage([
            completeEntry(),
            completeEntry(otherParticipantId, otherSessionId),
          ]),
        }),
      ),
    );

    await click(leaveOut('Omar'));
    await click(button('Process without 1 participant'));
    await click(dialog()!.querySelector<HTMLInputElement>('input')!);
    await click(button('Process without them', dialog()!));

    expect(fake.getFinalizeOverview).toHaveBeenCalledTimes(2);
    expect(dialog()).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'no longer missing or incomplete',
    );
    // The completed participant drops out of the choice by itself.
    expect(notice()).toContain('All expected recordings are in');

    await click(primary());
    await click(button('Start processing', dialog()!));
    const [first, second] = fake.requestProcessing.mock.calls.map(
      ([input]) => input,
    );
    expect(first?.omitParticipantIds).toEqual([otherParticipantId]);
    expect(second?.omitParticipantIds).toEqual([]);
    expect(second?.requestId).not.toBe(first?.requestId);
  });

  it('names who joined without recorded audio, apart from what is missing', async () => {
    const fake = fakeBridge(
      overview({
        coverage: {
          ...coverage([completeEntry()]),
          noAudioParticipantIds: [thirdParticipantId],
        },
      }),
    );
    await show(fake);
    expect(notice()).toContain('All expected recordings are in');
    expect(text()).toContain('1 expected · 1 complete');
    expect(text()).not.toContain('missing ·');
    // Not a row to decide about, and not an error.
    expect(container.querySelectorAll('.finalize-row')).toHaveLength(1);
    const silent = container.querySelector(
      '[aria-labelledby=finalize-silent]',
    )!;
    expect(silent.textContent).toContain('سارة');
    expect(silent.textContent).toContain('no recording is missing');
    await click(primary());
    await click(button('Start processing', dialog()!));
    expect(fake.requestProcessing).toHaveBeenCalledWith(
      expect.objectContaining({ omitParticipantIds: [] }),
    );
  });

  it('says that nothing was recorded when everyone stayed muted', async () => {
    await show(
      fakeBridge(
        overview({
          coverage: {
            ...coverage([]),
            noAudioParticipantIds: [participantId],
          },
        }),
      ),
    );
    expect(notice()).toContain('No audio was recorded');
    expect(text()).toContain('Mona Adel');
    expect(() => primary()).toThrow();
  });

  it('explains a meeting that has not ended and a meeting nobody agreed to record', async () => {
    await show(
      fakeBridge(
        overview({ coverage: coverage([completeEntry()], 'in_progress') }),
      ),
    );
    expect(notice()).toContain('The meeting has not ended');
    expect(text()).not.toContain('Leave out of processing');
    expect(() => primary()).toThrow();
    await act(() => root.unmount());

    root = createRoot(container);
    await show(fakeBridge(overview({ coverage: coverage([]), names: {} })));
    expect(notice()).toContain('No recordings to process');
    expect(container.querySelector('.finalize-row')).toBeNull();
    await act(() => root.unmount());

    root = createRoot(container);
    await show(fakeBridge(overview({ coverage: coverage([missingEntry()]) })));
    expect(notice()).toContain('No complete recording yet');
    expect(text()).not.toContain('Leave out of processing');
    expect(primary().disabled).toBe(true);
  });

  it('names only expected participants, with a fallback for an unknown name', async () => {
    await show(
      fakeBridge(
        overview({
          coverage: coverage([completeEntry(), missingEntry()]),
          names: { [participantId]: 'Mona Adel' },
        }),
      ),
    );
    const rows = [...container.querySelectorAll('.finalize-name')].map(
      (row) => row.textContent,
    );
    expect(rows).toEqual(['Participant', 'Mona Adel']);
  });

  it('shows nothing to choose for a role that cannot finalize', async () => {
    const fake = fakeBridge();
    await show(fake, 'member');
    expect(text()).toContain(
      'Only the current Meeting Host can finalize this meeting',
    );
    expect(fake.getFinalizeOverview).not.toHaveBeenCalled();
  });

  it('shows the server refusal for a role change and offers a retry for a network failure', async () => {
    const forbidden = fakeBridge();
    forbidden.getFinalizeOverview.mockResolvedValue(
      fail('forbidden', 'Your project role does not allow this.', 'forbidden'),
    );
    await show(forbidden);
    expect(text()).toContain('Your project role does not allow this.');
    expect(() => button('Try again')).toThrow();
    await act(() => root.unmount());

    root = createRoot(container);
    const offline = fakeBridge();
    offline.getFinalizeOverview.mockResolvedValueOnce(
      fail('network', 'TraceMate cannot reach the server.'),
    );
    await show(offline);
    await click(button('Try again'));
    expect(container.querySelectorAll('.finalize-row')).toHaveLength(3);
  });

  it('follows progress until the job finishes and lists what was left out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fake = fakeBridge(
      overview({
        latestJob: processingJob({
          status: 'transcribing',
          progressPercent: 35,
          inputCoverage: 'partial',
          omissions: [
            {
              participantId: otherParticipantId,
              sessionId: otherSessionId,
              reason: 'missing_chunks',
            },
            {
              participantId: thirdParticipantId,
              sessionId: null,
              reason: 'some_future_reason' as never,
            },
          ],
        }),
      }),
    );
    await show(fake);

    expect(container.querySelector('.finalize-row')).toBeNull();
    expect(() => button('Finalize & process')).toThrow();
    expect(container.querySelector('progress')?.getAttribute('value')).toBe(
      '35',
    );
    const steps = () =>
      [...container.querySelectorAll('.finalize-steps li')].map((step) =>
        step.getAttribute('data-state'),
      );
    expect(steps()).toEqual([
      'done',
      'current',
      'waiting',
      'waiting',
      'waiting',
      'waiting',
    ]);
    expect(text()).toContain('Omar');
    expect(text()).toContain('missing chunks');
    expect(text()).toContain('سارة');
    expect(text()).toContain('left out');

    fake.getLatestProcessingJob
      .mockResolvedValueOnce(fail('network', 'offline'))
      .mockResolvedValueOnce(
        ok(processingJob({ status: 'extracting', progressPercent: 70 })),
      )
      .mockResolvedValueOnce(
        ok(processingJob({ status: 'succeeded', progressPercent: 100 })),
      );

    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(text()).toContain('Showing the last known progress');
    // One failure doubles the wait.
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(fake.getLatestProcessingJob).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(container.querySelector('progress')?.getAttribute('value')).toBe(
      '70',
    );
    expect(text()).not.toContain('Showing the last known progress');
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(text()).toContain('Processing complete');
    expect(container.querySelector('progress')).toBeNull();
    expect(steps().every((state) => state === 'done')).toBe(true);

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(fake.getLatestProcessingJob).toHaveBeenCalledTimes(3);
  });

  it('offers the results once the job has finished, and not before', async () => {
    const onResults = vi.fn();
    const render = async (job: ProcessingJob) => {
      const controller = createAuthController(
        fakeBridge(overview({ latestJob: job })) as unknown as ControlledBridge,
      );
      await controller.restore();
      await act(async () =>
        root.render(
          <FinalizePage
            key={job.status}
            controller={controller}
            summary={{ project: project(), role: 'leader' }}
            meeting={ended}
            onResults={onResults}
          />,
        ),
      );
    };
    const viewResults = () =>
      [...container.querySelectorAll('button')].find(
        (item) => item.textContent === 'View results',
      );

    await render(processingJob({ status: 'transcribing' }));
    expect(viewResults()).toBeUndefined();

    await render(processingJob({ status: 'succeeded', progressPercent: 100 }));
    await act(async () => viewResults()!.click());
    expect(onResults).toHaveBeenCalledWith(ended);
  });

  it('shows a failed stage with its message and stops reading', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fake = fakeBridge(
      overview({
        latestJob: processingJob({
          status: 'failed',
          progressPercent: 40,
          failure: {
            stage: 'extracting',
            code: 'extraction_failed',
            message: 'The extraction worker stopped.',
          },
        }),
      }),
    );
    await show(fake);
    expect(text()).toContain('Processing failed');
    expect(text()).toContain('Failed while extracting items');
    expect(text()).toContain('The extraction worker stopped.');
    expect(text()).toContain('Retrying keeps the saved transcript');
    const states = [...container.querySelectorAll('.finalize-steps li')].map(
      (step) => step.getAttribute('data-state'),
    );
    expect(states.slice(0, 4)).toEqual(['done', 'done', 'done', 'failed']);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(fake.getLatestProcessingJob).not.toHaveBeenCalled();
  });

  const failedJob = () =>
    processingJob({
      status: 'failed',
      progressPercent: 80,
      failure: {
        stage: 'summarizing',
        code: 'summary_failed',
        message: 'The summary could not be written.',
      },
    });
  const retryButton = () =>
    [...container.querySelectorAll('button')].find((item) =>
      item.textContent?.includes('Retry processing'),
    );

  it('retries a failed job once and follows the new one', async () => {
    const fake = fakeBridge(overview({ latestJob: failedJob() }));
    await show(fake);
    await act(async () => {
      retryButton()!.click();
      retryButton()!.click();
    });
    expect(fake.resumeProcessing).toHaveBeenCalledTimes(1);
    expect(fake.resumeProcessing).toHaveBeenCalledWith({
      meetingId: failedJob().meetingId,
      jobId: failedJob().id,
      requestId: expect.any(String),
    });
    expect(text()).toContain('Waiting for a processing worker');
    expect(container.querySelector('progress')?.getAttribute('value')).toBe(
      '90',
    );
    expect(retryButton()).toBeUndefined();
  });

  it('keeps the key while the outcome of a retry is unknown', async () => {
    const fake = fakeBridge(overview({ latestJob: failedJob() }));
    fake.resumeProcessing
      .mockResolvedValueOnce(fail('network', 'Offline.'))
      .mockResolvedValueOnce(fail('forbidden', 'Not the Host.'));
    await show(fake);
    await act(async () => retryButton()!.click());
    expect(text()).toContain('Offline.');
    await act(async () => retryButton()!.click());
    expect(text()).toContain('Not the Host.');
    await act(async () => retryButton()!.click());
    const [first, second, third] = fake.resumeProcessing.mock.calls.map(
      ([input]) => input.requestId,
    );
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it('reads the page again when the job was already replaced', async () => {
    const fake = fakeBridge(overview({ latestJob: failedJob() }));
    fake.resumeProcessing.mockResolvedValueOnce(
      fail('conflict', 'Replaced.', 'job_superseded'),
    );
    await show(fake);
    fake.getFinalizeOverview.mockResolvedValue(
      ok(
        overview({
          latestJob: processingJob({
            id: '99999999-9999-4999-8999-999999999999',
            status: 'summarizing',
          }),
        }),
      ),
    );
    await act(async () => retryButton()!.click());
    expect(fake.getFinalizeOverview).toHaveBeenCalledTimes(2);
    expect(text()).toContain('Writing the summary');
    expect(retryButton()).toBeUndefined();
  });

  it('stops reading progress when access is lost', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fake = fakeBridge(overview({ latestJob: processingJob() }));
    fake.getLatestProcessingJob.mockResolvedValue(
      fail('forbidden', 'Your project role does not allow this.'),
    );
    await show(fake);
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(text()).toContain('Your project role does not allow this.');
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(fake.getLatestProcessingJob).toHaveBeenCalledTimes(1);
  });
});
