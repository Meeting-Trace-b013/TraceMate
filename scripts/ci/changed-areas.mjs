#!/usr/bin/env node
// Decide which CI jobs a change needs. Reads changed paths (one per line) on
// stdin and writes `key=value` lines to $GITHUB_OUTPUT, or to stdout locally.
//
//   git diff --name-only origin/dev...HEAD | node scripts/ci/changed-areas.mjs
//   node scripts/ci/changed-areas.mjs --full
//   ... | node scripts/ci/changed-areas.mjs --linux-only  (post-merge pushes)
//
// Linux verification always runs. Anything this file does not recognise
// selects every job, so an unexpected path can never skip a check.

/* global console */

import { appendFileSync, readFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const all = Object.freeze(['database', 'deployment', 'platforms', 'worker']);

/**
 * First matching rule wins. `areas: 'full'` selects every job, including the
 * Windows and macOS speech worker runs.
 */
export const rules = Object.freeze([
  // CI definitions and this classifier: validate every job they control.
  { pattern: /^\.github\/(workflows|actions)\//, areas: 'full' },
  { pattern: /^scripts\/ci\//, areas: 'full' },

  // Documentation. Linux verification still checks Markdown formatting.
  { pattern: /^docs\//, areas: [] },
  { pattern: /\.md$/i, areas: [] },
  { pattern: /^\.github\/(ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE)/, areas: [] },
  { pattern: /^LICENSE(\..*)?$/, areas: [] },

  // Platform-specific server code (POSIX file modes on the signing key).
  {
    pattern: /^apps\/api\/src\/modules\/auth\/signing-key\.ts$/,
    areas: ['database', 'deployment', 'platforms'],
  },
  // API tests need PostgreSQL. Server code, migrations and build inputs also need the Docker smoke test.
  { pattern: /^apps\/api\/tests\//, areas: ['database'] },
  { pattern: /^apps\/api\//, areas: ['database', 'deployment'] },
  { pattern: /^apps\/desktop\//, areas: ['platforms'] },
  // The browser extension is platform-independent TypeScript that Linux
  // verification lints, tests and builds. Chrome and Edge are checked by hand.
  { pattern: /^apps\/browser-extension\//, areas: [] },
  { pattern: /^packages\//, areas: ['database', 'deployment', 'platforms'] },
  { pattern: /^infra\//, areas: ['database', 'deployment'] },
  { pattern: /^scripts\/deploy\//, areas: ['deployment'] },
  { pattern: /^\.dockerignore$/, areas: ['deployment'] },
  { pattern: /^vitest\.database\.config\.ts$/, areas: ['database'] },
  { pattern: /^services\//, areas: ['worker'] },

  // Root toolchain shared by the JavaScript workspaces.
  {
    pattern:
      /^(package\.json|package-lock\.json|\.nvmrc|tsconfig\.base\.json)$/,
    areas: ['database', 'deployment', 'platforms'],
  },
  { pattern: /^\.gitattributes$/, areas: [...all] },
  { pattern: /^\.env\.example$/, areas: ['database'] },

  // Checked on Linux only: platform-independent lint, format and scripts.
  {
    pattern:
      /^(eslint\.config\.mjs|\.prettierrc\.json|\.prettierignore|\.gitignore)$/,
    areas: [],
  },
  { pattern: /^scripts\/checklist\//, areas: [] },
]);

export function emptySelection() {
  return {
    full: false,
    database: false,
    deployment: false,
    platforms: false,
    worker: false,
    workerPlatforms: false,
    docsOnly: false,
    reasons: [],
  };
}

export function fullSelection(reason) {
  return {
    full: true,
    database: true,
    deployment: true,
    platforms: true,
    worker: true,
    workerPlatforms: true,
    docsOnly: false,
    reasons: [reason],
  };
}

/** Classify a list of changed paths. */
export function classifyChanges(paths) {
  const files = [
    ...new Set(
      paths
        .map((path) => path.trim().replaceAll('\\', '/'))
        .filter((path) => path.length > 0),
    ),
  ];
  if (files.length === 0) {
    return fullSelection('no changed files were reported');
  }

  const selection = emptySelection();
  let docsOnly = true;

  for (const file of files) {
    const rule = rules.find(({ pattern }) => pattern.test(file));
    if (!rule) {
      return fullSelection(`unrecognised path ${file}`);
    }
    if (rule.areas === 'full') {
      return fullSelection(`CI definition changed: ${file}`);
    }
    const isDocs = rule.areas.length === 0 && isDocumentation(file);
    if (!isDocs) docsOnly = false;
    for (const area of rule.areas) {
      if (!selection[area]) {
        selection[area] = true;
        selection.reasons.push(`${area}: ${file}`);
      }
    }
  }

  selection.docsOnly = docsOnly;
  return selection;
}

function isDocumentation(file) {
  return (
    file.startsWith('docs/') ||
    /\.md$/i.test(file) ||
    /^LICENSE(\..*)?$/.test(file) ||
    /^\.github\/(ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE)/.test(file)
  );
}

/**
 * Post-merge pushes re-test a tree its pull request already tested, so they
 * stay on Linux. Windows and macOS run on pull requests and full runs.
 */
export function linuxOnly(selection) {
  if (!selection.platforms && !selection.workerPlatforms) return selection;
  return {
    ...selection,
    platforms: false,
    workerPlatforms: false,
    reasons: [
      ...selection.reasons,
      'Windows and macOS skipped: post-merge push runs on Linux only',
    ],
  };
}

export function toOutputs(selection) {
  return [
    `full=${selection.full}`,
    `database=${selection.database}`,
    `deployment=${selection.deployment}`,
    `platforms=${selection.platforms}`,
    `worker=${selection.worker}`,
    `worker_platforms=${selection.workerPlatforms}`,
    `docs_only=${selection.docsOnly}`,
  ];
}

function main() {
  const full = process.argv.includes('--full');
  const classified = full
    ? fullSelection('full run requested')
    : classifyChanges(readFileSync(0, 'utf8').split('\n'));
  const selection = process.argv.includes('--linux-only')
    ? linuxOnly(classified)
    : classified;
  const lines = toOutputs(selection);

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const reasons = selection.reasons.map((reason) => `- ${reason}`);
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        '### Selected CI jobs',
        '',
        '| Job group | Runs |',
        '| --- | --- |',
        '| Linux verification | always |',
        `| PostgreSQL integration | ${selection.database} |`,
        `| Server deployment (Docker) | ${selection.deployment} |`,
        `| Windows and macOS verification | ${selection.platforms} |`,
        `| Speech worker (Linux) | ${selection.worker} |`,
        `| Speech worker (Windows and macOS) | ${selection.workerPlatforms} |`,
        '',
        ...(reasons.length > 0 ? ['Reasons:', '', ...reasons, ''] : []),
      ].join('\n'),
    );
  }
  console.log(lines.join('\n'));
  for (const reason of selection.reasons) console.log(`# ${reason}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
