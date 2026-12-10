import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@redis/client';
import type {
  AuthSession,
  ConsentRecord,
  Meeting,
  MeetingParticipant,
  MeetingRecordingCoverage,
  ProcessingJob,
  RecordingSession,
  RecordingStatus,
} from '@tracemate/contracts';
import { encodeFlac } from '@tracemate/shared';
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
  vi,
} from 'vitest';
import { readApiConfig } from '../src/config/environment.js';
import { applyMigrations } from '../src/db/migrations.js';
import {
  audioStorageIdentity,
  jobInputs,
  processingCheckpoints,
  processingJobs,
} from '../src/db/schema.js';
import {
  StageError,
  type StageHandlers,
} from '../src/modules/processing/coordinator.js';
import { claimJob, reportCheckpoint } from '../src/modules/processing/store.js';
import { sha256 } from '../src/modules/recordings/storage.js';
import { buildServer } from '../src/server.js';

const dbUrl = process.env.TEST_DATABASE_URL;
const redisUrl = process.env.TEST_REDIS_URL;
if (!dbUrl || !redisUrl)
  throw new Error(
    'TEST_DATABASE_URL and TEST_REDIS_URL must point to disposable services.',
  );

const admin = new Client({ connectionString: dbUrl });
const redis = createClient({ url: redisUrl });
const speechPython = process.env.TEST_SPEECH_PYTHON;
const jwt = randomBytes(32).toString('base64url');
const flac = Buffer.from(
  encodeFlac(new Int16Array(1600), { sampleRate: 16_000 }),
);
const noticeVersion = 'recording-v1';

