import { randomBytes, randomUUID } from 'node:crypto';
import type { TranscriptSegmentPage } from '@tracemate/contracts';
import { eq } from 'drizzle-orm';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readApiConfig } from '../src/config/environment.js';
import { applyMigrations } from '../src/db/migrations.js';
import {
  audioChunks,
  authSessions,
  consentNotices,
  consentRecords,
  jobInputs,
  jobInputSessions,
  meetingSummaries,
  meetings,
  participants,
  processingJobs,
  projectMembers,
  projects,
  recordingSessions,
  summaryEntries,
  summaryEvidence,
  transcriptSegments,
  users,
} from '../src/db/schema.js';
import { sessionDurationSeconds } from '../src/modules/auth/store.js';
import { buildServer } from '../src/server.js';

/**
 * The transcript and summary read routes (ADR 033 R1, R4) over HTTP and
 * disposable PostgreSQL. Rows are seeded directly, as in
 * reviews.integration.ts. All text is synthetic.
 */
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const databaseName = `tracemate_results_read_${randomUUID().replaceAll('-', '')}`;
const url = new URL(databaseUrl);
url.pathname = `/${databaseName}`;
const config = readApiConfig({
  DATABASE_URL: url.href,
  API_LOG_LEVEL: 'silent',
  JWT_SECRET: randomBytes(32).toString('base64url'),
});

