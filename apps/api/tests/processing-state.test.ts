import { describe, expect, it } from 'vitest';
import {
  carriedStages,
  heartbeatAdviceSeconds,
  isLeaseLive,
  leaseExpiry,
  nextStage,
  processingStages,
  progressFor,
  progressOfCompleted,
  stageWeights,
  storedStages,
  transition,
  type JobEvent,
  type JobState,
  type Transition,
} from '../src/modules/processing/state.js';

const queued: JobState = {
  status: 'queued',
  currentStage: null,
  completedStages: [],
  progressPercent: 0,
  attemptCount: 1,
};

/** Applies events in order and returns the last state. Rejections fail the test. */
function run(start: JobState, ...events: JobEvent[]): JobState {
  let state = start;
  for (const event of events) {
    const result = transition(state, event);
    if (result.kind === 'rejected')
      throw new Error(`${event.type} rejected: ${result.code}`);
    state = result.state;
  }
  return state;
}

function rejection(result: Transition) {
  if (result.kind !== 'rejected') throw new Error('Expected a rejection.');
  return result.code;
}

describe('stage weights and progress', () => {
  it('adds up to exactly 100 and follows the fixed stage order', () => {
    expect(processingStages).toEqual([
      'preparing',
      'transcribing',
      'synchronizing',
      'extracting',
      'summarizing',
      'validating',
    ]);
    expect(
      processingStages.reduce((sum, stage) => sum + stageWeights[stage], 0),
    ).toBe(100);
    expect(stageWeights).toEqual({
      preparing: 5,
      transcribing: 45,
      synchronizing: 10,
      extracting: 25,
      summarizing: 10,
      validating: 5,
    });
  });

  it('measures progress inside a stage from the stage start', () => {
    expect(progressFor('preparing', 0)).toBe(0);
    expect(progressFor('transcribing', 0)).toBe(5);
    expect(progressFor('transcribing', 0.5)).toBe(27);
    expect(progressFor('transcribing', 1)).toBe(50);
    expect(progressFor('extracting', 0.2)).toBe(65);
  });

  it('clamps a bad fraction and never shows 100 before the job succeeds', () => {
    expect(progressFor('transcribing', -3)).toBe(5);
    expect(progressFor('transcribing', 7)).toBe(50);
    expect(progressFor('transcribing', Number.NaN)).toBe(5);
    expect(progressFor('validating', 1)).toBe(99);
    expect(progressOfCompleted([...processingStages])).toBe(99);
    expect(progressOfCompleted(['preparing', 'transcribing'])).toBe(50);
  });
});

describe('the happy path', () => {
  it('runs every stage in order and ends succeeded at 100', () => {
    let state = queued;
    const seen: number[] = [];
    for (const stage of processingStages) {
      state = run(
        state,
        { type: 'start_stage', stage },
        { type: 'report_progress', stage, fraction: 0.5 },
        { type: 'complete_stage', stage },
      );
      expect(state.status).toBe(stage);
      expect(state.currentStage).toBe(stage);
      seen.push(state.progressPercent);
    }
    expect(seen).toEqual([5, 50, 60, 85, 95, 99]);
    state = run(state, { type: 'complete_job' });
    expect(state).toMatchObject({
      status: 'succeeded',
      currentStage: null,
      progressPercent: 100,
    });
  });

  it('refuses to complete the job before every stage is complete', () => {
    const state = run(queued, { type: 'start_stage', stage: 'preparing' });
    expect(rejection(transition(state, { type: 'complete_job' }))).toBe(
      'stages_incomplete',
    );
  });
});

describe('stage order and repeats', () => {
  it('refuses a stage that skips ahead and one that is already complete', () => {
    expect(
      rejection(
        transition(queued, { type: 'start_stage', stage: 'transcribing' }),
      ),
    ).toBe('stage_out_of_order');
    const done = run(
      queued,
      { type: 'start_stage', stage: 'preparing' },
      { type: 'complete_stage', stage: 'preparing' },
    );
    expect(
      rejection(transition(done, { type: 'start_stage', stage: 'preparing' })),
    ).toBe('stage_already_completed');
  });

  it('treats a repeated start, progress and complete as no change', () => {
    const started = run(queued, { type: 'start_stage', stage: 'preparing' });
    expect(
      transition(started, { type: 'start_stage', stage: 'preparing' }).kind,
    ).toBe('unchanged');
    const reported = run(started, {
      type: 'report_progress',
      stage: 'preparing',
      fraction: 0.5,
    });
    expect(
      transition(reported, {
        type: 'report_progress',
        stage: 'preparing',
        fraction: 0.5,
      }).kind,
    ).toBe('unchanged');
    const completed = run(reported, {
      type: 'complete_stage',
      stage: 'preparing',
    });
    expect(
      transition(completed, { type: 'complete_stage', stage: 'preparing' })
        .kind,
    ).toBe('unchanged');
  });

  it('refuses progress or completion for a stage that is not running', () => {
    expect(
      rejection(
        transition(queued, {
          type: 'report_progress',
          stage: 'preparing',
          fraction: 0.1,
        }),
      ),
    ).toBe('stage_not_running');
    expect(
      rejection(
        transition(queued, { type: 'complete_stage', stage: 'preparing' }),
      ),
    ).toBe('stage_not_running');
  });

  it('never lets progress go backwards, whatever the call order', () => {
    let state = run(
      queued,
      { type: 'start_stage', stage: 'preparing' },
      { type: 'complete_stage', stage: 'preparing' },
      { type: 'start_stage', stage: 'transcribing' },
      { type: 'report_progress', stage: 'transcribing', fraction: 0.8 },
    );
    const high = state.progressPercent;
    state = run(state, {
      type: 'report_progress',
      stage: 'transcribing',
      fraction: 0.1,
    });
    expect(state.progressPercent).toBe(high);
    // A resumed worker that starts its stage again keeps the higher value.
    const requeued = run(state, { type: 'lease_expired', maxAttempts: 3 });
    const resumed = run(requeued, {
      type: 'start_stage',
      stage: 'transcribing',
    });
    expect(resumed.progressPercent).toBeGreaterThanOrEqual(high);
  });
});

