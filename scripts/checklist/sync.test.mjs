/* global Response */

import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findCompletedTask, signUpdate, syncChecklist } from './sync.mjs';

const key = 'a'.repeat(64);
const sha = 'merged-sha';
const pullRequest = {
  number: 10,
  title: 'Implement Task 2.2 — Accounts & Authentication',
  merged_at: '2026-12-05T15:45:42Z',
  merge_commit_sha: sha,
  base: { ref: 'dev' },
};
const env = {
  GITHUB_API_URL: 'https://api.github.com',
  GITHUB_REPOSITORY: 'example/TraceMate',
  GITHUB_SHA: sha,
  GH_TOKEN: 'test-token',
  CHECKLIST_WEB_APP_URL:
    'https://script.google.com/macros/s/Test-Deployment/exec',
  CHECKLIST_SIGNING_KEY: key,
};

afterEach(() => vi.unstubAllGlobals());

describe('GitHub checklist workflow', () => {
  it('matches the PR that merged at the event commit', () => {
    const unrelated = { ...pullRequest, merge_commit_sha: 'old-sha' };
    expect(findCompletedTask([unrelated, pullRequest], sha)).toEqual({
      task: '2.2',
      pullRequest: 10,
    });
  });

  it.each([
    { merged_at: null },
    { base: { ref: 'main' } },
    { merge_commit_sha: 'other' },
    { title: 'Update the repository guide' },
    { title: 'Bump package version (Task 2.2.1)' },
  ])('ignores irrelevant pull requests (%o)', (change) => {
    expect(
      findCompletedTask([{ ...pullRequest, ...change }], sha),
    ).toBeUndefined();
  });

  it('rejects titles that identify more than one task', () => {
    expect(() =>
      findCompletedTask(
        [{ ...pullRequest, title: 'Task 2.2 and Task 2.3' }],
        sha,
      ),
    ).toThrow('multiple checklist task numbers');
  });

  it('makes no Sheets request after a push unrelated to a task', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json([]));
    vi.stubGlobal('fetch', fetch);
    await expect(syncChecklist(env)).resolves.toBe(
      'No checklist task to mark done.',
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('sends a signed update and requires a matching acknowledgement', async () => {
    const receiver = createReceiver();
    const write = vi.fn(async (_url, request) => {
      expect(request.method).toBe('POST');
      expect(JSON.parse(JSON.parse(request.body).payload).task).toBe('2.2');
      return Response.json(receiver.receive(request.body));
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json([pullRequest]))
      .mockImplementationOnce(write)
      .mockResolvedValueOnce(Response.json([pullRequest]))
      .mockResolvedValueOnce(Response.json({ status: 'updated', task: '2.3' }));
    vi.stubGlobal('fetch', fetch);

    await expect(syncChecklist(env)).resolves.toBe(
      'Checklist task 2.2 from PR #10: updated.',
    );
    expect(fetch.mock.calls[0][0]).toBe(
      'https://api.github.com/repos/example/TraceMate/commits/merged-sha/pulls?per_page=100',
    );
    expect(write.mock.calls[0][0].href).toBe(env.CHECKLIST_WEB_APP_URL);
    expect(receiver.done.setValue).toHaveBeenCalledWith('✔');
    await expect(syncChecklist(env)).rejects.toThrow(
      'did not confirm task 2.2',
    );
  });

  it('reports missing configuration on an eligible merge', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json([pullRequest]));
    vi.stubGlobal('fetch', fetch);
    await expect(
      syncChecklist({ ...env, CHECKLIST_SIGNING_KEY: '' }),
    ).rejects.toThrow('Configure the checklist web app URL and signing key');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

const receiverCode = readFileSync(
  new URL('./Code.js', import.meta.url),
  'utf8',
);

function createReceiver({
  rows = [
    ['Server', ''],
    ['2.1', 'Server skeleton'],
    ['2.2', 'Accounts'],
  ],
  headers = ['Done', 'No.', 'Task'],
  value = '',
  formula = '',
  allowed = ['✔'],
  locked = true,
} = {}) {
  const done = {
    getValue: () => value,
    getFormula: () => formula,
    isBlank: () => value === '' && formula === '',
    getDataValidation: () => ({
      getCriteriaType: () => 'VALUE_IN_LIST',
      getCriteriaValues: () => [allowed],
    }),
    setValue: vi.fn((next) => {
      value = next;
    }),
  };
  const phase = {
    getLastRow: () => 5 + rows.length,
    getRange: vi.fn((...range) => {
      if (range[0] === 'A5:C5') return { getDisplayValues: () => [headers] };
      if (range.length === 4) return { getDisplayValues: () => rows };
      return done;
    }),
  };
  const lock = { tryLock: () => locked, releaseLock: vi.fn() };
  const SpreadsheetApp = {
    DataValidationCriteria: { VALUE_IN_LIST: 'VALUE_IN_LIST' },
    openById: vi.fn(() => ({
      getSheetByName: (name) => (name === 'Phase 2' ? phase : null),
    })),
    flush: vi.fn(),
  };
  const context = {
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (body) => ({ setMimeType: () => body }),
    },
    LockService: { getScriptLock: () => lock },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (name) =>
          name === 'CHECKLIST_SIGNING_KEY' ? key : 'test-sheet',
      }),
    },
    SpreadsheetApp,
    Utilities: {
      Charset: { UTF_8: 'UTF-8' },
      computeHmacSha256Signature: (payload, secret) =>
        Array.from(
          createHmac('sha256', secret).update(payload).digest(),
          (byte) => (byte > 127 ? byte - 256 : byte),
        ),
    },
  };
  runInNewContext(receiverCode, context);
  return {
    done,
    phase,
    SpreadsheetApp,
    lock,
    receive: (body = signUpdate('2.2', key)) =>
      JSON.parse(context.doPost({ postData: { contents: body } })),
  };
}

