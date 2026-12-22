import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import type {
  AuthSession,
  Meeting,
  OwnParticipant,
  ProcessingJob,
  RecordingSession,
  RecordingStatus,
} from '@tracemate/contracts';
import { encodeFlac } from '@tracemate/shared';
import { and, eq, sql } from 'drizzle-orm';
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
  audioStorageIdentity,
  consentRecords,
  meetings,
  participants,
  processingJobs,
  recordingSessions,
} from '../src/db/schema.js';
import { createReadAdmission } from '../src/modules/processing/audio-read.js';
import { buildServer } from '../src/server.js';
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
const sampleRate = 16_000;
const chunkMs = 200;
const sha256 = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex');

function tone(sequence: number, seed = 0) {
  const samples = new Int16Array((sampleRate * chunkMs) / 1000);
  samples.forEach((_, index) => {
    const time = (sequence * samples.length + index) / sampleRate;
    samples[index] = Math.round(
      Math.sin(2 * Math.PI * (440 + seed * 20) * time) * 8_000,
    );
  });
  return Buffer.from(encodeFlac(samples, { sampleRate }));
}

interface Lease {
  workerId: string;
  fencingToken: number;
}
interface WorkerView {
  jobId: string;
  fencingToken: number;
}
interface Recorded {
  participantId: string;
  sessionId: string;
  bytes: Buffer[];
}

/**
 * Live HTTP against disposable PostgreSQL with a real audio volume: the checked
 * audio read on the worker listener (ADR 030). Chunks are uploaded through the
 * real recording route, so the files, receipts and digests are real. The audio
 * volume needs POSIX file ownership and FFmpeg, so the suite runs on Linux,
 * and in a Linux container on a Windows machine (FIX-09).
 */