describe('failure and lease expiry', () => {
  it('a worker-reported failure is terminal and does not retry', () => {
    const state = run(queued, { type: 'start_stage', stage: 'preparing' });
    const result = transition(state, {
      type: 'fail',
      failure: { stage: 'preparing', code: 'bad_audio', message: 'No.' },
    });
    expect(result).toMatchObject({
      kind: 'changed',
      state: { status: 'failed', currentStage: null },
      failure: { code: 'bad_audio' },
    });
  });

  it('refuses every event once the job finished', () => {
    const failed = run(queued, {
      type: 'fail',
      failure: { stage: 'preparing', code: 'x', message: 'x' },
    });
    for (const event of [
      { type: 'start_stage', stage: 'preparing' },
      { type: 'complete_job' },
      { type: 'lease_expired', maxAttempts: 3 },
    ] satisfies JobEvent[])
      expect(rejection(transition(failed, event))).toBe('job_finished');
  });

  it('requeues an expired lease while attempts remain and keeps finished stages', () => {
    const state = run(
      { ...queued, attemptCount: 2 },
      { type: 'start_stage', stage: 'preparing' },
      { type: 'complete_stage', stage: 'preparing' },
      { type: 'start_stage', stage: 'transcribing' },
    );
    const result = transition(state, { type: 'lease_expired', maxAttempts: 3 });
    expect(result).toMatchObject({
      kind: 'changed',
      state: {
        status: 'queued',
        currentStage: 'transcribing',
        completedStages: ['preparing'],
        attemptCount: 2,
      },
    });
  });

  it('fails with max_attempts_exceeded when the last attempt expires', () => {
    const state = run(
      { ...queued, attemptCount: 3 },
      { type: 'start_stage', stage: 'preparing' },
      { type: 'complete_stage', stage: 'preparing' },
      { type: 'start_stage', stage: 'transcribing' },
    );
    expect(
      transition(state, { type: 'lease_expired', maxAttempts: 3 }),
    ).toMatchObject({
      kind: 'changed',
      state: { status: 'failed' },
      failure: { stage: 'transcribing', code: 'max_attempts_exceeded' },
    });
    // A job that never started a stage fails at the first stage.
    expect(
      transition(
        { ...queued, attemptCount: 1 },
        { type: 'lease_expired', maxAttempts: 1 },
      ),
    ).toMatchObject({ failure: { stage: 'preparing' } });
  });
});

describe('what a rerun carries over', () => {
  const all = [...processingStages];

  it('from_start carries nothing', () => {
    expect(carriedStages('from_start', 'extracting', all)).toEqual([]);
  });

  it('resume carries the stages before the failed one', () => {
    expect(
      carriedStages('resume_from_checkpoint', 'extracting', [
        'preparing',
        'transcribing',
        'synchronizing',
      ]),
    ).toEqual(['preparing', 'transcribing', 'synchronizing']);
    expect(
      carriedStages('resume_from_checkpoint', 'transcribing', ['preparing']),
    ).toEqual(['preparing']);
    expect(carriedStages('resume_from_checkpoint', 'preparing', [])).toEqual(
      [],
    );
  });

  it('analysis_only needs the whole transcript and carries exactly it', () => {
    expect(carriedStages('analysis_only', null, all)).toEqual([
      'preparing',
      'transcribing',
      'synchronizing',
    ]);
    expect(
      carriedStages('analysis_only', 'transcribing', ['preparing']),
    ).toBeUndefined();
    expect(nextStage(['preparing', 'transcribing', 'synchronizing'])).toBe(
      'extracting',
    );
  });
});

describe('what a rerun can really copy', () => {
  const beforeSummary = processingStages.slice(0, 4);

  it('stops at the first stage whose results were not stored', () => {
    const cut = (transcript: boolean, items: boolean) =>
      storedStages(beforeSummary, { transcript, items });
    expect(cut(true, true)).toEqual(beforeSummary);
    expect(cut(true, false)).toEqual(processingStages.slice(0, 3));
    expect(cut(false, false)).toEqual(processingStages.slice(0, 2));
    expect(cut(false, true)).toEqual(processingStages.slice(0, 2));
  });

  it('never adds a stage', () => {
    expect(
      storedStages(['preparing'], { transcript: false, items: false }),
    ).toEqual(['preparing']);
    expect(storedStages([], { transcript: true, items: true })).toEqual([]);
  });
});

describe('lease arithmetic with a fake clock', () => {
  const start = new Date('2026-12-11T10:00:00.000Z');

  it('expires exactly at the lease end', () => {
    const until = leaseExpiry(start, 60);
    expect(until.toISOString()).toBe('2026-12-11T10:01:00.000Z');
    expect(isLeaseLive(until, new Date(start.getTime() + 59_999))).toBe(true);
    expect(isLeaseLive(until, new Date(start.getTime() + 60_000))).toBe(false);
    expect(isLeaseLive(null, start)).toBe(false);
  });

  it('advises a heartbeat every third of the lease', () => {
    expect(heartbeatAdviceSeconds(60)).toBe(20);
    expect(heartbeatAdviceSeconds(15)).toBe(5);
    expect(heartbeatAdviceSeconds(1)).toBe(1);
  });
});
