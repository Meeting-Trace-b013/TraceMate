// Structural checks on the CI workflow text. They keep the required
// aggregate, the job selection outputs and the cost controls in step.
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { alwaysRequired, gatedJobs } from './required-check.mjs';

const workflow = (name) =>
  readFileSync(
    new URL(`../../.github/workflows/${name}`, import.meta.url),
    'utf8',
  );

const ci = workflow('ci.yml');

/** Split the `jobs:` section into `{ id: text }` by two-space job keys. */
function jobs(text) {
  const body = text.slice(text.indexOf('\njobs:\n') + '\njobs:\n'.length);
  const result = {};
  let current = null;
  for (const line of body.split('\n')) {
    const match = /^ {2}([a-z][a-z0-9-]*):\s*$/.exec(line);
    if (match) {
      current = match[1];
      result[current] = '';
    } else if (current) {
      result[current] += `${line}\n`;
    }
  }
  return result;
}

const ciJobs = jobs(ci);

describe('CI workflow', () => {
  it('runs pull requests once per commit and pushes only on dev and main', () => {
    expect(ci).toMatch(
      /pull_request:\n\s+branches: \[dev, main\]\n\s+types: \[opened, reopened, synchronize, ready_for_review\]/,
    );
    expect(ci).toMatch(/push:\n\s+branches: \[main, dev\]\n/);
    expect(ci).not.toMatch(/feature\/\*\*/);
  });

  it('never filters the whole workflow by path, which would block the required check', () => {
    for (const name of ['ci.yml', 'ci-full.yml', 'release-source.yml']) {
      expect(workflow(name)).not.toMatch(/^\s+paths(-ignore)?:/m);
    }
  });

  it('cancels superseded pull request runs', () => {
    expect(ci).toMatch(
      /concurrency:\n\s+group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n\s+cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}/,
    );
  });

  it('sets a timeout on every job', () => {
    for (const [id, text] of Object.entries(ciJobs)) {
      expect(text, id).toMatch(/\n {4}timeout-minutes: \d+\n/);
    }
  });

  it('keeps the TraceMate CI aggregate that needs every other job and always runs', () => {
    const required = ciJobs.required;
    expect(required).toMatch(/^ {4}name: TraceMate CI\n/);
    expect(required).toMatch(/\n {4}if: \$\{\{ always\(\) \}\}\n/);
    const needs = /needs:\s*\[([^\]]+)\]/
      .exec(required)[1]
      .split(',')
      .map((job) => job.trim())
      .filter(Boolean);
    const others = Object.keys(ciJobs).filter((id) => id !== 'required');
    expect(needs.sort()).toEqual(others.sort());
    expect(required).toContain('NEEDS_JSON: ${{ toJSON(needs) }}');
    expect(required).toContain('node scripts/ci/required-check.mjs');
  });

  it('accounts for every job in the aggregate rules', () => {
    const others = Object.keys(ciJobs).filter((id) => id !== 'required');
    expect(others.sort()).toEqual(
      [...alwaysRequired, ...Object.keys(gatedJobs)].sort(),
    );
    for (const job of alwaysRequired) {
      expect(ciJobs[job], job).not.toMatch(/\n {4}if:/);
    }
  });

  it('gates each optional job on the classifier output the aggregate checks', () => {
    for (const [job, flag] of Object.entries(gatedJobs)) {
      expect(ciJobs[job], job).toContain(
        `if: \${{ needs.changes.outputs.${flag} == 'true' }}`,
      );
      expect(ciJobs.changes).toContain(
        `${flag}: \${{ steps.select.outputs.${flag} }}`,
      );
    }
  });

  it('caches dependencies wherever they are installed', () => {
    for (const [id, text] of Object.entries(ciJobs)) {
      if (text.includes('npm ci')) expect(text, id).toContain('cache: npm');
      if (text.includes('pip install')) {
        expect(text, id).toContain('cache: pip');
      }
    }
  });

  it('retains the audio runtime and the Docker deployment smoke steps', () => {
    expect(ciJobs.database).toContain('command -v ffmpeg');
    for (const command of [
      'deploy.mjs init',
      'deploy.mjs up',
      'smoke.mjs seed',
      'smoke.mjs verify',
      'deploy.mjs compose stop redis',
      'deploy.mjs compose stop postgres',
      'deploy.mjs compose stop api',
      'deploy.mjs compose down --volumes',
    ]) {
      expect(ciJobs.deployment, command).toContain(command);
    }
  });

  it('keeps every existing verification command', () => {
    for (const command of [
      'npm run lint',
      'npm run format:check',
      'npm run typecheck',
      'npm test',
      'npm run build',
      'npm run test:db',
      'ruff check .',
      'ruff format --check .',
      'python -m pytest',
      'tm-speech-eval score',
      'tm-extract validate',
      'tm-extract score',
    ]) {
      expect(ci, command).toContain(command);
    }
  });

  it('smokes the SQLite journal from a packaged Electron app on both desktop platforms', () => {
    expect(ciJobs['verify-platforms']).toContain(
      'os: [windows-latest, macos-latest]',
    );
    expect(ciJobs['verify-platforms']).toMatch(
      /run: npm run build\s+- name: Verify the packaged Electron runtime and system mute helpers\s+run: npm run test:package -w @tracemate\/desktop/u,
    );
  });
});

describe('manual full workflow', () => {
  const full = workflow('ci-full.yml');

  it('is dispatched manually and runs the CI workflow in full', () => {
    expect(full).toMatch(/on:\n\s+workflow_dispatch:/);
    expect(full).toContain('uses: ./.github/workflows/ci.yml');
    expect(full).toMatch(/with:\n\s+full: true/);
    expect(ci).toMatch(/workflow_call:\n\s+inputs:\n\s+full:/);
    expect(full).not.toMatch(/concurrency:/);
  });
});

describe('release source workflow', () => {
  it('re-checks pull requests to main, including retargets', () => {
    const release = workflow('release-source.yml');
    expect(release).toMatch(
      /branches: \[main\]\n\s+types: \[opened, reopened, synchronize, edited\]/,
    );
    expect(release).toMatch(/timeout-minutes: \d+/);
  });
});
