#!/usr/bin/env node
// Decide the "TraceMate CI" aggregate result from the needed jobs' results.
// The workflow passes `toJSON(needs)` in NEEDS_JSON and event details in env.
//
// A job may be skipped only when the change classifier did not select it.
// Any failure, cancellation, unexpected skip or missing job fails the check.

/* global console */

import process from 'node:process';
import { pathToFileURL } from 'node:url';

/** Jobs gated by a classifier output, keyed by job ID. */
export const gatedJobs = Object.freeze({
  database: 'database',
  deployment: 'deployment',
  'verify-platforms': 'platforms',
  'speech-worker-linux': 'worker',
  'speech-worker-platforms': 'worker_platforms',
  'extraction-worker': 'worker',
});

/** Jobs that must always succeed. */
export const alwaysRequired = Object.freeze(['changes', 'verify-linux']);

export function evaluateRequiredCheck(needs, context = {}) {
  const problems = [];

  if (!needs || typeof needs !== 'object') {
    return { ok: false, problems: ['Job results are missing.'] };
  }

  for (const job of alwaysRequired) {
    const result = needs[job]?.result;
    if (result !== 'success') {
      problems.push(`${job} finished with result: ${result ?? 'missing'}`);
    }
  }

  const outputs = needs.changes?.outputs ?? {};
  for (const [job, flag] of Object.entries(gatedJobs)) {
    const result = needs[job]?.result;
    const selected = outputs[flag] === 'true';
    if (result === 'success') continue;
    if (
      result === 'skipped' &&
      outputs[flag] === 'false' &&
      needs.changes?.result === 'success'
    ) {
      continue;
    }
    problems.push(
      `${job} finished with result: ${result ?? 'missing'}${selected ? ' (selected for this change)' : ''}`,
    );
  }

  for (const [job, value] of Object.entries(needs)) {
    if (alwaysRequired.includes(job) || job in gatedJobs) continue;
    if (value?.result !== 'success') {
      problems.push(
        `${job} finished with result: ${value?.result ?? 'missing'}`,
      );
    }
  }

  if (context.eventName === 'pull_request' && context.baseRef === 'main') {
    if (
      context.headRef !== 'dev' ||
      context.headRepository !== context.repository
    ) {
      problems.push(
        'Only the dev branch of this repository can be promoted to main.',
      );
    }
  }

  return { ok: problems.length === 0, problems };
}

function main() {
  let needs;
  try {
    needs = JSON.parse(process.env.NEEDS_JSON ?? '');
  } catch {
    needs = null;
  }
  const { ok, problems } = evaluateRequiredCheck(needs, {
    eventName: process.env.EVENT_NAME,
    baseRef: process.env.BASE_REF,
    headRef: process.env.HEAD_REF,
    headRepository: process.env.HEAD_REPOSITORY,
    repository: process.env.REPOSITORY,
  });

  for (const [job, value] of Object.entries(needs ?? {})) {
    console.log(`${job}: ${value?.result}`);
  }
  if (!ok) {
    for (const problem of problems) console.error(`::error::${problem}`);
    process.exit(1);
  }
  console.log('All selected jobs succeeded.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
