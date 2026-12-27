import { describe, expect, it } from 'vitest';
import {
  createAccountService,
  toResultPart,
} from '../src/main/account-service';
import type { ApiResponse } from '../src/main/api-client';
import {
  isMeetingSummaryFor,
  isTranscriptSegmentPageFor,
} from '../src/main/api-validation';
import {
  apiError,
  authSession,
  fakeTransport,
  fakeVault,
  jobId,
  meetingId,
  now,
  ok,
  processingJob,
  secretToken,
  user,
} from './fakes/api';
import { segment, segmentId, summaryFixture } from './fakes/results';

const latestPath = `GET /api/v1/meetings/${meetingId}/processing-jobs/latest`;
const summaryPath = `GET /api/v1/processing-jobs/${jobId}/summary`;
const transcriptPath = `GET /api/v1/processing-jobs/${jobId}/transcript-segments`;
const otherId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/** What the API's unknown-route handler sends: no TraceMate error code. */
const routeNotFound: ApiResponse = { kind: 'error', status: 404, error: null };

async function signedIn(routes: Parameters<typeof fakeTransport>[0]) {
  const api = fakeTransport({
    'POST /api/v1/auth/sessions': ok(authSession(), 201),
    ...routes,
  });
  const accounts = createAccountService({
    transport: api.transport,
    vault: fakeVault(),
    now: () => now,
  });
  await accounts.signIn({ email: user.email, password: 'pw' });
  api.requests.length = 0;
  return { ...api, accounts };
}

const page = (items: unknown[], nextCursor: string | null = null) =>
  ok({ items, nextCursor });