describe('transcript read route', { timeout: 30_000 }, () => {
  let app: ReturnType<typeof buildServer>;
  const db = () => app.database!;
  const now = new Date();
  const noticeVersion = 'results-read-fixture-notice';

  beforeAll(async () => {
    await admin.connect();
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    await applyMigrations(config.database!);
    app = buildServer(config);
    await app.ready();
    await db()
      .insert(consentNotices)
      .values({ version: noticeVersion, text: 'Fixture notice' });
  });

  afterAll(async () => {
    try {
      await app?.close();
      await admin.query(
        `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
      );
    } finally {
      await admin.end();
    }
  });

  /** A signed-in account, without going through the auth routes. */
  async function account(label: string) {
    const id = randomUUID();
    const session = randomUUID();
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + sessionDurationSeconds;
    await db()
      .insert(users)
      .values({
        id,
        email: `${id}@example.test`,
        displayName: label,
        passwordHash: 'unused',
      });
    await db()
      .insert(authSessions)
      .values({ id: session, userId: id, expiresAt: new Date(exp * 1000) });
    return { id, token: app.jwt.sign({ sub: id, jti: session, iat, exp }) };
  }

  /** A project with an owner, a member, an outsider and one job with one input session. */
  async function fixture() {
    const owner = await account('owner');
    const member = await account('member');
    const outsider = await account('outsider');
    const projectId = randomUUID();
    const meetingId = randomUUID();
    const participantId = randomUUID();
    const consentId = randomUUID();
    const sessionId = randomUUID();
    const jobId = randomUUID();
    // A project needs its owner in the same transaction.
    await db().transaction(async (tx) => {
      await tx.insert(projects).values({ id: projectId, name: 'Fixture' });
      await tx.insert(projectMembers).values([
        { projectId, userId: owner.id, roleKey: 'leader' },
        { projectId, userId: member.id, roleKey: 'member' },
      ]);
    });
    await db().insert(meetings).values({
      id: meetingId,
      hostUserId: owner.id,
      projectId,
      title: 'Fixture meeting',
      startsAt: now,
      status: 'ended',
      startedAt: now,
      endedAt: now,
    });
    await db().insert(participants).values({
      id: participantId,
      meetingId,
      projectId,
      userId: member.id,
      conferenceApp: 'other',
      consentState: 'granted',
      consentEventNumber: 1,
    });
    await db().insert(consentRecords).values({
      id: consentId,
      participantId,
      eventNumber: 1,
      decision: 'granted',
      noticeVersion,
    });
    await db().insert(recordingSessions).values({
      id: sessionId,
      participantId,
      consentId,
      startedAt: now,
      clockUncertaintyMs: 0,
      muteMode: 'default',
      status: 'finalized',
      expectedChunkCount: 1,
    });
    // One stored audio chunk, frozen into the job as its input.
    const chunk = {
      sessionId,
      sequence: 0,
      startOffsetMs: 0,
      durationMs: 500,
      byteLength: 16,
      sha256: 'a'.repeat(64),
    };
    await db()
      .insert(audioChunks)
      .values({ ...chunk, storageKey: randomUUID() });
    // A job needs its frozen input in the same transaction. leaseEpoch 1
    // stands for the worker claim that publishes the lines.
    await db().transaction(async (tx) => {
      await tx.insert(processingJobs).values({
        id: jobId,
        meetingId,
        requestedBy: owner.id,
        status: 'succeeded',
        leaseEpoch: 1,
      });
      await tx.insert(jobInputSessions).values({
        jobId,
        sessionId,
        participantId,
        startedAt: now,
        clockUncertaintyMs: 0,
        expectedChunkCount: 1,
        captureGaps: [],
        clockSamples: [],
      });
      await tx.insert(jobInputs).values({ ...chunk, jobId });
    });

    /** Stores line `lineNumber`, written by claim 1, optionally as an echo. */
    async function line(lineNumber: number, echoOfLine?: number) {
      const id = randomUUID();
      const startMs = lineNumber * 1000;
      await db()
        .insert(transcriptSegments)
        .values({
          id,
          jobId,
          sessionId,
          lineNumber,
          startMs,
          endMs: startMs + 500,
          mediaStartMs: startMs,
          mediaEndMs: startMs + 500,
          clockUncertaintyMs: 0,
          speakerName: 'Fixture speaker',
          originalText: `Fixture line ${lineNumber}`,
          text: `Fixture line ${lineNumber}`,
          publishedEpoch: 1,
          ...(echoOfLine === undefined
            ? {}
            : { qualityFlags: ['echo'], duplicateOfLine: echoOfLine }),
        });
      return id;
    }

    /** Seals the transcript with every stored line, as the worker does. */
    async function seal(lineCount: number) {
      await db()
        .update(processingJobs)
        .set({ transcriptSealedAt: new Date(), transcriptLineCount: lineCount })
        .where(eq(processingJobs.id, jobId));
    }

    return {
      owner,
      member,
      outsider,
      projectId,
      meetingId,
      participantId,
      jobId,
      line,
      seal,
    };
  }

  async function read(jobId: string, token: string, cursor?: string) {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/processing-jobs/${jobId}/transcript-segments${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: response.statusCode, body: response.json() };
  }

  it('returns sealed lines in line order without suppressed duplicates', async () => {
    const f = await fixture();
    const first = await f.line(1);
    await f.line(2, 1); // an echo of line 1
    const third = await f.line(3);
    await f.seal(3);

    const response = await read(f.jobId, f.member.token);
    expect(response.status).toBe(200);
    const page = response.body as TranscriptSegmentPage;
    expect(page.items.map((item) => item.id)).toEqual([first, third]);
    expect(page.nextCursor).toBeNull();
    expect(page.items[0]).toMatchObject({
      meetingId: f.meetingId,
      processingJobId: f.jobId,
      participantId: f.participantId,
      startMs: 1000,
      endMs: 1500,
      text: 'Fixture line 1',
      revision: 1,
    });
  });

  it('answers 409 while the transcript is not sealed', async () => {
    const f = await fixture();
    await f.line(1);
    const response = await read(f.jobId, f.member.token);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'transcript_not_ready' });
  });

  it('answers 404 to someone outside the project', async () => {
    const f = await fixture();
    await f.seal(0);
    expect((await read(f.jobId, f.outsider.token)).status).toBe(404);
  });

  it('refuses a cursor that is not valid', async () => {
    const f = await fixture();
    await f.seal(0);
    const response = await read(f.jobId, f.member.token, 'not-a-cursor');
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ code: 'invalid_cursor' });
  });

  async function readSummary(jobId: string, token: string, language?: string) {
    const query = language ? `?language=${language}` : '';
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/processing-jobs/${jobId}/summary${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: response.statusCode, body: response.json() };
  }

  it('answers 409 when the job has no sealed summary', async () => {
    const f = await fixture();
    await f.seal(0);
    const response = await readSummary(f.jobId, f.member.token);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'summary_not_ready' });
  });

  it('returns a sealed summary with its topics, next steps and evidence', async () => {
    const f = await fixture();
    const first = await f.line(1);
    const second = await f.line(2);
    await f.seal(2);
    // Written by claim 1 over the sealed transcript, then sealed.
    await db().insert(meetingSummaries).values({
      jobId: f.jobId,
      overview: 'Fixture overview',
      languageTag: 'en',
      isMain: true,
      publishedEpoch: 1,
    });
    await db()
      .insert(summaryEntries)
      .values([
        {
          jobId: f.jobId,
          languageTag: 'en',
          kind: 'topic',
          position: 1,
          title: 'Fixture topic',
          body: 'Fixture topic text',
        },
        {
          jobId: f.jobId,
          languageTag: 'en',
          kind: 'next_step',
          position: 1,
          body: 'Fixture next step',
        },
      ]);
    await db()
      .insert(summaryEvidence)
      .values([
        {
          jobId: f.jobId,
          languageTag: 'en',
          kind: 'topic',
          position: 1,
          segmentId: first,
        },
        {
          jobId: f.jobId,
          languageTag: 'en',
          kind: 'next_step',
          position: 1,
          segmentId: second,
        },
      ]);
    await db()
      .update(meetingSummaries)
      .set({ sealedAt: new Date() })
      .where(eq(meetingSummaries.jobId, f.jobId));

    const response = await readSummary(f.jobId, f.member.token);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      meetingId: f.meetingId,
      processingJobId: f.jobId,
      inputCoverage: 'complete',
      omissions: [],
      approvedItemCount: 0,
      summary: 'Fixture overview',
      topics: [
        {
          title: 'Fixture topic',
          summary: 'Fixture topic text',
          evidenceSegmentIds: [first],
        },
      ],
      nextSteps: [{ text: 'Fixture next step', evidenceSegmentIds: [second] }],
      languageTag: 'en',
      availableLanguages: ['en'],
    });
    // A meeting with one language answers with it, whatever is asked.
    const other = await readSummary(f.jobId, f.member.token, 'ar');
    expect(other.status).toBe(200);
    expect(other.body).toEqual(response.body);
  });

  it('returns the requested language, else the reader’s, the project’s or the main one (ADR 041)', async () => {
    const f = await fixture();
    const cited = await f.line(1);
    await f.seal(1);
    for (const [languageTag, isMain] of [
      ['ar', true],
      ['en', false],
    ] as const) {
      const key = { jobId: f.jobId, languageTag };
      await db()
        .insert(meetingSummaries)
        .values({
          ...key,
          isMain,
          overview: `Overview ${languageTag}`,
          publishedEpoch: 1,
        });
      const place = { ...key, kind: 'topic' as const, position: 1 };
      await db()
        .insert(summaryEntries)
        .values({ ...place, title: `Topic ${languageTag}`, body: '' });
      await db()
        .insert(summaryEvidence)
        .values({ ...place, segmentId: cited });
    }
    await db()
      .update(meetingSummaries)
      .set({ sealedAt: new Date() })
      .where(eq(meetingSummaries.jobId, f.jobId));

    const expectLanguage = async (tag: string, language?: string) => {
      const response = await readSummary(f.jobId, f.member.token, language);
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        languageTag: tag,
        availableLanguages: ['ar', 'en'],
        summary: `Overview ${tag}`,
        topics: [{ title: `Topic ${tag}`, evidenceSegmentIds: [cited] }],
      });
    };
    await expectLanguage('ar');
    await expectLanguage('en', 'en');
    await expectLanguage('ar', 'ar');

    // The project's fixed language applies only when none is asked for.
    await db()
      .update(projects)
      .set({ summaryLanguage: 'english' })
      .where(eq(projects.id, f.projectId));
    await expectLanguage('en');
    await expectLanguage('ar', 'ar');

    // A reader's own choice wins over the project's, for that reader only.
    const choose = (token: string | null, payload: unknown) =>
      app.inject({
        method: 'PUT',
        url: '/api/v1/users/me/summary-language',
        headers: token ? { authorization: `Bearer ${token}` } : {},
        payload: payload as object,
      });
    const chosen = async (token: string | null) => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/users/me/summary-language',
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      return [response.statusCode, response.json<{ language?: string }>()];
    };
    expect(await chosen(f.member.token)).toEqual([200, { language: null }]);
    const saved = await choose(f.member.token, { language: 'ar' });
    expect(await chosen(f.member.token)).toEqual([200, { language: 'ar' }]);
    expect(await chosen(f.owner.token)).toEqual([200, { language: null }]);
    expect((await chosen(null))[0]).toBe(401);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ language: 'ar' });
    await expectLanguage('ar');
    await expectLanguage('en', 'en');
    expect((await readSummary(f.jobId, f.owner.token)).body).toMatchObject({
      languageTag: 'en',
    });
    for (const bad of [{}, { language: 'fr' }, { language: 'ar', extra: 1 }]) {
      const response = await choose(f.member.token, bad);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: 'invalid_input' });
    }
    expect((await choose(null, { language: 'en' })).statusCode).toBe(401);
    await expectLanguage('ar');

    const refused = await readSummary(f.jobId, f.member.token, 'fr');
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'invalid_input' });
  });

  it('names who was left out to the owner only, and the coverage to a member (FIX-08)', async () => {
    const f = await fixture();
    await f.seal(0);
    const omissions = [
      {
        participantId: randomUUID(),
        sessionId: null,
        reason: 'no_audio' as const,
      },
    ];
    await db()
      .update(processingJobs)
      .set({ inputCoverage: 'partial', omissions })
      .where(eq(processingJobs.id, f.jobId));
    await db().insert(meetingSummaries).values({
      jobId: f.jobId,
      overview: 'Fixture overview',
      languageTag: 'en',
      isMain: true,
      publishedEpoch: 1,
    });
    await db()
      .update(meetingSummaries)
      .set({ sealedAt: new Date() })
      .where(eq(meetingSummaries.jobId, f.jobId));

    const owner = await readSummary(f.jobId, f.owner.token);
    expect(owner.status).toBe(200);
    expect(owner.body).toMatchObject({ inputCoverage: 'partial', omissions });
    const member = await readSummary(f.jobId, f.member.token);
    expect(member.status).toBe(200);
    expect(member.body).toMatchObject({
      inputCoverage: 'partial',
      omissions: [],
    });
  });

  it('answers 404 to an outsider asking for the summary', async () => {
    const f = await fixture();
    await f.seal(0);
    expect((await readSummary(f.jobId, f.outsider.token)).status).toBe(404);
  });
});
