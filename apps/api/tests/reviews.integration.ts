import { randomBytes, randomUUID } from 'node:crypto';
import type { ExtractedItem, ReviewWrite } from '@tracemate/contracts';
import { and, eq, sql } from 'drizzle-orm';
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
  idempotencyKeys,
  itemEvidence,
  jobInputs,
  jobInputSessions,
  meetings,
  participants,
  processingJobs,
  projectMembers,
  projects,
  recordingSessions,
  reviews,
  taskAssignmentNotifications,
  taskChanges,
  tasks,
  taskSourceItems,
  transcriptSegments,
  users,
} from '../src/db/schema.js';
import { sessionDurationSeconds } from '../src/modules/auth/store.js';
import { buildServer } from '../src/server.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const databaseName = `tracemate_reviews_${randomUUID().replaceAll('-', '')}`;
const url = new URL(databaseUrl);
url.pathname = `/${databaseName}`;
const config = readApiConfig({
  DATABASE_URL: url.href,
  API_LOG_LEVEL: 'silent',
  JWT_SECRET: randomBytes(32).toString('base64url'),
});

describe('reviews over HTTP and PostgreSQL', { timeout: 30_000 }, () => {
  let app: ReturnType<typeof buildServer>;
  const db = () => app.database!;
  const now = new Date();
  const originalTitle = 'Original AI title';
  const noticeVersion = 'review-fixture-notice';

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

  async function fixture() {
    const projectId = randomUUID();
    const meetingId = randomUUID();
    const jobId = randomUUID();
    const roles = [
      'owner',
      'leader',
      'reviewer',
      'member',
      'outsider',
    ] as const;
    const accounts = new Map<string, { id: string; token: string }>();
    for (const role of roles) {
      const id = randomUUID();
      const session = randomUUID();
      const iat = Math.floor(Date.now() / 1000);
      const exp = iat + sessionDurationSeconds;
      await db()
        .insert(users)
        .values({
          id,
          email: `${id}@example.test`,
          displayName: role,
          passwordHash: 'unused',
        });
      await db()
        .insert(authSessions)
        .values({ id: session, userId: id, expiresAt: new Date(exp * 1000) });
      accounts.set(role, {
        id,
        token: app.jwt.sign({ sub: id, jti: session, iat, exp }),
      });
    }
    const owner = accounts.get('owner')!;
    const leader = accounts.get('leader')!;
    const reviewer = accounts.get('reviewer')!;
    const member = accounts.get('member')!;
    const outsider = accounts.get('outsider')!;
    await db().transaction(async (tx) => {
      await tx
        .insert(projects)
        .values({ id: projectId, name: 'Fixture project' });
      await tx.insert(projectMembers).values([
        { projectId, userId: owner.id, roleKey: 'leader' },
        { projectId, userId: leader.id, roleKey: 'co_leader' },
        { projectId, userId: reviewer.id, roleKey: 'member', canReview: true },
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
    const participantId = randomUUID();
    const consentId = randomUUID();
    const sessionId = randomUUID();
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

    async function succeededJob(id: string, previousJobId?: string) {
      await db().transaction(async (tx) => {
        await tx.insert(processingJobs).values({
          id,
          meetingId,
          requestedBy: owner.id,
          status: 'succeeded',
          ...(previousJobId ? { previousJobId, rerunMode: 'from_start' } : {}),
        });
        await tx.insert(jobInputSessions).values({
          jobId: id,
          sessionId,
          participantId,
          startedAt: now,
          clockUncertaintyMs: 0,
          expectedChunkCount: 1,
          captureGaps: [],
          clockSamples: [],
        });
        await tx.insert(jobInputs).values({ ...chunk, jobId: id });
      });
    }
    await succeededJob(jobId);

    let lineNumber = 0;
    async function segment(forJob = jobId, echoOfLine?: number) {
      const id = randomUUID();
      lineNumber += 1;
      await db()
        .insert(transcriptSegments)
        .values({
          id,
          jobId: forJob,
          sessionId,
          lineNumber,
          clockUncertaintyMs: 0,
          startMs: 0,
          endMs: 500,
          speakerName: 'Fixture speaker',
          text: 'Fixture evidence',
          originalText: 'Fixture evidence',
          ...(echoOfLine === undefined
            ? {}
            : { qualityFlags: ['echo'], duplicateOfLine: echoOfLine }),
        });
      return id;
    }

    /** A line of the same job suppressed as an echo of `canonical`. */
    async function echo(canonical: string) {
      const [line] = await db()
        .select({
          jobId: transcriptSegments.jobId,
          lineNumber: transcriptSegments.lineNumber,
        })
        .from(transcriptSegments)
        .where(eq(transcriptSegments.id, canonical));
      return segment(line!.jobId as typeof jobId, line!.lineNumber);
    }

    async function item({
      typeKey = 'task',
      evidenceSegmentIds = [],
      details = {},
      forJob = jobId,
      duplicateOfTaskId = null,
      progressOfTaskId = null,
      suggestedTaskStatus = null,
    }: {
      typeKey?: ExtractedItem['typeKey'];
      evidenceSegmentIds?: string[];
      details?: ExtractedItem['details'];
      forJob?: string;
      duplicateOfTaskId?: string | null;
      progressOfTaskId?: string | null;
      suggestedTaskStatus?: 'in_progress' | 'blocked' | 'done' | null;
    } = {}) {
      const id = randomUUID();
      await db()
        .insert(extractedItems)
        .values({
          id,
          jobId: forJob,
          typeKey,
          title: originalTitle,
          details,
          original: { title: originalTitle, details, evidenceSegmentIds },
          warnings: evidenceSegmentIds.length ? [] : ['missing_evidence'],
          duplicateOfTaskId,
          progressOfTaskId,
          suggestedTaskStatus,
        });
      if (evidenceSegmentIds.length)
        await db()
          .insert(itemEvidence)
          .values(
            evidenceSegmentIds.map((segmentId) => ({
              itemId: id,
              jobId: forJob,
              segmentId,
            })),
          );
      return id;
    }

    return {
      projectId,
      meetingId,
      jobId,
      participantId,
      sessionId,
      owner,
      leader,
      reviewer,
      member,
      outsider,
      segment,
      echo,
      item,
      succeededJob,
    };
  }

  function get(id: string, token?: string, cursor?: string) {
    return app.inject({
      method: 'GET',
      url: `/api/v1/extracted-items/${id}/reviews`,
      ...(cursor === undefined ? {} : { query: { cursor } }),
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
  }

  function post(
    id: string,
    token: string,
    input: ReviewWrite,
    key = randomUUID(),
  ) {
    return app.inject({
      method: 'POST',
      url: `/api/v1/extracted-items/${id}/reviews`,
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': key },
      payload: input,
    });
  }

  const approve = { action: 'approve', expectedRevision: 1 } as const;
  const reject = { action: 'reject', expectedRevision: 1 } as const;

  it('edits, resolves warnings, and publishes task provenance and one assignment', async () => {
    const f = await fixture();
    const evidence = await f.segment();
    const id = await f.item();
    expect((await post(id, f.reviewer.token, approve)).json().code).toBe(
      'missing_evidence',
    );

    const details = {
      assigneeId: f.member.id,
      dueAt: '2035-04-05T12:00:00Z',
      description: 'Revised description',
      priority: 'high',
    };
    const edited = await post(id, f.reviewer.token, {
      action: 'edit',
      expectedRevision: 1,
      title: 'Revised task',
      reason: 'Verified source',
      details,
      evidenceSegmentIds: [evidence],
    });
    expect(edited.statusCode).toBe(201);
    expect(edited.json()).toMatchObject({
      item: {
        reviewStatus: 'pending',
        revision: 2,
        evidenceSegmentIds: [evidence],
        warnings: [],
        original: { title: originalTitle, details: {}, evidenceSegmentIds: [] },
      },
      task: null,
      review: {
        action: 'edit',
        reason: 'Verified source',
        reviewerId: f.reviewer.id,
        resultingRevision: 2,
      },
    });
    const titleEdit = await post(id, f.leader.token, {
      action: 'edit',
      expectedRevision: 2,
      title: 'Final title',
      details,
    });
    expect(titleEdit.json().item.evidenceSegmentIds).toEqual([evidence]);
    expect((await post(id, f.owner.token, approve)).json().code).toBe(
      'revision_conflict',
    );

    const key = randomUUID();
    const approval = { ...approve, expectedRevision: 3 };
    const attempts = await Promise.all([
      post(id, f.owner.token, approval, key),
      post(id.toUpperCase(), f.owner.token, approval, key),
    ]);
    expect(attempts.map((response) => response.statusCode)).toEqual([201, 201]);
    expect(attempts[0]!.json()).toEqual(attempts[1]!.json());
    const result = attempts[0]!.json();
    expect(result).toMatchObject({
      item: {
        reviewStatus: 'approved',
        revision: 4,
        original: { title: originalTitle },
      },
      review: { reason: null, resultingRevision: 4, reviewerId: f.owner.id },
      task: {
        sourceItemId: id,
        projectId: f.projectId,
        sourceMeetingId: f.meetingId,
        evidenceSegmentIds: [evidence],
        title: 'Final title',
        assigneeId: f.member.id,
        description: details.description,
        priority: 'high',
        dueAt: '2035-04-05T12:00:00.000Z',
        status: 'todo',
        revision: 1,
      },
    });
    expect(
      await db().select().from(tasks).where(eq(tasks.sourceItemId, id)),
    ).toHaveLength(1);
    expect(
      await db()
        .select()
        .from(taskSourceItems)
        .where(eq(taskSourceItems.taskId, result.task.id)),
    ).toMatchObject([{ itemId: id }]);
    expect(
      await db()
        .select()
        .from(taskAssignmentNotifications)
        .where(eq(taskAssignmentNotifications.taskId, result.task.id)),
    ).toMatchObject([{ recipientId: f.member.id }]);
    expect(
      (
        await post(
          id,
          f.owner.token,
          { ...approval, reason: 'Different payload' },
          key,
        )
      ).json().code,
    ).toBe('idempotency_key_conflict');
    expect(
      (await post(id, f.owner.token, { ...reject, expectedRevision: 4 })).json()
        .code,
    ).toBe('review_already_decided');
    expect((await get(id, f.reviewer.token)).json()).toEqual({
      items: [edited.json().review, titleEdit.json().review, result.review],
      nextCursor: null,
    });

    await expect(
      db()
        .update(extractedItems)
        .set({
          original: { title: 'Changed', details: {}, evidenceSegmentIds: [] },
        })
        .where(eq(extractedItems.id, id)),
    ).rejects.toThrow();
    await expect(
      db().delete(itemEvidence).where(eq(itemEvidence.itemId, id)),
    ).rejects.toThrow();
    await expect(
      db()
        .update(reviews)
        .set({ reason: 'Changed' })
        .where(eq(reviews.itemId, id)),
    ).rejects.toThrow();
    const snapshots = await db()
      .select()
      .from(reviews)
      .where(eq(reviews.itemId, id))
      .orderBy(reviews.resultingRevision);
    expect(snapshots.map((event) => event.snapshot.title)).toEqual([
      'Revised task',
      'Final title',
      'Final title',
    ]);
  });

  it('lets the reviewer link a suggested duplicate to its task or keep it separate (Task 3.17)', async () => {
    const f = await fixture();
    const details = { assigneeId: f.member.id };
    // The first meeting's task, approved from its own item.
    const firstEvidence = await f.segment();
    const first = await f.item({
      details,
      evidenceSegmentIds: [firstEvidence],
    });
    const approved = await post(first, f.reviewer.token, approve);
    expect(approved.statusCode).toBe(201);
    const taskId: string = approved.json().task.id;

    // A later meeting repeats it.
    const laterJob = randomUUID();
    await f.succeededJob(laterJob);
    const laterEvidence = await f.segment(laterJob);
    const repeat = await f.item({
      details,
      evidenceSegmentIds: [laterEvidence],
      forJob: laterJob,
      duplicateOfTaskId: taskId,
    });
    const unchosen = await post(repeat, f.reviewer.token, approve);
    expect(unchosen.statusCode).toBe(422);
    expect(unchosen.json().code).toBe('duplicate_choice_required');
    const invalid = await app.inject({
      method: 'POST',
      url: `/api/v1/extracted-items/${repeat}/reviews`,
      headers: {
        authorization: `Bearer ${f.reviewer.token}`,
        'idempotency-key': randomUUID(),
      },
      payload: { ...approve, duplicate: 'merge' },
    });
    expect(invalid.statusCode).toBe(400);

    const linked = await post(repeat, f.reviewer.token, {
      ...approve,
      duplicate: 'link',
    });
    expect(linked.statusCode).toBe(201);
    expect(linked.json()).toMatchObject({
      item: { reviewStatus: 'approved', duplicateOfTaskId: taskId },
      task: { id: taskId, sourceItemId: first },
    });
    expect(linked.json().task.evidenceSegmentIds.sort()).toEqual(
      [firstEvidence, laterEvidence].sort(),
    );
    expect(
      await db().select().from(tasks).where(eq(tasks.projectId, f.projectId)),
    ).toHaveLength(1);
    expect(
      (
        await db()
          .select({ itemId: taskSourceItems.itemId })
          .from(taskSourceItems)
          .where(eq(taskSourceItems.taskId, taskId))
      )
        .map((row) => row.itemId)
        .sort(),
    ).toEqual([first, repeat].sort());
    expect(
      await db()
        .select()
        .from(taskAssignmentNotifications)
        .where(eq(taskAssignmentNotifications.taskId, taskId)),
    ).toHaveLength(1);

    // Separate keeps the old behavior: a new task with its own source.
    const third = await f.item({
      details,
      evidenceSegmentIds: [laterEvidence],
      forJob: laterJob,
      duplicateOfTaskId: taskId,
    });
    const separate = await post(third, f.reviewer.token, {
      ...approve,
      duplicate: 'separate',
    });
    expect(separate.statusCode).toBe(201);
    expect(separate.json().task.id).not.toBe(taskId);
    expect(separate.json().task.sourceItemId).toBe(third);

    // A closed task cannot take a link, and an unlinked item has nothing to link.
    await db()
      .update(tasks)
      .set({ status: 'done', revision: 2 })
      .where(eq(tasks.id, taskId));
    const late = await f.item({
      details,
      evidenceSegmentIds: [laterEvidence],
      forJob: laterJob,
      duplicateOfTaskId: taskId,
    });
    const closed = await post(late, f.reviewer.token, {
      ...approve,
      duplicate: 'link',
    });
    expect(closed.statusCode).toBe(409);
    expect(closed.json().code).toBe('duplicate_task_closed');
    const plain = await f.item({
      details,
      evidenceSegmentIds: [laterEvidence],
      forJob: laterJob,
    });
    const nothing = await post(plain, f.reviewer.token, {
      ...approve,
      duplicate: 'link',
    });
    expect(nothing.statusCode).toBe(422);
    expect(nothing.json().code).toBe('no_duplicate_suggestion');
  });

  it('publishes a task with the deadline sent in the approval', async () => {
    const f = await fixture();
    const evidence = await f.segment();
    const details = { deadline: '2035-04-05', deadlineText: 'by Thursday' };
    const dueAt = '2035-04-05T20:59:59.999Z';
    const id = await f.item({ details, evidenceSegmentIds: [evidence] });

    for (const bad of [
      { ...approve, dueAt: '2035-04-05' },
      { ...approve, dueAt, duplicate: 'link' as const },
    ])
      expect((await post(id, f.reviewer.token, bad)).statusCode).toBe(400);

    const approved = await post(id, f.reviewer.token, { ...approve, dueAt });
    expect(approved.statusCode).toBe(201);
    expect(approved.json()).toMatchObject({
      item: { reviewStatus: 'approved', details: { ...details, dueAt } },
      task: { sourceItemId: id, dueAt },
    });

    // Without it the server guesses no instant from the day (ADR 035).
    const plain = await f.item({ details, evidenceSegmentIds: [evidence] });
    expect(
      (await post(plain, f.reviewer.token, approve)).json().task.dueAt,
    ).toBeNull();

    const decision = await f.item({
      typeKey: 'decision',
      evidenceSegmentIds: [evidence],
    });
    const refused = await post(decision, f.reviewer.token, {
      ...approve,
      dueAt,
    });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().code).toBe('invalid_task_deadline');
  });

  it("lets the reviewer apply or keep a progress item's task status (FR-029)", async () => {
    const f = await fixture();
    const details = { assigneeId: f.member.id };
    const evidence = await f.segment();
    const approved = await post(
      await f.item({ details, evidenceSegmentIds: [evidence] }),
      f.reviewer.token,
      approve,
    );
    const taskId: string = approved.json().task.id;

    const report = () =>
      f.item({
        typeKey: 'progress',
        details,
        evidenceSegmentIds: [evidence],
        progressOfTaskId: taskId,
        suggestedTaskStatus: 'done',
      });
    const first = await report();
    const unchosen = await post(first, f.reviewer.token, approve);
    expect(unchosen.statusCode).toBe(422);
    expect(unchosen.json().code).toBe('task_status_choice_required');
    const invalid = await app.inject({
      method: 'POST',
      url: `/api/v1/extracted-items/${first}/reviews`,
      headers: {
        authorization: `Bearer ${f.reviewer.token}`,
        'idempotency-key': randomUUID(),
      },
      payload: { ...approve, taskStatus: 'maybe' },
    });
    expect(invalid.statusCode).toBe(400);

    // keep approves the report and leaves the task alone.
    const kept = await post(first, f.reviewer.token, {
      ...approve,
      taskStatus: 'keep',
    });
    expect(kept.statusCode).toBe(201);
    expect(kept.json()).toMatchObject({
      item: {
        reviewStatus: 'approved',
        progressOfTaskId: taskId,
        suggestedTaskStatus: 'done',
      },
      task: null,
    });
    const [unchanged] = await db()
      .select()
      .from(tasks)
      .where(eq(tasks.id, taskId));
    expect(unchanged).toMatchObject({ status: 'todo', revision: 1 });

    // apply moves the task to the reported status.
    const second = await report();
    const applied = await post(second, f.reviewer.token, {
      ...approve,
      taskStatus: 'apply',
    });
    expect(applied.statusCode).toBe(201);
    expect(applied.json().task).toMatchObject({
      id: taskId,
      status: 'done',
      revision: 2,
      overdue: false,
    });
    // The change is in the task's history, with the reviewer (FR-030).
    const history = await db()
      .select({ actorId: taskChanges.actorId, changes: taskChanges.changes })
      .from(taskChanges)
      .where(eq(taskChanges.taskId, taskId));
    expect(history).toContainEqual({
      actorId: f.reviewer.id,
      changes: { status: { from: 'todo', to: 'done' } },
    });

    // A closed task cannot take a status, and a plain item has none to apply.
    const third = await report();
    const closed = await post(third, f.reviewer.token, {
      ...approve,
      taskStatus: 'apply',
    });
    expect(closed.statusCode).toBe(409);
    expect(closed.json().code).toBe('progress_task_closed');
    const plain = await f.item({
      typeKey: 'progress',
      details,
      evidenceSegmentIds: [evidence],
    });
    const nothing = await post(plain, f.reviewer.token, {
      ...approve,
      taskStatus: 'apply',
    });
    expect(nothing.statusCode).toBe(422);
    expect(nothing.json().code).toBe('no_task_status_suggestion');

    // The suggestion is fixed once stored, and only a progress item has one.
    await expect(
      db()
        .update(extractedItems)
        .set({ suggestedTaskStatus: 'blocked' })
        .where(eq(extractedItems.id, plain)),
    ).rejects.toThrow();
    await expect(
      f.item({
        details,
        evidenceSegmentIds: [evidence],
        progressOfTaskId: taskId,
        suggestedTaskStatus: 'done',
      }),
    ).rejects.toThrow();
  });

  it('enforces authentication and project role on history, writes and replay', async () => {
    const f = await fixture();
    const id = await f.item();
    expect((await get(id)).statusCode).toBe(401);
    expect((await get('invalid', f.owner.token)).statusCode).toBe(400);
    expect((await get(id, f.member.token)).statusCode).toBe(403);
    expect((await post(id, f.member.token, approve)).statusCode).toBe(403);
    expect((await get(id, f.outsider.token)).json()).toEqual(
      (await get(randomUUID(), f.owner.token)).json(),
    );
    expect((await post(id, f.outsider.token, approve)).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/extracted-items/${id}/reviews`,
          headers: { authorization: `Bearer ${f.leader.token}` },
          payload: reject,
        })
      ).statusCode,
    ).toBe(400);

    const key = randomUUID();
    expect((await post(id, f.reviewer.token, reject, key)).statusCode).toBe(
      201,
    );
    await db()
      .update(projectMembers)
      .set({ canReview: false })
      .where(
        and(
          eq(projectMembers.projectId, f.projectId),
          eq(projectMembers.userId, f.reviewer.id),
        ),
      );
    expect((await post(id, f.reviewer.token, reject, key)).statusCode).toBe(
      403,
    );
    expect(
      await db().select().from(tasks).where(eq(tasks.sourceItemId, id)),
    ).toEqual([]);
  });

  it('requires scoped evidence and valid assignment data, and holds rerun publication', async () => {
    const f = await fixture();
    const other = await fixture();
    const evidence = await f.segment();
    const otherEvidence = await other.segment();
    const id = await f.item({ evidenceSegmentIds: [evidence] });
    const edit = {
      action: 'edit',
      expectedRevision: 1,
      title: 'Checked',
      details: {},
    } as const;
    for (const segment of [otherEvidence, randomUUID()]) {
      expect(
        (
          await post(id, f.reviewer.token, {
            ...edit,
            evidenceSegmentIds: [segment],
          })
        ).json().code,
      ).toBe('invalid_evidence');
    }
    await expect(
      db()
        .insert(itemEvidence)
        .values({ itemId: id, jobId: f.jobId, segmentId: otherEvidence }),
    ).rejects.toThrow();
    expect(
      (
        await post(id, f.reviewer.token, {
          ...edit,
          evidenceSegmentIds: [evidence, evidence.toUpperCase()],
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await post(id, f.reviewer.token, {
          ...edit,
          details: { assigneeId: other.member.id },
        })
      ).json().code,
    ).toBe('invalid_task_assignee');
    expect(
      (
        await post(id, f.reviewer.token, {
          ...edit,
          details: { dueAt: 'tomorrow' },
        })
      ).json().code,
    ).toBe('invalid_task_deadline');

    const rerun = randomUUID();
    await f.succeededJob(rerun, f.jobId);
    const rerunEvidence = await f.segment(rerun);
    const rerunItem = await f.item({
      forJob: rerun,
      evidenceSegmentIds: [rerunEvidence],
    });
    expect((await post(rerunItem, f.reviewer.token, approve)).json().code).toBe(
      'rerun_publication_pending',
    );

    const removed = await post(id, f.reviewer.token, {
      ...edit,
      evidenceSegmentIds: [],
    });
    expect(removed.json().item.warnings).toEqual([
      'missing_evidence',
      'unclear_owner',
    ]);

    const withdrawnItem = await f.item({ evidenceSegmentIds: [evidence] });
    await db()
      .update(recordingSessions)
      .set({ status: 'quarantined' })
      .where(eq(recordingSessions.id, f.sessionId));
    expect(
      (await post(withdrawnItem, f.reviewer.token, approve)).json().code,
    ).toBe('invalid_evidence');
    const retained = await post(withdrawnItem, f.reviewer.token, edit);
    expect(retained.statusCode).toBe(422);
    expect(retained.json().code).toBe('invalid_evidence');
    expect((await get(withdrawnItem, f.reviewer.token)).json().items).toEqual(
      [],
    );

    const cleared = await post(withdrawnItem, f.reviewer.token, {
      ...edit,
      evidenceSegmentIds: [],
    });
    expect(cleared.statusCode).toBe(201);
    expect(cleared.json().item).toMatchObject({
      revision: 2,
      evidenceSegmentIds: [],
      warnings: ['missing_evidence', 'unclear_owner'],
    });
  });

  it('refuses a suppressed duplicate line as evidence and accepts its canonical line', async () => {
    const f = await fixture();
    const canonical = await f.segment();
    const duplicate = await f.echo(canonical);
    const id = await f.item({ evidenceSegmentIds: [canonical] });
    const edit = {
      action: 'edit',
      expectedRevision: 1,
      title: originalTitle,
      details: {},
    } as const;

    // R11: the API answers as for any line that is not valid evidence.
    for (const evidenceSegmentIds of [[duplicate], [canonical, duplicate]]) {
      const refused = await post(id, f.reviewer.token, {
        ...edit,
        evidenceSegmentIds,
      });
      expect(refused.statusCode).toBe(422);
      expect(refused.json().code).toBe('invalid_evidence');
    }
    // The database refuses it too, for a writer that skips the API.
    await expect(
      db()
        .insert(itemEvidence)
        .values({ itemId: id, jobId: f.jobId, segmentId: duplicate }),
    ).rejects.toMatchObject({
      cause: {
        code: '23000',
        message: 'Evidence cannot cite a suppressed duplicate line',
      },
    });

    const accepted = await post(id, f.reviewer.token, {
      ...edit,
      evidenceSegmentIds: [canonical],
    });
    expect(accepted.statusCode).toBe(201);
    expect(accepted.json().item.evidenceSegmentIds).toEqual([canonical]);
  });

  it('allows only one decision when two reviewers race and never publishes a progress task', async () => {
    const f = await fixture();
    const id = await f.item({
      typeKey: 'progress',
      evidenceSegmentIds: [await f.segment()],
    });
    const attempts = await Promise.all([
      post(id, f.reviewer.token, approve),
      post(id, f.leader.token, approve),
    ]);
    expect(attempts.map((response) => response.statusCode).sort()).toEqual([
      201, 409,
    ]);
    expect(
      attempts.find((response) => response.statusCode === 409)?.json().code,
    ).toBe('revision_conflict');
    expect(
      attempts.find((response) => response.statusCode === 201)?.json().task,
    ).toBeNull();
    expect((await get(id, f.owner.token)).json().items).toHaveLength(1);
    expect(
      await db().select().from(tasks).where(eq(tasks.projectId, f.projectId)),
    ).toEqual([]);
  });

  it('rolls back the item, history, task and retry receipt when assignment insertion fails', async () => {
    const f = await fixture();
    const id = await f.item({
      evidenceSegmentIds: [await f.segment()],
      details: { assigneeId: f.member.id },
    });
    const key = randomUUID();
    await db().execute(
      sql`ALTER TABLE task_assignment_notifications ADD CONSTRAINT test_assignment_failure CHECK (false) NOT VALID`,
    );
    try {
      expect((await post(id, f.reviewer.token, approve, key)).statusCode).toBe(
        500,
      );
      expect(
        (
          await db()
            .select()
            .from(extractedItems)
            .where(eq(extractedItems.id, id))
        )[0],
      ).toMatchObject({
        reviewStatus: 'pending',
        revision: 1,
      });
      expect((await get(id, f.reviewer.token)).json().items).toEqual([]);
      expect(
        await db().select().from(tasks).where(eq(tasks.sourceItemId, id)),
      ).toEqual([]);
      expect(
        await db()
          .select()
          .from(idempotencyKeys)
          .where(eq(idempotencyKeys.key, key)),
      ).toEqual([]);
    } finally {
      await db().execute(
        sql`ALTER TABLE task_assignment_notifications DROP CONSTRAINT test_assignment_failure`,
      );
    }
    expect((await post(id, f.reviewer.token, approve, key)).statusCode).toBe(
      201,
    );
  });

  it('pages history by resulting revision and rejects a cursor from another item', async () => {
    const f = await fixture();
    const id = await f.item({ typeKey: 'decision' });
    const snapshot = {
      id,
      meetingId: f.meetingId,
      processingJobId: f.jobId,
      typeKey: 'decision',
      title: originalTitle,
      details: {},
      warnings: ['missing_evidence'],
      evidenceSegmentIds: [],
      reviewStatus: 'pending',
      original: { title: originalTitle, details: {}, evidenceSegmentIds: [] },
      revision: 1,
    } satisfies ExtractedItem;
    await db()
      .insert(reviews)
      .values(
        Array.from({ length: 51 }, (_, i) => ({
          itemId: id,
          reviewerId: f.reviewer.id,
          action: 'edit' as const,
          resultingRevision: i + 2,
          snapshot: { ...snapshot, revision: i + 2 },
        })),
      );
    const first = (await get(id, f.leader.token)).json();
    expect(
      first.items.map(
        (entry: { resultingRevision: number }) => entry.resultingRevision,
      ),
    ).toEqual(Array.from({ length: 50 }, (_, i) => i + 2));
    expect(
      (await get(id, f.leader.token, first.nextCursor)).json(),
    ).toMatchObject({ items: [{ resultingRevision: 52 }], nextCursor: null });
    expect(
      (await get(await f.item(), f.leader.token, first.nextCursor)).statusCode,
    ).toBe(400);
    expect((await get(id, f.leader.token, 'bad')).statusCode).toBe(400);
  });
});
