import { randomBytes, randomUUID } from 'node:crypto';
import type { Task } from '@tracemate/contracts';
import { eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readApiConfig } from '../src/config/environment.js';
import { applyMigrations } from '../src/db/migrations.js';
import {
  attendanceIntervals,
  audioChunks,
  audioPurgeQueue,
  authSessions,
  consentNotices,
  consentRecords,
  deletedResources,
  deletionLog,
  extractedItems,
  itemEvidence,
  jobInputs,
  jobInputSessions,
  meetingRecordingWindows,
  meetings,
  meetingSummaries,
  participants,
  processingJobs,
  projectMembers,
  projects,
  recordingSessions,
  reviews,
  summaryEntries,
  summaryEvidence,
  taskChanges,
  tasks,
  taskSourceItems,
  transcriptSegments,
  users,
} from '../src/db/schema.js';
import { sessionDurationSeconds } from '../src/modules/auth/store.js';
import { drainAudioPurge } from '../src/modules/recordings/audio-purge.js';
import { buildServer } from '../src/server.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const databaseName = `tracemate_deletion_${randomUUID().replaceAll('-', '')}`;
const url = new URL(databaseUrl);
url.pathname = `/${databaseName}`;
const config = readApiConfig({
  DATABASE_URL: url.href,
  API_LOG_LEVEL: 'silent',
  JWT_SECRET: randomBytes(32).toString('base64url'),
});