describe('reading meeting results', () => {
  it('reports no job without reading results when processing was never requested', async () => {
    const { accounts, requests } = await signedIn({
      [latestPath]: apiError(404, 'processing_job_not_found'),
    });
    const result = await accounts.getMeetingResults(meetingId);
    expect(result).toEqual({
      ok: true,
      value: { job: null, summary: null, transcript: null },
    });
    expect(requests.map((request) => request.path)).toEqual([
      `/api/v1/meetings/${meetingId}/processing-jobs/latest`,
    ]);
  });

  it('does not read results while the job is still running', async () => {
    const running = processingJob({ status: 'transcribing' });
    const { accounts, requests } = await signedIn({
      [latestPath]: ok(running),
    });
    const result = await accounts.getMeetingResults(meetingId);
    expect(result).toEqual({
      ok: true,
      value: { job: running, summary: null, transcript: null },
    });
    expect(requests).toHaveLength(1);
  });

  it('reads the summary and first transcript page of a finished job with the token in main only', async () => {
    const { accounts, requests } = await signedIn({
      [latestPath]: ok(processingJob({ status: 'succeeded' })),
      [summaryPath]: ok(summaryFixture()),
      [transcriptPath]: page([segment(0), segment(1)], 'next-page'),
    });
    const result = await accounts.getMeetingResults(meetingId);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.summary).toEqual({
      status: 'ready',
      value: summaryFixture(),
    });
    expect(result.value.transcript).toEqual({
      status: 'ready',
      value: { items: [segment(0), segment(1)], nextCursor: 'next-page' },
    });
    expect(requests.every((request) => request.token === secretToken)).toBe(
      true,
    );
    expect(JSON.stringify(result)).not.toContain(secretToken);
  });

  it('says a server without the read routes does not provide results, never not found', async () => {
    const { accounts } = await signedIn({
      [latestPath]: ok(processingJob({ status: 'succeeded' })),
      [summaryPath]: routeNotFound,
      [transcriptPath]: routeNotFound,
    });
    const result = await accounts.getMeetingResults(meetingId);
    expect(result.ok && result.value.summary).toEqual({
      status: 'unavailable',
    });
    expect(result.ok && result.value.transcript).toEqual({
      status: 'unavailable',
    });
  });

  it('keeps each part separate: not ready, refused and ready together', async () => {
    const { accounts } = await signedIn({
      [latestPath]: ok(processingJob({ status: 'failed' })),
      [summaryPath]: apiError(409, 'summary_not_ready'),
      [transcriptPath]: page([segment(0)]),
    });
    const result = await accounts.getMeetingResults(meetingId);
    expect(result.ok && result.value.summary).toEqual({ status: 'not-ready' });
    expect(result.ok && result.value.transcript?.status).toBe('ready');

    const refused = await signedIn({
      [latestPath]: ok(processingJob({ status: 'succeeded' })),
      [summaryPath]: apiError(403, 'forbidden'),
      [transcriptPath]: apiError(404, 'processing_job_not_found'),
    });
    const both = await refused.accounts.getMeetingResults(meetingId);
    expect(both.ok && both.value.summary).toMatchObject({
      status: 'failed',
      error: { kind: 'forbidden' },
    });
    // A coded 404 is a real "not found", not a missing route.
    expect(both.ok && both.value.transcript).toMatchObject({
      status: 'failed',
      error: { kind: 'not-found', code: 'processing_job_not_found' },
    });
  });

  it('saves the summary language, then reads the summary in it (ADR 041)', async () => {
    const arabic = summaryFixture({ languageTag: 'ar', summary: 'ملخص' });
    const savePath = 'PUT /api/v1/users/me/summary-language';
    const { accounts, requests } = await signedIn({
      [savePath]: ok({ language: 'ar' }),
      [`${summaryPath}?language=ar`]: ok(arabic),
    });
    const input = { meetingId, jobId, language: 'ar' } as const;
    expect(await accounts.setSummaryLanguage(input)).toEqual({
      ok: true,
      value: arabic,
    });
    expect(requests.map(({ method, body }) => [method, body])).toEqual([
      ['PUT', { language: 'ar' }],
      ['GET', undefined],
    ]);

    // Nothing is read when the choice was not saved.
    const failed = await signedIn({ [savePath]: apiError(500, 'unexpected') });
    expect((await failed.accounts.setSummaryLanguage(input)).ok).toBe(false);
    expect(failed.requests).toHaveLength(1);
  });

  it('reads and saves the reading language, and refuses any other answer (ADR 041)', async () => {
    const readPath = 'GET /api/v1/users/me/summary-language';
    const savePath = 'PUT /api/v1/users/me/summary-language';
    const { accounts } = await signedIn({
      [readPath]: ok({ language: 'ar' }),
      [savePath]: ok({ language: 'ar' }),
    });
    const arabic = { ok: true, value: { language: 'ar' } };
    expect(await accounts.getReadingLanguage()).toEqual(arabic);
    expect(await accounts.setReadingLanguage('ar')).toEqual(arabic);
    expect((await accounts.setReadingLanguage('en')).ok).toBe(false);
    const unset = await signedIn({ [readPath]: ok({ language: null }) });
    expect(await unset.accounts.getReadingLanguage()).toEqual({
      ok: true,
      value: { language: null },
    });
    const odd = await signedIn({ [readPath]: ok({ language: 'fr' }) });
    expect((await odd.accounts.getReadingLanguage()).ok).toBe(false);
  });

  it('ends the screen when the session ends during a results read', async () => {
    const { accounts } = await signedIn({
      [latestPath]: ok(processingJob({ status: 'succeeded' })),
      [summaryPath]: apiError(401, 'unauthenticated'),
      [transcriptPath]: page([]),
    });
    const result = await accounts.getMeetingResults(meetingId);
    expect(result).toMatchObject({ ok: false, error: { kind: 'signed-out' } });
  });

  it('refuses the whole screen when the latest job read is refused', async () => {
    const { accounts, requests } = await signedIn({
      [latestPath]: apiError(404, 'meeting_not_found'),
    });
    const result = await accounts.getMeetingResults(meetingId);
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'not-found', code: 'meeting_not_found' },
    });
    expect(requests).toHaveLength(1);
  });

  it('rejects results that belong to another job or meeting, or cite no evidence', async () => {
    const { accounts } = await signedIn({
      [latestPath]: ok(processingJob({ status: 'succeeded' })),
      [summaryPath]: ok(
        summaryFixture({
          topics: [
            { title: 'Unsupported', summary: '', evidenceSegmentIds: [] },
          ],
        } as never),
      ),
      [transcriptPath]: page([segment(0, { processingJobId: otherId })]),
    });
    const result = await accounts.getMeetingResults(meetingId);
    expect(result.ok && result.value.summary).toMatchObject({
      status: 'failed',
      error: { kind: 'invalid-response' },
    });
    expect(result.ok && result.value.transcript).toMatchObject({
      status: 'failed',
      error: { kind: 'invalid-response' },
    });
  });

  it('reads a later transcript page with the cursor encoded', async () => {
    const cursor = 'a b/c?d';
    const { accounts, requests } = await signedIn({
      [`${transcriptPath}?cursor=${encodeURIComponent(cursor)}`]: page([
        segment(5),
      ]),
    });
    const result = await accounts.listTranscriptSegments({
      meetingId,
      jobId,
      cursor,
    });
    expect(result).toEqual({
      ok: true,
      value: { items: [segment(5)], nextCursor: null },
    });
    expect(requests[0]?.path).toBe(
      `/api/v1/processing-jobs/${jobId}/transcript-segments?cursor=a%20b%2Fc%3Fd`,
    );
  });
});

