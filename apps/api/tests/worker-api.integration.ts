import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as joinPath, resolve } from 'node:path';
import {
  healthPath,
  type AuthSession,
  type Meeting,
  type OwnParticipant,
  type ProcessingJob,
  type RecordingFinalize,
  type RecordingStatus,
} from '@tracemate/contracts';
import { eq, sql } from 'drizzle-orm';
import { Client } from 'pg';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { readApiConfig } from '../src/config/environment.js';
import { applyMigrations } from '../src/db/migrations.js';
import {
  audioChunks,
  extractedItems,
  itemEvidence,
  jobInputs,
  meetingSummaries,
  meetings,
  processingJobs,
  recordingSessions,
  summaryEntries,
  summaryEvidence,
  tasks,
  transcriptSegments,
} from '../src/db/schema.js';
import { findWithdrawalsSinceFreeze } from '../src/modules/processing/withdrawals.js';
import { buildServer, type ServerOptions } from '../src/server.js';
import { currentAgreements } from './agreements.js';
import { legacyDecision } from './legacy-consent.js';
import { audioVolumeSupported } from './platform.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const jwtSecret = randomBytes(32).toString('base64url');
// A random token for this run only. It is never printed.
const workerToken = randomBytes(32).toString('base64url');
const fakeWorkerScript = resolve(
  import.meta.dirname,
  '../../../scripts/dev/fake-worker.mjs',
);
const stages = [
  'preparing',
  'transcribing',
  'synchronizing',
  'extracting',
  'summarizing',
  'validating',
] as const;

interface Lease {
  workerId: string;
  fencingToken: number;
}
interface WorkerView {
  jobId: string;
  status: string;
  currentStage: string | null;
  completedStages: string[];
  nextStage: string | null;
  progressPercent: number;
  attempt: number;
  fencingToken: number;
  leaseExpiresAt: string | null;
  leaseSeconds: number;
  heartbeatSeconds: number;
  rerunMode: string | null;
  workerId: string;
}

/**
 * Live HTTP against disposable PostgreSQL: the private worker listener, leases,
 * the sweep, reruns and the fake worker. Job time comes from a fake clock, so
 * a lease "expires" when a test moves it. Chunk receipts are seeded directly:
 * no audio volume or FFmpeg is needed, because nothing here reads a file.
 */