describe(
  'meeting deletion over HTTP and PostgreSQL (FR-048, ADR 043)',
  { timeout: 30_000 },
  () => {
    let app: ReturnType<typeof buildServer>;
    const db = () => app.database!;
    const noticeVersion = 'deletion-fixture-notice';

    beforeAll(async () => {
      await admin.connect();
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      await applyMigrations(config.database!);
      app = buildServer(config, {
        attendanceSweepIntervalMs: 0,
        audioPurgeIntervalMs: 0,
      });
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

    function call(
      method: 'GET' | 'POST' | 'PUT' | 'DELETE',
      path: string,
      token: string,
      body?: unknown,
    ) {
      return app.inject({
        method,
        url: `/api/v1${path}`,
        headers: {
          authorization: `Bearer ${token}`,
          ...(method === 'POST' ? { 'idempotency-key': randomUUID() } : {}),
        },
        ...(body === undefined ? {} : { payload: body as object }),
      });
    }

    /** A project with a Leader, a Co-Leader, a Member and an outsider. */
    async function project() {
      const projectId = randomUUID();
      const leader = await account('Leader');
      const coLeader = await account('Co-Leader');
      const member = await account('مُنى Member');
      const outsider = await account('Outsider');
      await db().transaction(async (tx) => {
        await tx.insert(projects).values({ id: projectId, name: 'Fixture' });
        await tx.insert(projectMembers).values([
          { projectId, userId: leader.id, roleKey: 'leader' },
          { projectId, userId: coLeader.id, roleKey: 'co_leader' },
          { projectId, userId: member.id, roleKey: 'member' },
        ]);
      });
      return { projectId, leader, coLeader, member, outsider };
    }
    type Project = Awaited<ReturnType<typeof project>>;

    /**
     * An ended meeting with everything a real one keeps: the member's
     * attendance, consent and sealed recording, a sealed transcript and
     * summary, an approved suggestion that became a task and a pending one.
     */
    async function endedMeeting(p: Project, status = 'ended' as const) {
      const now = new Date();
      const meetingId = randomUUID();
      await db().insert(meetings).values({
        id: meetingId,
        hostUserId: p.leader.id,
        projectId: p.projectId,
        title: 'Budget review',
        startsAt: now,
        status,
        startedAt: now,
        endedAt: now,
      });
      await db().insert(meetingRecordingWindows).values({
        meetingId,
        startedBy: p.leader.id,
        startedAt: now,
        stoppedAt: now,
      });
      const participantId = randomUUID();
      const consentId = randomUUID();
      const sessionId = randomUUID();
      await db().insert(participants).values({
        id: participantId,
        meetingId,
        projectId: p.projectId,
        userId: p.member.id,
        conferenceApp: 'other',
        consentState: 'granted',
        consentEventNumber: 1,
      });
      await db().insert(attendanceIntervals).values({
        participantId,
        joinedAt: now,
        leftAt: now,
        leaveReason: 'meeting_ended',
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
      const storageKey = randomUUID();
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
        .values({ ...chunk, storageKey });
      const jobId = randomUUID();
      await db().transaction(async (tx) => {
        await tx.insert(processingJobs).values({
          id: jobId,
          meetingId,
          requestedBy: p.leader.id,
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
      const line = randomUUID();
      await db().insert(transcriptSegments).values({
        id: line,
        jobId,
        sessionId,
        lineNumber: 1,
        startMs: 1000,
        endMs: 1500,
        mediaStartMs: 1000,
        mediaEndMs: 1500,
        clockUncertaintyMs: 0,
        speakerName: 'Mona',
        originalText: 'Mona will send the survey.',
        text: 'Mona will send the survey.',
        publishedEpoch: 1,
      });
      await db()
        .update(processingJobs)
        .set({ transcriptSealedAt: new Date(), transcriptLineCount: 1 })
        .where(eq(processingJobs.id, jobId));
      await db().insert(meetingSummaries).values({
        jobId,
        overview: 'Fixture overview',
        languageTag: 'en',
        isMain: true,
        publishedEpoch: 1,
      });
      await db().insert(summaryEntries).values({
        jobId,
        languageTag: 'en',
        kind: 'topic',
        position: 1,
        title: 'Survey',
        body: 'Fixture topic text',
      });
      await db().insert(summaryEvidence).values({
        jobId,
        languageTag: 'en',
        kind: 'topic',
        position: 1,
        segmentId: line,
      });
      await db()
        .update(meetingSummaries)
        .set({ sealedAt: new Date() })
        .where(eq(meetingSummaries.jobId, jobId));
      const item = async (title: string, position: number) => {
        const id = randomUUID();
        const details = { assigneeId: p.member.id };
        await db()
          .insert(extractedItems)
          .values({
            id,
            jobId,
            typeKey: 'task',
            title,
            details,
            original: { title, details, evidenceSegmentIds: [line] },
            warnings: [],
            position,
            publishedEpoch: 1,
          });
        await db()
          .insert(itemEvidence)
          .values({ itemId: id, jobId, segmentId: line });
        return id;
      };
      const approved = await item('Send the survey', 1);
      const pending = await item('Book the lab', 2);
      await db()
        .update(processingJobs)
        .set({ itemsSealedAt: new Date() })
        .where(eq(processingJobs.id, jobId));
      const review = await call(
        'POST',
        `/extracted-items/${approved}/reviews`,
        p.leader.token,
        { action: 'approve', expectedRevision: 1 },
      );
      expect(review.statusCode, review.body).toBe(201);
      const task = review.json<{ task: Task }>().task;
      return {
        meetingId,
        participantId,
        sessionId,
        jobId,
        storageKey,
        approved,
        pending,
        task,
      };
    }

    async function count(table: PgTable, where: SQL) {
      const [row] = await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(table)
        .where(where);
      return row?.n ?? 0;
    }

    it('lets only the Leader delete, and never while the meeting is live', async () => {
      const p = await project();
      const m = await endedMeeting(p);
      for (const who of [p.coLeader, p.member]) {
        const refused = await call(
          'DELETE',
          `/meetings/${m.meetingId}`,
          who.token,
        );
        expect(refused.statusCode).toBe(403);
      }
      const outsider = await call(
        'DELETE',
        `/meetings/${m.meetingId}`,
        p.outsider.token,
      );
      expect(outsider.statusCode).toBe(404);

      const live = randomUUID();
      await db().insert(meetings).values({
        id: live,
        hostUserId: p.leader.id,
        projectId: p.projectId,
        title: 'Live',
        startsAt: new Date(),
        status: 'in_progress',
        startedAt: new Date(),
      });
      const refused = await call('DELETE', `/meetings/${live}`, p.leader.token);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ code: 'meeting_live' });
      expect(await count(meetings, eq(meetings.id, live))).toBe(1);
      expect(await count(meetings, eq(meetings.id, m.meetingId))).toBe(1);
    });

    it('deletes every row of an ended meeting and keeps its approved task', async () => {
      const p = await project();
      const m = await endedMeeting(p);
      const other = await endedMeeting(p);
      const manual = await call(
        'POST',
        `/projects/${p.projectId}/tasks`,
        p.leader.token,
        {
          title: 'Manual task',
        },
      );
      expect(manual.statusCode, manual.body).toBe(201);

      const deleted = await call(
        'DELETE',
        `/meetings/${m.meetingId}`,
        p.leader.token,
      );
      expect(deleted.statusCode, deleted.body).toBe(204);

      const jobs = [m.jobId];
      const items = [m.approved, m.pending];
      expect(await count(meetings, eq(meetings.id, m.meetingId))).toBe(0);
      expect(
        await count(
          meetingRecordingWindows,
          eq(meetingRecordingWindows.meetingId, m.meetingId),
        ),
      ).toBe(0);
      expect(
        await count(participants, eq(participants.meetingId, m.meetingId)),
      ).toBe(0);
      expect(
        await count(
          attendanceIntervals,
          eq(attendanceIntervals.participantId, m.participantId),
        ),
      ).toBe(0);
      expect(
        await count(
          consentRecords,
          eq(consentRecords.participantId, m.participantId),
        ),
      ).toBe(0);
      expect(
        await count(recordingSessions, eq(recordingSessions.id, m.sessionId)),
      ).toBe(0);
      expect(
        await count(audioChunks, eq(audioChunks.sessionId, m.sessionId)),
      ).toBe(0);
      expect(
        await count(processingJobs, inArray(processingJobs.id, jobs)),
      ).toBe(0);
      expect(await count(jobInputs, inArray(jobInputs.jobId, jobs))).toBe(0);
      expect(
        await count(jobInputSessions, inArray(jobInputSessions.jobId, jobs)),
      ).toBe(0);
      expect(
        await count(
          transcriptSegments,
          inArray(transcriptSegments.jobId, jobs),
        ),
      ).toBe(0);
      expect(
        await count(meetingSummaries, inArray(meetingSummaries.jobId, jobs)),
      ).toBe(0);
      expect(
        await count(summaryEntries, inArray(summaryEntries.jobId, jobs)),
      ).toBe(0);
      expect(
        await count(summaryEvidence, inArray(summaryEvidence.jobId, jobs)),
      ).toBe(0);
      expect(
        await count(extractedItems, inArray(extractedItems.id, items)),
      ).toBe(0);
      expect(
        await count(itemEvidence, inArray(itemEvidence.itemId, items)),
      ).toBe(0);
      expect(await count(reviews, inArray(reviews.itemId, items))).toBe(0);
      expect(
        await count(taskSourceItems, inArray(taskSourceItems.itemId, items)),
      ).toBe(0);

      // The other meeting is untouched.
      expect(await count(meetings, eq(meetings.id, other.meetingId))).toBe(1);
      expect(
        await count(extractedItems, eq(extractedItems.jobId, other.jobId)),
      ).toBe(2);

      // The approved task stays, with its history, and says its source is gone.
      const listed = await call(
        'GET',
        `/projects/${p.projectId}/tasks`,
        p.member.token,
      );
      expect(listed.statusCode).toBe(200);
      const byId = new Map(
        listed.json<{ items: Task[] }>().items.map((row) => [row.id, row]),
      );
      expect(byId.get(m.task.id)).toMatchObject({
        id: m.task.id,
        title: 'Send the survey',
        assigneeId: p.member.id,
        sourceItemId: null,
        sourceMeetingId: null,
        evidenceSegmentIds: [],
      });
      expect(byId.get(m.task.id)?.sourceMeetingDeletedAt).toEqual(
        expect.any(String),
      );
      expect(await count(taskChanges, eq(taskChanges.taskId, m.task.id))).toBe(
        1,
      );
      expect(
        byId.get(manual.json<Task>().id)?.sourceMeetingDeletedAt,
      ).toBeNull();
      expect(byId.get(other.task.id)).toMatchObject({
        sourceMeetingId: other.meetingId,
        sourceMeetingDeletedAt: null,
      });

      // The audio file waits for the purge loop, and the log keeps no content.
      expect(
        await count(
          audioPurgeQueue,
          eq(audioPurgeQueue.storageKey, m.storageKey),
        ),
      ).toBe(1);
      const [log] = await db()
        .select()
        .from(deletionLog)
        .where(eq(deletionLog.targetId, m.meetingId));
      expect(log).toMatchObject({
        kind: 'meeting',
        projectId: p.projectId,
        actorId: p.leader.id,
      });
      expect(log?.rowCounts).toMatchObject({
        meetings: 1,
        participants: 1,
        recording_sessions: 1,
        audio_chunks: 1,
        transcript_segments: 1,
        extracted_items: 2,
        reviews: 1,
        tasks_detached: 1,
        audio_purge_queue: 1,
      });
      expect(JSON.stringify(log)).not.toMatch(/Budget|survey|Mona/i);
    });

    it('answers 410 to members and the recording owner, and 404 to anyone else', async () => {
      const p = await project();
      const m = await endedMeeting(p);
      expect(
        (await call('DELETE', `/meetings/${m.meetingId}`, p.leader.token))
          .statusCode,
      ).toBe(204);

      for (const who of [p.leader, p.member]) {
        const gone = await call('GET', `/meetings/${m.meetingId}`, who.token);
        expect(gone.statusCode).toBe(410);
        expect(gone.json()).toMatchObject({
          code: 'meeting_deleted',
          meetingId: m.meetingId,
        });
      }
      expect(
        (await call('GET', `/meetings/${m.meetingId}`, p.outsider.token))
          .statusCode,
      ).toBe(404);
      expect(
        (
          await call(
            'GET',
            `/processing-jobs/${m.jobId}/summary`,
            p.member.token,
          )
        ).statusCode,
      ).toBe(410);
      expect(
        (
          await call(
            'GET',
            `/meetings/${m.meetingId}/processing-jobs/latest`,
            p.member.token,
          )
        ).statusCode,
      ).toBe(410);
      expect(
        (
          await call(
            'POST',
            `/extracted-items/${m.pending}/reviews`,
            p.leader.token,
            {
              action: 'reject',
              expectedRevision: 1,
            },
          )
        ).statusCode,
      ).toBe(410);

      // The recorder's own late upload learns the meeting is gone.
      const upload = await app.inject({
        method: 'PUT',
        url: `/api/v1/recording-sessions/${m.sessionId}/chunks/1`,
        headers: {
          authorization: `Bearer ${p.member.token}`,
          'content-type': 'application/octet-stream',
        },
        payload: Buffer.from('fLaC'),
      });
      expect(upload.statusCode).toBe(410);
      expect(upload.json()).toMatchObject({
        code: 'meeting_deleted',
        meetingId: m.meetingId,
      });
      const opened = await call(
        'POST',
        `/participants/${m.participantId}/recording-sessions`,
        p.member.token,
        {},
      );
      expect(opened.statusCode).toBe(410);

      // A removed member is told nothing more.
      await db()
        .update(projectMembers)
        .set({
          roleKey: 'member',
          removedAt: new Date(),
          removedBy: p.leader.id,
        })
        .where(
          sql`${projectMembers.projectId} = ${p.projectId} AND ${projectMembers.userId} = ${p.coLeader.id}`,
        );
      expect(
        (await call('GET', `/meetings/${m.meetingId}`, p.coLeader.token))
          .statusCode,
      ).toBe(404);

      const listed = await call(
        'GET',
        `/projects/${p.projectId}/meetings`,
        p.member.token,
      );
      expect(
        listed.json<{ items: { id: string }[] }>().items.map((row) => row.id),
      ).not.toContain(m.meetingId);
      expect(
        await count(
          deletedResources,
          eq(deletedResources.meetingId, m.meetingId),
        ),
      ).toBe(6);
    });

    it('deletes a scheduled meeting that has nothing recorded', async () => {
      const p = await project();
      const created = await call(
        'POST',
        `/projects/${p.projectId}/meetings`,
        p.member.token,
        {
          title: 'Planning',
          startsAt: '2090-01-02T09:00:00.000Z',
        },
      );
      expect(created.statusCode, created.body).toBe(201);
      const id = created.json<{ id: string }>().id;
      expect(
        (await call('DELETE', `/meetings/${id}`, p.leader.token)).statusCode,
      ).toBe(204);
      expect(
        (await call('DELETE', `/meetings/${id}`, p.leader.token)).statusCode,
      ).toBe(410);
      expect(await count(meetings, eq(meetings.id, id))).toBe(0);
    });

    it('keeps the append-only guards outside a purge and refuses updates inside one', async () => {
      const p = await project();
      const m = await endedMeeting(p);
      const failsWith = async (run: () => Promise<unknown>) => {
        const error = await run().then(
          () => undefined,
          (caught: unknown) =>
            caught as { cause?: { code?: string }; code?: string },
        );
        expect(error).toBeDefined();
        return error?.cause?.code ?? error?.code;
      };
      expect(
        await failsWith(() =>
          db().delete(reviews).where(eq(reviews.itemId, m.approved)),
        ),
      ).toBe('23000');
      expect(
        await failsWith(() =>
          db()
            .delete(transcriptSegments)
            .where(eq(transcriptSegments.jobId, m.jobId)),
        ),
      ).toBe('23000');
      expect(
        await failsWith(() =>
          db()
            .delete(consentRecords)
            .where(eq(consentRecords.participantId, m.participantId)),
        ),
      ).toBe('23514');
      expect(
        await failsWith(() =>
          db()
            .delete(taskSourceItems)
            .where(eq(taskSourceItems.itemId, m.approved)),
        ),
      ).toBe('23000');
      expect(
        await failsWith(() =>
          db().transaction(async (tx) => {
            await tx.execute(
              sql`SELECT set_config('tracemate.purge', 'on', true)`,
            );
            await tx
              .update(reviews)
              .set({ reason: 'Changed' })
              .where(eq(reviews.itemId, m.approved));
          }),
        ),
      ).toBe('23000');
      expect(
        await failsWith(() =>
          db().transaction(async (tx) => {
            await tx.execute(
              sql`SELECT set_config('tracemate.purge', 'on', true)`,
            );
            await tx
              .update(transcriptSegments)
              .set({ originalText: 'Changed' })
              .where(eq(transcriptSegments.jobId, m.jobId));
          }),
        ),
      ).toBe('23000');

      expect(
        (await call('DELETE', `/meetings/${m.meetingId}`, p.leader.token))
          .statusCode,
      ).toBe(204);
      expect(
        await failsWith(() =>
          db().delete(deletionLog).where(eq(deletionLog.targetId, m.meetingId)),
        ),
      ).toBe('23000');
      expect(
        await failsWith(() =>
          db()
            .update(deletedResources)
            .set({ ownerUserId: null })
            .where(eq(deletedResources.meetingId, m.meetingId)),
        ),
      ).toBe('23000');
      // The setting does not outlive the purge transaction.
      const [setting] = (
        await db().execute(
          sql`SELECT current_setting('tracemate.purge', true) AS value`,
        )
      ).rows as { value: string | null }[];
      expect(setting?.value ?? '').not.toBe('on');
    });

    it('removes queued audio files, keeps a failed one queued and treats a missing one as removed', async () => {
      const keys = [randomUUID(), randomUUID(), randomUUID()];
      await db()
        .insert(audioPurgeQueue)
        .values(keys.map((storageKey) => ({ storageKey })));
      const discarded: string[] = [];
      const storage = {
        async discard(key: string) {
          if (key === keys[1])
            throw Object.assign(new Error('gone'), { code: 'ENOENT' });
          if (key === keys[2])
            throw Object.assign(new Error('busy'), { code: 'EBUSY' });
          discarded.push(key);
        },
      };
      const first = await drainAudioPurge(db(), storage);
      expect(first).toMatchObject({ failed: 1 });
      expect(discarded).toContain(keys[0]);
      const left = await db()
        .select()
        .from(audioPurgeQueue)
        .where(inArray(audioPurgeQueue.storageKey, keys));
      expect(left).toEqual([
        expect.objectContaining({ storageKey: keys[2], attempts: 1 }),
      ]);
      await drainAudioPurge(db(), { discard: async () => {} });
      expect(
        await count(audioPurgeQueue, inArray(audioPurgeQueue.storageKey, keys)),
      ).toBe(0);
    });
  },
);