describe('evidence stays inside its job and transcript', () => {
  it('refuses a later page with segments of another meeting or job', async () => {
    for (const foreign of [
      { meetingId: otherId },
      { processingJobId: otherId },
    ]) {
      const { accounts } = await signedIn({
        [`${transcriptPath}?cursor=p2`]: page([
          segment(0),
          segment(1, foreign),
        ]),
      });
      const result = await accounts.listTranscriptSegments({
        meetingId,
        jobId,
        cursor: 'p2',
      });
      expect(result).toMatchObject({
        ok: false,
        error: { kind: 'invalid-response' },
      });
    }
  });

  it('refuses evidence and segment IDs that are not entity IDs', () => {
    const summaryFor = isMeetingSummaryFor(jobId, meetingId);
    const pageFor = isTranscriptSegmentPageFor(jobId, meetingId);
    for (const bad of ['line-3', '3', `${segmentId(1)}/x`, ' '])
      expect(
        summaryFor(
          summaryFixture({
            topics: [{ title: 'T', summary: '', evidenceSegmentIds: [bad] }],
          }),
        ),
      ).toBe(false);
    expect(
      pageFor({ items: [segment(0, { id: 'line-0' })], nextCursor: null }),
    ).toBe(false);
  });
});

describe('results response checks', () => {
  const pageFor = isTranscriptSegmentPageFor(jobId, meetingId);
  const summaryFor = isMeetingSummaryFor(jobId, meetingId);

  it('accepts Arabic, English and mixed segments and IDs in any case', () => {
    expect(
      pageFor({
        items: [
          segment(0, { text: 'نراجع the demo غداً', languageTag: null }),
          segment(1, { processingJobId: jobId.toUpperCase() }),
        ],
        nextCursor: null,
      }),
    ).toBe(true);
  });

  it('rejects malformed segments', () => {
    for (const bad of [
      { endMs: 0 },
      { startMs: -1 },
      { text: '' },
      { speakerName: '' },
      { revision: 0 },
      { meetingId: otherId },
      { startMs: 1.5 },
    ])
      expect(pageFor({ items: [segment(0, bad)], nextCursor: null })).toBe(
        false,
      );
    expect(pageFor({ items: [segment(0)], nextCursor: '' })).toBe(false);
  });

  it('rejects summaries for another job, duplicate evidence or plain-string topics', () => {
    expect(summaryFor(summaryFixture())).toBe(true);
    expect(summaryFor(summaryFixture({ processingJobId: otherId }))).toBe(
      false,
    );
    expect(
      summaryFor(
        summaryFixture({
          nextSteps: [
            {
              text: 'Twice',
              evidenceSegmentIds: [segmentId(1), segmentId(1).toUpperCase()],
            },
          ],
        }),
      ),
    ).toBe(false);
    expect(summaryFor({ ...summaryFixture(), topics: ['Plain'] })).toBe(false);
    expect(summaryFor({ ...summaryFixture(), languageTag: '' })).toBe(false);
  });

  it('maps each failure to the part state the renderer shows', () => {
    expect(toResultPart({ ok: true, value: 1 })).toEqual({
      status: 'ready',
      value: 1,
    });
    expect(
      toResultPart({ ok: false, error: { kind: 'conflict', message: 'x' } }),
    ).toEqual({ status: 'not-ready' });
    expect(
      toResultPart({ ok: false, error: { kind: 'not-found', message: 'x' } }),
    ).toEqual({ status: 'unavailable' });
    expect(
      toResultPart({
        ok: false,
        error: { kind: 'network', message: 'offline' },
      }),
    ).toMatchObject({ status: 'failed' });
  });
});