describe('Google Sheets update', () => {
  it('updates the exact validated cell and safely accepts a retry', () => {
    const { done, phase, SpreadsheetApp, lock, receive } = createReceiver();
    expect(receive()).toEqual({ status: 'updated', task: '2.2' });
    expect(phase.getRange).toHaveBeenLastCalledWith(8, 1);
    expect(SpreadsheetApp.openById).toHaveBeenCalledWith('test-sheet');
    expect(SpreadsheetApp.flush).toHaveBeenCalledBefore(lock.releaseLock);
    expect(receive()).toEqual({ status: 'already_done', task: '2.2' });
    expect(done.setValue).toHaveBeenCalledExactlyOnceWith('✔');
  });

  it.each([
    () => '{',
    () => signUpdate('2.2', 'b'.repeat(64)),
    () => signUpdate('2.2', key, Date.now() - 301_000),
    () => signUpdate('2.2', key).replace('2.2', '2.3'),
    () => signUpdate('Overview', key),
  ])(
    'rejects an unsigned, stale, malformed or invalid request before opening the sheet',
    (body) => {
      const { receive, SpreadsheetApp } = createReceiver();
      expect(receive(body())).toEqual({ status: 'unauthorized' });
      expect(SpreadsheetApp.openById).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ headers: ['Task', 'No.', 'Done'] }, 'layout_changed'],
    [{ rows: [] }, 'row_missing'],
    [{ rows: [['2.2', '']] }, 'row_missing'],
    [
      {
        rows: [
          ['2.2', 'One'],
          ['2.2', 'Two'],
        ],
      },
      'row_duplicate',
    ],
    [{ value: 'In review' }, 'done_cell_changed'],
    [{ formula: '=""' }, 'done_cell_changed'],
    [{ allowed: ['Done'] }, 'done_cell_changed'],
    [{ locked: false }, 'busy'],
  ])(
    'does not write with an unsafe or unavailable destination (%o)',
    (change, status) => {
      const { receive, done } = createReceiver(change);
      expect(receive().status).toBe(status);
      expect(done.setValue).not.toHaveBeenCalled();
    },
  );
});
