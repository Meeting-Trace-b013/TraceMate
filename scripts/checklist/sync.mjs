/* global AbortSignal, console, fetch */

import { createHmac } from 'node:crypto';
import { pathToFileURL, URL } from 'node:url';
import process from 'node:process';

export function findCompletedTask(pullRequests, sha) {
  const merged = pullRequests.filter(
    (pr) =>
      pr.merged_at && pr.base?.ref === 'dev' && pr.merge_commit_sha === sha,
  );
  if (merged.length > 1) {
    throw new Error(
      'More than one merged pull request matches the dev commit.',
    );
  }
  const pr = merged[0];
  if (!pr) return;

  const numbers = new Set(
    Array.from(
      pr.title.matchAll(/\btask[ \t]+([1-5]\.[1-9]\d*)(?![\w.])/gi),
      (match) => match[1],
    ),
  );
  if (numbers.size > 1) {
    throw new Error(
      'The merged pull request title contains multiple checklist task numbers.',
    );
  }
  const [task] = numbers;
  if (task) return { task, pullRequest: pr.number };
}

export function signUpdate(task, key, time = Date.now()) {
  const payload = JSON.stringify({ task, time });
  return JSON.stringify({
    payload,
    signature: createHmac('sha256', key).update(payload).digest('hex'),
  });
}

export async function syncChecklist(env) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_SHA, GH_TOKEN } = env;
  const github = await fetch(
    `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/commits/${GITHUB_SHA}/pulls?per_page=100`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${GH_TOKEN}`,
      },
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!github.ok)
    throw new Error(
      `GitHub pull request lookup returned HTTP ${github.status}.`,
    );

  const result = findCompletedTask(await github.json(), GITHUB_SHA);
  if (!result) return 'No checklist task to mark done.';

  const { CHECKLIST_WEB_APP_URL, CHECKLIST_SIGNING_KEY } = env;
  if (
    !CHECKLIST_WEB_APP_URL ||
    !/^[0-9a-f]{64}$/.test(CHECKLIST_SIGNING_KEY ?? '')
  ) {
    throw new Error(
      'Configure the checklist web app URL and signing key in GitHub Actions.',
    );
  }
  const url = new URL(CHECKLIST_WEB_APP_URL);
  if (
    url.origin !== 'https://script.google.com' ||
    !/^\/macros\/s\/[\w-]+\/exec$/.test(url.pathname) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(
      'The checklist URL must be a deployed Google Apps Script web app.',
    );
  }

  const sheets = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: signUpdate(result.task, CHECKLIST_SIGNING_KEY),
    signal: AbortSignal.timeout(30_000),
  }).catch(() => {
    throw new Error('Could not reach the checklist web app.');
  });
  const response = await sheets.json().catch(() => null);
  if (
    !sheets.ok ||
    response?.task !== result.task ||
    !['updated', 'already_done'].includes(response.status)
  ) {
    const knownErrors = [
      'unauthorized',
      'busy',
      'layout_changed',
      'row_missing',
      'row_duplicate',
      'done_cell_changed',
    ];
    const reason = knownErrors.includes(response?.status)
      ? ` (${response.status})`
      : '';
    throw new Error(
      `The checklist did not confirm task ${result.task}${reason}.`,
    );
  }
  return `Checklist task ${result.task} from PR #${result.pullRequest}: ${response.status}.`;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    console.log(await syncChecklist(process.env));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
