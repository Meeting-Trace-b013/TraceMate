import { randomBytes, randomUUID } from 'node:crypto';
import type {
  ApprovedProjectItemPage,
  ExtractedItem,
  RejectedProjectItemPage,
  ReviewQueuePage,
  Task,
  TaskChangePage,
  TaskPage,
} from '@tracemate/contracts';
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
  extractedItems,
  itemEvidence,
  jobInputs,
  jobInputSessions,
  meetings,
  participants,
  processingJobs,
  projectMembers,
  projects,
  recordingSessions,
  taskChanges,
  tasks,
  transcriptSegments,
  users,
} from '../src/db/schema.js';
import { sessionDurationSeconds } from '../src/modules/auth/store.js';
import { buildServer } from '../src/server.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const databaseName = `tracemate_tasks_${randomUUID().replaceAll('-', '')}`;
const url = new URL(databaseUrl);
url.pathname = `/${databaseName}`;
const config = readApiConfig({
  DATABASE_URL: url.href,
  API_LOG_LEVEL: 'silent',
  JWT_SECRET: randomBytes(32).toString('base64url'),
});

const past = '2020-01-02T09:00:00.000Z';
const future = '2090-01-02T09:00:00.000Z';

describe(
  'tasks and the review queue over HTTP and PostgreSQL (FR-015, FR-016, FR-030)',
  { timeout: 30_000 },
  () => {
    let app: ReturnType<typeof buildServer>;
    const db = () => app.database!;
    const noticeVersion = 'tasks-fixture-notice';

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

    /** A project with a Leader, a Co-Leader, a reviewing Member, two Members and an outsider. */
    async function fixture() {
      const projectId = randomUUID();
      const leader = await account('Leader');
      const coLeader = await account('Co-Leader');
      const reviewer = await account('Reviewer');
      const member = await account('مُنى Member');
      const other = await account('Other member');
      const outsider = await account('Outsider');
      await db().transaction(async (tx) => {
        await tx.insert(projects).values({ id: projectId, name: 'Fixture' });
        await tx.insert(projectMembers).values([
          { projectId, userId: leader.id, roleKey: 'leader' },
          { projectId, userId: coLeader.id, roleKey: 'co_leader' },
          {
            projectId,
            userId: reviewer.id,
            roleKey: 'member',
            canReview: true,
          },
          { projectId, userId: member.id, roleKey: 'member' },
          { projectId, userId: other.id, roleKey: 'member' },
        ]);
      });
      return { projectId, leader, coLeader, reviewer, member, other, outsider };
    }
    type Fixture = Awaited<ReturnType<typeof fixture>>;

    function call(
      method: 'GET' | 'POST' | 'PATCH',
      path: string,
      token: string,
      body?: unknown,
      key: string | null = randomUUID(),
    ) {
      return app.inject({
        method,
        url: `/api/v1${path}`,
        headers: {
          authorization: `Bearer ${token}`,
          ...(method !== 'GET' && key ? { 'idempotency-key': key } : {}),
        },
        ...(body === undefined ? {} : { payload: body as object }),
      });
    }

    async function create(f: Fixture, body: object, token = f.leader.token) {
      const response = await call(
        'POST',
        `/projects/${f.projectId}/tasks`,
        token,
        body,
      );
      expect(response.statusCode, response.body).toBe(201);
      return response.json<Task>();
    }

    const update = (
      taskId: string,
      token: string,
      body: object,
      key?: string,
    ) => call('PATCH', `/tasks/${taskId}`, token, body, key);

    const history = async (taskId: string, token: string) =>
      (
        await call('GET', `/tasks/${taskId}/history`, token)
      ).json<TaskChangePage>();

    const list = async (f: Fixture, token: string, query = '') =>
      (
        await call('GET', `/projects/${f.projectId}/tasks${query}`, token)
      ).json<TaskPage>();

    it('lets the Leader and Co-Leaders create a task once, and nobody else', async () => {
      const f = await fixture();
      const body = {
        title: 'مراجعة the survey',
        description: 'Check every question.',
        assigneeId: f.member.id.toUpperCase(),
        dueAt: future,
        priority: 'high',
      };
      const key = randomUUID();
      const first = await call(
        'POST',
        `/projects/${f.projectId}/tasks`,
        f.leader.token,
        body,
        key,
      );
      expect(first.statusCode).toBe(201);
      const task = first.json<Task>();
      expect(task).toMatchObject({
        title: 'مراجعة the survey',
        assigneeId: f.member.id,
        dueAt: future,
        priority: 'high',
        status: 'todo',
        sourceItemId: null,
        sourceMeetingId: null,
        evidenceSegmentIds: [],
        overdue: false,
        revision: 1,
      });
      // A replay returns the same task and makes no second one.
      const replay = await call(
        'POST',
        `/projects/${f.projectId}/tasks`,
        f.leader.token,
        body,
        key,
      );
      expect(replay.statusCode).toBe(201);
      expect(replay.json<Task>().id).toBe(task.id);
      expect(
        (await list(f, f.member.token)).items.map((item) => item.id),
      ).toEqual([task.id]);

      await create(f, { title: 'Book the lab' }, f.coLeader.token);
      const denied = await call(
        'POST',
        `/projects/${f.projectId}/tasks`,
        f.member.token,
        { title: 'Mine' },
      );
      expect(denied.statusCode).toBe(403);
      const reviewerDenied = await call(
        'POST',
        `/projects/${f.projectId}/tasks`,
        f.reviewer.token,
        { title: 'Mine' },
      );
      expect(reviewerDenied.statusCode).toBe(403);
      expect(
        (
          await call(
            'POST',
            `/projects/${f.projectId}/tasks`,
            f.outsider.token,
            { title: 'X' },
          )
        ).statusCode,
      ).toBe(404);

      // The first history entry records the creation and its values.
      const entries = (await history(task.id, f.member.token)).items;
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        actorId: f.leader.id,
        actorName: 'Leader',
        note: null,
        changes: {
          created: {
            from: null,
            to: {
              title: 'مراجعة the survey',
              assigneeId: f.member.id,
              priority: 'high',
              status: 'todo',
            },
          },
        },
      });
      const [row] = await db()
        .select()
        .from(tasks)
        .where(eq(tasks.id, task.id));
      expect(row?.createdBy).toBe(f.leader.id);
    });

    it('refuses invalid tasks and an owner from outside the project', async () => {
      const f = await fixture();
      const path = `/projects/${f.projectId}/tasks`;
      for (const body of [
        {},
        { title: '   ' },
        { title: 'A', priority: 'urgent' },
        { title: 'A', dueAt: 'tomorrow' },
        { title: 'A', sourceItemId: randomUUID() },
        { title: 'Line one\nline two' },
        { title: 'x'.repeat(201) },
        { title: 'Bell\u0007' },
        { title: 'A', description: 'Lone \ud800 surrogate' },
      ]) {
        const response = await call('POST', path, f.leader.token, body);
        expect(response.statusCode, JSON.stringify(body)).toBe(400);
      }
      const outside = await call('POST', path, f.leader.token, {
        title: 'A',
        assigneeId: f.outsider.id,
      });
      expect(outside.statusCode).toBe(422);
      expect(outside.json().code).toBe('invalid_task_assignee');
      const noKey = await call(
        'POST',
        path,
        f.leader.token,
        { title: 'A' },
        null,
      );
      expect(noKey.statusCode).toBe(400);
    });

    it('lets a Member change only the status of their own task, never cancel it, with history', async () => {
      const f = await fixture();
      const task = await create(f, {
        title: 'Draft chapter 4',
        assigneeId: f.member.id,
        dueAt: future,
      });

      const moved = await update(task.id, f.member.token, {
        expectedRevision: 1,
        status: 'in_progress',
        note: 'Started the outline.',
      });
      expect(moved.statusCode, moved.body).toBe(200);
      expect(moved.json<Task>()).toMatchObject({
        status: 'in_progress',
        revision: 2,
      });

      for (const body of [
        { expectedRevision: 2, status: 'cancelled' },
        { expectedRevision: 2, dueAt: future.replace('2090', '2091') },
        { expectedRevision: 2, title: 'Renamed' },
        { expectedRevision: 2, assigneeId: f.other.id },
        { expectedRevision: 2, status: 'done', priority: 'low' },
      ]) {
        const response = await update(task.id, f.member.token, body);
        expect(response.statusCode, JSON.stringify(body)).toBe(403);
      }
      // Another Member's task, and a stale revision.
      expect(
        (
          await update(task.id, f.other.token, {
            expectedRevision: 2,
            status: 'done',
          })
        ).statusCode,
      ).toBe(403);
      const stale = await update(task.id, f.member.token, {
        expectedRevision: 1,
        status: 'done',
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().code).toBe('revision_conflict');

      // Only managers cancel, and a Member cannot reopen a cancelled task.
      const cancelled = await update(task.id, f.coLeader.token, {
        expectedRevision: 2,
        status: 'cancelled',
        note: 'Merged into chapter 3.',
      });
      expect(cancelled.statusCode).toBe(200);
      expect(
        (
          await update(task.id, f.member.token, {
            expectedRevision: 3,
            status: 'todo',
          })
        ).statusCode,
      ).toBe(403);

      const entries = (await history(task.id, f.member.token)).items;
      expect(
        entries.map((entry) => [entry.actorId, entry.note, entry.changes]),
      ).toEqual([
        [
          f.leader.id,
          null,
          expect.objectContaining({ created: expect.any(Object) }),
        ],
        [
          f.member.id,
          'Started the outline.',
          { status: { from: 'todo', to: 'in_progress' } },
        ],
        [
          f.coLeader.id,
          'Merged into chapter 3.',
          { status: { from: 'in_progress', to: 'cancelled' } },
        ],
      ]);
    });

    it('lets a manager change every field in one recorded change, and ignores a change to nothing', async () => {
      const f = await fixture();
      const task = await create(f, { title: 'Book the lab', priority: 'low' });
      const key = randomUUID();
      const body = {
        expectedRevision: 1,
        title: 'Book the lab for Sunday',
        description: 'Room 3',
        assigneeId: f.other.id,
        dueAt: future,
        priority: 'medium',
        status: 'blocked',
        note: 'Waiting for the booking office.',
      };
      const changed = await update(task.id, f.coLeader.token, body, key);
      expect(changed.statusCode).toBe(200);
      expect(changed.json<Task>()).toMatchObject({
        title: 'Book the lab for Sunday',
        description: 'Room 3',
        assigneeId: f.other.id,
        dueAt: future,
        priority: 'medium',
        status: 'blocked',
        revision: 2,
      });
      // The same request again is a replay, not a second change.
      expect(
        (await update(task.id, f.coLeader.token, body, key)).statusCode,
      ).toBe(200);
      const same = await update(task.id, f.leader.token, {
        expectedRevision: 2,
        priority: 'medium',
      });
      expect(same.statusCode).toBe(200);
      expect(same.json<Task>().revision).toBe(2);

      const entries = (await history(task.id, f.other.token)).items;
      expect(entries).toHaveLength(2);
      expect(entries[1]).toMatchObject({
        actorId: f.coLeader.id,
        note: 'Waiting for the booking office.',
        changes: {
          title: { from: 'Book the lab', to: 'Book the lab for Sunday' },
          description: { from: null, to: 'Room 3' },
          assigneeId: { from: null, to: f.other.id },
          dueAt: { from: null, to: future },
          priority: { from: 'low', to: 'medium' },
          status: { from: 'todo', to: 'blocked' },
        },
      });

      const outside = await update(task.id, f.leader.token, {
        expectedRevision: 2,
        assigneeId: f.outsider.id,
      });
      expect(outside.statusCode).toBe(422);
      expect(
        (
          await update(task.id, f.leader.token, {
            expectedRevision: 2,
            note: 'Only a note',
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await update(task.id, f.outsider.token, {
            expectedRevision: 2,
            status: 'done',
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (await call('GET', `/tasks/${task.id}/history`, f.outsider.token))
          .statusCode,
      ).toBe(404);
    });

    it('flags open tasks past their deadline and filters mine and cancelled', async () => {
      const f = await fixture();
      const late = await create(f, {
        title: 'Late',
        assigneeId: f.member.id,
        dueAt: past,
      });
      const done = await create(f, {
        title: 'Late but done',
        assigneeId: f.member.id,
        dueAt: past,
      });
      await update(done.id, f.leader.token, {
        expectedRevision: 1,
        status: 'done',
      });
      const later = await create(f, {
        title: 'Later',
        assigneeId: f.other.id,
        dueAt: future,
      });
      const dropped = await create(f, {
        title: 'Dropped',
        assigneeId: f.member.id,
      });
      await update(dropped.id, f.leader.token, {
        expectedRevision: 1,
        status: 'cancelled',
      });

      const all = await list(f, f.member.token);
      expect(all.items.map((task) => [task.title, task.overdue])).toEqual([
        ['Late', true],
        ['Late but done', false],
        ['Later', false],
      ]);
      expect(late.overdue).toBe(true);
      expect(
        (await list(f, f.member.token, '?mine=true')).items.map(
          (task) => task.id,
        ),
      ).toEqual([late.id, done.id]);
      expect(
        (
          await list(f, f.member.token, '?mine=true&includeCancelled=true')
        ).items.map((task) => task.id),
      ).toEqual([late.id, done.id, dropped.id]);
      expect(
        (await list(f, f.other.token, '?mine=true')).items.map(
          (task) => task.id,
        ),
      ).toEqual([later.id]);
      expect(
        (
          await call(
            'GET',
            `/projects/${f.projectId}/tasks?mine=yes`,
            f.member.token,
          )
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await call(
            'GET',
            `/projects/${f.projectId}/tasks?cursor=nope`,
            f.member.token,
          )
        ).statusCode,
      ).toBe(400);
      expect(
        (await call('GET', `/projects/${f.projectId}/tasks`, f.outsider.token))
          .statusCode,
      ).toBe(404);
    });

    it('pages tasks and history without repeating or skipping one', async () => {
      const f = await fixture();
      const ids: string[] = [];
      for (let index = 0; index < 52; index += 1)
        ids.push((await create(f, { title: `Task ${index + 1}` })).id);
      const first = await list(f, f.member.token);
      expect(first.items).toHaveLength(50);
      expect(first.nextCursor).not.toBeNull();
      const second = await list(
        f,
        f.member.token,
        `?cursor=${encodeURIComponent(first.nextCursor!)}`,
      );
      expect(second.nextCursor).toBeNull();
      expect([...first.items, ...second.items].map((task) => task.id)).toEqual(
        ids,
      );

      const [taskId] = ids;
      let revision = 1;
      for (const status of Array.from({ length: 26 }, () => [
        'in_progress',
        'todo',
      ]).flat()) {
        const moved = await update(taskId!, f.leader.token, {
          expectedRevision: revision,
          status,
        });
        expect(moved.statusCode).toBe(200);
        revision += 1;
      }
      const page = await history(taskId!, f.member.token);
      expect(page.items).toHaveLength(50);
      const rest = (
        await call(
          'GET',
          `/tasks/${taskId}/history?cursor=${encodeURIComponent(page.nextCursor!)}`,
          f.member.token,
        )
      ).json<TaskChangePage>();
      const all = [...page.items, ...rest.items];
      expect(all).toHaveLength(53);
      expect(new Set(all.map((entry) => entry.id)).size).toBe(53);
      expect(rest.nextCursor).toBeNull();
    });

    /** A meeting with one recording, a processing job and transcript lines. */
    async function meetingWithJob(f: Fixture, title = 'Weekly sync') {
      const now = new Date();
      const meetingId = randomUUID();
      await db().insert(meetings).values({
        id: meetingId,
        hostUserId: f.leader.id,
        projectId: f.projectId,
        title,
        startsAt: now,
        status: 'ended',
        startedAt: now,
        endedAt: now,
      });
      const participantId = randomUUID();
      const consentId = randomUUID();
      const sessionId = randomUUID();
      await db().insert(participants).values({
        id: participantId,
        meetingId,
        projectId: f.projectId,
        userId: f.member.id,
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
      const jobId = randomUUID();
      await db().transaction(async (tx) => {
        await tx.insert(processingJobs).values({
          id: jobId,
          meetingId,
          requestedBy: f.leader.id,
          status: 'succeeded',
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
      let lineNumber = 0;
      async function line(text: string, echoOfLine?: number) {
        const id = randomUUID();
        lineNumber += 1;
        await db()
          .insert(transcriptSegments)
          .values({
            id,
            jobId,
            sessionId,
            lineNumber,
            clockUncertaintyMs: 0,
            startMs: lineNumber * 1000,
            endMs: lineNumber * 1000 + 500,
            speakerName: 'Mona',
            text,
            originalText: text,
            ...(echoOfLine === undefined
              ? {}
              : { qualityFlags: ['echo'], duplicateOfLine: echoOfLine }),
          });
        return id;
      }
      async function item(
        typeKey: ExtractedItem['typeKey'],
        title: string,
        evidence: string[] = [],
        details: ExtractedItem['details'] = {},
        place?: number,
      ) {
        const id = randomUUID();
        await db()
          .insert(extractedItems)
          .values({
            id,
            jobId,
            typeKey,
            title,
            details,
            original: { title, details, evidenceSegmentIds: evidence },
            warnings: evidence.length ? [] : ['missing_evidence'],
            ...(place === undefined
              ? {}
              : { position: place, publishedEpoch: 1 }),
          });
        if (evidence.length)
          await db()
            .insert(itemEvidence)
            .values(
              evidence.map((segmentId) => ({ itemId: id, jobId, segmentId })),
            );
        return id;
      }
      return { meetingId, jobId, sessionId, line, item };
    }

    it('lists pending suggestions only to reviewers, with their meeting and evidence lines', async () => {
      const f = await fixture();
      const older = await meetingWithJob(f, 'Kickoff');
      const oldItem = await older.item('question', 'Who books the lab?');
      const meeting = await meetingWithJob(f, 'مراجعة Weekly');
      const first = await meeting.line('We decided on the template.');
      const second = await meeting.line('Everyone uses the shared one.');
      // An echo of the first line, which evidence may never cite.
      await meeting.line('We decided on the template.', 1);
      const decision = await meeting.item(
        'decision',
        'Use the shared template',
        [second, first],
      );
      const decided = await meeting.item('problem', 'Already rejected', [
        first,
      ]);
      const rejected = await call(
        'POST',
        `/extracted-items/${decided}/reviews`,
        f.leader.token,
        { action: 'reject', expectedRevision: 1 },
      );
      expect(rejected.statusCode).toBe(201);

      const path = `/projects/${f.projectId}/review-queue`;
      for (const who of [f.member, f.other])
        expect((await call('GET', path, who.token)).statusCode).toBe(403);
      expect((await call('GET', path, f.outsider.token)).statusCode).toBe(404);
      for (const who of [f.leader, f.coLeader, f.reviewer])
        expect((await call('GET', path, who.token)).statusCode).toBe(200);

      const page = (
        await call('GET', path, f.reviewer.token)
      ).json<ReviewQueuePage>();
      // The newest job first, and nothing already decided.
      expect(
        page.items.map((entry) => [entry.meetingTitle, entry.item.id]),
      ).toEqual([
        ['مراجعة Weekly', decision],
        ['Kickoff', oldItem],
      ]);
      const [top] = page.items;
      expect(top?.item).toMatchObject({
        meetingId: meeting.meetingId,
        reviewStatus: 'pending',
        typeKey: 'decision',
      });
      // Evidence lines come in transcript order, whatever order they were cited in.
      expect(top?.item.evidenceSegmentIds.sort()).toEqual(
        [first, second].sort(),
      );
      expect(top?.evidence).toEqual([
        {
          segmentId: first,
          speakerName: 'Mona',
          startMs: 1000,
          text: 'We decided on the template.',
        },
        {
          segmentId: second,
          speakerName: 'Mona',
          startMs: 2000,
          text: 'Everyone uses the shared one.',
        },
      ]);
      expect(page.items[1]?.item.warnings).toEqual(['missing_evidence']);
    });

    it('pages the review queue across jobs without repeating an item', async () => {
      const f = await fixture();
      const older = await meetingWithJob(f, 'Older');
      const newer = await meetingWithJob(f, 'Newer');
      const expected: string[] = [];
      const newest: string[] = [];
      for (let index = 0; index < 30; index += 1)
        newest.push(await newer.item('question', `Newer ${index}`));
      const oldest: string[] = [];
      for (let index = 0; index < 30; index += 1)
        oldest.push(await older.item('question', `Older ${index}`));
      expected.push(...newest.sort(), ...oldest.sort());
      const path = `/projects/${f.projectId}/review-queue`;
      const first = (
        await call('GET', path, f.leader.token)
      ).json<ReviewQueuePage>();
      expect(first.items).toHaveLength(50);
      const second = (
        await call(
          'GET',
          `${path}?cursor=${encodeURIComponent(first.nextCursor!)}`,
          f.leader.token,
        )
      ).json<ReviewQueuePage>();
      expect(second.nextCursor).toBeNull();
      expect(
        [...first.items, ...second.items].map((entry) => entry.item.id),
      ).toEqual(expected);
    });

    it('leaves out unsealed, replaced and quarantined material', async () => {
      const f = await fixture();
      const replaced = await meetingWithJob(f, 'Replaced');
      await replaced.item('decision', 'From a replaced job');
      await db()
        .update(processingJobs)
        .set({ supersededAt: new Date() })
        .where(eq(processingJobs.id, replaced.jobId));
      const unsealed = await meetingWithJob(f, 'Unsealed');
      // Published by a worker claim after the transcript, but the job has
      // not sealed its items yet.
      await db()
        .update(processingJobs)
        .set({
          transcriptSealedAt: new Date(),
          transcriptLineCount: 0,
          leaseEpoch: 1,
        })
        .where(eq(processingJobs.id, unsealed.jobId));
      await unsealed.item('decision', 'Still staging', [], {}, 1);
      const quarantined = await meetingWithJob(f, 'Quarantined');
      const line = await quarantined.line('Said before withdrawing.');
      const kept = await quarantined.item('progress', 'Survey half done', [
        line,
      ]);
      await db()
        .update(recordingSessions)
        .set({ status: 'quarantined' })
        .where(eq(recordingSessions.id, quarantined.sessionId));

      const page = (
        await call(
          'GET',
          `/projects/${f.projectId}/review-queue`,
          f.leader.token,
        )
      ).json<ReviewQueuePage>();
      expect(page.items.map((entry) => entry.item.id)).toEqual([kept]);
      expect(page.items[0]?.evidence).toEqual([]);
    });

    describe('approved and rejected items (Insights)', () => {
      const decide = async (
        itemId: string,
        token: string,
        body: { action: 'approve' | 'reject'; reason?: string },
      ) =>
        expect(
          (
            await call('POST', `/extracted-items/${itemId}/reviews`, token, {
              expectedRevision: 1,
              ...body,
            })
          ).statusCode,
        ).toBe(201);
      const approvedPath = (f: Fixture, query = '') =>
        `/projects/${f.projectId}/approved-items${query}`;
      const rejectedPath = (f: Fixture) =>
        `/projects/${f.projectId}/rejected-items`;

      it('shares approved items by type with every member, without reviewer-only fields', async () => {
        const f = await fixture();
        const meeting = await meetingWithJob(f, 'مراجعة Weekly');
        const line = await meeting.line('We decided on the template.');
        const decision = await meeting.item('decision', 'Use it', [line]);
        const question = await meeting.item('question', 'Who prints?', [line]);
        const problem = await meeting.item('problem', 'Printer broken', [line]);
        const pending = await meeting.item('decision', 'Not decided', [line]);
        for (const id of [decision, question, problem])
          await decide(id, f.reviewer.token, {
            action: 'approve',
            reason: 'A private review note',
          });
        // A rerun replaces the job; what was approved in it stays (ADR 033).
        await db()
          .update(processingJobs)
          .set({ supersededAt: new Date() })
          .where(eq(processingJobs.id, meeting.jobId));

        const read = await call(
          'GET',
          approvedPath(f, '?types=decision,agreement,question'),
          f.other.token,
        );
        expect(read.statusCode, read.body).toBe(200);
        const page = read.json<ApprovedProjectItemPage>();
        expect(page.items.map((entry) => entry.item.id).sort()).toEqual(
          [decision, question].sort(),
        );
        const shown = page.items.find((entry) => entry.item.id === decision)!;
        expect(shown).toEqual({
          item: {
            id: decision,
            meetingId: meeting.meetingId,
            processingJobId: meeting.jobId,
            typeKey: 'decision',
            title: 'Use it',
            titles: null,
            details: {},
            revision: 2,
            reviewStatus: 'approved',
            evidenceSegmentIds: [line],
          },
          meetingTitle: 'مراجعة Weekly',
          evidence: [
            {
              segmentId: line,
              speakerName: 'Mona',
              startMs: 1000,
              text: 'We decided on the template.',
            },
          ],
          decision: {
            reviewerName: 'Reviewer',
            recordedAt: expect.any(String),
          },
        });
        expect(read.body).not.toContain('private review note');
        expect(read.body).not.toContain(pending);

        const issues = (
          await call('GET', approvedPath(f, '?types=problem'), f.member.token)
        ).json<ApprovedProjectItemPage>();
        expect(issues.items.map((entry) => entry.item.id)).toEqual([problem]);
        const all = (
          await call('GET', approvedPath(f), f.leader.token)
        ).json<ApprovedProjectItemPage>();
        expect(all.items).toHaveLength(3);
      });

      it('keeps rejected items, with who, when and why, for reviewers only', async () => {
        const f = await fixture();
        const meeting = await meetingWithJob(f);
        const rejected = await meeting.item('question', 'Off topic');
        await meeting.item('question', 'Still pending');
        await decide(rejected, f.coLeader.token, {
          action: 'reject',
          reason: 'خارج الموضوع',
        });
        for (const who of [f.member, f.other])
          expect(
            (await call('GET', rejectedPath(f), who.token)).statusCode,
          ).toBe(403);
        for (const who of [f.leader, f.coLeader, f.reviewer]) {
          const page = (
            await call('GET', rejectedPath(f), who.token)
          ).json<RejectedProjectItemPage>();
          expect(page).toMatchObject({
            items: [
              {
                item: { id: rejected, reviewStatus: 'rejected' },
                meetingTitle: 'Weekly sync',
                decision: { reviewerName: 'Co-Leader', reason: 'خارج الموضوع' },
              },
            ],
            nextCursor: null,
          });
        }
      });

      it('pages, and refuses outsiders, unknown types and another project’s cursor', async () => {
        const f = await fixture();
        const foreign = await fixture();
        const meeting = await meetingWithJob(f);
        const ids: string[] = [];
        for (let index = 0; index < 52; index += 1)
          ids.push(await meeting.item('question', `Rejected ${index}`));
        await db()
          .update(extractedItems)
          .set({ reviewStatus: 'rejected', revision: 2 })
          .where(eq(extractedItems.jobId, meeting.jobId));
        const first = (
          await call('GET', rejectedPath(f), f.leader.token)
        ).json<RejectedProjectItemPage>();
        const cursor = `?cursor=${encodeURIComponent(first.nextCursor!)}`;
        const second = (
          await call('GET', rejectedPath(f) + cursor, f.leader.token)
        ).json<RejectedProjectItemPage>();
        expect(
          [...first.items, ...second.items].map((entry) => entry.item.id),
        ).toEqual(ids.sort());
        // No review was recorded for these rows, so nobody is named.
        expect(first.items[0]?.decision).toBeNull();

        for (const path of [approvedPath(f), rejectedPath(f)])
          expect((await call('GET', path, f.outsider.token)).statusCode).toBe(
            404,
          );
        for (const query of [
          '?types=decision,gossip',
          '?types=',
          '?types=task,task',
        ])
          expect(
            (await call('GET', approvedPath(f, query), f.member.token))
              .statusCode,
          ).toBe(400);
        expect(
          (
            await call(
              'GET',
              rejectedPath(foreign) + cursor,
              foreign.leader.token,
            )
          ).statusCode,
        ).toBe(400);
      });
    });

    it('records an approved AI task in its history and refuses an unknown priority', async () => {
      const f = await fixture();
      const meeting = await meetingWithJob(f);
      const line = await meeting.line('Mona will send the survey.');
      const good = await meeting.item('task', 'Send the survey', [line], {
        assigneeId: f.member.id,
        priority: 'high',
      });
      const bad = await meeting.item('task', 'Odd priority', [line], {
        assigneeId: f.member.id,
        priority: 'urgent',
      });

      const refused = await call(
        'POST',
        `/extracted-items/${bad}/reviews`,
        f.coLeader.token,
        {
          action: 'approve',
          expectedRevision: 1,
        },
      );
      expect(refused.statusCode).toBe(422);
      expect(refused.json().code).toBe('invalid_task_details');

      const approved = await call(
        'POST',
        `/extracted-items/${good}/reviews`,
        f.coLeader.token,
        {
          action: 'approve',
          expectedRevision: 1,
          reason: 'Confirmed in the meeting.',
        },
      );
      expect(approved.statusCode, approved.body).toBe(201);
      const task = approved.json<{ task: Task }>().task;
      expect(Object.keys(task).sort()).toEqual(
        [
          'assigneeId',
          'description',
          'dueAt',
          'evidenceSegmentIds',
          'id',
          'overdue',
          'priority',
          'projectId',
          'revision',
          'sourceItemId',
          'sourceMeetingId',
          'sourceMeetingDeletedAt',
          'status',
          'title',
          'titles',
        ].sort(),
      );
      const entries = (await history(task.id, f.member.token)).items;
      expect(entries).toEqual([
        expect.objectContaining({
          actorId: f.coLeader.id,
          note: 'Confirmed in the meeting.',
          changes: {
            created: expect.objectContaining({
              to: expect.objectContaining({ sourceItemId: good }),
            }),
          },
        }),
      ]);
      // The approved task is on the board, and the item has left the queue.
      expect(
        (await list(f, f.member.token, '?mine=true')).items.map(
          (entry) => entry.id,
        ),
      ).toEqual([task.id]);
      const queue = (
        await call(
          'GET',
          `/projects/${f.projectId}/review-queue`,
          f.leader.token,
        )
      ).json<ReviewQueuePage>();
      expect(queue.items.map((entry) => entry.item.id)).toEqual([bad]);
      // The Member may now move their AI task on.
      expect(
        (
          await update(task.id, f.member.token, {
            expectedRevision: 1,
            status: 'done',
          })
        ).statusCode,
      ).toBe(200);
      const [stored] = await db()
        .select()
        .from(taskChanges)
        .where(eq(taskChanges.taskId, task.id));
      expect(stored?.actorId).toBe(f.coLeader.id);
    });

    it('tells the desktop who may review in the member list', async () => {
      const f = await fixture();
      const response = await call(
        'GET',
        `/projects/${f.projectId}/members`,
        f.member.token,
      );
      const reviewers = response
        .json<{ items: { userId: string; canReview: boolean }[] }>()
        .items.filter((entry) => entry.canReview)
        .map((entry) => entry.userId);
      expect(reviewers).toEqual([f.reviewer.id]);
    });
  },
);