describe('processing over HTTP, PostgreSQL and Redis', () => {
  let app: ReturnType<typeof buildServer>;
  let origin: string;
  let name: string;
  let root: string;
  let namespace: string;
  const db = () => app.database!;

  function config(redisConnection = redisUrl, python?: string) {
    const url = new URL(dbUrl!);
    url.pathname = '/' + name;
    return readApiConfig({
      DATABASE_URL: url.href,
      REDIS_URL: redisConnection,
      API_SPEECH_PYTHON: python,
      API_AUDIO_STORAGE_DIRECTORY: root,
      JWT_SECRET: jwt,
      API_LOG_LEVEL: 'silent',
    });
  }

  async function start(
    handlers?: StageHandlers,
    redisConnection?: string,
    python?: string,
  ) {
    app = buildServer(config(redisConnection, python), {
      handlers,
      options: {
        pollMs: 25,
        retryBaseMs: 100,
        leaseMs: 500,
        stageTimeoutMs: 8_000,
      },
    });
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  }

  beforeAll(async () => {
    await Promise.all([admin.connect(), redis.connect()]);
  });
  afterAll(async () => {
    redis.destroy();
    await admin.end();
  });
  beforeEach(async () => {
    name = 'tracemate_jobs_' + randomUUID().replaceAll('-', '');
    await admin.query(`CREATE DATABASE "${name}"`);
    root = await mkdtemp(join(tmpdir(), 'tracemate-jobs-'));
    await applyMigrations(config().database!);
  });
  afterEach(async () => {
    try {
      await app?.close();
      if (namespace) {
        for await (const keys of redis.scanIterator({
          MATCH: `tracemate:processing:v1:${namespace}:*`,
        })) {
          if (keys.length) await redis.del(keys);
        }
      }
    } finally {
      await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
      await rm(root, { recursive: true, force: true });
    }
  });

  function keyed(key = randomUUID()) {
    return { 'idempotency-key': key };
  }

  async function request<T = { code: string }>(
    method: string,
    path: string,
    token?: string,
    payload?: unknown,
    headers: Record<string, string> = {},
  ) {
    const binary = Buffer.isBuffer(payload);
    const response = await fetch(origin + '/api/v1' + path, {
      method,
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(payload === undefined
          ? {}
          : {
              'content-type': binary
                ? 'application/octet-stream'
                : 'application/json',
            }),
        ...headers,
      },
      body: binary
        ? new Uint8Array(payload)
        : payload === undefined
          ? undefined
          : JSON.stringify(payload),
      signal: AbortSignal.timeout(8_000),
    });
    return { status: response.status, body: (await response.json()) as T };
  }

  async function account() {
    const email = randomUUID() + '@example.test';
    const password = 'Disposable processing password';
    expect(
      (
        await request('POST', '/auth/accounts', undefined, {
          email,
          password,
          displayName: 'Test user',
        })
      ).status,
    ).toBe(201);
    const login = await request<AuthSession>(
      'POST',
      '/auth/sessions',
      undefined,
      { email, password },
    );
    expect(login.status).toBe(201);
    return { email, token: login.body.accessToken, id: login.body.user.id };
  }

  async function setup() {
    const [identity] = await db().select().from(audioStorageIdentity);
    namespace = identity!.namespace;
    const owner = await account();
    const project = await request<{ id: string }>(
      'POST',
      '/projects',
      owner.token,
      { name: 'Processing tests' },
      keyed(),
    );
    expect(project.status).toBe(201);
    const meeting = await request<Meeting>(
      'POST',
      `/projects/${project.body.id}/meetings`,
      owner.token,
      { title: 'Processing', startsAt: '2026-03-02T12:00:00Z' },
      keyed(),
    );
    expect(meeting.status).toBe(201);
    const meetingRoute = '/meetings/' + meeting.body.id;
    const jobsRoute = meetingRoute + '/processing-jobs';
    const coverage = (token = owner.token) =>
      request<MeetingRecordingCoverage>(
        'GET',
        meetingRoute + '/recording-coverage',
        token,
      );
    const finalize = (
      token = owner.token,
      key: Record<string, string> = keyed(),
      body?: unknown,
    ) => request<ProcessingJob>('POST', jobsRoute, token, body, key);
    function transition(status: 'in_progress' | 'ended') {
      return request('PATCH', meetingRoute, owner.token, { status });
    }

    async function add(roleKey: 'member' | 'leader' | 'reviewer') {
      const user = await account();
      const added = await request(
        'POST',
        `/projects/${project.body.id}/members`,
        owner.token,
        { email: user.email, roleKey },
        keyed(),
      );
      expect(added.status).toBe(201);
      return user;
    }

    async function attend(token = owner.token, decision = 'granted') {
      const attendance = await request<MeetingParticipant>(
        'PUT',
        meetingRoute + '/participants/me',
        token,
        { conferenceApp: 'teams' },
      );
      expect(attendance.status).toBe(201);
      const consentPath = '/participants/' + attendance.body.id + '/consents';
      const consent = await request<ConsentRecord>(
        'POST',
        consentPath,
        token,
        { noticeVersion, decision },
        keyed(),
      );
      expect(consent.status).toBe(201);
      const withdraw = () =>
        request(
          'POST',
          consentPath,
          token,
          { noticeVersion, decision: 'withdrawn' },
          keyed(),
        );
      const open = async () => {
        const session = await request<RecordingSession>(
          'POST',
          `/participants/${attendance.body.id}/recording-sessions`,
          token,
          {
            consentId: consent.body.id,
            startedAt: consent.body.recordedAt,
            clockUncertaintyMs: 0,
            mediaType: 'audio/flac',
            sampleRateHz: 16_000,
            channelCount: 1,
            muteMode: 'default',
          },
          keyed(),
        );
        expect(session.status).toBe(201);
        const path = '/recording-sessions/' + session.body.id;
        return {
          id: session.body.id,
          upload: (sequence: number, bytes = flac) =>
            request('PUT', path + '/chunks/' + sequence, token, bytes, {
              'x-chunk-start-ms': String(sequence * 100),
              'x-chunk-duration-ms': '100',
              'x-chunk-sha256': sha256(bytes),
            }),
          seal: (count: number, captureGaps: unknown[] = []) =>
            request<RecordingStatus>('PUT', path + '/finalization', token, {
              expectedChunkCount: count,
              captureGaps,
              clockSamples: [],
            }),
          status: () => request<RecordingStatus>('GET', path, token),
        };
      };
      return { id: attendance.body.id, open, withdraw };
    }

    async function ready(bytes = flac) {
      expect((await transition('in_progress')).status).toBe(200);
      const participant = await attend();
      const session = await participant.open();
      // Upload admission compares capture timestamps with PostgreSQL's clock.
      await db().execute(sql`select pg_sleep(0.12)`);
      expect((await session.upload(0, bytes)).status).toBe(201);
      expect((await session.seal(1)).status).toBe(200);
      expect((await transition('ended')).status).toBe(200);
      return participant;
    }

    return {
      owner,
      add,
      attend,
      coverage,
      finalize,
      transition,
      ready,
      jobsRoute,
    };
  }

  function read(job: ProcessingJob, token: string) {
    return request<ProcessingJob>('GET', '/processing-jobs/' + job.id, token);
  }
  function waitForJob(
    job: ProcessingJob,
    token: string,
    fields: Partial<ProcessingJob>,
  ) {
    return vi.waitFor(
      async () => {
        const current = await read(job, token);
        expect(current.status).toBe(200);
        expect(current.body).toMatchObject(fields);
      },
      { timeout: 5_000, interval: 25 },
    );
  }

  it('scopes Finalize and status, collapses concurrent requests, and atomically freezes inputs', async () => {
    await start();
    const fixture = await setup();
    const { owner, jobsRoute, add, ready, finalize, coverage } = fixture;
    const [leader, member, outsider] = await Promise.all([
      add('leader'),
      add('member'),
      account(),
    ]);
    await ready();

    expect(
      (await request('POST', jobsRoute, undefined, undefined, keyed())).status,
    ).toBe(401);
    expect((await finalize(outsider.token)).status).toBe(404);
    expect((await finalize(member.token)).status).toBe(403);
    expect((await coverage(member.token)).status).toBe(403);
    expect((await finalize(owner.token, {})).status).toBe(400);
    expect(
      (await finalize(owner.token, keyed(), { allowPartial: true })).status,
    ).toBe(400);
    const key = keyed();
    const results = await Promise.all([
      finalize(owner.token, key),
      finalize(owner.token, key),
      ...Array.from({ length: 8 }, () => finalize(leader.token)),
    ]);
    expect(results.every((response) => response.status === 202)).toBe(true);
    expect(results[0]).toEqual(results[1]);
    const job = results[0]!.body;
    expect(new Set(results.map(({ body }) => body.id))).toEqual(
      new Set([job.id]),
    );
    expect(await db().select().from(processingJobs)).toHaveLength(1);
    expect(await db().select().from(jobInputs)).toMatchObject([
      { jobId: job.id, sequence: 0 },
    ]);
    expect((await coverage()).body).toMatchObject({
      uploadReady: true,
      eligibleForFinalization: false,
    });
    expect((await read(job, member.token)).status).toBe(200);
    expect((await read(job, outsider.token)).status).toBe(404);
    await waitForJob(job, owner.token, {
      status: 'queued',
      progressPercent: 10,
    });
    expect(await finalize(owner.token, key)).toEqual(results[0]);
  });

  it('requires end, current consent and a complete sealed manifest with durable receipts', async () => {
    await start();
    const { add, attend, coverage, finalize, transition } = await setup();
    expect((await finalize()).body).toMatchObject({
      code: 'meeting_not_ended',
    });
    expect((await transition('in_progress')).status).toBe(200);
    const declined = await add('member');
    await attend(declined.token, 'declined');
    const participant = await attend();
    expect((await coverage()).body.expectedParticipants).toMatchObject([
      { participantId: participant.id, uploadStatus: 'missing' },
    ]);
    const session = await participant.open();
    expect((await coverage()).body.expectedParticipants).toMatchObject([
      { uploadStatus: 'incomplete', sessions: [{ expectedChunkCount: null }] },
    ]);
    await db().execute(sql`select pg_sleep(0.23)`);
    const key = keyed();
    expect((await session.upload(0)).status).toBe(201);
    expect((await session.seal(0)).status).toBe(409);
    expect((await transition('ended')).status).toBe(200);
    expect((await finalize(undefined, key)).body).toMatchObject({
      code: 'recordings_incomplete',
    });
    expect((await session.seal(2)).body.missingSequenceRanges).toEqual([
      { first: 1, last: 1 },
    ]);
    expect((await session.seal(3)).status).toBe(409);
    expect((await session.upload(2)).status).toBe(409);
    expect((await finalize(undefined, key)).status).toBe(409);
    expect((await session.upload(1)).status).toBe(201);
    expect((await session.upload(1)).status).toBe(200);
    expect((await session.status()).body.missingSequenceRanges).toEqual([]);
    expect((await coverage()).body).toMatchObject({
      uploadReady: true,
      eligibleForFinalization: true,
    });
    expect((await participant.withdraw()).status).toBe(201);
    expect((await session.status()).body.session.status).toBe('quarantined');
    expect((await finalize(undefined, key)).status).toBe(409);
    expect(await db().select().from(processingJobs)).toHaveLength(0);
  });

  it('blocks sealed empty and interrupted tracks, but accepts deliberate pause gaps', async () => {
    await start();
    const { attend, finalize, transition, coverage } = await setup();
    await transition('in_progress');
    const participant = await attend();
    const empty = await participant.open();
    expect((await empty.seal(0)).status).toBe(200);
    expect((await coverage()).body.uploadReady).toBe(false);
    const paused = await participant.open();
    await db().execute(sql`select pg_sleep(0.12)`);
    expect((await paused.upload(0)).status).toBe(201);
    expect(
      (
        await paused.seal(1, [
          { startOffsetMs: 100, endOffsetMs: 101, kind: 'paused' },
        ])
      ).status,
    ).toBe(200);
    expect((await coverage()).body.uploadReady).toBe(true);
    const interrupted = await participant.open();
    expect(
      (
        await interrupted.seal(0, [
          { startOffsetMs: 0, endOffsetMs: 1, kind: 'interrupted' },
        ])
      ).status,
    ).toBe(200);
    await transition('ended');
    expect((await finalize()).status).toBe(409);
  });

  it('reports monotonic progress, retries a failed stage from its checkpoint and completes', async () => {
    let attempts = 0;
    let audioRead = false;
    const validate = vi.fn(async () => {});
    await start({
      transcribing: async ({ report, inputs, checkpoints }) => {
        attempts++;
        if (attempts === 1) {
          audioRead = (await inputs[0]!.readAudio()).equals(flac);
          await report(0.75, {
            key: 'track/window/0',
            payload: ['synthetic segment'],
          });
          await report(0.25);
          throw new Error('private provider diagnostic');
        }
        expect(checkpoints).toContainEqual({
          stage: 'transcribing',
          key: 'track/window/0',
          payload: ['synthetic segment'],
        });
      },
      synchronizing: async () => {},
      extracting: async () => {},
      summarizing: async () => {},
      validating: validate,
    });
    const { owner, ready, finalize } = await setup();
    await ready();
    const { body: job } = await finalize();
    await waitForJob(job, owner.token, {
      status: 'queued',
      progressPercent: 40,
    });
    await waitForJob(job, owner.token, {
      status: 'succeeded',
      progressPercent: 100,
      failure: null,
    });
    expect(attempts).toBe(2);
    expect(audioRead).toBe(true);
    expect(validate).toHaveBeenCalledTimes(1);
  });

  it('stops after bounded retries and exposes only allowlisted failure details', async () => {
    const transcribing = vi.fn(async () => {
      throw new Error('private diagnostic');
    });
    await start({ transcribing });
    const { owner, ready, finalize } = await setup();
    await ready();
    const { body: job } = await finalize();
    await waitForJob(job, owner.token, {
      status: 'failed',
      failure: {
        stage: 'transcribing',
        code: 'worker_failed',
        message: 'The processing worker could not finish this stage.',
      },
    });
    expect(transcribing).toHaveBeenCalledTimes(3);
    expect((await finalize()).body.id).toBe(job.id);
  });

  it('rebuilds a lost Redis delivery after restart, fences a stale lease and resumes committed work', async () => {
    await start(undefined, 'redis://127.0.0.1:1');
    const { owner, ready, finalize } = await setup();
    await ready();
    const { body: job } = await finalize();
    expect(job.status).toBe('queued');
    expect(
      await redis.exists(`tracemate:processing:v1:${namespace}:preparing`),
    ).toBe(0);
    const [oldLease, duplicate] = await Promise.all([
      claimJob(db(), job.id, ['preparing'], 700),
      claimJob(db(), job.id, ['preparing'], 700),
    ]);
    const old = oldLease ?? duplicate;
    expect(Boolean(oldLease) !== Boolean(duplicate)).toBe(true);
    expect(
      await reportCheckpoint(db(), old!, 0.6, {
        key: 'saved-part',
        payload: true,
      }),
    ).toBe(true);
    await app.close();
    const resumed = vi.fn<NonNullable<StageHandlers['preparing']>>(
      async ({ checkpoints }) => {
        expect(checkpoints).toContainEqual({
          stage: 'preparing',
          key: 'saved-part',
          payload: true,
        });
        expect(
          await reportCheckpoint(db(), old!, 0.9, {
            key: 'stale-write',
            payload: true,
          }),
        ).toBe(false);
      },
    );
    await start({ preparing: resumed });
    await waitForJob(job, owner.token, {
      status: 'queued',
      progressPercent: 10,
    });
    expect(resumed).toHaveBeenCalledTimes(1);
    expect(await db().select().from(processingCheckpoints)).toMatchObject([
      { key: 'saved-part' },
    ]);
  });

  it.skipIf(!speechPython)(
    'hands a frozen track to the existing Python speech stage',
    async () => {
      vi.stubEnv('TM_SPEECH_ENGINES', 'placeholder');
      vi.stubEnv('TM_VAD', 'energy');
      try {
        const tone = new Int16Array(1600);
        for (let i = 480; i < 960; i++)
          tone[i] = Math.round(12_000 * Math.sin((i * Math.PI) / 20));
        await start(undefined, undefined, speechPython);
        const { owner, ready, finalize } = await setup();
        await ready(Buffer.from(encodeFlac(tone, { sampleRate: 16_000 })));
        const { body: job } = await finalize();
        await waitForJob(job, owner.token, {
          status: 'queued',
          progressPercent: 50,
        });
        expect(
          await db()
            .select()
            .from(processingCheckpoints)
            .where(eq(processingCheckpoints.stage, 'transcribing')),
        ).toMatchObject([
          {
            jobId: job.id,
            payload: [{ engine: 'placeholder', language: 'ar', window: 0 }],
          },
        ]);
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it('cancels a frozen job on consent withdrawal and removes its private checkpoints', async () => {
    const late = vi.fn();
    await start({
      transcribing: async ({ signal, report }) => {
        await report(0.4, {
          key: 'private-window',
          payload: 'synthetic transcript',
        });
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        try {
          await report(0.9, { key: 'late-window', payload: 'stale' });
        } catch {
          late();
        }
      },
      synchronizing: async () => {
        throw new StageError('worker_failed', false);
      },
    });
    const { owner, ready, finalize } = await setup();
    const participant = await ready();
    const { body: job } = await finalize();
    await waitForJob(job, owner.token, {
      status: 'transcribing',
      progressPercent: 26,
    });
    expect((await participant.withdraw()).status).toBe(201);
    await waitForJob(job, owner.token, { status: 'cancelled' });
    await vi.waitFor(() => expect(late).toHaveBeenCalledTimes(1));
    expect(
      await db()
        .select()
        .from(processingCheckpoints)
        .where(eq(processingCheckpoints.jobId, job.id)),
    ).toHaveLength(0);
    expect(await db().select().from(jobInputs)).toHaveLength(1);
  });
});
