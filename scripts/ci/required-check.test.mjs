import { describe, expect, it } from 'vitest';
import { evaluateRequiredCheck } from './required-check.mjs';

function needs({ outputs = {}, ...results } = {}) {
  return {
    changes: {
      result: results.changes ?? 'success',
      outputs: {
        database: 'false',
        deployment: 'false',
        platforms: 'false',
        worker: 'false',
        worker_platforms: 'false',
        ...outputs,
      },
    },
    'verify-linux': { result: results['verify-linux'] ?? 'success' },
    'verify-platforms': { result: results['verify-platforms'] ?? 'skipped' },
    database: { result: results.database ?? 'skipped' },
    deployment: { result: results.deployment ?? 'skipped' },
    'speech-worker-linux': {
      result: results['speech-worker-linux'] ?? 'skipped',
    },
    'speech-worker-platforms': {
      result: results['speech-worker-platforms'] ?? 'skipped',
    },
    'extraction-worker': {
      result: results['extraction-worker'] ?? 'skipped',
    },
  };
}

const pr = {
  eventName: 'pull_request',
  baseRef: 'dev',
  headRef: 'feature/x',
  headRepository: 'org/TraceMate',
  repository: 'org/TraceMate',
};

describe('evaluateRequiredCheck', () => {
  it('passes a docs-only change where every gated job was skipped', () => {
    expect(evaluateRequiredCheck(needs(), pr)).toEqual({
      ok: true,
      problems: [],
    });
  });

  it('passes when every selected job succeeded', () => {
    const result = evaluateRequiredCheck(
      needs({
        outputs: { database: 'true', platforms: 'true' },
        database: 'success',
        'verify-platforms': 'success',
      }),
      pr,
    );
    expect(result.ok).toBe(true);
  });

  it.each(['failure', 'cancelled', 'skipped'])(
    'fails when a selected job finished as %s',
    (result) => {
      const evaluation = evaluateRequiredCheck(
        needs({ outputs: { database: 'true' }, database: result }),
        pr,
      );
      expect(evaluation.ok).toBe(false);
      expect(evaluation.problems).toEqual([
        `database finished with result: ${result} (selected for this change)`,
      ]);
    },
  );

  it('fails if selected deployment coverage is skipped', () => {
    const result = evaluateRequiredCheck(
      needs({ outputs: { deployment: 'true' } }),
      pr,
    );
    expect(result.problems).toEqual([
      'deployment finished with result: skipped (selected for this change)',
    ]);
  });

  it('fails if a skipped deployment has no selection output', () => {
    const results = needs();
    delete results.changes.outputs.deployment;
    expect(evaluateRequiredCheck(results, pr).problems).toEqual([
      'deployment finished with result: skipped',
    ]);
  });

  it.each(['failure', 'cancelled'])(
    'fails when an unselected job reports %s',
    (result) => {
      expect(
        evaluateRequiredCheck(needs({ 'speech-worker-linux': result }), pr).ok,
      ).toBe(false);
    },
  );

  it('requires the extraction worker job when worker changes are selected', () => {
    const selected = { outputs: { worker: 'true' } };
    const passing = needs({
      ...selected,
      'speech-worker-linux': 'success',
      'extraction-worker': 'success',
    });
    expect(evaluateRequiredCheck(passing, pr).ok).toBe(true);
    const skipped = needs({ ...selected, 'speech-worker-linux': 'success' });
    expect(evaluateRequiredCheck(skipped, pr).problems).toEqual([
      'extraction-worker finished with result: skipped (selected for this change)',
    ]);
  });

  it.each(['failure', 'cancelled', 'skipped'])(
    'fails when Linux verification finished as %s',
    (result) => {
      expect(
        evaluateRequiredCheck(needs({ 'verify-linux': result }), pr).ok,
      ).toBe(false);
    },
  );

  it('fails when job selection failed, even if downstream jobs were skipped', () => {
    const evaluation = evaluateRequiredCheck(
      needs({ changes: 'failure', 'verify-linux': 'skipped' }),
      pr,
    );
    expect(evaluation.ok).toBe(false);
    expect(evaluation.problems).toContain(
      'changes finished with result: failure',
    );
  });

  it('does not trust a skip when selection did not succeed', () => {
    const results = needs({ changes: 'cancelled' });
    results.changes.outputs = {};
    expect(evaluateRequiredCheck(results, pr).problems).toEqual(
      expect.arrayContaining([
        'changes finished with result: cancelled',
        'database finished with result: skipped',
      ]),
    );
  });

  it('fails when a gated job is missing from the results', () => {
    const results = needs();
    delete results['verify-platforms'];
    expect(evaluateRequiredCheck(results, pr).problems).toEqual([
      'verify-platforms finished with result: missing',
    ]);
  });

  it('requires any additional needed job to succeed', () => {
    const results = { ...needs(), 'new-job': { result: 'skipped' } };
    expect(evaluateRequiredCheck(results, pr).problems).toEqual([
      'new-job finished with result: skipped',
    ]);
  });

  it('fails on missing or malformed job results', () => {
    expect(evaluateRequiredCheck(null).ok).toBe(false);
    expect(evaluateRequiredCheck({}).ok).toBe(false);
  });

  it('allows only this repository dev branch to be promoted to main', () => {
    const toMain = { ...pr, baseRef: 'main', headRef: 'dev' };
    expect(evaluateRequiredCheck(needs(), toMain).ok).toBe(true);
    expect(
      evaluateRequiredCheck(needs(), { ...toMain, headRef: 'feature/x' })
        .problems,
    ).toEqual([
      'Only the dev branch of this repository can be promoted to main.',
    ]);
    expect(
      evaluateRequiredCheck(needs(), {
        ...toMain,
        headRepository: 'fork/TraceMate',
      }).ok,
    ).toBe(false);
  });

  it('applies the promotion rule only to pull requests', () => {
    expect(
      evaluateRequiredCheck(needs(), {
        eventName: 'push',
        baseRef: '',
        headRef: '',
      }).ok,
    ).toBe(true);
  });
});