describe.skipIf(!audioVolumeSupported)(
  'the checked audio read on the worker listener',
  { timeout: 120_000 },
  () => {
    let databaseName: string;
    let app: ReturnType<typeof buildServer>;
    let origin: string;
    let workerOrigin: string;
    let audioRoot: string;
    let now = new Date();
    const advance = (seconds: number) => {
      now = new Date(now.getTime() + seconds * 1000);
    };
    // Test seams in the read route. A test sets them and the afterEach clears them.
    const gates: {
      afterVerify?: () => Promise<void>;
      afterRecheck?: () => Promise<void>;
    } = {};
    let nextUser = 0;
    let people: Record<
      'owner' | 'leader' | 'member',
      { id: string; email: string; token: string }
    >;
    const db = () => app.database!;

    async function http<T = unknown>(
      base: string,
      method: string,
      path: string,
      options: {
        token?: string | null;
        body?: unknown;
        raw?: Buffer;
        key?: string;
        lease?: Lease;
        headers?: Record<string, string>;
      } = {},
    ) {
      const response = await fetch(base + path, {
        method,
        signal: AbortSignal.timeout(20_000),
        headers: {
          ...(options.token
            ? { authorization: `Bearer ${options.token}` }
            : {}),
          ...(options.body !== undefined
            ? { 'content-type': 'application/json' }
            : {}),
          ...(options.raw
            ? { 'content-type': 'application/octet-stream' }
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
        body: options.raw
          ? new Uint8Array(options.raw)
          : options.body === undefined
            ? undefined
            : JSON.stringify(options.body),
      });
      const buffer = Buffer.from(await response.arrayBuffer());
      const type = response.headers.get('content-type') ?? '';
      return {
        status: response.status,
        headers: response.headers,
        buffer,
        body: (type.includes('json') && buffer.length
          ? JSON.parse(buffer.toString('utf8'))
          : undefined) as T,
      };
    }
    const request = <T>(
      method: string,
      path: string,
      token?: string,
      body?: unknown,
      key?: string,
    ) => http<T>(origin, method, path, { token, body, key });
    const worker = <T>(
      method: string,
      path: string,
      options: {
        token?: string | null;
        body?: unknown;
        lease?: Lease;
        headers?: Record<string, string>;
      } = {},
    ) =>
      http<T>(workerOrigin, method, `/internal/v1/processing${path}`, {
        ...options,
        token: options.token === undefined ? workerToken : options.token,
      });
    const audio = (
      jobId: string,
      sessionId: string,
      sequence: number | string,
      lease?: Lease,
      options: { token?: string | null; headers?: Record<string, string> } = {},
    ) =>
      worker<{ code: string; message: string }>(
        'GET',
        `/jobs/${jobId}/audio/${sessionId}/${sequence}`,
        { lease, ...options },
      );

    async function account(label: string) {
      const email = `${label}-${++nextUser}@example.test`;
      const password = 'Disposable audio read test password';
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

    beforeAll(async () => {
      await admin.connect();
      databaseName = `tracemate_workeraudio_${randomUUID().replaceAll('-', '')}`;
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      audioRoot = await mkdtemp(joinPath(tmpdir(), 'tracemate-audio-read-'));
      const url = new URL(databaseUrl!);
      url.pathname = `/${databaseName}`;
      const config = readApiConfig({
        DATABASE_URL: url.href,
        API_LOG_LEVEL: 'silent',
        JWT_SECRET: jwtSecret,
        WORKER_API_TOKEN: workerToken,
        API_AUDIO_STORAGE_DIRECTORY: audioRoot,
        // One upload slot and two read slots, so a read that took an upload
        // slot would make the upload test fail.
        API_AUDIO_UPLOAD_SLOTS: '1',
        WORKER_API_READ_SLOTS: '2',
      });
      await applyMigrations(config.database!);
      app = buildServer(config, {
        workerClock: () => now,
        workerSweepIntervalMs: 0,
        workerAudioHooks: {
          afterVerify: () => gates.afterVerify?.() ?? Promise.resolve(),
          afterRecheck: () => gates.afterRecheck?.() ?? Promise.resolve(),
        },
      });
      origin = await app.listen({ host: '127.0.0.1', port: 0 });
      workerOrigin = await app.workerApp!.listen({
        host: '127.0.0.1',
        port: 0,
      });
      const [owner, leader, member] = await Promise.all(
        ['owner', 'leader', 'member'].map(account),
      );
      people = { owner: owner!, leader: leader!, member: member! };
    });
    afterAll(async () => {
      try {
        await app?.close();
        await rm(audioRoot, { recursive: true, force: true });
      } finally {
        await admin
          .query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`)
          .finally(() => admin.end());
      }
    });
    beforeEach(() => {
      now = new Date();
    });
    afterEach(async () => {
      delete gates.afterVerify;
      delete gates.afterRecheck;
      // Whatever a test leaves queued must not be claimed by the next one.
      await db().execute(sql`
        UPDATE processing_jobs
           SET status = 'failed', error_stage = 'preparing',
               error_code = 'test_cleanup', error_message = 'Test cleanup.',
               lease_owner = NULL, lease_until = NULL
         WHERE status NOT IN ('succeeded', 'failed', 'cancelled')`);
    });

    /** Joins with consent, opens a recording session and returns what an upload needs. */
    async function open(meetingId: string, person: Person) {
      // Joining with the account's consent grants the attendance (ADR 037).
      const attendance = await request<OwnParticipant>(
        'PUT',
        `/api/v1/meetings/${meetingId}/participants/me`,
        person.token,
        { conferenceApp: 'teams' },
      );
      expect(attendance.status).toBe(201);
      const [granted] = await db()
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.id, attendance.body.consentId!));
      expect(granted?.decision).toBe('granted');
      const session = await request<RecordingSession>(
        'POST',
        `/api/v1/participants/${attendance.body.id}/recording-sessions`,
        person.token,
        {
          consentId: granted!.id,
          startedAt: granted!.recordedAt.toISOString(),
          clockUncertaintyMs: 0,
          mediaType: 'audio/flac',
          channelCount: 1,
          sampleRateHz: sampleRate,
          muteMode: 'default',
        },
        randomUUID(),
      );
      expect(session.status).toBe(201);
      return {
        participantId: attendance.body.id,
        sessionId: session.body.id,
        person,
      };
    }
    /** One chunk upload through the real recording route. */
    const putChunk = (
      sessionId: string,
      person: Person,
      sequence: number,
      bytes: Buffer,
    ) =>
      http(
        origin,
        'PUT',
        `/api/v1/recording-sessions/${sessionId}/chunks/${sequence}`,
        {
          token: person.token,
          raw: bytes,
          headers: {
            'x-chunk-start-ms': String(sequence * chunkMs),
            'x-chunk-duration-ms': String(chunkMs),
            'x-chunk-sha256': sha256(bytes),
          },
        },
      );

    /** A project and a meeting in progress. */
    async function team() {
      const { owner, leader, member } = people;
      const project = await request<{ id: string }>(
        'POST',
        '/api/v1/projects',
        owner.token,
        { name: 'Audio read' },
        randomUUID(),
      );
      for (const [person, roleKey] of [
        [leader, 'co_leader'],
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
      const scheduled = await request<Meeting>(
        'POST',
        `/api/v1/projects/${project.body.id}/meetings`,
        owner.token,
        { title: 'Audio read', startsAt: new Date().toISOString() },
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
      return { owner, leader, member, meetingId };
    }

    /** Uploads and seals each plan entry through the real routes. */
    async function record(
      meetingId: string,
      plan: { person: Person; chunks: number; seal?: boolean; seed?: number }[],
    ): Promise<Recorded[]> {
      const opened = [];
      for (const entry of plan)
        opened.push({ ...entry, ...(await open(meetingId, entry.person)) });
      const longest = Math.max(...plan.map((entry) => entry.chunks));
      // A chunk may not end after the server clock.
      await new Promise((resolve) =>
        setTimeout(resolve, longest * chunkMs + 300),
      );
      const result: Recorded[] = [];
      for (const entry of opened) {
        const bytes: Buffer[] = [];
        for (let sequence = 0; sequence < entry.chunks; sequence++) {
          const chunk = tone(sequence, entry.seed ?? 0);
          bytes.push(chunk);
          expect(
            (await putChunk(entry.sessionId, entry.person, sequence, chunk))
              .status,
          ).toBe(201);
        }
        if (entry.seal !== false)
          expect(
            (
              await request(
                'PUT',
                `/api/v1/recording-sessions/${entry.sessionId}/finalization`,
                entry.person.token,
                {
                  expectedChunkCount: entry.chunks,
                  captureGaps: [],
                  clockSamples: [],
                },
              )
            ).status,
          ).toBe(200);
        result.push({
          participantId: entry.participantId,
          sessionId: entry.sessionId,
          bytes,
        });
      }
      return result;
    }

    /** A claimed job over two sealed recordings: the owner's and the leader's. */
    async function running(ownerChunks = 2, leaderChunks = 1) {
      const t = await team();
      const [a, b] = await record(t.meetingId, [
        { person: t.owner, chunks: ownerChunks },
        { person: t.leader, chunks: leaderChunks, seed: 1 },
      ]);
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
        undefined,
        randomUUID(),
      );
      expect(created.status).toBe(202);
      const workerId = `reader-${randomUUID().slice(0, 8)}`;
      const claimed = await worker<WorkerView>('POST', '/claims', {
        body: { workerId },
      });
      expect(claimed.status).toBe(200);
      expect(claimed.body.jobId).toBe(created.body.id);
      return {
        ...t,
        a: a!,
        b: b!,
        jobId: created.body.id,
        workerId,
        lease: { workerId, fencingToken: claimed.body.fencingToken } as Lease,
      };
    }

    /**
     * A withdrawal made in the meeting before FEAT-03, which quarantined the
     * attendance's sessions. Data from before FEAT-03 still holds them; a
     * withdrawal in Settings quarantines nothing (ADR 037).
     */
    const legacyWithdraw = (participantId: string) =>
      legacyDecision(db(), participantId, 'withdrawn');
    const jobRow = async (jobId: string) => {
      const [stored] = await db()
        .select()
        .from(processingJobs)
        .where(eq(processingJobs.id, jobId));
      return stored!;
    };
    /** The file of a stored chunk on the test volume. */
    async function fileOf(sessionId: string, sequence: number) {
      const [identity] = await db().select().from(audioStorageIdentity);
      const [chunk] = await db()
        .select()
        .from(audioChunks)
        .where(
          and(
            eq(audioChunks.sessionId, sessionId),
            eq(audioChunks.sequence, sequence),
          ),
        );
      return joinPath(
        audioRoot,
        identity!.namespace,
        `${chunk!.storageKey}.flac`,
      );
    }
    const gate = () => {
      let open!: () => void;
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { opened, open };
    };

    // ---------------------------------------------------------------------
    describe('who may read', () => {
      it('refuses a missing, wrong or user token before anything else', async () => {
        const t = await running(1, 1);
        for (const token of [
          null,
          'wrong-token-of-the-wrong-value-for-this-api',
          `${workerToken}x`,
          people.owner.token,
        ]) {
          const response = await audio(t.jobId, t.a.sessionId, 0, t.lease, {
            token,
          });
          expect(response.status).toBe(401);
          expect(response.body.code).toBe('worker_unauthorized');
          expect(response.buffer.includes(t.a.bytes[0]!)).toBe(false);
        }
      });

      it('needs the lease headers, and refuses a worker that holds no lease', async () => {
        const t = await running(1, 1);
        const without = await audio(t.jobId, t.a.sessionId, 0);
        expect(without.status).toBe(400);
        expect(without.body.code).toBe('invalid_input');
        const stranger = await audio(t.jobId, t.a.sessionId, 0, {
          workerId: 'never-claimed',
          fencingToken: t.lease.fencingToken,
        });
        expect(stranger.status).toBe(409);
        expect(stranger.body.code).toBe('lease_lost');
        // A job that is still queued has no lease holder at all.
        const second = await team();
        const [only] = await record(second.meetingId, [
          { person: second.owner, chunks: 1 },
        ]);
        await request(
          'PATCH',
          `/api/v1/meetings/${second.meetingId}`,
          second.owner.token,
          { status: 'ended' },
        );
        const queued = await request<ProcessingJob>(
          'POST',
          `/api/v1/meetings/${second.meetingId}/processing-jobs`,
          second.owner.token,
          undefined,
          randomUUID(),
        );
        expect(queued.status).toBe(202);
        const early = await audio(queued.body.id, only!.sessionId, 0, t.lease);
        expect(early.status).toBe(409);
        expect(early.body.code).toBe('lease_lost');
      });

      it('refuses a stale fencing token and an ended lease, and serves the new holder', async () => {
        const t = await running(1, 1);
        const first = await audio(t.jobId, t.a.sessionId, 0, t.lease);
        expect(first.status).toBe(200);
        // The lease ends. Even before any sweep the old holder is refused.
        advance(61);
        const late = await audio(t.jobId, t.a.sessionId, 0, t.lease);
        expect(late.status).toBe(409);
        expect(late.body.code).toBe('lease_lost');
        // The sweep requeues the job, and the same worker name claims again.
        expect(await app.workerApi!.sweep()).toBeGreaterThan(0);
        const again = await worker<WorkerView>('POST', '/claims', {
          body: { workerId: t.workerId },
        });
        expect(again.status).toBe(200);
        expect(again.body.fencingToken).toBeGreaterThan(t.lease.fencingToken);
        const stale = await audio(t.jobId, t.a.sessionId, 0, t.lease);
        expect(stale.status).toBe(409);
        expect(stale.body.code).toBe('lease_lost');
        expect(stale.buffer.equals(t.a.bytes[0]!)).toBe(false);
        const fresh = await audio(t.jobId, t.a.sessionId, 0, {
          workerId: t.workerId,
          fencingToken: again.body.fencingToken,
        });
        expect(fresh.status).toBe(200);
        expect(fresh.buffer.equals(t.a.bytes[0]!)).toBe(true);
      });

      it('refuses a job that has finished', async () => {
        const t = await running(1, 1);
        for (const stage of [
          'preparing',
          'transcribing',
          'synchronizing',
          'extracting',
          'summarizing',
          'validating',
        ]) {
          for (const action of ['start', 'complete'])
            expect(
              (
                await worker(
                  'POST',
                  `/jobs/${t.jobId}/stages/${stage}/${action}`,
                  { lease: t.lease, body: {} },
                )
              ).status,
            ).toBe(200);
        }
        expect(
          (
            await worker('POST', `/jobs/${t.jobId}/complete`, {
              lease: t.lease,
              body: {},
            })
          ).status,
        ).toBe(200);
        const response = await audio(t.jobId, t.a.sessionId, 0, t.lease);
        expect(response.status).toBe(409);
        expect(response.body.code).toBe('job_finished');
      });
    });

    // ---------------------------------------------------------------------
    describe('what may be read', () => {
      it('answers the same for a chunk outside the job, a foreign session and an unknown one', async () => {
        const t = await running(2, 1);
        const other = await running(1, 1);
        // `other` claimed the oldest queued job. Its own worker holds that lease.
        const cases = [
          await audio(t.jobId, t.a.sessionId, 2, t.lease), // past the frozen count
          await audio(t.jobId, t.a.sessionId, 99, t.lease),
          await audio(t.jobId, randomUUID(), 0, t.lease), // unknown session
          await audio(t.jobId, other.a.sessionId, 0, t.lease), // another job's session
          await audio(t.jobId, other.b.sessionId, 0, t.lease),
        ];
        for (const response of cases) {
          expect(response.status).toBe(404);
          expect(response.body).toEqual({
            error: 'Not Found',
            code: 'audio_chunk_not_found',
            message: 'Audio chunk not found.',
          });
        }
        // The same session is readable on its own job.
        expect(
          (await audio(other.jobId, other.a.sessionId, 0, other.lease)).status,
        ).toBe(200);
        // A job ID that does not exist is a different, equally plain 404.
        const missing = await audio(randomUUID(), t.a.sessionId, 0, t.lease);
        expect(missing.status).toBe(404);
        expect(missing.body.code).toBe('processing_job_not_found');
      });

      it('serves no chunk of a participant the leader left out (Task 3.4)', async () => {
        const t = await team();
        const [a, b] = await record(t.meetingId, [
          { person: t.owner, chunks: 2 },
          { person: t.leader, chunks: 2, seed: 1 },
        ]);
        // A second, unsealed session makes the leader incomplete, so their
        // sealed session with real uploads is left out with it.
        const first = await request<RecordingStatus>(
          'GET',
          `/api/v1/recording-sessions/${b!.sessionId}`,
          t.leader.token,
        );
        const second = await request<RecordingSession>(
          'POST',
          `/api/v1/participants/${b!.participantId}/recording-sessions`,
          t.leader.token,
          {
            consentId: first.body.session.consentId,
            startedAt: first.body.session.startedAt,
            clockUncertaintyMs: 0,
            mediaType: 'audio/flac',
            channelCount: 1,
            sampleRateHz: sampleRate,
            muteMode: 'default',
          },
          randomUUID(),
        );
        expect(second.status).toBe(201);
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
          { omitParticipantIds: [b!.participantId] },
          randomUUID(),
        );
        expect(created.status).toBe(202);
        expect(created.body.inputCoverage).toBe('partial');
        expect(
          created.body.omissions.map(({ reason }) => reason).sort(),
        ).toEqual(['participant_omitted', 'unfinished_session']);

        const workerId = `reader-${randomUUID().slice(0, 8)}`;
        const claimed = await worker<WorkerView>('POST', '/claims', {
          body: { workerId },
        });
        expect(claimed.body.jobId).toBe(created.body.id);
        const lease = { workerId, fencingToken: claimed.body.fencingToken };
        const manifest = await worker<{
          chunks: { sessionId: string }[];
        }>('GET', `/jobs/${created.body.id}/manifest`, { lease });
        expect(manifest.body.chunks.map((chunk) => chunk.sessionId)).toEqual([
          a!.sessionId,
          a!.sessionId,
        ]);

        // The receipts and files exist. The job simply does not hold them.
        expect(
          await db()
            .select()
            .from(audioChunks)
            .where(eq(audioChunks.sessionId, b!.sessionId)),
        ).toHaveLength(2);
        for (const sequence of [0, 1]) {
          const refused = await audio(
            created.body.id,
            b!.sessionId,
            sequence,
            lease,
          );
          expect(refused.status).toBe(404);
          expect(refused.body).toEqual({
            error: 'Not Found',
            code: 'audio_chunk_not_found',
            message: 'Audio chunk not found.',
          });
          const served = await audio(
            created.body.id,
            a!.sessionId,
            sequence,
            lease,
          );
          expect(served.status).toBe(200);
          expect(served.buffer.equals(a!.bytes[sequence]!)).toBe(true);
        }
      });

      it('accepts no path, listing, range or other route', async () => {
        const t = await running(2, 1);
        const key = (
          await db()
            .select()
            .from(audioChunks)
            .where(eq(audioChunks.sessionId, t.a.sessionId))
        )[0]!.storageKey;
        const base = `/internal/v1/processing/jobs/${t.jobId}/audio`;
        const get = (path: string, headers?: Record<string, string>) =>
          http(workerOrigin, 'GET', path, {
            token: workerToken,
            lease: t.lease,
            headers,
          });
        for (const path of [
          `${base}/..%2F..%2Fetc%2Fpasswd/0`,
          `${base}/${t.a.sessionId}/..%2F1`,
          `${base}/${t.a.sessionId}/0.flac`,
          `${base}/${t.a.sessionId}/-1`,
          `${base}/${t.a.sessionId}/01`,
          `${base}/${t.a.sessionId}/1e3`,
          `${base}/${t.a.sessionId}/99999999999999999999`,
          `${base}/%2Fetc%2Fpasswd/0`,
          `${base}/${t.a.sessionId}%00/0`,
        ]) {
          const response = await get(path);
          expect([400, 404], path).toContain(response.status);
          expect(response.headers.get('content-type')).not.toBe('audio/flac');
        }
        // A storage key is a UUID but not a session, so it is a plain 404.
        const byKey = await audio(t.jobId, key, 0, t.lease);
        expect(byKey.status).toBe(404);
        expect(byKey.body.code).toBe('audio_chunk_not_found');
        // No listing, no extra segment, no HEAD that would read a file.
        expect((await get(base)).status).toBe(404);
        expect((await get(`${base}/${t.a.sessionId}`)).status).toBe(404);
        expect((await get(`${base}/${t.a.sessionId}/0/extra`)).status).toBe(
          404,
        );
        expect(
          (
            await http(workerOrigin, 'HEAD', `${base}/${t.a.sessionId}/0`, {
              token: workerToken,
              lease: t.lease,
            })
          ).status,
        ).toBe(404);
        // A query string is ignored: it cannot name another file.
        const query = await get(
          `${base}/${t.a.sessionId}/0?path=/etc/passwd&key=${key}`,
        );
        expect(query.status).toBe(200);
        expect(query.buffer.equals(t.a.bytes[0]!)).toBe(true);
        // A Range header gets the whole chunk, never a part of it.
        const ranged = await get(`${base}/${t.a.sessionId}/0`, {
          range: 'bytes=0-9',
        });
        expect(ranged.status).toBe(200);
        expect(ranged.buffer.length).toBe(t.a.bytes[0]!.length);
        expect(ranged.headers.get('content-range')).toBeNull();
        expect(ranged.headers.get('accept-ranges')).toBe('none');
      });

      it('is absent from the public port', async () => {
        const t = await running(1, 1);
        const path = `/internal/v1/processing/jobs/${t.jobId}/audio/${t.a.sessionId}/0`;
        for (const token of [workerToken, people.owner.token, undefined]) {
          const response = await http(origin, 'GET', path, {
            token,
            lease: t.lease,
          });
          expect(response.status).toBe(404);
          expect(response.buffer.includes(t.a.bytes[0]!)).toBe(false);
        }
        // The public recording routes still have no read of a chunk.
        const publicRead = await request(
          'GET',
          `/api/v1/recording-sessions/${t.a.sessionId}/chunks/0`,
          people.owner.token,
        );
        expect(publicRead.status).toBe(404);
        expect(publicRead.buffer.includes(t.a.bytes[0]!)).toBe(false);
      });
    });

    // ---------------------------------------------------------------------
    describe('what is sent', () => {
      it('sends the stored bytes with the documented headers and a matching digest', async () => {
        const t = await running(2, 1);
        const manifest = await worker<{
          chunks: {
            sessionId: string;
            sequence: number;
            startOffsetMs: number;
            durationMs: number;
            byteLength: number;
            sha256: string;
          }[];
        }>('GET', `/jobs/${t.jobId}/manifest`, { lease: t.lease });
        expect(manifest.body.chunks).toHaveLength(3);
        for (const entry of manifest.body.chunks) {
          const response = await audio(
            t.jobId,
            entry.sessionId,
            entry.sequence,
            t.lease,
          );
          expect(response.status).toBe(200);
          const sent = [t.a, t.b].find((r) => r.sessionId === entry.sessionId)!
            .bytes[entry.sequence]!;
          expect(response.buffer.equals(sent)).toBe(true);
          expect(sha256(response.buffer)).toBe(entry.sha256);
          expect(response.headers.get('content-type')).toBe('audio/flac');
          expect(response.headers.get('content-length')).toBe(
            String(entry.byteLength),
          );
          expect(response.headers.get('x-chunk-sha256')).toBe(entry.sha256);
          expect(response.headers.get('x-chunk-duration-ms')).toBe(
            String(entry.durationMs),
          );
          expect(response.headers.get('x-chunk-start-offset-ms')).toBe(
            String(entry.startOffsetMs),
          );
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(response.headers.get('x-content-type-options')).toBe(
            'nosniff',
          );
        }
        // A read is not a heartbeat: it neither extends nor needs a new lease.
        const before = (await jobRow(t.jobId)).leaseUntil!.getTime();
        await audio(t.jobId, t.a.sessionId, 0, t.lease);
        expect((await jobRow(t.jobId)).leaseUntil!.getTime()).toBe(before);
      });
    });

    // ---------------------------------------------------------------------
    describe('Cache-Control on every answer', () => {
      it('sends no-store on the bytes and on each refusal, from the listener hook', async () => {
        const t = await running(1, 1);
        const answers = [
          await audio(t.jobId, t.a.sessionId, 0, t.lease),
          await audio(t.jobId, t.a.sessionId, 0, t.lease, { token: null }),
          await audio(t.jobId, t.a.sessionId, 0),
          await audio(t.jobId, t.a.sessionId, 99, t.lease),
          await audio(t.jobId, 'not-a-session', 0, t.lease),
        ];
        expect(answers.map((r) => r.status)).toEqual([200, 401, 400, 404, 400]);
        for (const answer of answers)
          expect(answer.headers.get('cache-control')).toBe('no-store');
      });
    });

    // ---------------------------------------------------------------------
    describe('a withdrawal or a quarantine', () => {
      it('answers 409 consent_withdrawn, keeps the job running and notes it internally', async () => {
        const t = await running(2, 1);
        await legacyWithdraw(t.a.participantId);
        // The file is gone too. A consent answer proves no disk read came first.
        await unlink(await fileOf(t.a.sessionId, 0));
        const blocked = await audio(t.jobId, t.a.sessionId, 0, t.lease);
        expect(blocked.status).toBe(409);
        expect(blocked.body.code).toBe('consent_withdrawn');
        expect(blocked.buffer.length).toBeLessThan(500);
        // The other participant's chunk is still served, and the job still runs.
        const other = await audio(t.jobId, t.b.sessionId, 0, t.lease);
        expect(other.status).toBe(200);
        expect(other.buffer.equals(t.b.bytes[0]!)).toBe(true);
        const stored = await jobRow(t.jobId);
        expect(stored.status).toBe('queued');
        expect(stored.errorCode).toBeNull();
        expect(
          (
            await worker('POST', `/jobs/${t.jobId}/heartbeat`, {
              lease: t.lease,
              body: {},
            })
          ).status,
        ).toBe(200);
        expect(stored.internalWithdrawals).toEqual([
          { participantId: t.a.participantId, at: expect.any(String) },
        ]);
        // Nothing public shows the note.
        const publicJob = await request<ProcessingJob>(
          'GET',
          `/api/v1/processing-jobs/${t.jobId}`,
          t.leader.token,
        );
        expect(JSON.stringify(publicJob.body)).not.toContain(t.a.participantId);
        expect(publicJob.body.failure).toBeNull();
      });

      it('answers the same for a quarantined session whose consent still stands', async () => {
        const t = await running(2, 1);
        await db()
          .update(recordingSessions)
          .set({ status: 'quarantined' })
          .where(eq(recordingSessions.id, t.a.sessionId));
        const response = await audio(t.jobId, t.a.sessionId, 1, t.lease);
        expect(response.status).toBe(409);
        expect(response.body.code).toBe('consent_withdrawn');
        expect((await audio(t.jobId, t.b.sessionId, 0, t.lease)).status).toBe(
          200,
        );
        expect((await jobRow(t.jobId)).status).toBe('queued');
      });

      it('keeps serving audio recorded before a Settings withdrawal (ADR 037)', async () => {
        const t = await running(2, 1);
        // Decided while the meeting was live, after the audio was recorded and
        // sent later (an offline device): it reaches this meeting. It closes
        // the window and quarantines nothing.
        const [ended] = await db()
          .select({ endedAt: meetings.endedAt })
          .from(meetings)
          .where(eq(meetings.id, t.meetingId));
        const withdrawn = await request(
          'POST',
          '/api/v1/users/me/recording-consent',
          t.owner.token,
          {
            decision: 'withdrawn',
            decidedAt: new Date(ended!.endedAt!.getTime() - 1).toISOString(),
          },
          randomUUID(),
        );
        expect(withdrawn.status).toBe(201);
        const [row] = await db()
          .select({ state: participants.consentState })
          .from(participants)
          .where(eq(participants.id, t.a.participantId));
        expect(row?.state).toBe('withdrawn');
        // The job that began before it finishes with the audio it froze.
        for (const sequence of [0, 1]) {
          const response = await audio(
            t.jobId,
            t.a.sessionId,
            sequence,
            t.lease,
          );
          expect(response.status).toBe(200);
          expect(response.buffer.equals(t.a.bytes[sequence]!)).toBe(true);
        }
        expect((await jobRow(t.jobId)).internalWithdrawals).toEqual([]);
        // The accounts are shared by every test here, and joining needs the
        // account's consent (FEAT-03): give it again.
        expect(
          (
            await request(
              'POST',
              '/api/v1/users/me/recording-consent',
              t.owner.token,
              {
                decision: 'granted',
                noticeVersion: currentAgreements.recordingVersion,
              },
              randomUUID(),
            )
          ).status,
        ).toBe(201);
      });

      it('stops a read that a withdrawal overtakes before the bytes are sent', async () => {
        const t = await running(2, 1);
        const verified = gate();
        const paused = gate();
        gates.afterVerify = async () => {
          paused.open();
          await verified.opened;
        };
        const read = audio(t.jobId, t.a.sessionId, 0, t.lease);
        await paused.opened;
        // The bytes are verified in memory. The withdrawal commits now.
        await legacyWithdraw(t.a.participantId);
        verified.open();
        const response = await read;
        expect(response.status).toBe(409);
        expect(response.body.code).toBe('consent_withdrawn');
        expect(response.buffer.includes(t.a.bytes[0]!)).toBe(false);
        expect((await jobRow(t.jobId)).internalWithdrawals).toHaveLength(1);
      });

      it('waits for a withdrawal that holds the participant and then refuses', async () => {
        const t = await running(2, 1);
        const lockerUrl = new URL(databaseUrl!);
        lockerUrl.pathname = `/${databaseName}`;
        const locker = new Client({ connectionString: lockerUrl.href });
        await locker.connect();
        try {
          await locker.query('BEGIN');
          await locker.query(
            'SELECT id FROM participants WHERE id = $1 FOR UPDATE',
            [t.a.participantId],
          );
          let settled = false;
          const read = audio(t.jobId, t.a.sessionId, 0, t.lease).then((r) => {
            settled = true;
            return r;
          });
          await new Promise((resolve) => setTimeout(resolve, 600));
          // The read waits for the participant lock instead of reading around it.
          expect(settled).toBe(false);
          // What a withdrawal made in the meeting does under that lock: the
          // state and the quarantine. Since ADR 037 the quarantine is what
          // refuses the read; the state alone no longer does.
          await locker.query(
            "UPDATE participants SET consent_state = 'withdrawn' WHERE id = $1",
            [t.a.participantId],
          );
          await locker.query(
            "UPDATE recording_sessions SET status = 'quarantined' WHERE participant_id = $1",
            [t.a.participantId],
          );
          await locker.query('COMMIT');
          const response = await read;
          expect(response.status).toBe(409);
          expect(response.body.code).toBe('consent_withdrawn');
        } finally {
          await locker.query('ROLLBACK').catch(() => undefined);
          await locker.end();
        }
      });

      it('answers 503 with Retry-After when the participant lock outlasts lock_timeout, then recovers', async () => {
        const t = await running(2, 1);
        const jobBefore = await jobRow(t.jobId);
        const lockerUrl = new URL(databaseUrl!);
        lockerUrl.pathname = `/${databaseName}`;
        const locker = new Client({ connectionString: lockerUrl.href });
        await locker.connect();
        try {
          await locker.query('BEGIN');
          await locker.query(
            'SELECT id FROM participants WHERE id = $1 FOR UPDATE',
            [t.a.participantId],
          );
          // lock_timeout is 5 s inside the read, so this takes about 5 s.
          const started = Date.now();
          const response = await audio(t.jobId, t.a.sessionId, 0, t.lease);
          const waited = Date.now() - started;
          expect(waited).toBeGreaterThanOrEqual(4_500);
          expect(response.status).toBe(503);
          expect(response.body.code).toBe('processing_unavailable');
          expect(response.headers.get('retry-after')).toBe('2');
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(response.buffer.includes(t.a.bytes[0]!)).toBe(false);
        } finally {
          await locker.query('ROLLBACK').catch(() => undefined);
          await locker.end();
        }
        // The job is untouched and the next read, with the lock gone, is served.
        const jobAfter = await jobRow(t.jobId);
        expect(jobAfter.status).toBe(jobBefore.status);
        expect(jobAfter.leaseOwner).toBe(jobBefore.leaseOwner);
        expect(jobAfter.leaseUntil).toEqual(jobBefore.leaseUntil);
        expect(jobAfter.errorCode).toBeNull();
        const retry = await audio(t.jobId, t.a.sessionId, 0, t.lease);
        expect(retry.status).toBe(200);
        expect(retry.buffer.equals(t.a.bytes[0]!)).toBe(true);
      }, 30_000);

      it('answers 503 with Retry-After for a statement timeout, and frees the read slot', async () => {
        const t = await running(2, 1);
        // A real statement_timeout (10 s) cannot be reached here: a lock wait
        // ends first, at lock_timeout. So the hook raises the error PostgreSQL
        // raises (query_canceled, 57014) wrapped the way the driver wraps it.
        gates.afterVerify = () =>
          Promise.reject(
            Object.assign(new Error('Failed query'), {
              cause: Object.assign(
                new Error('canceling statement due to statement timeout'),
                { code: '57014' },
              ),
            }),
          );
        // More failures than read slots: a leaked slot would turn one into 429.
        for (let i = 0; i < 4; i++) {
          const response = await audio(t.jobId, t.a.sessionId, 0, t.lease);
          expect(response.status).toBe(503);
          expect(response.body.code).toBe('processing_unavailable');
          expect(response.headers.get('retry-after')).toBe('2');
          expect(response.buffer.includes(t.a.bytes[0]!)).toBe(false);
        }
        delete gates.afterVerify;
        expect((await audio(t.jobId, t.a.sessionId, 0, t.lease)).status).toBe(
          200,
        );
      });

      it('can still send a chunk authorized just before a withdrawal commits (the residual window)', async () => {
        const t = await running(2, 1);
        const paused = gate();
        const release = gate();
        gates.afterRecheck = async () => {
          paused.open();
          await release.opened;
        };
        const read = audio(t.jobId, t.a.sessionId, 0, t.lease);
        await paused.opened;
        // The second check has passed. A withdrawal now commits.
        await legacyWithdraw(t.a.participantId);
        release.open();
        const response = await read;
        // This is the documented residual window: nothing can recall the bytes
        // that the last check authorized.
        expect(response.status).toBe(200);
        expect(response.buffer.equals(t.a.bytes[0]!)).toBe(true);
        // The very next read is refused.
        const next = await audio(t.jobId, t.a.sessionId, 1, t.lease);
        expect(next.status).toBe(409);
        expect(next.body.code).toBe('consent_withdrawn');
      });
    });

    // ---------------------------------------------------------------------
    describe('a missing or damaged file', () => {
      it('answers 503, keeps the receipt and the file, and never sends the bytes', async () => {
        const t = await running(3, 1);
        const damaged = await fileOf(t.a.sessionId, 0);
        const original = await readFile(damaged);
        const flipped = Buffer.from(original);
        flipped[flipped.length - 1] = flipped[flipped.length - 1]! ^ 0xff;
        await writeFile(damaged, flipped, { mode: 0o600 });
        const tampered = await audio(t.jobId, t.a.sessionId, 0, t.lease);
        expect(tampered.status).toBe(503);
        expect(tampered.body.code).toBe('audio_chunk_unavailable');
        expect(tampered.buffer.includes(flipped)).toBe(false);

        // A shorter file fails the length check.
        const short = await fileOf(t.a.sessionId, 1);
        const shortBytes = await readFile(short);
        await writeFile(short, shortBytes.subarray(0, shortBytes.length - 3), {
          mode: 0o600,
        });
        expect((await audio(t.jobId, t.a.sessionId, 1, t.lease)).status).toBe(
          503,
        );

        // A missing file too.
        const gone = await fileOf(t.a.sessionId, 2);
        await unlink(gone);
        const missing = await audio(t.jobId, t.a.sessionId, 2, t.lease);
        expect(missing.status).toBe(503);
        expect(missing.body.code).toBe('audio_chunk_unavailable');

        // The receipts and the damaged file stay (ADR 018).
        const receipts = await db()
          .select()
          .from(audioChunks)
          .where(eq(audioChunks.sessionId, t.a.sessionId));
        expect(receipts).toHaveLength(3);
        expect((await stat(damaged)).size).toBe(flipped.length);
        // The read changed nothing, so the job is still running.
        expect((await jobRow(t.jobId)).status).toBe('queued');
        // The other participant is unaffected.
        expect((await audio(t.jobId, t.b.sessionId, 0, t.lease)).status).toBe(
          200,
        );
        // Restoring the bytes makes the chunk readable again.
        await writeFile(damaged, original, { mode: 0o600 });
        expect((await audio(t.jobId, t.a.sessionId, 0, t.lease)).status).toBe(
          200,
        );
      });

      it('leaves no file behind and reads no directory it was not asked about', async () => {
        const t = await running(1, 1);
        const [identity] = await db().select().from(audioStorageIdentity);
        const directory = joinPath(audioRoot, identity!.namespace);
        const before = (await readdir(directory)).sort();
        await audio(t.jobId, t.a.sessionId, 0, t.lease);
        await audio(t.jobId, t.a.sessionId, 5, t.lease);
        expect((await readdir(directory)).sort()).toEqual(before);
      });
    });

    // ---------------------------------------------------------------------
    describe('the read limit', () => {
      it('answers 429 with Retry-After when the read slots are full, and leaves the upload slot alone', async () => {
        const t = await running(2, 1);
        // An open, unsealed session of another participant takes an upload.
        const spare = await team();
        const [open1] = [await open(spare.meetingId, spare.owner)];
        await new Promise((resolve) => setTimeout(resolve, 500));

        let entered = 0;
        const hold = gate();
        const full = gate();
        gates.afterVerify = async () => {
          entered += 1;
          if (entered === 2) full.open();
          await hold.opened;
        };
        const first = audio(t.jobId, t.a.sessionId, 0, t.lease);
        const second = audio(t.jobId, t.a.sessionId, 1, t.lease);
        await full.opened;
        // Two reads are in flight. The third has no slot.
        const busy = await audio(t.jobId, t.b.sessionId, 0, t.lease);
        expect(busy.status).toBe(429);
        expect(busy.body.code).toBe('audio_read_busy');
        expect(busy.headers.get('retry-after')).toBe('1');
        expect(entered).toBe(2);
        // The single upload slot is free, so an upload goes through meanwhile.
        const uploaded = await putChunk(
          open1.sessionId,
          spare.owner,
          0,
          tone(0, 3),
        );
        expect(uploaded.status).toBe(201);
        hold.open();
        const settled = await Promise.all([first, second]);
        expect(settled.map((r) => r.status)).toEqual([200, 200]);
        // The slots are free again once the responses are done.
        gates.afterVerify = async () => undefined;
        for (let attempt = 0; attempt < 20; attempt++) {
          const again = await audio(t.jobId, t.b.sessionId, 0, t.lease);
          if (again.status === 200) return;
          expect(again.status).toBe(429);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error('The read slots were not released.');
      });

      it('counts reads separately from uploads', () => {
        const reads = createReadAdmission(2);
        const a = reads.tryAcquire();
        const b = reads.tryAcquire();
        expect(a && b).toBeTruthy();
        expect(reads.tryAcquire()).toBeUndefined();
        a!();
        a!(); // releasing twice does not free a second slot
        expect(reads.active).toBe(1);
        expect(reads.tryAcquire()).toBeTypeOf('function');
        expect(reads.tryAcquire()).toBeUndefined();
        b!();
      });
    });
  },
);