describe(
  'the private worker API, leases and reruns',
  { timeout: 120_000 },
  () => {
    let databaseName: string;
    let app: ReturnType<typeof buildServer>;
    let origin: string;
    let workerOrigin: string;
    let now = new Date('2026-12-20T18:00:00.000Z');
    const advance = (seconds: number) => {
      now = new Date(now.getTime() + seconds * 1000);
    };
    const extraApps: ReturnType<typeof buildServer>[] = [];
    const directories: string[] = [];
    const databases: string[] = [];
    let nextUser = 0;

    const db = () => app.database!;
    const configFor = (
      name: string,
      env: Record<string, string | undefined> = {},
    ) => {
      const url = new URL(databaseUrl!);
      url.pathname = `/${name}`;
      return readApiConfig({
        DATABASE_URL: url.href,
        API_LOG_LEVEL: 'silent',
        JWT_SECRET: jwtSecret,
        WORKER_API_TOKEN: workerToken,
        ...env,
      });
    };
    const serverOptions: ServerOptions = {
      workerClock: () => now,
      // The tests call the sweep themselves, so no timer runs in the background.
      workerSweepIntervalMs: 0,
    };

    async function startServer(
      env: Record<string, string | undefined> = {},
      options: ServerOptions = serverOptions,
    ) {
      const server = buildServer(configFor(databaseName, env), options);
      const publicOrigin = await server.listen({
        host: '127.0.0.1',
        port: 0,
      });
      const privateOrigin = server.workerApp
        ? await server.workerApp.listen({ host: '127.0.0.1', port: 0 })
        : undefined;
      return { server, publicOrigin, privateOrigin };
    }

    // One database, application and set of accounts for the whole suite, with a
    // new project and meeting for every test. Accounts cost the most to create
    // (bcrypt), so they are made once.
    let people: Record<
      'owner' | 'leader' | 'reviewer' | 'member' | 'outsider',
      { id: string; email: string; token: string }
    >;

    beforeAll(async () => {
      await admin.connect();
      databaseName = `tracemate_workerapi_${randomUUID().replaceAll('-', '')}`;
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      await applyMigrations(configFor(databaseName).database!);
      const started = await startServer();
      app = started.server;
      origin = started.publicOrigin;
      workerOrigin = started.privateOrigin!;
      const made = await Promise.all(
        ['owner', 'leader', 'reviewer', 'member', 'outsider'].map(account),
      );
      const [owner, leader, reviewer, member, outsider] = made;
      people = {
        owner: owner!,
        leader: leader!,
        reviewer: reviewer!,
        member: member!,
        outsider: outsider!,
      };
    });
    afterAll(async () => {
      try {
        await app?.close();
        for (const extra of extraApps) await extra.close();
        for (const directory of directories)
          await rm(directory, { recursive: true, force: true });
        for (const name of databases)
          await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await admin
          .query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`)
          .finally(() => admin.end());
      }
    });
    beforeEach(() => {
      now = new Date('2026-12-20T18:00:00.000Z');
    });
    // Whatever a test leaves queued must not be claimed by the next one.
    afterEach(async () => {
      await db().execute(sql`
        UPDATE processing_jobs
        SET status = 'cancelled', current_stage = NULL, lease_owner = NULL, lease_until = NULL
        WHERE status NOT IN ('succeeded', 'failed', 'cancelled')
      `);
    });

    async function http<T>(
      base: string,
      method: string,
      path: string,
      options: {
        token?: string | null;
        body?: unknown;
        key?: string;
        lease?: Lease;
        headers?: Record<string, string>;
      } = {},
    ) {
      const response = await fetch(base + path, {
        method,
        signal: AbortSignal.timeout(15_000),
        headers: {
          ...(options.token
            ? { authorization: `Bearer ${options.token}` }
            : {}),
          ...(options.body !== undefined
            ? { 'content-type': 'application/json' }
            : {}),
          ...(options.key ? { 'idempotency-key': options.key } : {}),
          ...(options.lease
            ? {
                'x-worker-id': options.lease.workerId,
                'x-fencing-token': String(options.lease.fencingToken),
              }
            : {}),
          ...options.headers,
        },
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
      });
      const text = await response.text();
      return {
        status: response.status,
        headers: response.headers,
        body: (text ? JSON.parse(text) : undefined) as T,
      };
    }

    const request = <T>(
      method: string,
      path: string,
      token?: string,
      body?: unknown,
      key?: string,
    ) => http<T>(origin, method, path, { token, body, key });

    /** A call to the worker listener. The worker token is sent unless `token` says otherwise. */
    const worker = <T>(
      method: string,
      path: string,
      options: {
        token?: string | null;
        body?: unknown;
        lease?: Lease;
      } = {},
    ) =>
      http<T>(workerOrigin, method, `/internal/v1/processing${path}`, {
        ...options,
        token: options.token === undefined ? workerToken : options.token,
      });

    async function account(label: string) {
      const email = `${label}-${++nextUser}@example.test`;
      const password = 'Disposable worker API test password';
      await http(origin, 'POST', '/api/v1/auth/accounts', {
        body: {
          email,
          password,
          displayName: label,
          agreements: currentAgreements,
        },
      });
      const signedIn = await http<AuthSession>(
        origin,
        'POST',
        '/api/v1/auth/sessions',
        { body: { email, password } },
      );
      expect(signedIn.status).toBe(201);
      return {
        id: signedIn.body.user.id,
        email,
        token: signedIn.body.accessToken,
      };
    }
    type Person = (typeof people)[keyof typeof people];

    /** A new project with the five accounts, and a meeting that is in progress. */
    async function team() {
      const { owner, leader, reviewer, member, outsider } = people;
      const project = await request<{ id: string }>(
        'POST',
        '/api/v1/projects',
        owner.token,
        { name: 'Worker API' },
        randomUUID(),
      );
      for (const [person, roleKey] of [
        [leader, 'co_leader'],
        [reviewer, 'member'],
        [member, 'member'],
      ] as const) {
        expect(
          (
            await request(
              'POST',
              `/api/v1/projects/${project.body.id}/members`,
              owner.token,
              { email: person.email },
              randomUUID(),
            )
          ).status,
        ).toBe(201);
        if (roleKey === 'co_leader')
          expect(
            (
              await request(
                'PUT',
                `/api/v1/projects/${project.body.id}/members/${person.id}`,
                owner.token,
                { roleKey },
              )
            ).status,
          ).toBe(200);
      }
      await db().execute(sql`UPDATE project_members SET can_review = true
        WHERE project_id = ${project.body.id} AND user_id = ${reviewer.id}`);
      const scheduled = await request<Meeting>(
        'POST',
        `/api/v1/projects/${project.body.id}/meetings`,
        owner.token,
        { title: 'Worker review', startsAt: '2026-12-20T17:00:00.000Z' },
        randomUUID(),
      );
      const meetingId = scheduled.body.id;
      expect(
        (
          await request('PATCH', `/api/v1/meetings/${meetingId}`, owner.token, {
            status: 'in_progress',
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await request(
            'PUT',
            `/api/v1/meetings/${meetingId}/recording`,
            owner.token,
            { recording: true },
          )
        ).status,
      ).toBe(200);
      return {
        owner,
        leader,
        reviewer,
        member,
        outsider,
        meetingId,
        projectId: project.body.id,
      };
    }

    async function join(meetingId: string, person: Person) {
      const attendance = await request<OwnParticipant>(
        'PUT',
        `/api/v1/meetings/${meetingId}/participants/me`,
        person.token,
        { conferenceApp: 'teams' },
      );
      // Joining with the account's consent grants the attendance (ADR 037).
      expect(attendance.status).toBe(201);
      expect(attendance.body.consentId).not.toBeNull();
      return {
        participantId: attendance.body.id,
        consentId: attendance.body.consentId!,
      };
    }

    /**
     * A withdrawal made in the meeting before FEAT-03, which quarantined the
     * attendance's sessions. Data from before FEAT-03 still holds them.
     */
    const legacyWithdraw = (participantId: string) =>
      legacyDecision(db(), participantId, 'withdrawn');

    async function seedSession(
      participantId: string,
      consentId: string,
      chunks: number,
    ) {
      const [session] = await db()
        .insert(recordingSessions)
        .values({
          participantId,
          consentId,
          startedAt: new Date('2026-12-20T17:00:00.000Z'),
          clockUncertaintyMs: 40,
          muteMode: 'default',
        })
        .returning();
      for (let sequence = 0; sequence < chunks; sequence++)
        await db()
          .insert(audioChunks)
          .values({
            sessionId: session!.id,
            sequence,
            startOffsetMs: sequence * 10_000,
            durationMs: 10_000,
            byteLength: 1_000 + sequence,
            sha256: randomBytes(32).toString('hex'),
            storageKey: randomUUID(),
          });
      return session!.id;
    }

    async function recorded(meetingId: string, person: Person, chunks: number) {
      const { participantId, consentId } = await join(meetingId, person);
      const sessionId = await seedSession(participantId, consentId, chunks);
      const sealed = await request<RecordingStatus>(
        'PUT',
        `/api/v1/recording-sessions/${sessionId}/finalization`,
        person.token,
        {
          expectedChunkCount: chunks,
          captureGaps: [],
          clockSamples: [],
        } satisfies RecordingFinalize,
      );
      expect(sealed.status).toBe(200);
      return { participantId, sessionId };
    }

    /** A queued job over two sealed recordings, created through Finalize. */
    async function finalized(chunksA = 3, chunksB = 2) {
      const t = await team();
      const a = await recorded(t.meetingId, t.owner, chunksA);
      const b = await recorded(t.meetingId, t.leader, chunksB);
      expect(
        (
          await request(
            'PATCH',
            `/api/v1/meetings/${t.meetingId}`,
            t.owner.token,
            {
              status: 'ended',
            },
          )
        ).status,
      ).toBe(200);
      const created = await request<ProcessingJob>(
        'POST',
        `/api/v1/meetings/${t.meetingId}/processing-jobs`,
        t.owner.token,
        undefined,
        randomUUID(),
      );
      expect(created.status).toBe(202);
      return { ...t, a, b, job: created.body, chunks: chunksA + chunksB };
    }

    const publicJob = async (jobId: string, token: string) => {
      const response = await request<ProcessingJob>(
        'GET',
        `/api/v1/processing-jobs/${jobId}`,
        token,
      );
      expect(response.status).toBe(200);
      return response.body;
    };
    const row = async (jobId: string) => {
      const [stored] = await db()
        .select()
        .from(processingJobs)
        .where(eq(processingJobs.id, jobId));
      return stored!;
    };

    const claim = (workerId: string) =>
      worker<WorkerView>('POST', '/claims', { body: { workerId } });
    async function claimed(workerId = `worker-${randomUUID().slice(0, 8)}`) {
      const response = await claim(workerId);
      expect(response.status).toBe(200);
      return {
        view: response.body,
        lease: {
          workerId,
          fencingToken: response.body.fencingToken,
        } satisfies Lease,
        jobId: response.body.jobId,
      };
    }
    const stageCall = (
      jobId: string,
      lease: Lease,
      stage: string,
      action: 'start' | 'progress' | 'complete',
      body?: unknown,
    ) =>
      worker<WorkerView>('POST', `/jobs/${jobId}/stages/${stage}/${action}`, {
        lease,
        body,
      });
    /** Runs `count` stages from the first unfinished one, with no checkpoint data. */
    async function runStages(jobId: string, lease: Lease, count: number) {
      for (const stage of stages.slice(0, count)) {
        expect((await stageCall(jobId, lease, stage, 'start')).status).toBe(
          200,
        );
        expect((await stageCall(jobId, lease, stage, 'complete')).status).toBe(
          200,
        );
      }
    }
    const sweep = () => app.workerApi!.sweep();

    // ---------------------------------------------------------------------
    describe('realtime signals (FIX-07)', () => {
      /** Opens the event stream and collects what it sends. */
      async function listen(token: string) {
        const controller = new AbortController();
        const response = await fetch(`${origin}/api/v1/events`, {
          headers: { authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        expect(response.status).toBe(200);
        let text = '';
        const reading = (async () => {
          const reader = response.body!.getReader();
          const decoder = new TextDecoder();
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              text += decoder.decode(value, { stream: true });
            }
          } catch {
            // The test aborts the stream when it is done.
          }
        })();
        const processing = (meetingId: string) =>
          [...text.matchAll(/^data: (.*)$/gmu)]
            .map((match) => JSON.parse(match[1]!) as Record<string, unknown>)
            .filter(
              (data) =>
                data.topic === 'processing' && data.meetingId === meetingId,
            ).length;
        return {
          ready: async () => {
            await until(() => text.includes('event: ready'));
          },
          processing,
          close: async () => {
            controller.abort();
            await reading;
          },
        };
      }
      async function until(done: () => boolean, waitMs = 5_000) {
        const deadline = Date.now() + waitMs;
        while (!done()) {
          if (Date.now() > deadline) throw new Error('The signal never came.');
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      }

      it('tells the project when a job is requested, claimed, worked on and swept', async () => {
        const stream = await listen(people.member.token);
        try {
          await stream.ready();
          const queued = await finalized();
          await until(() => stream.processing(queued.meetingId) >= 1);

          const before = stream.processing(queued.meetingId);
          const held = await claimed();
          await until(() => stream.processing(queued.meetingId) > before);

          const afterClaim = stream.processing(queued.meetingId);
          expect(
            (await stageCall(held.jobId, held.lease, stages[0]!, 'start'))
              .status,
          ).toBe(200);
          await until(() => stream.processing(queued.meetingId) > afterClaim);

          const afterStage = stream.processing(queued.meetingId);
          expect(
            (
              await worker('POST', `/jobs/${held.jobId}/heartbeat`, {
                lease: held.lease,
              })
            ).status,
          ).toBe(200);
          // A heartbeat only renews the lease. Nobody needs to hear about it.
          await new Promise((resolve) => setTimeout(resolve, 600));
          expect(stream.processing(queued.meetingId)).toBe(afterStage);

          advance(61);
          expect(await sweep()).toBe(1);
          await until(() => stream.processing(queued.meetingId) > afterStage);
        } finally {
          await stream.close();
        }
      }, 30_000);

      it('does not tell an account outside the project', async () => {
        const stream = await listen(people.outsider.token);
        try {
          await stream.ready();
          const queued = await finalized();
          await claimed();
          await new Promise((resolve) => setTimeout(resolve, 600));
          expect(stream.processing(queued.meetingId)).toBe(0);
        } finally {
          await stream.close();
        }
      }, 30_000);
    });

    // ---------------------------------------------------------------------
    describe('the private listener', () => {
      it('refuses a missing, wrong or malformed worker token with 401', async () => {
        for (const attempt of [
          { token: null },
          { token: 'wrong-token-of-the-wrong-value-for-this-api' },
          { token: `${workerToken}x` },
          { token: workerToken.slice(1) },
        ]) {
          const response = await worker<{ code: string }>('POST', '/claims', {
            ...attempt,
            body: { workerId: 'w1' },
          });
          expect(response.status).toBe(401);
          expect(response.body.code).toBe('worker_unauthorized');
          expect(response.headers.get('www-authenticate')).toBe('Bearer');
        }
        const basic = await http(
          workerOrigin,
          'POST',
          '/internal/v1/processing/claims',
          {
            headers: { authorization: `Basic ${workerToken}` },
            body: { workerId: 'w1' },
          },
        );
        expect(basic.status).toBe(401);
      });

      it('rejects a user JWT on the worker port', async () => {
        const response = await worker('POST', '/claims', {
          token: people.owner.token,
          body: { workerId: 'w1' },
        });
        expect(response.status).toBe(401);
      });

      it('rejects the worker token on the public port', async () => {
        for (const path of [
          '/api/v1/projects',
          '/api/v1/meetings/' + randomUUID() + '/processing-jobs/latest',
          '/api/v1/processing-jobs/' + randomUUID(),
        ]) {
          const response = await request('GET', path, workerToken);
          expect(response.status).toBe(401);
        }
      });

      it('has no worker route on the public port', async () => {
        for (const token of [workerToken, people.owner.token, undefined]) {
          const claim = await request(
            'POST',
            '/internal/v1/processing/claims',
            token,
            { workerId: 'w1' },
          );
          expect(claim.status).toBe(404);
          expect(
            (
              await request(
                'GET',
                `/internal/v1/processing/jobs/${randomUUID()}/manifest`,
                token,
              )
            ).status,
          ).toBe(404);
        }
      });

      it('has no public route on the worker port', async () => {
        for (const path of [
          '/api/v1/projects',
          '/api/v1/auth/sessions',
          `/api/v1/processing-jobs/${randomUUID()}`,
          healthPath,
        ]) {
          const response = await http(workerOrigin, 'GET', path, {
            token: workerToken,
          });
          expect(response.status).toBe(404);
        }
      });

      it('does not exist when the token is missing or too short, and the public API still starts', async () => {
        for (const env of [
          { WORKER_API_TOKEN: undefined },
          { WORKER_API_TOKEN: 'x'.repeat(31) },
        ]) {
          const started = await startServer(env);
          extraApps.push(started.server);
          expect(started.server.workerApp).toBeNull();
          expect(started.privateOrigin).toBeUndefined();
          const health = await http(started.publicOrigin, 'GET', healthPath);
          expect(health.status).toBe(200);
          await started.server.close();
          extraApps.pop();
        }
      });
    });

    // ---------------------------------------------------------------------
    describe('claims and leases', () => {
      it('has nothing to claim when no job is queued', async () => {
        const response = await claim('worker-a');
        expect(response.status).toBe(204);
      });

      it('claims the queued job with an attempt, a fencing token and a lease', async () => {
        const t = await finalized();
        const { view } = await claimed('worker-a');
        expect(view).toMatchObject({
          jobId: t.job.id,
          attempt: 1,
          fencingToken: 1,
          workerId: 'worker-a',
          nextStage: 'preparing',
          completedStages: [],
          leaseSeconds: 60,
          heartbeatSeconds: 20,
          rerunMode: null,
        });
        expect(view.leaseExpiresAt).toBe('2026-12-20T18:01:00.000Z');
        // Claimed but not started: still queued to every member.
        expect((await publicJob(t.job.id, t.member.token)).status).toBe(
          'queued',
        );
      });

      it('lets exactly one of two concurrent workers claim a single job', async () => {
        await finalized();
        const results = await Promise.all(
          Array.from({ length: 4 }, (_, index) => claim(`worker-${index}`)),
        );
        expect(results.map(({ status }) => status).sort()).toEqual([
          200, 204, 204, 204,
        ]);
      });

      it('gives a worker that asks again the same claim, so a lost response loses nothing', async () => {
        await finalized();
        const first = await claim('worker-a');
        const again = await claim('worker-a');
        expect(again.status).toBe(200);
        expect(again.body).toMatchObject({
          jobId: first.body.jobId,
          fencingToken: first.body.fencingToken,
          attempt: 1,
        });
      });

      it('extends the lease on a heartbeat', async () => {
        const t = await finalized();
        const { lease } = await claimed();
        advance(40);
        const beat = await worker<WorkerView>(
          'POST',
          `/jobs/${t.job.id}/heartbeat`,
          { lease },
        );
        expect(beat.status).toBe(200);
        expect(beat.body.leaseExpiresAt).toBe('2026-12-20T18:01:40.000Z');
        advance(50);
        // 90 s after the claim, which the first lease would not have survived.
        expect(
          (await worker('POST', `/jobs/${t.job.id}/heartbeat`, { lease }))
            .status,
        ).toBe(200);
      });

      it('requeues an expired lease with the next attempt and a new fencing token', async () => {
        const t = await finalized();
        const first = await claimed('worker-a');
        advance(61);
        expect(await sweep()).toBe(1);
        const stored = await row(t.job.id);
        expect(stored).toMatchObject({
          status: 'queued',
          leaseOwner: null,
          leaseUntil: null,
          attemptCount: 1,
          leaseEpoch: 1,
        });
        const second = await claimed('worker-b');
        expect(second.view).toMatchObject({ attempt: 2, fencingToken: 2 });
        // The first worker cannot write, even if it keeps its old token.
        const late = await worker<{ code: string }>(
          'POST',
          `/jobs/${t.job.id}/heartbeat`,
          { lease: first.lease },
        );
        expect(late.status).toBe(409);
        expect(late.body.code).toBe('lease_lost');
      });

      it('rejects a stale fencing token even when the same worker name claims again', async () => {
        const t = await finalized();
        const first = await claimed('worker-a');
        advance(61);
        await sweep();
        const second = await claimed('worker-a');
        expect(second.lease.fencingToken).toBe(first.lease.fencingToken + 1);
        const stale = await worker<{ code: string }>(
          'POST',
          `/jobs/${t.job.id}/heartbeat`,
          { lease: first.lease },
        );
        expect(stale.status).toBe(409);
        expect(stale.body.code).toBe('lease_lost');
        expect(
          (
            await worker('POST', `/jobs/${t.job.id}/heartbeat`, {
              lease: second.lease,
            })
          ).status,
        ).toBe(200);
      });

      it('refuses a late worker whose lease ended, before any sweep runs', async () => {
        const t = await finalized();
        const { lease } = await claimed();
        advance(61);
        for (const attempt of [
          worker('POST', `/jobs/${t.job.id}/heartbeat`, { lease }),
          stageCall(t.job.id, lease, 'preparing', 'start'),
          worker('GET', `/jobs/${t.job.id}/manifest`, { lease }),
        ])
          expect((await attempt).status).toBe(409);
        expect((await row(t.job.id)).status).toBe('queued');
      });

      it('lets the claim itself expire a stale lease', async () => {
        await finalized();
        await claimed('worker-a');
        advance(61);
        const next = await claim('worker-b');
        expect(next.status).toBe(200);
        expect(next.body).toMatchObject({ attempt: 2, fencingToken: 2 });
      });

      it('fails with max_attempts_exceeded when the last attempt expires', async () => {
        const t = await finalized();
        for (let attempt = 1; attempt <= 3; attempt++) {
          const { lease } = await claimed(`worker-${attempt}`);
          await stageCall(t.job.id, lease, 'preparing', 'start');
          advance(61);
          await sweep();
        }
        const stored = await row(t.job.id);
        expect(stored).toMatchObject({
          status: 'failed',
          errorCode: 'max_attempts_exceeded',
          errorStage: 'preparing',
          attemptCount: 3,
          leaseOwner: null,
        });
        expect(await publicJob(t.job.id, t.member.token)).toMatchObject({
          status: 'failed',
          failure: { stage: 'preparing', code: 'max_attempts_exceeded' },
        });
        expect((await claim('worker-9')).status).toBe(204);
      });

      it('handles an expired lease once when two sweeps run together', async () => {
        const t = await finalized();
        await claimed();
        advance(61);
        const counts = await Promise.all([sweep(), sweep(), sweep()]);
        expect(counts.reduce((sum, count) => sum + count, 0)).toBe(1);
        expect(await row(t.job.id)).toMatchObject({
          status: 'queued',
          attemptCount: 1,
        });
      });

      it('resumes after an API restart once the lease has expired', async () => {
        const t = await finalized();
        const first = await claimed('worker-a');
        await runStages(t.job.id, first.lease, 1);
        await stageCall(t.job.id, first.lease, 'transcribing', 'start');
        // The API stops in the middle of the job. The worker is not told. The
        // restarted process reads the same database and finds the same job.
        await app.close();
        const restarted = await startServer();
        app = restarted.server;
        origin = restarted.publicOrigin;
        workerOrigin = restarted.privateOrigin!;
        advance(61);
        expect(await sweep()).toBe(1);
        const resumed = await claim('worker-b');
        expect(resumed.status).toBe(200);
        expect(resumed.body).toMatchObject({
          jobId: t.job.id,
          attempt: 2,
          completedStages: ['preparing'],
          nextStage: 'transcribing',
        });
        // The progress of the finished stage was kept, not reset.
        expect((await row(t.job.id)).progressPercent).toBeGreaterThanOrEqual(5);
      });
    });

    // ---------------------------------------------------------------------
    describe('stages, checkpoints and completion', () => {
      it("gives the worker the project's current speech settings (FR-018)", async () => {
        const t = await finalized(1, 1);
        const { lease, jobId } = await claimed();
        const speech = async () => {
          const manifest = await worker<{ speech: unknown }>(
            'GET',
            `/jobs/${jobId}/manifest`,
            { lease },
          );
          expect(manifest.status).toBe(200);
          return manifest.body.speech;
        };
        expect(await speech()).toEqual({ language: 'arabic', vocabulary: [] });
        const saved = await request(
          'PUT',
          `/api/v1/projects/${t.projectId}/ai-settings`,
          t.owner.token,
          {
            speechLanguage: 'english',
            summaryLanguage: 'arabic',
            vocabulary: ['TraceMate', 'رحلة'],
          },
        );
        expect(saved.status).toBe(200);
        expect(await speech()).toEqual({
          language: 'english',
          vocabulary: ['TraceMate', 'رحلة'],
        });
      });

      it('runs a job end to end and shows rising progress to every member', async () => {
        const t = await finalized(3, 2);
        const { lease, jobId } = await claimed();
        const manifest = await worker<{
          sessions: Record<string, unknown>[];
          chunks: Record<string, unknown>[];
        }>('GET', `/jobs/${jobId}/manifest`, { lease });
        expect(manifest.status).toBe(200);
        expect(manifest.body.sessions).toHaveLength(2);
        expect(manifest.body.chunks).toHaveLength(5);
        expect(Object.keys(manifest.body.chunks[0]!).sort()).toEqual([
          'byteLength',
          'durationMs',
          'sequence',
          'sessionId',
          'sha256',
          'startOffsetMs',
        ]);
        expect(Object.keys(manifest.body.sessions[0]!).sort()).toEqual([
          'captureGaps',
          'clockSamples',
          'clockUncertaintyMs',
          'expectedChunkCount',
          'missingIntervals',
          'missingSequenceRanges',
          'participantId',
          'sessionId',
          'startedAt',
        ]);
        expect(JSON.stringify(manifest.body)).not.toMatch(/storage|path|key/i);

        const seen: [string, number | null][] = [];
        for (const stage of stages) {
          await stageCall(jobId, lease, stage, 'start');
          seen.push(await snapshot());
          await stageCall(jobId, lease, stage, 'progress', { fraction: 0.5 });
          seen.push(await snapshot());
          await stageCall(jobId, lease, stage, 'complete');
          seen.push(await snapshot());
        }
        async function snapshot(): Promise<[string, number | null]> {
          const job = await publicJob(t.job.id, t.member.token);
          return [job.status, job.progressPercent];
        }
        const percents = seen.map(([, percent]) => percent ?? -1);
        expect([...percents].sort((a, b) => a - b)).toEqual(percents);
        expect(seen.map(([status]) => status)).toEqual(
          stages.flatMap((stage) => [stage, stage, stage]),
        );
        expect(percents.at(-1)).toBe(99);

        const done = await worker<WorkerView>(
          'POST',
          `/jobs/${jobId}/complete`,
          {
            lease,
          },
        );
        expect(done.status).toBe(200);
        expect(await publicJob(t.job.id, t.owner.token)).toMatchObject({
          status: 'succeeded',
          progressPercent: 100,
          failure: null,
        });
        expect((await claim('worker-next')).status).toBe(204);
      });

      it('answers a repeated stage, progress, checkpoint and job completion without harm', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        await stageCall(jobId, lease, 'preparing', 'start');
        expect(
          (await stageCall(jobId, lease, 'preparing', 'start')).status,
        ).toBe(200);
        const put = (data: unknown) =>
          worker('PUT', `/jobs/${jobId}/stages/preparing/checkpoint`, {
            lease,
            body: { data },
          });
        expect((await put({ step: 1 })).status).toBe(200);
        expect((await put({ step: 1 })).status).toBe(200);
        const completed = () =>
          stageCall(jobId, lease, 'preparing', 'complete', {
            checkpoint: { done: true },
          });
        const first = await completed();
        const again = await stageCall(jobId, lease, 'preparing', 'complete', {
          checkpoint: { done: 'a later value must not replace it' },
        });
        expect(first.status).toBe(200);
        expect(again.status).toBe(200);
        expect(again.body.completedStages).toEqual(['preparing']);
        const stored = await worker<{
          stages: Record<string, { completed: boolean; data: unknown }>;
        }>('GET', `/jobs/${jobId}/checkpoints`, { lease });
        expect(stored.body.stages.preparing).toEqual({
          completed: true,
          data: { done: true },
        });
        // A checkpoint cannot be rewritten after its stage is complete.
        const late = await put({ step: 2 });
        expect(late.status).toBe(409);
        for (const stage of stages.slice(1)) {
          await stageCall(jobId, lease, stage, 'start');
          await stageCall(jobId, lease, stage, 'complete');
        }
        const finish = () =>
          worker('POST', `/jobs/${jobId}/complete`, { lease });
        expect((await finish()).status).toBe(200);
        expect((await finish()).status).toBe(200);
        expect((await publicJob(t.job.id, t.member.token)).status).toBe(
          'succeeded',
        );
      });

      it('never lets progress decrease', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        await stageCall(jobId, lease, 'preparing', 'start');
        await stageCall(jobId, lease, 'preparing', 'complete');
        await stageCall(jobId, lease, 'transcribing', 'start');
        await stageCall(jobId, lease, 'transcribing', 'progress', {
          fraction: 0.8,
        });
        const high = (await publicJob(t.job.id, t.member.token))
          .progressPercent!;
        const low = await stageCall(jobId, lease, 'transcribing', 'progress', {
          fraction: 0.1,
        });
        expect(low.status).toBe(200);
        expect(low.body.progressPercent).toBe(high);
        expect(
          (await publicJob(t.job.id, t.member.token)).progressPercent,
        ).toBe(high);
      });

      it('refuses out-of-order stages, bad input, wrong leases and unknown jobs', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed('worker-a');
        const skip = await stageCall(jobId, lease, 'transcribing', 'start');
        expect(skip.status).toBe(409);
        expect(skip.body).toMatchObject({ code: 'stage_out_of_order' });
        const early = await stageCall(jobId, lease, 'preparing', 'progress', {
          fraction: 0.2,
        });
        expect(early.body).toMatchObject({ code: 'stage_not_running' });
        expect(
          (await stageCall(jobId, lease, 'nonsense', 'start')).status,
        ).toBe(400);
        await stageCall(jobId, lease, 'preparing', 'start');
        for (const fraction of [-0.1, 1.5, 'half', null])
          expect(
            (
              await stageCall(jobId, lease, 'preparing', 'progress', {
                fraction,
              })
            ).status,
          ).toBe(400);
        const incomplete = await worker<{ code: string }>(
          'POST',
          `/jobs/${jobId}/complete`,
          { lease },
        );
        expect(incomplete.body.code).toBe('stages_incomplete');

        const path = `/jobs/${jobId}/heartbeat`;
        expect((await worker('POST', path)).status).toBe(400); // no lease headers
        expect(
          (
            await worker('POST', path, {
              lease: { workerId: 'worker-b', fencingToken: lease.fencingToken },
            })
          ).status,
        ).toBe(409);
        expect(
          (
            await worker('POST', path, {
              lease: {
                workerId: 'worker-a',
                fencingToken: lease.fencingToken + 1,
              },
            })
          ).status,
        ).toBe(409);
        const unknown = await worker<{ code: string }>(
          'POST',
          `/jobs/${randomUUID()}/heartbeat`,
          { lease },
        );
        expect(unknown.status).toBe(404);
        expect(unknown.body.code).toBe('processing_job_not_found');
        expect(
          (await worker('POST', '/jobs/not-a-uuid/heartbeat', { lease }))
            .status,
        ).toBe(400);
        expect((await row(t.job.id)).status).toBe('preparing');
      });

      it('limits a checkpoint to its documented size', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        await stageCall(jobId, lease, 'preparing', 'start');
        const save = (data: unknown) =>
          worker<{ code: string }>(
            'PUT',
            `/jobs/${jobId}/stages/preparing/checkpoint`,
            { lease, body: { data } },
          );
        const fits = await save({ text: 'x'.repeat(100 * 1024) });
        expect(fits.status).toBe(200);
        const tooBig = await save({ text: 'x'.repeat(129 * 1024) });
        expect(tooBig.status).toBe(413);
        expect(tooBig.body.code).toBe('checkpoint_too_large');
        expect((await save(undefined)).status).toBe(400);
        // A bare body without "data" is refused too.
        expect(
          (
            await worker('PUT', `/jobs/${jobId}/stages/preparing/checkpoint`, {
              lease,
              body: { nope: 1 },
            })
          ).status,
        ).toBe(400);
        expect((await row(t.job.id)).status).toBe('preparing');
      });

      it('keeps the whole checkpoint column inside its database limit', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        // Small numbers are cheap as text and dear as jsonb, so six of these
        // outgrow the 1 MiB column even though each fits the 128 KiB rule.
        const numbers = Array.from({ length: 50_000 }, () => 1);
        const statuses: number[] = [];
        for (const stage of stages) {
          await stageCall(jobId, lease, stage, 'start');
          const response = await stageCall(jobId, lease, stage, 'complete', {
            checkpoint: numbers,
          });
          statuses.push(response.status);
          if (response.status !== 200) break;
        }
        expect(statuses).toContain(413);
        expect(
          statuses.every((status) => status === 200 || status === 413),
        ).toBe(true);
        // The job is still consistent and readable.
        expect((await publicJob(t.job.id, t.member.token)).status).not.toBe(
          'failed',
        );
      });

      it('records a worker-reported failure once and never retries it on its own', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        await runStages(jobId, lease, 1);
        await stageCall(jobId, lease, 'transcribing', 'start');
        const failure = {
          stage: 'transcribing',
          code: 'provider_quota',
          message: 'The speech provider refused the request.',
        };
        const fail = () =>
          worker<WorkerView>('POST', `/jobs/${jobId}/fail`, {
            lease,
            body: failure,
          });
        expect((await fail()).status).toBe(200);
        expect((await fail()).status).toBe(200); // the same report again
        expect(await publicJob(t.job.id, t.member.token)).toMatchObject({
          status: 'failed',
          failure,
        });
        // A different outcome after the job finished is refused.
        const other = await worker<{ code: string }>(
          'POST',
          `/jobs/${jobId}/fail`,
          { lease, body: { ...failure, code: 'other_code' } },
        );
        expect(other.status).toBe(409);
        expect(other.body.code).toBe('job_finished');
        // Time passes: nothing requeues a failed job.
        advance(600);
        expect(await sweep()).toBe(0);
        expect((await claim('worker-b')).status).toBe(204);
        expect(await row(t.job.id)).toMatchObject({
          status: 'failed',
          attemptCount: 1,
          leaseOwner: null,
        });
      });

      it('validates a failure report', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        for (const body of [
          undefined,
          {},
          { stage: 'nope', code: 'ok_code', message: 'm' },
          { stage: 'preparing', code: 'Upper', message: 'm' },
          { stage: 'preparing', code: 'a'.repeat(65), message: 'm' },
          { stage: 'preparing', code: 'ok_code', message: '   ' },
          { stage: 'preparing', code: 'ok_code', message: 'm'.repeat(501) },
        ])
          expect(
            (await worker('POST', `/jobs/${jobId}/fail`, { lease, body }))
              .status,
          ).toBe(400);
        expect((await row(t.job.id)).status).toBe('queued');
      });
    });

    // ---------------------------------------------------------------------
    describe('withdrawal during and after a job (D5)', () => {
      it('does not fail the job, and records who withdrew in the internal column only', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        await runStages(jobId, lease, 2);
        expect(await findWithdrawalsSinceFreeze(db(), jobId)).toEqual([]);
        await legacyWithdraw(t.b.participantId);
        // The worker keeps working: the manifest is the frozen one.
        const manifest = await worker<{ chunks: unknown[] }>(
          'GET',
          `/jobs/${jobId}/manifest`,
          { lease },
        );
        expect(manifest.status).toBe(200);
        expect(manifest.body.chunks).toHaveLength(5);
        const live = await findWithdrawalsSinceFreeze(db(), jobId);
        expect(live).toEqual([
          {
            participantId: t.b.participantId,
            at: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
          },
        ]);
        for (const stage of stages.slice(2)) {
          await stageCall(jobId, lease, stage, 'start');
          await stageCall(jobId, lease, stage, 'complete');
        }
        expect(
          (await worker('POST', `/jobs/${jobId}/complete`, { lease })).status,
        ).toBe(200);
        const stored = await row(jobId);
        expect(stored.status).toBe('succeeded');
        expect(stored.internalWithdrawals).toEqual(live);
        for (const person of [t.owner, t.leader, t.member])
          expect(
            JSON.stringify(await publicJob(jobId, person.token)),
          ).not.toMatch(
            new RegExp(`${t.b.participantId}|withdraw|internal`, 'i'),
          );
        // The frozen inputs still list the withdrawn participant's chunks.
        const inputs = await db()
          .select()
          .from(jobInputs)
          .where(eq(jobInputs.jobId, jobId));
        expect(inputs).toHaveLength(5);
      });

      it('also records the withdrawals of a job that fails', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        await legacyWithdraw(t.a.participantId);
        await worker('POST', `/jobs/${jobId}/fail`, {
          lease,
          body: { stage: 'preparing', code: 'x_code', message: 'Stopped.' },
        });
        expect((await row(jobId)).internalWithdrawals).toEqual([
          { participantId: t.a.participantId, at: expect.any(String) },
        ]);
      });
    });

    /** One line as the speech timeline writes it, with synthetic text. */
    const timelineLine = (
      line: number,
      sessionId: string,
      values: Record<string, unknown> = {},
    ) => ({
      line,
      participantId: 'ignored by the API',
      sessionId,
      startMs: line * 1000,
      endMs: line * 1000 + 900,
      uncertaintyMs: 40,
      mediaStartMs: line * 1000,
      mediaEndMs: line * 1000 + 900,
      language: 'en',
      text: `Synthetic line ${line}`,
      flags: [],
      duplicateOf: null,
      engine: 'placeholder',
      ...values,
    });
    const publishLines = (jobId: string, lease: Lease, lines: unknown[]) =>
      worker<Record<string, unknown>>(
        'PUT',
        `/jobs/${jobId}/stages/synchronizing/lines`,
        { lease, body: { lines } },
      );
    const storedLines = (jobId: string) =>
      db()
        .select()
        .from(transcriptSegments)
        .where(eq(transcriptSegments.jobId, jobId))
        .orderBy(transcriptSegments.lineNumber);

    // ---------------------------------------------------------------------
    describe('transcript publishing (Task 3.11)', () => {
      /** A claimed job with the synchronizing stage running. */
      async function synchronizing() {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        await runStages(jobId, lease, 2);
        expect(
          (await stageCall(jobId, lease, 'synchronizing', 'start')).status,
        ).toBe(200);
        return { t, lease, jobId };
      }

      it('stores the lines with the participant name and seals them when the stage completes', async () => {
        const { t, lease, jobId } = await synchronizing();
        const published = await publishLines(jobId, lease, [
          timelineLine(1, t.a.sessionId, { language: 'ar' }),
          timelineLine(2, t.b.sessionId, { flags: ['overlap'] }),
          timelineLine(3, t.a.sessionId, {
            flags: ['echo'],
            duplicateOf: 2,
            language: null,
          }),
        ]);
        expect(published.status).toBe(200);
        expect(published.body).toEqual({
          jobId,
          lineCount: 3,
          withheldLineCount: 0,
        });
        const lines = await storedLines(jobId);
        expect(
          lines.map((l) => ({
            line: l.lineNumber,
            session: l.sessionId,
            speaker: l.speakerName,
            language: l.languageTag,
            flags: l.qualityFlags,
            duplicateOf: l.duplicateOfLine,
            epoch: l.publishedEpoch,
            media: [l.mediaStartMs, l.mediaEndMs],
            text: l.text,
            original: l.originalText,
          })),
        ).toEqual([
          {
            line: 1,
            session: t.a.sessionId,
            speaker: 'owner',
            language: 'ar',
            flags: [],
            duplicateOf: null,
            epoch: lease.fencingToken,
            media: [1000, 1900],
            text: 'Synthetic line 1',
            original: 'Synthetic line 1',
          },
          {
            line: 2,
            session: t.b.sessionId,
            speaker: 'leader',
            language: 'en',
            flags: ['overlap'],
            duplicateOf: null,
            epoch: lease.fencingToken,
            media: [2000, 2900],
            text: 'Synthetic line 2',
            original: 'Synthetic line 2',
          },
          {
            line: 3,
            session: t.a.sessionId,
            speaker: 'owner',
            language: null,
            flags: ['echo'],
            duplicateOf: 2,
            epoch: lease.fencingToken,
            media: [3000, 3900],
            text: 'Synthetic line 3',
            original: 'Synthetic line 3',
          },
        ]);
        expect((await row(jobId)).transcriptSealedAt).toBeNull();
        expect(
          (await stageCall(jobId, lease, 'synchronizing', 'complete')).status,
        ).toBe(200);
        const sealed = await row(jobId);
        expect(sealed.transcriptSealedAt).not.toBeNull();
        expect(sealed.transcriptLineCount).toBe(3);
        // The analysis stages now read it, without the suppressed line.
        const transcript = await worker<{ lines: unknown[] }>(
          'GET',
          `/jobs/${jobId}/transcript`,
          { lease },
        );
        expect(transcript.status).toBe(200);
        expect(transcript.body.lines).toEqual([
          { line: 1, speaker: 'owner', text: 'Synthetic line 1' },
          { line: 2, speaker: 'leader', text: 'Synthetic line 2' },
        ]);
        const late = await publishLines(jobId, lease, [
          timelineLine(1, t.a.sessionId),
        ]);
        expect(late.status).toBe(409);
        expect(late.body).toMatchObject({ code: 'transcript_sealed' });
      });

      it('replaces staging lines on a retry, so the seal counts only the last publish', async () => {
        const { t, lease, jobId } = await synchronizing();
        await publishLines(jobId, lease, [
          timelineLine(1, t.a.sessionId),
          timelineLine(2, t.b.sessionId),
        ]);
        const retried = await publishLines(jobId, lease, [
          timelineLine(1, t.b.sessionId, { text: 'Only line' }),
        ]);
        expect(retried.status).toBe(200);
        expect((await storedLines(jobId)).map((l) => l.text)).toEqual([
          'Only line',
        ]);
        await stageCall(jobId, lease, 'synchronizing', 'complete');
        expect((await row(jobId)).transcriptLineCount).toBe(1);
      });

      it('seals an explicit empty transcript when nothing was published', async () => {
        const { lease, jobId } = await synchronizing();
        expect(
          (await stageCall(jobId, lease, 'synchronizing', 'complete')).status,
        ).toBe(200);
        const sealed = await row(jobId);
        expect(sealed.transcriptSealedAt).not.toBeNull();
        expect(sealed.transcriptLineCount).toBe(0);
      });

      it('withholds the lines of a participant who withdrew, and a duplicate of them, and says only how many', async () => {
        const { t, lease, jobId } = await synchronizing();
        await legacyWithdraw(t.b.participantId);
        const published = await publishLines(jobId, lease, [
          timelineLine(1, t.a.sessionId),
          timelineLine(2, t.b.sessionId),
          timelineLine(3, t.a.sessionId, { flags: ['echo'], duplicateOf: 2 }),
          timelineLine(4, t.a.sessionId),
        ]);
        expect(published.status).toBe(200);
        expect(published.body).toEqual({
          jobId,
          lineCount: 2,
          withheldLineCount: 2,
        });
        expect(JSON.stringify(published.body)).not.toMatch(
          new RegExp(t.b.participantId, 'i'),
        );
        expect((await storedLines(jobId)).map((l) => l.lineNumber)).toEqual([
          1, 4,
        ]);
        // The gap is allowed, and the seal holds.
        expect(
          (await stageCall(jobId, lease, 'synchronizing', 'complete')).status,
        ).toBe(200);
        expect((await row(jobId)).transcriptLineCount).toBe(2);
      });

      it('makes a later claim publish again before the seal', async () => {
        const { t, lease, jobId } = await synchronizing();
        await publishLines(jobId, lease, [timelineLine(1, t.a.sessionId)]);
        // The worker dies. Its lease ends and another worker resumes the job.
        advance(61);
        await sweep();
        const next = await claimed();
        expect(next.jobId).toBe(jobId);
        expect(
          (await stageCall(jobId, next.lease, 'synchronizing', 'start')).status,
        ).toBe(200);
        const stale = await stageCall(
          jobId,
          next.lease,
          'synchronizing',
          'complete',
        );
        expect(stale.status).toBe(409);
        expect(stale.body).toMatchObject({ code: 'transcript_stale' });
        expect((await row(jobId)).transcriptSealedAt).toBeNull();
        const old = await publishLines(jobId, lease, [
          timelineLine(1, t.a.sessionId),
        ]);
        expect(old.status).toBe(409);
        expect(old.body).toMatchObject({ code: 'lease_lost' });
        expect(
          (
            await publishLines(jobId, next.lease, [
              timelineLine(1, t.a.sessionId),
            ])
          ).status,
        ).toBe(200);
        expect(
          (await stageCall(jobId, next.lease, 'synchronizing', 'complete'))
            .status,
        ).toBe(200);
        const lines = await storedLines(jobId);
        expect(lines.map((l) => l.publishedEpoch)).toEqual([
          next.lease.fencingToken,
        ]);
      });

      it('refuses lines outside the stage, from another session and bodies it cannot read', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        const early = await publishLines(jobId, lease, [
          timelineLine(1, t.a.sessionId),
        ]);
        expect(early.status).toBe(409);
        expect(early.body).toMatchObject({ code: 'stage_not_running' });
        await runStages(jobId, lease, 2);
        await stageCall(jobId, lease, 'synchronizing', 'start');
        const foreign = await publishLines(jobId, lease, [
          timelineLine(1, randomUUID()),
        ]);
        expect(foreign.status).toBe(409);
        expect(foreign.body).toMatchObject({ code: 'unknown_session' });
        const a = t.a.sessionId;
        for (const bad of [
          { lines: 'none' },
          { lines: [timelineLine(0, a)] },
          { lines: [timelineLine(1, 'not-a-session')] },
          { lines: [timelineLine(1, a, { text: '  ' })] },
          { lines: [timelineLine(1, a, { text: 'x'.repeat(4001) })] },
          { lines: [timelineLine(1, a, { endMs: 1000 })] },
          { lines: [timelineLine(1, a, { mediaStartMs: -1 })] },
          { lines: [timelineLine(1, a, { flags: ['loud'] })] },
          { lines: [timelineLine(1, a, { language: 'not a tag' })] },
          { lines: [timelineLine(1, a), timelineLine(1, a)] },
          // Numbered against timeline order.
          {
            lines: [
              timelineLine(1, a, { startMs: 5000, endMs: 5100 }),
              timelineLine(2, a),
            ],
          },
          // A duplicate without an echo or repeat flag, of a missing line, or of a duplicate.
          {
            lines: [timelineLine(1, a), timelineLine(2, a, { duplicateOf: 1 })],
          },
          { lines: [timelineLine(2, a, { flags: ['echo'], duplicateOf: 1 })] },
          {
            lines: [
              timelineLine(1, a),
              timelineLine(2, a, { flags: ['echo'], duplicateOf: 1 }),
              timelineLine(3, a, { flags: ['repeat'], duplicateOf: 2 }),
            ],
          },
          {
            lines: Array.from({ length: 5001 }, (_, i) =>
              timelineLine(i + 1, a),
            ),
          },
        ]) {
          const refused = await worker(
            'PUT',
            `/jobs/${jobId}/stages/synchronizing/lines`,
            { lease, body: bad },
          );
          expect(refused.status).toBe(400);
          expect(refused.body).toMatchObject({ code: 'invalid_input' });
        }
        expect(await storedLines(jobId)).toHaveLength(0);
      });
    });

    // ---------------------------------------------------------------------
    describe('the sealed transcript and extracted items (ADR 035)', () => {
      type Transcript = {
        jobId: string;
        lines: { line: number; speaker: string; text: string }[];
        withheldLineCount: number;
      };

      /** Stores lines as the speech stage would, then seals them. */
      async function sealTranscript(
        jobId: string,
        fencingToken: number,
        lines: {
          line: number;
          sessionId: string;
          speaker: string;
          duplicateOf?: number;
        }[],
      ) {
        for (const l of lines)
          await db()
            .insert(transcriptSegments)
            .values({
              jobId,
              sessionId: l.sessionId,
              lineNumber: l.line,
              startMs: l.line * 1000,
              endMs: l.line * 1000 + 900,
              clockUncertaintyMs: 40,
              mediaStartMs: l.line * 1000,
              mediaEndMs: l.line * 1000 + 900,
              speakerName: l.speaker,
              languageTag: 'en',
              originalText: `Synthetic line ${l.line}`,
              text: `Synthetic line ${l.line}`,
              qualityFlags: l.duplicateOf ? ['echo'] : [],
              duplicateOfLine: l.duplicateOf ?? null,
              publishedEpoch: fencingToken,
            });
        await db()
          .update(processingJobs)
          .set({
            transcriptSealedAt: now,
            transcriptLineCount: lines.length,
          })
          .where(eq(processingJobs.id, jobId));
      }

      it('answers 409 before the seal and needs the current lease', async () => {
        await finalized();
        const { lease, jobId } = await claimed();
        const early = await worker('GET', `/jobs/${jobId}/transcript`, {
          lease,
        });
        expect(early.status).toBe(409);
        expect(early.body).toMatchObject({ code: 'transcript_not_sealed' });
        const stale = await worker('GET', `/jobs/${jobId}/transcript`, {
          lease: { ...lease, fencingToken: lease.fencingToken + 1 },
        });
        expect(stale.status).toBe(409);
        expect(stale.body).toMatchObject({ code: 'lease_lost' });
        const unauthorized = await worker('GET', `/jobs/${jobId}/transcript`, {
          lease,
          token: null,
        });
        expect(unauthorized.status).toBe(401);
      });

      it('lists sealed lines in order without suppressed duplicates', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        await sealTranscript(jobId, lease.fencingToken, [
          { line: 1, sessionId: t.a.sessionId, speaker: 'Owner' },
          { line: 2, sessionId: t.b.sessionId, speaker: 'Leader' },
          {
            line: 3,
            sessionId: t.a.sessionId,
            speaker: 'Owner',
            duplicateOf: 2,
          },
        ]);
        const transcript = await worker<Transcript>(
          'GET',
          `/jobs/${jobId}/transcript`,
          { lease },
        );
        expect(transcript.status).toBe(200);
        expect(transcript.body).toEqual({
          jobId,
          lines: [
            { line: 1, speaker: 'Owner', text: 'Synthetic line 1' },
            { line: 2, speaker: 'Leader', text: 'Synthetic line 2' },
          ],
          withheldLineCount: 0,
        });
      });

      it('withholds the lines of a participant who withdrew after the seal and says only how many', async () => {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        await sealTranscript(jobId, lease.fencingToken, [
          { line: 1, sessionId: t.a.sessionId, speaker: 'Owner' },
          { line: 2, sessionId: t.b.sessionId, speaker: 'Leader' },
          { line: 3, sessionId: t.b.sessionId, speaker: 'Leader' },
        ]);
        await legacyWithdraw(t.b.participantId);
        const transcript = await worker<Transcript>(
          'GET',
          `/jobs/${jobId}/transcript`,
          { lease },
        );
        expect(transcript.status).toBe(200);
        expect(transcript.body.lines).toEqual([
          { line: 1, speaker: 'Owner', text: 'Synthetic line 1' },
        ]);
        expect(transcript.body.withheldLineCount).toBe(2);
        expect(JSON.stringify(transcript.body)).not.toMatch(
          new RegExp(t.b.participantId, 'i'),
        );
      });

      const item = (values: Record<string, unknown> = {}) => ({
        type: 'task',
        title: 'Send the synthetic report',
        owner: null,
        ownerMention: null,
        deadline: null,
        deadlineText: null,
        severity: null,
        confidence: 0.8,
        evidenceLines: [1],
        status: 'proposed',
        flags: [],
        aiOriginal: [{ ignored: true }],
        ...values,
      });
      const publish = (jobId: string, lease: Lease, items: unknown[]) =>
        worker<Record<string, unknown>>(
          'PUT',
          `/jobs/${jobId}/stages/extracting/items`,
          { lease, body: { items } },
        );

      /**
       * A claimed job in the extracting stage over a three-line transcript
       * that the synchronizing stage published and sealed (Task 3.11).
       */
      async function extracting() {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        await runStages(jobId, lease, 2);
        expect(
          (await stageCall(jobId, lease, 'synchronizing', 'start')).status,
        ).toBe(200);
        const published = await publishLines(jobId, lease, [
          timelineLine(1, t.a.sessionId),
          timelineLine(2, t.b.sessionId),
          timelineLine(3, t.a.sessionId, { flags: ['echo'], duplicateOf: 2 }),
        ]);
        expect(published.status).toBe(200);
        expect(
          (await stageCall(jobId, lease, 'synchronizing', 'complete')).status,
        ).toBe(200);
        expect(
          (await stageCall(jobId, lease, 'extracting', 'start')).status,
        ).toBe(200);
        return { t, lease, jobId };
      }

      const storedItems = (jobId: string) =>
        db()
          .select()
          .from(extractedItems)
          .where(eq(extractedItems.jobId, jobId))
          .orderBy(extractedItems.position);

      it('stores items with mapped evidence, owners and warnings', async () => {
        const { t, lease, jobId } = await extracting();
        const published = await publish(jobId, lease, [
          item({
            owner: 'owner',
            evidenceLines: [1, 3, 99],
            deadline: '2026-12-22',
          }),
          item({
            type: 'decision',
            title: 'Use the synthetic plan',
            evidenceLines: [],
          }),
          item({
            owner: 'Nobody Known',
            ownerMention: 'Nobody',
            evidenceLines: [2],
          }),
        ]);
        expect(published.status).toBe(200);
        expect(published.body).toEqual({
          jobId,
          itemCount: 3,
          itemsWithoutEvidence: 1,
          droppedEvidenceLines: 2,
          unresolvedOwners: 1,
          linkedDuplicates: 0,
          statusSuggestions: 0,
        });
        const items = await storedItems(jobId);
        expect(
          items.map(
            ({ position, typeKey, warnings, reviewStatus, revision }) => ({
              position,
              typeKey,
              warnings,
              reviewStatus,
              revision,
            }),
          ),
        ).toEqual([
          {
            position: 1,
            typeKey: 'task',
            warnings: [],
            reviewStatus: 'pending',
            revision: 1,
          },
          {
            position: 2,
            typeKey: 'decision',
            warnings: ['missing_evidence'],
            reviewStatus: 'pending',
            revision: 1,
          },
          {
            position: 3,
            typeKey: 'task',
            warnings: ['unclear_owner'],
            reviewStatus: 'pending',
            revision: 1,
          },
        ]);
        expect(items[0]!.details).toEqual({
          assigneeId: t.owner.id,
          deadline: '2026-12-22',
          confidence: 0.8,
        });
        expect(items[2]!.details).toMatchObject({ ownerMention: 'Nobody' });
        expect(JSON.stringify(items)).not.toMatch(/ignored/);
        const evidence = await db()
          .select()
          .from(itemEvidence)
          .where(eq(itemEvidence.jobId, jobId));
        expect(evidence).toHaveLength(2);
        expect(items[0]!.original.evidenceSegmentIds).toHaveLength(1);
      });

      it('suggests a task status from a progress item of the same owner (FR-029)', async () => {
        const { t, lease, jobId } = await extracting();
        const [meeting] = await db()
          .select({ projectId: meetings.projectId })
          .from(meetings)
          .where(eq(meetings.id, t.meetingId));
        const [open] = await db()
          .insert(tasks)
          .values({
            projectId: meeting!.projectId,
            title: 'Write the synthetic supplier sheet',
            assigneeId: t.owner.id,
          })
          .returning({ id: tasks.id });
        const report = {
          type: 'progress',
          owner: 'Owner',
          title: 'Finished the synthetic supplier sheet',
        };
        const published = await publish(jobId, lease, [
          item({ ...report, progressStatus: 'done' }),
          item(report),
          item({ ...report, owner: 'Leader', progressStatus: 'done' }),
          item({ ...report, type: 'task', progressStatus: 'done' }),
        ]);
        expect(published.status).toBe(200);
        expect(published.body).toMatchObject({ statusSuggestions: 1 });
        const items = await storedItems(jobId);
        expect(
          items.map((stored) => [
            stored.progressOfTaskId,
            stored.suggestedTaskStatus,
          ]),
        ).toEqual([
          [open!.id, 'done'],
          [null, null],
          [null, null],
          [null, null],
        ]);
        const refused = await publish(jobId, lease, [
          item({ ...report, progressStatus: 'finished' }),
        ]);
        expect(refused.status).toBe(400);
      });

      it('links a task item to an open task of the same owner as a suggested duplicate (Task 3.17)', async () => {
        const { t, lease, jobId } = await extracting();
        const [meeting] = await db()
          .select({ projectId: meetings.projectId })
          .from(meetings)
          .where(eq(meetings.id, t.meetingId));
        const projectId = meeting!.projectId;
        const [open, done, leaders] = await db()
          .insert(tasks)
          .values([
            {
              projectId,
              title: 'Send the synthetic report',
              assigneeId: t.owner.id,
            },
            {
              projectId,
              title: 'Book the synthetic room',
              assigneeId: t.owner.id,
              status: 'done',
            },
            {
              projectId,
              title: 'Review the synthetic plan',
              assigneeId: t.leader.id,
            },
          ])
          .returning({ id: tasks.id });
        const published = await publish(jobId, lease, [
          item({ owner: 'Owner', title: 'send the synthetic report.' }),
          item({ owner: 'Owner', title: 'Book the synthetic room' }),
          item({ owner: 'Owner', title: 'Review the synthetic plan' }),
          item({ title: 'Send the synthetic report' }),
          item({
            type: 'decision',
            owner: 'Owner',
            title: 'Send the synthetic report',
          }),
        ]);
        expect(published.status).toBe(200);
        expect(published.body).toMatchObject({ linkedDuplicates: 1 });
        const items = await storedItems(jobId);
        expect(items.map((stored) => stored.duplicateOfTaskId)).toEqual([
          open!.id,
          null,
          null,
          null,
          null,
        ]);
        expect([done!.id, leaders!.id]).not.toContain(
          items[0]!.duplicateOfTaskId,
        );
        // The existing task is not changed by the suggestion.
        const [kept] = await db()
          .select()
          .from(tasks)
          .where(eq(tasks.id, open!.id));
        expect(kept).toMatchObject({
          title: 'Send the synthetic report',
          revision: 1,
        });
      });

      it('carries both titles from the worker to the approved task (ADR 041)', async () => {
        const { t, lease, jobId } = await extracting();
        const titles = { ar: 'تعديل الـ menu', en: 'Edit the menu' };
        const [meeting] = await db()
          .select({ projectId: meetings.projectId })
          .from(meetings)
          .where(eq(meetings.id, t.meetingId));
        // The same work from an English meeting, whose task has one title.
        const [open] = await db()
          .insert(tasks)
          .values({
            projectId: meeting!.projectId,
            title: 'Edit the menu',
            assigneeId: t.owner.id,
          })
          .returning({ id: tasks.id });
        const published = await publish(jobId, lease, [
          item({ owner: 'Owner', title: titles.ar, titles }),
          item({ title: 'Only one title', titles: null }),
          item({ title: titles.en, titles }),
          item({ title: titles.en, titles }),
        ]);
        expect(published.status).toBe(200);
        expect(published.body).toMatchObject({ linkedDuplicates: 1 });
        const items = await storedItems(jobId);
        expect(items.map((stored) => stored.titles)).toEqual([
          titles,
          null,
          titles,
          titles,
        ]);
        expect(items[0]!.duplicateOfTaskId).toBe(open!.id);
        expect(
          (await stageCall(jobId, lease, 'extracting', 'complete')).status,
        ).toBe(200);

        type Titled = { title: string; titles: typeof titles | null };
        const review = (itemId: string, body: unknown) =>
          request<{ item: Titled; task: (Titled & { id: string }) | null }>(
            'POST',
            `/api/v1/extracted-items/${itemId}/reviews`,
            t.owner.token,
            body,
            randomUUID(),
          );
        // Saving the other language's title unchanged changes no title.
        const kept = await review(items[2]!.id, {
          action: 'edit',
          expectedRevision: 1,
          title: titles.ar,
          details: { priority: 'high' },
        });
        expect(kept.status).toBe(201);
        expect(kept.body.item).toMatchObject({ title: titles.en, titles });
        const approved = await review(items[2]!.id, {
          action: 'approve',
          expectedRevision: 2,
        });
        expect(approved.status).toBe(201);
        expect(approved.body.task).toMatchObject({ title: titles.en, titles });

        // New words replace both languages, on an item and on a task.
        const rewritten = await review(items[3]!.id, {
          action: 'edit',
          expectedRevision: 1,
          title: 'Edit the drinks menu',
          details: {},
        });
        expect(rewritten.body.item).toMatchObject({
          title: 'Edit the drinks menu',
          titles: null,
        });
        const update = (expectedRevision: number, title: string) =>
          request<Titled & { revision: number }>(
            'PATCH',
            `/api/v1/tasks/${approved.body.task!.id}`,
            t.owner.token,
            { expectedRevision, title },
            randomUUID(),
          );
        expect((await update(1, titles.ar)).body).toMatchObject({
          title: titles.en,
          titles,
          revision: 1,
        });
        expect((await update(1, 'Edit the food menu')).body).toMatchObject({
          title: 'Edit the food menu',
          titles: null,
          revision: 2,
        });
      });

      it('replaces staging items on a retry and refuses a stale lease', async () => {
        const { lease, jobId } = await extracting();
        await publish(jobId, lease, [item(), item({ title: 'Second item' })]);
        const retried = await publish(jobId, lease, [
          item({ title: 'Only item' }),
        ]);
        expect(retried.status).toBe(200);
        const items = await storedItems(jobId);
        expect(
          items.map(({ title, position }) => ({ title, position })),
        ).toEqual([{ title: 'Only item', position: 1 }]);
        const stale = await publish(
          jobId,
          { ...lease, fencingToken: lease.fencingToken + 1 },
          [item()],
        );
        expect(stale.status).toBe(409);
        expect(stale.body).toMatchObject({ code: 'lease_lost' });
      });

      it('seals the items when the extracting stage completes', async () => {
        const { t, lease, jobId } = await extracting();
        await publish(jobId, lease, [item()]);
        const [staged] = await storedItems(jobId);
        const history = () =>
          request(
            'GET',
            `/api/v1/extracted-items/${staged!.id}/reviews`,
            t.reviewer.token,
          );
        // Review cannot see an item before the seal (ADR 035, E3).
        expect((await history()).status).toBe(404);
        expect(
          (await stageCall(jobId, lease, 'extracting', 'complete')).status,
        ).toBe(200);
        expect((await row(jobId)).itemsSealedAt).not.toBeNull();
        expect((await history()).status).toBe(200);
        const late = await publish(jobId, lease, [item()]);
        expect(late.status).toBe(409);
        expect(late.body).toMatchObject({ code: 'items_sealed' });
        expect(await storedItems(jobId)).toHaveLength(1);
      });

      it('refuses items outside the extracting stage and bodies it cannot read', async () => {
        await finalized();
        const { lease, jobId } = await claimed();
        const early = await publish(jobId, lease, [item()]);
        expect(early.status).toBe(409);
        expect(early.body).toMatchObject({ code: 'stage_not_running' });
        for (const bad of [
          { items: 'none' },
          { items: [item({ type: 'wish' })] },
          { items: [item({ title: '' })] },
          { items: [item({ titles: { en: 'Send the synthetic report' } })] },
          { items: [item({ titles: { ar: 'عنوان', en: 'Another title' } })] },
          { items: [item({ deadline: 'next week' })] },
          { items: [item({ evidenceLines: [0] })] },
          { items: Array.from({ length: 201 }, () => item()) },
        ]) {
          const refused = await worker(
            'PUT',
            `/jobs/${jobId}/stages/extracting/items`,
            { lease, body: bad },
          );
          expect(refused.status).toBe(400);
          expect(refused.body).toMatchObject({ code: 'invalid_input' });
        }
      });
    });

    // ---------------------------------------------------------------------
    describe('summary publishing (ADR 033)', () => {
      const summaryBody = (values: Record<string, unknown> = {}) => ({
        meetingId: 'ignored',
        prompt: 'tm-summary-1',
        language: 'en',
        models: ['fake:model'],
        overview: 'The team planned the synthetic report.',
        topics: [
          {
            title: 'Synthetic report',
            summary: 'Owner sends it on Monday.',
            evidence: [1, 2],
          },
          { title: 'Unsupported topic', summary: '', evidence: [99] },
        ],
        nextSteps: [{ text: 'Send the synthetic report', evidence: [2] }],
        ...values,
      });
      const publishSummary = (jobId: string, lease: Lease, body: unknown) =>
        worker<Record<string, unknown>>(
          'PUT',
          `/jobs/${jobId}/stages/summarizing/summary`,
          { lease, body },
        );

      /**
       * A claimed job in the summarizing stage over a three-line transcript
       * (line 3 a suppressed duplicate of line 2) with its items sealed.
       */
      async function summarizing() {
        const t = await finalized();
        const { lease, jobId } = await claimed();
        await runStages(jobId, lease, 2);
        expect(
          (await stageCall(jobId, lease, 'synchronizing', 'start')).status,
        ).toBe(200);
        expect(
          (
            await publishLines(jobId, lease, [
              timelineLine(1, t.a.sessionId),
              timelineLine(2, t.b.sessionId),
              timelineLine(3, t.a.sessionId, {
                flags: ['echo'],
                duplicateOf: 2,
              }),
            ])
          ).status,
        ).toBe(200);
        for (const stage of ['synchronizing', 'extracting'] as const) {
          if (stage === 'extracting')
            expect((await stageCall(jobId, lease, stage, 'start')).status).toBe(
              200,
            );
          expect(
            (await stageCall(jobId, lease, stage, 'complete')).status,
          ).toBe(200);
        }
        expect(
          (await stageCall(jobId, lease, 'summarizing', 'start')).status,
        ).toBe(200);
        return { t, lease, jobId };
      }

      const stored = async (jobId: string) => ({
        summary: await db()
          .select()
          .from(meetingSummaries)
          .where(eq(meetingSummaries.jobId, jobId)),
        entries: await db()
          .select()
          .from(summaryEntries)
          .where(eq(summaryEntries.jobId, jobId))
          .orderBy(summaryEntries.kind, summaryEntries.position),
        evidence: await db()
          .select()
          .from(summaryEvidence)
          .where(eq(summaryEvidence.jobId, jobId)),
      });

      it('stores the summary with mapped evidence and drops unsupported entries', async () => {
        const { lease, jobId } = await summarizing();
        const published = await publishSummary(jobId, lease, summaryBody());
        expect(published.status).toBe(200);
        expect(published.body).toEqual({
          jobId,
          withheld: false,
          topics: 1,
          nextSteps: 1,
          droppedEntries: 1,
        });
        const rows = await stored(jobId);
        expect(rows.summary).toHaveLength(1);
        expect(rows.summary[0]).toMatchObject({
          overview: 'The team planned the synthetic report.',
          languageTag: 'en',
          publishedEpoch: lease.fencingToken,
          sealedAt: null,
        });
        expect(
          rows.entries.map(({ kind, position, title, body }) => ({
            kind,
            position,
            title,
            body,
          })),
        ).toEqual([
          {
            kind: 'next_step',
            position: 1,
            title: null,
            body: 'Send the synthetic report',
          },
          {
            kind: 'topic',
            position: 1,
            title: 'Synthetic report',
            body: 'Owner sends it on Monday.',
          },
        ]);
        expect(rows.evidence).toHaveLength(3);
      });

      it('replaces an earlier attempt and seals the summary when the stage completes', async () => {
        const { lease, jobId } = await summarizing();
        expect((await publishSummary(jobId, lease, summaryBody())).status).toBe(
          200,
        );
        const again = await publishSummary(
          jobId,
          lease,
          summaryBody({ overview: 'Second attempt.', nextSteps: [] }),
        );
        expect(again.status).toBe(200);
        let rows = await stored(jobId);
        expect(rows.summary[0]!.overview).toBe('Second attempt.');
        expect(rows.entries).toHaveLength(1);

        expect(
          (await stageCall(jobId, lease, 'summarizing', 'complete')).status,
        ).toBe(200);
        rows = await stored(jobId);
        expect(rows.summary[0]!.sealedAt).toEqual(now);
        const late = await publishSummary(jobId, lease, summaryBody());
        expect(late.status).toBe(409);
      });

      it('stores both languages apart, serves the main one and seals both (ADR 041)', async () => {
        const { t, lease, jobId } = await summarizing();
        const arabic = summaryBody({
          language: 'ar',
          isMain: false,
          overview: 'خطط الفريق للتقرير.',
        });
        // The main summary comes first.
        const early = await publishSummary(jobId, lease, arabic);
        expect(early.status).toBe(409);
        expect(early.body).toMatchObject({ code: 'main_summary_missing' });

        const english = summaryBody({ isMain: true });
        for (const body of [english, arabic, arabic])
          expect((await publishSummary(jobId, lease, body)).status).toBe(200);
        let rows = await stored(jobId);
        expect(
          rows.summary
            .map(({ languageTag, isMain }) => [languageTag, isMain])
            .sort(),
        ).toEqual([
          ['ar', false],
          ['en', true],
        ]);
        expect(rows.entries).toHaveLength(4);
        expect(rows.evidence).toHaveLength(6);

        // The main summary again starts over, so no old translation stays.
        expect((await publishSummary(jobId, lease, english)).status).toBe(200);
        expect((await stored(jobId)).summary).toHaveLength(1);
        expect((await publishSummary(jobId, lease, arabic)).status).toBe(200);

        expect(
          (await stageCall(jobId, lease, 'summarizing', 'complete')).status,
        ).toBe(200);
        rows = await stored(jobId);
        expect(rows.summary.map(({ sealedAt }) => sealedAt)).toEqual([
          now,
          now,
        ]);
        const read = await http<Record<string, unknown>>(
          origin,
          'GET',
          `/api/v1/processing-jobs/${jobId}/summary`,
          { token: t.owner.token },
        );
        expect(read.status).toBe(200);
        expect(read.body).toMatchObject({
          languageTag: 'en',
          summary: 'The team planned the synthetic report.',
        });
        expect(read.body.topics).toHaveLength(1);
        expect(read.body.nextSteps).toHaveLength(1);
      });

      it('withholds both languages when a withdrawal comes between them (R13)', async () => {
        const { t, lease, jobId } = await summarizing();
        expect((await publishSummary(jobId, lease, summaryBody())).status).toBe(
          200,
        );
        await legacyWithdraw(t.b.participantId);
        const second = await publishSummary(
          jobId,
          lease,
          summaryBody({ language: 'ar', isMain: false }),
        );
        expect(second.status).toBe(200);
        expect(second.body).toMatchObject({ withheld: true });
        expect((await stored(jobId)).summary).toEqual([]);
      });

      it('accepts an explicit empty summary', async () => {
        const { lease, jobId } = await summarizing();
        const published = await publishSummary(jobId, lease, {
          language: 'ar',
          overview: '',
          topics: [],
          nextSteps: [],
        });
        expect(published.status).toBe(200);
        expect(
          (await stageCall(jobId, lease, 'summarizing', 'complete')).status,
        ).toBe(200);
        const rows = await stored(jobId);
        expect(rows.summary[0]).toMatchObject({
          overview: '',
          languageTag: 'ar',
        });
        expect(rows.summary[0]!.sealedAt).not.toBeNull();
        expect(rows.entries).toEqual([]);
      });

      it('withholds the whole summary after a withdrawal (R13)', async () => {
        const { t, lease, jobId } = await summarizing();
        await legacyWithdraw(t.b.participantId);
        const published = await publishSummary(jobId, lease, summaryBody());
        expect(published.status).toBe(200);
        expect(published.body).toMatchObject({ withheld: true, topics: 0 });
        expect(JSON.stringify(published.body)).not.toMatch(
          new RegExp(t.b.participantId, 'i'),
        );
        expect((await stored(jobId)).summary).toEqual([]);
        expect(
          (await stageCall(jobId, lease, 'summarizing', 'complete')).status,
        ).toBe(200);
      });

      it('needs the summarizing stage and the current lease', async () => {
        await finalized();
        const { lease, jobId } = await claimed();
        const early = await publishSummary(jobId, lease, summaryBody());
        expect(early.status).toBe(409);
        expect(early.body).toMatchObject({ code: 'stage_not_running' });

        const ready = await summarizing();
        const stale = await publishSummary(
          ready.jobId,
          { ...ready.lease, fencingToken: ready.lease.fencingToken + 1 },
          summaryBody(),
        );
        expect(stale.status).toBe(409);
        expect(stale.body).toMatchObject({ code: 'lease_lost' });
      });

      it('refuses a malformed summary with 400', async () => {
        const { lease, jobId } = await summarizing();
        for (const bad of [
          null,
          { overview: 'No language.' },
          summaryBody({ language: 'fr' }),
          summaryBody({ isMain: 'yes' }),
          summaryBody({ topics: [{ title: '', evidence: [1] }] }),
          summaryBody({ nextSteps: [{ text: 'Step', evidence: [0] }] }),
          summaryBody({ topics: 'not a list' }),
        ]) {
          const refused = await publishSummary(jobId, lease, bad);
          expect(refused.status).toBe(400);
          expect(refused.body).toMatchObject({ code: 'invalid_input' });
        }
      });
    });

    // ---------------------------------------------------------------------
    describe('rerun', () => {
      const rerun = (
        jobId: string,
        token: string | undefined,
        mode: string,
        key: string | undefined = randomUUID(),
      ) =>
        http<ProcessingJob & { code?: string }>(
          origin,
          'POST',
          `/api/v1/processing-jobs/${jobId}/reruns`,
          { token, body: { mode }, key },
        );

      /** Runs the development fake worker against the worker listener. */
      async function fakeWorker(...args: string[]) {
        const directory = await mkdtemp(joinPath(tmpdir(), 'tracemate-fake-'));
        directories.push(directory);
        const callLog = joinPath(directory, 'calls.jsonl');
        const child = spawn(
          process.execPath,
          [
            fakeWorkerScript,
            '--url',
            workerOrigin,
            '--stage-delay-ms',
            '0',
            '--steps',
            '1',
            '--call-log',
            callLog,
            ...args,
          ],
          {
            env: { ...process.env, WORKER_API_TOKEN: workerToken },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        let output = '';
        child.stdout.on('data', (chunk: Buffer) => (output += String(chunk)));
        child.stderr.on('data', (chunk: Buffer) => (output += String(chunk)));
        const code = await new Promise<number | null>((done) =>
          child.on('close', done),
        );
        const text = await readFile(callLog, 'utf8').catch(() => '');
        const calls = text
          .split('\n')
          .filter(Boolean)
          .map(
            (line) =>
              JSON.parse(line) as {
                method: string;
                route: string;
                status: number;
                stage?: string;
              },
          );
        expect(output).not.toContain(workerToken);
        return {
          code,
          calls,
          started: calls
            .filter(({ route }) => route.endsWith('/start'))
            .map(({ stage }) => stage),
        };
      }

      it('runs a whole job with the fake worker and shows each stage in its call log', async () => {
        const t = await finalized();
        const run = await fakeWorker();
        expect(run.code).toBe(0);
        expect(run.started).toEqual([...stages]);
        expect(await publicJob(t.job.id, t.member.token)).toMatchObject({
          status: 'succeeded',
          progressPercent: 100,
        });
      });

      it('resumes from the failed stage and skips the stages that finished', async () => {
        const t = await finalized();
        const failed = await fakeWorker('--fail-at', 'transcribing');
        expect(failed.code).toBe(0);
        expect(failed.started).toEqual(['preparing', 'transcribing']);
        const before = await publicJob(t.job.id, t.member.token);
        expect(before).toMatchObject({
          status: 'failed',
          failure: { stage: 'transcribing', code: 'fake_failure' },
        });

        const created = await rerun(
          t.job.id,
          t.owner.token,
          'resume_from_checkpoint',
        );
        expect(created.status).toBe(202);
        expect(created.body).toMatchObject({
          status: 'queued',
          previousJobId: t.job.id,
          rerunMode: 'resume_from_checkpoint',
          supersededAt: null,
          progressPercent: 5,
          meetingId: t.job.meetingId,
        });
        // The old job keeps its failure and is marked as replaced.
        expect(await publicJob(t.job.id, t.member.token)).toMatchObject({
          status: 'failed',
          failure: before.failure,
          supersededAt: expect.any(String),
        });

        const resumed = await fakeWorker();
        expect(resumed.code).toBe(0);
        // The fake worker's call log proves the first stage was not run again.
        expect(resumed.started).toEqual([
          'transcribing',
          'synchronizing',
          'extracting',
          'summarizing',
          'validating',
        ]);
        expect(await publicJob(created.body.id, t.member.token)).toMatchObject({
          status: 'succeeded',
          progressPercent: 100,
        });
        const latest = await request<ProcessingJob>(
          'GET',
          `/api/v1/meetings/${t.meetingId}/processing-jobs/latest`,
          t.member.token,
        );
        expect(latest.body.id).toBe(created.body.id);
      });

      it('copies the frozen inputs into the new job', async () => {
        const t = await finalized(3, 2);
        await fakeWorker('--fail-at', 'preparing');
        const created = await rerun(t.job.id, t.owner.token, 'from_start');
        expect(created.status).toBe(202);
        const copied = await db()
          .select()
          .from(jobInputs)
          .where(eq(jobInputs.jobId, created.body.id));
        expect(copied).toHaveLength(5);
        // The copy is immutable like the original.
        await expect(
          db().execute(
            sql`UPDATE job_inputs SET duration_ms = 1 WHERE job_id = ${created.body.id}`,
          ),
        ).rejects.toThrow();
      });

      it('starts over with from_start and runs every stage again', async () => {
        const t = await finalized();
        expect((await fakeWorker()).code).toBe(0);
        const created = await rerun(t.job.id, t.owner.token, 'from_start');
        expect(created.status).toBe(202);
        expect(created.body).toMatchObject({
          rerunMode: 'from_start',
          progressPercent: 0,
        });
        const again = await fakeWorker();
        expect(again.started).toEqual([...stages]);
      });

      it('reruns only the analysis stages with analysis_only', async () => {
        const t = await finalized();
        expect((await fakeWorker()).code).toBe(0);
        const created = await rerun(t.job.id, t.owner.token, 'analysis_only');
        expect(created.status).toBe(202);
        expect(created.body).toMatchObject({
          rerunMode: 'analysis_only',
          progressPercent: 60,
        });
        const run = await fakeWorker();
        expect(run.started).toEqual([
          'extracting',
          'summarizing',
          'validating',
        ]);
        expect(await publicJob(created.body.id, t.member.token)).toMatchObject({
          status: 'succeeded',
        });
      });

      it('refuses analysis_only without a complete transcript', async () => {
        const t = await finalized();
        await fakeWorker('--fail-at', 'transcribing');
        const refused = await rerun(t.job.id, t.owner.token, 'analysis_only');
        expect(refused.status).toBe(409);
        expect(refused.body.code).toBe('rerun_requires_transcript');
      });

      it('allows analysis_only after a failure that left the transcript complete', async () => {
        const t = await finalized();
        await fakeWorker('--fail-at', 'summarizing');
        const created = await rerun(t.job.id, t.owner.token, 'analysis_only');
        expect(created.status).toBe(202);
        expect((await fakeWorker()).started).toEqual([
          'extracting',
          'summarizing',
          'validating',
        ]);
      });

      it('refuses resume from a succeeded job and any rerun of a running job', async () => {
        const t = await finalized();
        const active = await rerun(t.job.id, t.owner.token, 'from_start');
        expect(active.status).toBe(409);
        expect(active.body.code).toBe('processing_active');
        await claimed();
        expect(
          (await rerun(t.job.id, t.owner.token, 'from_start')).body.code,
        ).toBe('processing_active');
        await db().execute(sql`
          UPDATE processing_jobs SET status = 'cancelled', current_stage = NULL,
            lease_owner = NULL, lease_until = NULL WHERE id = ${t.job.id}
        `);
        expect(
          (await rerun(t.job.id, t.owner.token, 'from_start')).body.code,
        ).toBe('rerun_not_available');
        // A fresh meeting for the succeeded case.
        const done = await finalized();
        expect((await fakeWorker()).code).toBe(0);
        const resume = await rerun(
          done.job.id,
          done.owner.token,
          'resume_from_checkpoint',
        );
        expect(resume.status).toBe(409);
        expect(resume.body.code).toBe('rerun_requires_failed_job');
      });

      it('replaces a job only once', async () => {
        const t = await finalized();
        await fakeWorker('--fail-at', 'preparing');
        const first = await rerun(t.job.id, t.owner.token, 'from_start');
        expect(first.status).toBe(202);
        await fakeWorker('--fail-at', 'preparing');
        const second = await rerun(t.job.id, t.owner.token, 'from_start');
        expect(second.status).toBe(409);
        expect(second.body.code).toBe('job_superseded');
        // The newest job can be rerun.
        expect(
          (await rerun(first.body.id, t.owner.token, 'from_start')).status,
        ).toBe(202);
      });

      it('creates one job when two reruns race, and keeps one active job per meeting', async () => {
        const t = await finalized();
        await fakeWorker('--fail-at', 'preparing');
        const results = await Promise.all([
          rerun(t.job.id, t.owner.token, 'from_start'),
          rerun(t.job.id, t.owner.token, 'from_start'),
          rerun(t.job.id, t.owner.token, 'resume_from_checkpoint'),
        ]);
        const statuses = results.map(({ status }) => status).sort();
        expect(statuses).toEqual([202, 409, 409]);
        const active = await db().execute<{ count: string }>(sql`
          SELECT count(*) FROM processing_jobs
          WHERE meeting_id = ${t.meetingId} AND status NOT IN ('succeeded', 'failed', 'cancelled')
        `);
        expect(active.rows[0]!.count).toBe('1');
        // The index itself refuses a second active job.
        await expect(
          db().execute(sql`
            INSERT INTO processing_jobs (meeting_id, requested_by)
            SELECT meeting_id, requested_by FROM processing_jobs WHERE id = ${t.job.id}
          `),
        ).rejects.toThrow();
      });

      it('replays a rerun with the same key and refuses the key for another mode', async () => {
        const t = await finalized();
        await fakeWorker('--fail-at', 'transcribing');
        const key = randomUUID();
        const first = await rerun(
          t.job.id,
          t.owner.token,
          'resume_from_checkpoint',
          key,
        );
        const replay = await rerun(
          t.job.id,
          t.owner.token,
          'resume_from_checkpoint',
          key,
        );
        expect(first.status).toBe(202);
        expect(replay.status).toBe(202);
        expect(replay.body.id).toBe(first.body.id);
        const other = await rerun(t.job.id, t.owner.token, 'from_start', key);
        expect(other.status).toBe(409);
        expect(other.body.code).toBe('idempotency_key_conflict');
        const count = await db().execute<{ count: string }>(sql`
          SELECT count(*) FROM processing_jobs WHERE meeting_id = ${t.meetingId}
        `);
        expect(count.rows[0]!.count).toBe('2');
      });

      it('applies the capability table and validates the request', async () => {
        const t = await finalized();
        await fakeWorker('--fail-at', 'preparing');
        for (const [person, status] of [
          [t.reviewer, 403],
          [t.member, 403],
          [t.outsider, 404],
        ] as const)
          expect(
            (await rerun(t.job.id, person.token, 'from_start')).status,
          ).toBe(status);
        expect((await rerun(t.job.id, undefined, 'from_start')).status).toBe(
          401,
        );
        expect(
          (await rerun(randomUUID(), t.owner.token, 'from_start')).status,
        ).toBe(404);
        expect(
          (await rerun('not-a-uuid', t.owner.token, 'from_start')).status,
        ).toBe(400);
        for (const body of [
          {},
          { mode: 'sideways' },
          { mode: 'from_start', extra: true },
          [],
          'from_start',
        ])
          expect(
            (
              await http(
                origin,
                'POST',
                `/api/v1/processing-jobs/${t.job.id}/reruns`,
                {
                  token: t.owner.token,
                  body,
                  key: randomUUID(),
                },
              )
            ).status,
          ).toBe(400);
        expect(
          (
            await http(
              origin,
              'POST',
              `/api/v1/processing-jobs/${t.job.id}/reruns`,
              {
                token: t.owner.token,
                body: { mode: 'from_start' },
              },
            )
          ).status,
        ).toBe(400);
        // None of the refusals created a job.
        const count = await db().execute<{ count: string }>(sql`
          SELECT count(*) FROM processing_jobs WHERE meeting_id = ${t.meetingId}
        `);
        expect(count.rows[0]!.count).toBe('1');
      });

      it('refuses from_start after a withdrawal but still allows resume and analysis', async () => {
        const t = await finalized();
        expect((await fakeWorker()).code).toBe(0);
        await legacyWithdraw(t.b.participantId);
        const blocked = await rerun(t.job.id, t.owner.token, 'from_start');
        expect(blocked.status).toBe(409);
        expect(blocked.body.code).toBe('rerun_blocked_by_withdrawal');
        // The refusal never says who withdrew.
        expect(JSON.stringify(blocked.body)).not.toContain(t.b.participantId);
        const analysis = await rerun(t.job.id, t.owner.token, 'analysis_only');
        expect(analysis.status).toBe(202);
      });

      it('cannot be started by Finalize', async () => {
        const t = await finalized();
        await fakeWorker('--fail-at', 'preparing');
        const again = await request<{ code: string }>(
          'POST',
          `/api/v1/meetings/${t.meetingId}/processing-jobs`,
          t.owner.token,
          undefined,
          randomUUID(),
        );
        expect(again.status).toBe(409);
        expect(again.body.code).toBe('processing_already_requested');
      });

      it('lets a worker that dies mid-stage lose its lease, and the next worker resume it', async () => {
        const t = await finalized();
        const dead = await fakeWorker('--die-at', 'transcribing');
        expect(dead.code).toBe(137);
        expect(dead.started).toEqual(['preparing', 'transcribing']);
        // The lease is still live: another worker finds nothing to claim.
        expect((await claim('worker-early')).status).toBe(204);
        advance(61);
        expect(await sweep()).toBe(1);
        const resumed = await fakeWorker();
        expect(resumed.code).toBe(0);
        expect(resumed.started).toEqual([
          'transcribing',
          'synchronizing',
          'extracting',
          'summarizing',
          'validating',
        ]);
        expect(await row(t.job.id)).toMatchObject({
          status: 'succeeded',
          attemptCount: 2,
        });
      });

      it('fails the job when workers keep dying past the attempt limit', async () => {
        const t = await finalized();
        for (let attempt = 0; attempt < 3; attempt++) {
          expect((await fakeWorker('--die-at', 'preparing')).code).toBe(137);
          advance(61);
          await sweep();
        }
        expect(await row(t.job.id)).toMatchObject({
          status: 'failed',
          errorCode: 'max_attempts_exceeded',
          attemptCount: 3,
        });
        // The leader can resume it from the checkpoint.
        const created = await rerun(
          t.job.id,
          t.owner.token,
          'resume_from_checkpoint',
        );
        expect(created.status).toBe(202);
      });
    });

    // ---------------------------------------------------------------------
    describe('a rerun carries the stored results (FR-012, ADR 033)', () => {
      type Team = Awaited<ReturnType<typeof finalized>>;
      type Stage = (typeof stages)[number];

      const suggestion = (title: string, evidenceLines: number[]) => ({
        type: 'task',
        title,
        owner: null,
        ownerMention: null,
        deadline: null,
        deadlineText: null,
        severity: null,
        confidence: 0.8,
        evidenceLines,
        flags: [],
        titles: { ar: `مهمة ${title}`, en: title },
      });
      const rerun = (t: Team, jobId: string, mode = 'resume_from_checkpoint') =>
        request<ProcessingJob & { code?: string }>(
          'POST',
          `/api/v1/processing-jobs/${jobId}/reruns`,
          t.owner.token,
          { mode },
          randomUUID(),
        );
      const itemsOf = (jobId: string) =>
        db()
          .select()
          .from(extractedItems)
          .where(eq(extractedItems.jobId, jobId))
          .orderBy(extractedItems.position);
      const review = (t: Team, itemId: string, body: unknown) =>
        request<{
          code?: string;
          task: { id: string } | null;
          item: { evidenceSegmentIds: string[] };
        }>(
          'POST',
          `/api/v1/extracted-items/${itemId}/reviews`,
          t.owner.token,
          body,
          randomUUID(),
        );
      const approve = { action: 'approve', expectedRevision: 1 };
      const projectTasks = async (t: Team) => {
        const rows = await db()
          .select({ title: tasks.title })
          .from(tasks)
          .innerJoin(meetings, eq(meetings.projectId, tasks.projectId))
          .where(eq(meetings.id, t.meetingId));
        return rows.map(({ title }) => title).sort();
      };
      const claimJob = async (jobId: string) => {
        const next = await claimed();
        expect(next.jobId).toBe(jobId);
        return next;
      };

      /** Runs the claimed job from its next stage, and fails it at `failAt`. */
      async function work(
        t: Team,
        { view, lease, jobId }: Awaited<ReturnType<typeof claimed>>,
        failAt: Stage | null,
        titles: string[] = [],
      ) {
        const ok = async (call: Promise<{ status: number }>) =>
          expect((await call).status).toBe(200);
        for (const stage of stages.slice(view.completedStages.length)) {
          await ok(stageCall(jobId, lease, stage, 'start'));
          if (stage === failAt) {
            await ok(
              worker('POST', `/jobs/${jobId}/fail`, {
                lease,
                body: {
                  stage,
                  code: 'test_failure',
                  message: 'Failed on purpose.',
                },
              }),
            );
            return;
          }
          if (stage === 'synchronizing')
            await ok(
              publishLines(jobId, lease, [
                timelineLine(1, t.a.sessionId),
                timelineLine(2, t.b.sessionId),
                timelineLine(3, t.a.sessionId, {
                  flags: ['echo'],
                  duplicateOf: 2,
                }),
              ]),
            );
          if (stage === 'extracting')
            await ok(
              worker('PUT', `/jobs/${jobId}/stages/extracting/items`, {
                lease,
                body: {
                  items: titles.map((title, index) =>
                    suggestion(title, [(index % 2) + 1]),
                  ),
                },
              }),
            );
          if (stage === 'summarizing')
            for (const [language, isMain] of [
              ['en', true],
              ['ar', false],
            ])
              await ok(
                worker('PUT', `/jobs/${jobId}/stages/summarizing/summary`, {
                  lease,
                  body: {
                    prompt: 'tm-summary-1',
                    models: ['fake:model'],
                    language,
                    isMain,
                    overview: `Synthetic overview ${String(language)}`,
                    topics: [{ title: 'Topic', summary: '', evidence: [1, 2] }],
                    nextSteps: [{ text: 'Next step', evidence: [2] }],
                  },
                }),
              );
          await ok(stageCall(jobId, lease, stage, 'complete'));
        }
        await ok(worker('POST', `/jobs/${jobId}/complete`, { lease }));
      }

      async function failedAt(stage: Stage, titles: string[] = []) {
        const t = await finalized();
        await work(t, await claimed(), stage, titles);
        expect(await row(t.job.id)).toMatchObject({
          status: 'failed',
          errorStage: stage,
        });
        return t;
      }

      it('resumes at the summary from the saved transcript and items', async () => {
        const t = await failedAt('summarizing', ['First', 'Second']);
        const created = await rerun(t, t.job.id);
        expect(created.status).toBe(202);
        const jobId = created.body.id;

        const next = await claimJob(jobId);
        expect(next.view).toMatchObject({
          nextStage: 'summarizing',
          completedStages: stages.slice(0, 4),
        });
        const read = (id: string, lease: Lease) =>
          worker<{ lines: unknown[]; withheldLineCount: number }>(
            'GET',
            `/jobs/${id}/transcript`,
            { lease },
          );
        const transcript = await read(jobId, next.lease);
        expect(transcript.status).toBe(200);
        expect(transcript.body).toMatchObject({
          lines: [
            { line: 1, text: 'Synthetic line 1' },
            { line: 2, text: 'Synthetic line 2' },
          ],
          withheldLineCount: 0,
        });
        const [before, after] = await Promise.all(
          [t.job.id, jobId].map(storedLines),
        );
        expect(after!.map((line) => line.sourceSegmentId)).toEqual(
          before!.map((line) => line.id),
        );
        const items = await itemsOf(jobId);
        expect(items.map(({ title, position }) => [title, position])).toEqual([
          ['First', 1],
          ['Second', 2],
        ]);
        expect(items[0]!.titles).toEqual({ ar: 'مهمة First', en: 'First' });
        // A copy cites the lines of its own job.
        expect(items[0]!.original.evidenceSegmentIds).toEqual([after![0]!.id]);

        await work(t, next, null);
        expect(await publicJob(jobId, t.member.token)).toMatchObject({
          status: 'succeeded',
        });
        const approved = await review(t, items[0]!.id, approve);
        expect(approved.status).toBe(201);
        expect(approved.body.item.evidenceSegmentIds).toEqual([after![0]!.id]);
        expect(await projectTasks(t)).toEqual(['First']);
      });

      it('publishes each suggestion once, whichever job it was approved in', async () => {
        const t = await failedAt('summarizing', [
          'Approved early',
          'Rejected early',
          'Edited early',
          'Left alone',
        ]);
        const early = await itemsOf(t.job.id);
        expect((await review(t, early[0]!.id, approve)).status).toBe(201);
        expect(
          (
            await review(t, early[1]!.id, {
              action: 'reject',
              expectedRevision: 1,
            })
          ).status,
        ).toBe(201);
        expect(
          (
            await review(t, early[2]!.id, {
              action: 'edit',
              expectedRevision: 1,
              title: 'Edited title',
              details: {},
            })
          ).status,
        ).toBe(201);

        // It fails again, so the suggestions are carried twice.
        const second = await rerun(t, t.job.id);
        await work(t, await claimJob(second.body.id), 'summarizing');
        const middle = await itemsOf(second.body.id);
        expect(middle.map(({ title }) => title)).toEqual([
          'Edited title',
          'Left alone',
        ]);
        expect(middle[0]!.original.title).toBe('Edited early');
        expect((await review(t, middle[0]!.id, approve)).status).toBe(201);

        const third = await rerun(t, second.body.id);
        const last = await itemsOf(third.body.id);
        expect(last.map(({ title }) => title)).toEqual(['Left alone']);
        expect((await review(t, last[0]!.id, approve)).status).toBe(201);
        expect(await projectTasks(t)).toEqual([
          'Approved early',
          'Edited title',
          'Left alone',
        ]);

        // The replaced copies can no longer be decided, by the API or in SQL.
        for (const stale of [early[3]!, middle[1]!]) {
          const refused = await review(t, stale.id, approve);
          expect(refused.status).toBe(409);
          expect(refused.body.code).toBe('job_superseded');
          await expect(
            db().execute(
              sql`UPDATE extracted_items SET review_status = 'approved', revision = 2 WHERE id = ${stale.id}`,
            ),
          ).rejects.toThrow();
        }
        expect(await projectTasks(t)).toHaveLength(3);
      });

      it('holds a resumed item when an earlier extraction already had one approved', async () => {
        const t = await finalized();
        await work(t, await claimed(), null, ['Send the report']);
        const [first] = await itemsOf(t.job.id);
        expect((await review(t, first!.id, approve)).status).toBe(201);
        const again = await rerun(t, t.job.id, 'from_start');
        await work(t, await claimJob(again.body.id), 'summarizing', [
          'Send that report',
        ]);
        const resumed = await rerun(t, again.body.id);
        const [repeat] = await itemsOf(resumed.body.id);
        const held = await review(t, repeat!.id, approve);
        expect(held.status).toBe(409);
        expect(held.body.code).toBe('rerun_publication_pending');
        expect(await projectTasks(t)).toEqual(['Send the report']);
      });

      it('carries a status suggestion unchanged (FR-029)', async () => {
        const t = await failedAt('summarizing', ['Board task']);
        const [first] = await itemsOf(t.job.id);
        const approved = await review(t, first!.id, approve);
        const taskId = approved.body.task!.id;
        const [source] = await db()
          .select()
          .from(extractedItems)
          .where(eq(extractedItems.id, first!.id));
        // A fixture item of the same job, as an earlier publish stored it.
        const second = await rerun(t, t.job.id);
        await db()
          .insert(extractedItems)
          .values({
            jobId: second.body.id,
            typeKey: 'progress',
            title: 'Board task finished',
            details: {},
            original: source!.original,
            warnings: ['missing_evidence'],
            progressOfTaskId: taskId,
            suggestedTaskStatus: 'done',
          });
        await work(t, await claimJob(second.body.id), 'summarizing');
        const third = await rerun(t, second.body.id);
        expect(
          (await itemsOf(third.body.id)).map((carried) => [
            carried.progressOfTaskId,
            carried.suggestedTaskStatus,
          ]),
        ).toEqual([[taskId, 'done']]);
      });

      it('carries the summary in both languages when only the last stage failed', async () => {
        const t = await failedAt('validating', ['First']);
        const created = await rerun(t, t.job.id);
        const next = await claimJob(created.body.id);
        expect(next.view.nextStage).toBe('validating');
        await work(t, next, null);
        for (const language of ['en', 'ar']) {
          const summary = await request<{
            summary: string;
            topics: unknown[];
            nextSteps: unknown[];
          }>(
            'GET',
            `/api/v1/processing-jobs/${created.body.id}/summary?language=${language}`,
            t.owner.token,
          );
          expect(summary.status).toBe(200);
          expect(summary.body.summary).toBe(`Synthetic overview ${language}`);
          expect(summary.body.topics).toHaveLength(1);
          expect(summary.body.nextSteps).toHaveLength(1);
        }
        const count = await db()
          .select()
          .from(summaryEvidence)
          .where(eq(summaryEvidence.jobId, created.body.id));
        expect(count).toHaveLength(6);
      });

      it('carries only the transcript when extraction failed or for analysis_only', async () => {
        const t = await failedAt('extracting');
        const resumed = await rerun(t, t.job.id);
        expect((await row(resumed.body.id)).itemsSealedAt).toBeNull();
        const next = await claimJob(resumed.body.id);
        expect(next.view.nextStage).toBe('extracting');
        await work(t, next, null, ['Found on the second try']);
        const [found] = await itemsOf(resumed.body.id);
        expect((await review(t, found!.id, approve)).status).toBe(201);

        const analysis = await rerun(t, resumed.body.id, 'analysis_only');
        expect(await itemsOf(analysis.body.id)).toEqual([]);
        const last = await claimJob(analysis.body.id);
        await work(t, last, null, ['Found again']);
        expect(await storedLines(analysis.body.id)).toHaveLength(3);
      });

      it('goes back to the transcript stage when the failed job never saved one', async () => {
        const t = await failedAt('synchronizing');
        // A job resumed by an earlier release: stages done, nothing stored.
        const done = Object.fromEntries(
          stages
            .slice(0, 4)
            .map((stage) => [stage, { completed: true, data: null }]),
        );
        await db()
          .update(processingJobs)
          .set({ errorStage: 'summarizing', stageCheckpoints: done })
          .where(eq(processingJobs.id, t.job.id));
        const analysis = await rerun(t, t.job.id, 'analysis_only');
        expect(analysis.body.code).toBe('rerun_requires_transcript');
        const created = await rerun(t, t.job.id);
        expect(created.status).toBe(202);
        const next = await claimJob(created.body.id);
        expect(next.view.nextStage).toBe('synchronizing');
      });

      it('keeps the lines of a later withdrawal hidden in the copy', async () => {
        const t = await failedAt('summarizing', ['First', 'Second']);
        await legacyWithdraw(t.b.participantId);
        const created = await rerun(t, t.job.id);
        expect(created.status).toBe(202);
        const next = await claimJob(created.body.id);
        const transcript = await worker(
          'GET',
          `/jobs/${created.body.id}/transcript`,
          { lease: next.lease },
        );
        expect(transcript.body).toMatchObject({
          lines: [{ line: 1 }],
          withheldLineCount: expect.any(Number),
        });
        const second = (await itemsOf(created.body.id))[1]!;
        expect((await review(t, second.id, approve)).body.code).toBe(
          'invalid_evidence',
        );
      });

      it('answers busy, without waiting, while a suggestion is being decided', async () => {
        const t = await failedAt('summarizing', ['First']);
        const [item] = await itemsOf(t.job.id);
        await db().transaction(async (tx) => {
          await tx.execute(
            sql`SELECT 1 FROM extracted_items WHERE id = ${item!.id} FOR UPDATE`,
          );
          const busy = await rerun(t, t.job.id);
          expect(busy.status).toBe(503);
          expect(busy.body.code).toBe('processing_busy');
        });
        expect((await row(t.job.id)).supersededAt).toBeNull();
        expect((await rerun(t, t.job.id)).status).toBe(202);
      });
    });

    // ---------------------------------------------------------------------
    describe('a partial job (Task 3.4)', () => {
      it('gives a worker only the included sessions, and reruns keep it that way', async () => {
        const t = await team();
        const kept = await recorded(t.meetingId, t.owner, 3);
        const { participantId, consentId } = await join(t.meetingId, t.member);
        const unsealed = await seedSession(participantId, consentId, 2);
        expect(
          (
            await request(
              'PATCH',
              `/api/v1/meetings/${t.meetingId}`,
              t.owner.token,
              { status: 'ended' },
            )
          ).status,
        ).toBe(200);
        const omissions = [
          {
            participantId,
            sessionId: unsealed,
            reason: 'unfinished_session',
          },
        ];
        const created = await request<ProcessingJob>(
          'POST',
          `/api/v1/meetings/${t.meetingId}/processing-jobs`,
          t.owner.token,
          { omitParticipantIds: [participantId] },
          randomUUID(),
        );
        expect(created.status).toBe(202);
        expect(created.body).toMatchObject({
          inputCoverage: 'partial',
          omissions,
        });

        /** Claims the job and checks what the worker is told it may read. */
        async function claimPartial(jobId: string) {
          const next = await claimed();
          expect(next.jobId).toBe(jobId);
          const manifest = await worker<{
            inputCoverage: string;
            sessions: { sessionId: string; participantId: string }[];
            chunks: { sessionId: string; sequence: number }[];
          }>('GET', `/jobs/${jobId}/manifest`, { lease: next.lease });
          expect(manifest.status).toBe(200);
          expect(manifest.body.inputCoverage).toBe('partial');
          expect(manifest.body.sessions).toEqual([
            expect.objectContaining({
              sessionId: kept.sessionId,
              participantId: kept.participantId,
            }),
          ]);
          expect(
            manifest.body.chunks.map(({ sessionId, sequence }) => [
              sessionId,
              sequence,
            ]),
          ).toEqual([0, 1, 2].map((sequence) => [kept.sessionId, sequence]));
          const text = JSON.stringify(manifest.body);
          expect(text).not.toContain(participantId);
          expect(text).not.toContain(unsealed);
          return next.lease;
        }
        async function finish(jobId: string, lease: Lease) {
          for (const stage of stages.slice(3)) {
            expect((await stageCall(jobId, lease, stage, 'start')).status).toBe(
              200,
            );
            expect(
              (await stageCall(jobId, lease, stage, 'complete')).status,
            ).toBe(200);
          }
          expect(
            (await worker('POST', `/jobs/${jobId}/complete`, { lease })).status,
          ).toBe(200);
        }
        async function rerunPartial(previousJobId: string, mode: string) {
          const response = await request<ProcessingJob>(
            'POST',
            `/api/v1/processing-jobs/${previousJobId}/reruns`,
            t.owner.token,
            { mode },
            randomUUID(),
          );
          expect(response.status).toBe(202);
          expect(response.body).toMatchObject({
            rerunMode: mode,
            previousJobId,
            inputCoverage: 'partial',
            omissions,
          });
          // Who was left out is for the owner and the leader (FIX-08).
          expect(
            await publicJob(response.body.id, t.owner.token),
          ).toMatchObject({ inputCoverage: 'partial', omissions });
          expect(
            await publicJob(response.body.id, t.member.token),
          ).toMatchObject({ inputCoverage: 'partial', omissions: [] });
          return response.body.id;
        }

        const first = await claimPartial(created.body.id);
        await runStages(created.body.id, first, 3);
        expect(
          (await stageCall(created.body.id, first, 'extracting', 'start'))
            .status,
        ).toBe(200);
        expect(
          (
            await worker('POST', `/jobs/${created.body.id}/fail`, {
              lease: first,
              body: {
                stage: 'extracting',
                code: 'test_failure',
                message: 'Failed on purpose.',
              },
            })
          ).status,
        ).toBe(200);

        const resumed = await rerunPartial(
          created.body.id,
          'resume_from_checkpoint',
        );
        await finish(resumed, await claimPartial(resumed));

        const analysis = await rerunPartial(resumed, 'analysis_only');
        await finish(analysis, await claimPartial(analysis));

        // The left-out participant's audio is no input, so their withdrawal
        // does not block a fresh run, and the omission stays.
        await legacyWithdraw(participantId);
        const fresh = await rerunPartial(analysis, 'from_start');
        await claimPartial(fresh);
      });
    });

    describe('partial audio (FIX-04)', () => {
      it('tells the worker what is missing and refuses a line across a missing interval', async () => {
        const t = await team();
        const kept = await recorded(t.meetingId, t.owner, 3);
        const { participantId, consentId } = await join(t.meetingId, t.leader);
        const holed = await seedSession(participantId, consentId, 0);
        for (const sequence of [0, 2])
          await db()
            .insert(audioChunks)
            .values({
              sessionId: holed,
              sequence,
              startOffsetMs: sequence * 10_000,
              durationMs: 10_000,
              byteLength: 1_000,
              sha256: randomBytes(32).toString('hex'),
              storageKey: randomUUID(),
            });
        expect(
          (
            await request(
              'PUT',
              `/api/v1/recording-sessions/${holed}/finalization`,
              t.leader.token,
              {
                expectedChunkCount: 4,
                captureGaps: [],
                clockSamples: [],
              } satisfies RecordingFinalize,
            )
          ).status,
        ).toBe(200);
        expect(
          (
            await request(
              'PATCH',
              `/api/v1/meetings/${t.meetingId}`,
              t.owner.token,
              { status: 'ended' },
            )
          ).status,
        ).toBe(200);
        const created = await request<ProcessingJob>(
          'POST',
          `/api/v1/meetings/${t.meetingId}/processing-jobs`,
          t.owner.token,
          { processAvailableParticipantIds: [participantId] },
          randomUUID(),
        );
        expect(created.status).toBe(202);

        const { lease, jobId } = await claimed();
        expect(jobId).toBe(created.body.id);
        const manifest = await worker<{
          inputCoverage: string;
          sessions: Record<string, unknown>[];
          chunks: { sessionId: string; sequence: number }[];
        }>('GET', `/jobs/${jobId}/manifest`, { lease });
        expect(manifest.status).toBe(200);
        expect(manifest.body.inputCoverage).toBe('partial');
        const sessions = new Map(
          manifest.body.sessions.map((s) => [s.sessionId, s]),
        );
        expect(sessions.get(kept.sessionId)).toMatchObject({
          expectedChunkCount: 3,
          missingSequenceRanges: [],
          missingIntervals: [],
        });
        expect(sessions.get(holed)).toMatchObject({
          expectedChunkCount: 4,
          missingSequenceRanges: [
            { first: 1, last: 1 },
            { first: 3, last: 3 },
          ],
          missingIntervals: [
            { startOffsetMs: 10_000, endOffsetMs: 20_000 },
            { startOffsetMs: 30_000, endOffsetMs: null },
          ],
        });
        expect(
          manifest.body.chunks
            .filter((chunk) => chunk.sessionId === holed)
            .map((chunk) => chunk.sequence),
        ).toEqual([0, 2]);

        await runStages(jobId, lease, 2);
        expect(
          (await stageCall(jobId, lease, 'synchronizing', 'start')).status,
        ).toBe(200);
        for (const [mediaStartMs, mediaEndMs] of [
          [9_000, 21_000],
          [9_000, 10_500],
          [29_000, 31_000],
        ] as const) {
          const refused = await publishLines(jobId, lease, [
            timelineLine(1, kept.sessionId),
            timelineLine(2, holed, { mediaStartMs, mediaEndMs }),
          ]);
          expect(refused.status).toBe(409);
          expect(refused.body).toMatchObject({
            code: 'line_spans_missing_audio',
          });
          expect(await storedLines(jobId)).toEqual([]);
        }
        // Each side of the gap, a boundary within the tolerance, and a line of
        // a complete session over the same times.
        const published = await publishLines(jobId, lease, [
          timelineLine(1, holed, { mediaStartMs: 1_000, mediaEndMs: 10_010 }),
          timelineLine(2, holed, { mediaStartMs: 20_000, mediaEndMs: 29_900 }),
          timelineLine(3, kept.sessionId, {
            mediaStartMs: 9_000,
            mediaEndMs: 21_000,
          }),
        ]);
        expect(published.status).toBe(200);
        expect(published.body).toMatchObject({ lineCount: 3 });
      });
    });

    describe('shutdown', () => {
      it.skipIf(!audioVolumeSupported)(
        'releases the audio ownership lock after closing both listeners',
        async () => {
          const directory = await mkdtemp(
            joinPath(tmpdir(), 'tracemate-audio-'),
          );
          directories.push(directory);
          // The suite database holds seeded chunk receipts without files, which
          // a new volume would rightly refuse, so this test gets its own database.
          const shutdownDatabase = `tracemate_workerapi_${randomUUID().replaceAll('-', '')}`;
          await admin.query(`CREATE DATABASE "${shutdownDatabase}"`);
          databases.push(shutdownDatabase);
          await applyMigrations(configFor(shutdownDatabase).database!);
          const env = { API_AUDIO_STORAGE_DIRECTORY: directory };
          const first = buildServer(
            configFor(shutdownDatabase, env),
            serverOptions,
          );
          await first.listen({ host: '127.0.0.1', port: 0 });
          await first.workerApp!.listen({ host: '127.0.0.1', port: 0 });
          extraApps.push(first);
          // One process owns the volume. A second one is refused.
          const second = buildServer(
            configFor(shutdownDatabase, env),
            serverOptions,
          );
          await expect(second.ready()).rejects.toThrow(/owns the audio volume/);
          await second.close().catch(() => undefined);
          // A graceful close stops the worker listener, then frees the lock.
          await first.close();
          extraApps.pop();
          expect(first.workerApp!.server.listening).toBe(false);
          const third = buildServer(
            configFor(shutdownDatabase, env),
            serverOptions,
          );
          extraApps.push(third);
          await third.ready();
          await third.close();
          extraApps.pop();
        },
      );
    });
  },
);
