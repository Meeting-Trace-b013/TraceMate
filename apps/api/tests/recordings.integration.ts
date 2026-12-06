import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type {
  AudioChunkMetadata,
  AuthSession,
  ConsentRecord,
  Meeting,
  MeetingParticipant,
  RecordingSession,
  RecordingSessionCreate,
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
  vi,
} from 'vitest';
import { readApiConfig } from '../src/config/environment.js';
import { applyMigrations, migrationsFolder } from '../src/db/migrations.js';
import {
  audioChunks,
  consentRecords,
  meetings,
  participants,
  recordingSessions,
} from '../src/db/schema.js';
import { buildServer } from '../src/server.js';

const exec = promisify(execFile);
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const jwt = randomBytes(32).toString('base64url');
const digest = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
const noticeVersion = 'recording-v1';

describe('recording and FLAC intake over HTTP and PostgreSQL', () => {
  let app: ReturnType<typeof buildServer>;
  let origin: string;
  let databaseName: string;
  let root: string;
  let fixturesPath: string;
  let flac: Buffer;
  let alternateFlac: Buffer;
  let stereo: Buffer;
  let wrongRate: Buffer;
  let tooLong: Buffer;
  let maxDuration: Buffer;
  let fractionalMilliseconds: Buffer;

  async function fixture(
    name: string,
    duration: string,
    rate = '16000',
    channels = '1',
    tone = '440',
  ) {
    const path = join(fixturesPath, name + '.flac');
    await exec('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      `sine=frequency=${tone}:sample_rate=${rate}:duration=${duration}`,
      '-ac',
      channels,
      '-c:a',
      'flac',
      path,
    ]);
    return readFile(path);
  }

  function config(storage = root) {
    const url = new URL(databaseUrl!);
    url.pathname = '/' + databaseName;
    return readApiConfig({
      DATABASE_URL: url.href,
      JWT_SECRET: jwt,
      API_LOG_LEVEL: 'silent',
      API_AUDIO_STORAGE_DIRECTORY: storage,
    });
  }

  async function start() {
    app = buildServer(config());
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  }

  const db = () => app.database!;

  beforeAll(async () => {
    await admin.connect();
    fixturesPath = await mkdtemp(join(tmpdir(), 'tracemate-flac-fixtures-'));
    [
      flac,
      alternateFlac,
      stereo,
      wrongRate,
      tooLong,
      maxDuration,
      fractionalMilliseconds,
    ] = await Promise.all([
      fixture('voice-a', '0.100'),
      fixture('voice-b', '0.100', '16000', '1', '540'),
      fixture('stereo', '0.100', '16000', '2'),
      fixture('rate', '0.100', '44100'),
      fixture('too-long', '30.001'),
      fixture('at-limit', '30'),
      fixture('fractional', '0.0015'),
    ]);
  });

  afterAll(async () => {
    try {
      await admin.end();
    } finally {
      if (fixturesPath)
        await rm(fixturesPath, { recursive: true, force: true });
    }
  });

  beforeEach(async () => {
    databaseName = `tracemate_audio_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    root = await mkdtemp(join(tmpdir(), 'tracemate-audio-'));
    await applyMigrations(config().database!);
    await start();
  });

  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      try {
        await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  });

  async function request<T>(
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const binary = Buffer.isBuffer(body);
    const response = await fetch(origin + '/api/v1' + path, {
      method,
      signal: AbortSignal.timeout(10_000),
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(binary
          ? { 'content-type': 'application/octet-stream' }
          : body === undefined
            ? {}
            : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: binary
        ? new Uint8Array(body)
        : body === undefined
          ? undefined
          : JSON.stringify(body),
    });
    return {
      status: response.status,
      headers: response.headers,
      body: (await response.json()) as T,
    };
  }

  function keyed(key = randomUUID()) {
    return { 'idempotency-key': key };
  }

  async function account() {
    const input = {
      email: randomUUID() + '@example.test',
      password: 'Disposable recording password',
      displayName: 'Test participant',
    };
    expect(
      (await request('POST', '/auth/accounts', undefined, input)).status,
    ).toBe(201);
    const login = await request<AuthSession>(
      'POST',
      '/auth/sessions',
      undefined,
      { email: input.email, password: input.password },
    );
    expect(login.status).toBe(201);
    return {
      token: login.body.accessToken,
      userId: login.body.user.id,
      email: input.email,
    };
  }

  async function liveMeeting(token: string) {
    const project = await request<{ id: string }>(
      'POST',
      '/projects',
      token,
      { name: 'Audio tests' },
      keyed(),
    );
    const result = await request<Meeting>(
      'POST',
      `/projects/${project.body.id}/meetings`,
      token,
      { title: 'Audio intake', startsAt: '2026-03-02T12:00:00Z' },
      keyed(),
    );
    expect(result.status).toBe(201);
    expect(
      (
        await request('PATCH', '/meetings/' + result.body.id, token, {
          status: 'in_progress',
        })
      ).status,
    ).toBe(200);
    return { projectId: project.body.id, id: result.body.id };
  }

  async function attend(meetingId: string, token: string) {
    const response = await request<MeetingParticipant>(
      'PUT',
      `/meetings/${meetingId}/participants/me`,
      token,
      { conferenceApp: 'teams' },
    );
    expect(response.status).toBe(201);
    return response.body.id;
  }

  const decide = (
    participantId: string,
    token: string,
    decision: string,
    key = randomUUID(),
  ) =>
    request<ConsentRecord>(
      'POST',
      `/participants/${participantId}/consents`,
      token,
      { decision, noticeVersion },
      keyed(key),
    );

  function recordingInput(
    consentId: string,
    startedAt = new Date().toISOString(),
  ): RecordingSessionCreate {
    return {
      consentId,
      startedAt,
      clockUncertaintyMs: 0,
      mediaType: 'audio/flac',
      channelCount: 1,
      sampleRateHz: 16000,
      muteMode: 'default',
    };
  }

  const openSession = (
    participantId: string,
    token: string | undefined,
    input: RecordingSessionCreate,
    key = randomUUID(),
  ) =>
    request<RecordingSession>(
      'POST',
      `/participants/${participantId}/recording-sessions`,
      token,
      input,
      keyed(key),
    );

  async function setReady() {
    const owner = await account();
    const meeting = await liveMeeting(owner.token);
    const participantId = await attend(meeting.id, owner.token);
    const grant = await decide(participantId, owner.token, 'granted');
    expect(grant.status).toBe(201);

    // Move capture timing away from the wall clock so immediate uploads remain deterministic.
    // Seed the earlier grant directly in this disposable database without mutating history.
    const startedAt = new Date(Date.now() - 120_000);
    await db()
      .update(meetings)
      .set({ startedAt })
      .where(eq(meetings.id, meeting.id));
    const [backdated] = await db()
      .insert(consentRecords)
      .values({
        participantId,
        eventNumber: 2,
        decision: 'granted',
        noticeVersion,
        recordedAt: startedAt,
      })
      .returning();
    await db()
      .update(participants)
      .set({ consentEventNumber: 2 })
      .where(eq(participants.id, participantId));
    const input = recordingInput(backdated!.id, startedAt.toISOString());
    const key = randomUUID();
    const opened = await openSession(participantId, owner.token, input, key);
    expect(opened.status).toBe(201);
    return { owner, meeting, participantId, input, key, session: opened.body };
  }

  function upload(
    sessionId: string,
    sequence: number,
    token: string | undefined,
    bytes = flac,
    overrides: Record<string, string> = {},
  ) {
    return request<AudioChunkMetadata>(
      'PUT',
      `/recording-sessions/${sessionId}/chunks/${sequence}`,
      token,
      bytes,
      {
        'x-chunk-start-ms': '0',
        'x-chunk-duration-ms': '100',
        'x-chunk-sha256': digest(bytes),
        ...overrides,
      },
    );
  }

  async function namespace() {
    const entries = await readdir(root);
    expect(entries).toHaveLength(1);
    return join(root, entries[0]!);
  }

  it('opens an owned session once and stores immutable concurrent receipts for independent tracks', async () => {
    const ready = await setReady();
    const { owner, session, meeting, participantId, input, key } = ready;
    const retry = await openSession(
      participantId.toUpperCase(),
      owner.token,
      { ...input, consentId: input.consentId.toUpperCase() },
      key,
    );
    expect(retry).toMatchObject({ status: 201, body: session });
    expect(
      (
        await openSession(
          participantId,
          owner.token,
          { ...input, muteMode: 'strict' },
          key,
        )
      ).status,
    ).toBe(409);
    expect((await openSession(participantId, owner.token, input)).status).toBe(
      409,
    );

    const responses = await Promise.all(
      Array.from({ length: 3 }, () => upload(session.id, 0, owner.token)),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([
      200, 200, 201,
    ]);
    for (const result of responses) {
      expect(result.body).toEqual(responses[0]!.body);
      expect(result.headers.get('cache-control')).toBe('no-store');
    }
    expect(responses[0]!.body).toMatchObject({
      sessionId: session.id,
      sequence: 0,
      byteLength: flac.length,
      sha256: digest(flac),
    });
    expect(
      (await upload(session.id.toUpperCase(), 0, owner.token)).status,
    ).toBe(200);
    expect(
      (await upload(session.id, 0, owner.token, alternateFlac)).status,
    ).toBe(409);
    expect(
      (
        await upload(session.id, 0, owner.token, flac, {
          'x-chunk-start-ms': '1',
        })
      ).status,
    ).toBe(409);
    const [row] = await db().select().from(audioChunks);
    expect(
      await readFile(join(await namespace(), row!.storageKey + '.flac')),
    ).toEqual(flac);

    const member = await account();
    const added = await request(
      'POST',
      `/projects/${meeting.projectId}/members`,
      owner.token,
      { email: member.email, roleKey: 'member' },
      keyed(),
    );
    expect(added.status).toBe(201);
    const theirParticipant = await attend(meeting.id, member.token);
    const theirGrant = await decide(theirParticipant, member.token, 'granted');
    const theirInput = recordingInput(theirGrant.body.id);
    const other = await openSession(theirParticipant, member.token, theirInput);
    expect(other.status).toBe(201);
    expect(other.body.id).not.toBe(session.id);
    expect(
      (
        await upload(other.body.id, 0, member.token, fractionalMilliseconds, {
          'x-chunk-duration-ms': '2',
        })
      ).status,
    ).toBe(201);
    expect((await upload(session.id, 0, member.token)).status).toBe(404);
    expect((await upload(other.body.id, 0, owner.token)).status).toBe(404);
    expect(
      (await openSession(theirParticipant, owner.token, theirInput)).status,
    ).toBe(404);
    expect(await db().select().from(audioChunks)).toHaveLength(2);
  });

  it('checks byte limit, decoded duration, PCM format, CRC and checksum independently', async () => {
    const { owner, session } = await setReady();
    const corrupted = Buffer.from(flac);
    corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1]! ^ 1;
    const incorrectMd5 = Buffer.from(flac);
    incorrectMd5[26] = incorrectMd5[26]! ^ 1;
    const invalid = [
      wrongRate,
      stereo,
      corrupted,
      incorrectMd5,
      flac.subarray(0, -8),
      Buffer.concat([flac, Buffer.from('not a FLAC frame')]),
      Buffer.from('not a FLAC stream'),
    ];
    for (const bytes of invalid) {
      expect((await upload(session.id, 0, owner.token, bytes)).status).toBe(
        422,
      );
    }
    expect(
      (
        await upload(session.id, 0, owner.token, flac, {
          'x-chunk-sha256': '0'.repeat(64),
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await upload(session.id, 0, owner.token, flac, {
          'x-chunk-duration-ms': '99',
        })
      ).status,
    ).toBe(422);
    expect(tooLong.length).toBeLessThan(2 * 1024 * 1024);
    expect(
      (
        await upload(session.id, 0, owner.token, tooLong, {
          'x-chunk-duration-ms': '30001',
        })
      ).status,
    ).toBe(422);
    const unknownLength = Buffer.from(tooLong);
    unknownLength[21] = unknownLength[21]! & 0xf0;
    unknownLength.fill(0, 22, 26);
    expect(
      (
        await upload(session.id, 0, owner.token, unknownLength, {
          'x-chunk-duration-ms': '30000',
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await upload(
          session.id,
          0,
          owner.token,
          Buffer.alloc(2 * 1024 * 1024 + 1),
        )
      ).status,
    ).toBe(413);
    expect(
      (
        await upload(session.id, 0, owner.token, flac, {
          'content-type': 'audio/flac',
        })
      ).status,
    ).toBe(415);
    expect(await db().select().from(audioChunks)).toHaveLength(0);
    expect(
      (
        await upload(session.id, 0, owner.token, maxDuration, {
          'x-chunk-duration-ms': '30000',
        })
      ).status,
    ).toBe(201);
  });

  it('requires authenticated ownership and current consent without exposing other projects', async () => {
    const { owner, meeting, participantId, session, input } = await setReady();
    const outsider = await account();
    expect((await openSession(participantId, undefined, input)).status).toBe(
      401,
    );
    expect(
      (await openSession(participantId, outsider.token, input)).status,
    ).toBe(404);
    expect((await upload(session.id, 0, undefined)).status).toBe(401);
    expect((await upload(session.id, 0, 'invalid')).status).toBe(401);
    expect((await upload(session.id, 0, outsider.token)).status).toBe(404);
    const otherMeeting = await liveMeeting(outsider.token);
    const otherParticipant = await attend(otherMeeting.id, outsider.token);
    expect(
      (await openSession(otherParticipant, outsider.token, input)).status,
    ).toBe(403);
    await decide(otherParticipant, outsider.token, 'declined');
    expect(
      (await openSession(otherParticipant, outsider.token, input)).status,
    ).toBe(403);
    await decide(participantId, owner.token, 'declined');
    expect((await upload(session.id, 0, owner.token)).status).toBe(403);
    expect((await openSession(participantId, owner.token, input)).status).toBe(
      403,
    );
    const grantAgain = await decide(participantId, owner.token, 'granted');
    expect(grantAgain.status).toBe(201);
    expect((await upload(session.id, 0, owner.token)).status).toBe(403);
    expect(
      (await request('GET', `/meetings/${meeting.id}`, outsider.token)).status,
    ).toBe(404);
  });

  it('serializes withdrawal with uploads, quarantines committed audio, and blocks all retries after restart', async () => {
    const { owner, participantId, session, input, key } = await setReady();
    const first = await upload(session.id, 0, owner.token);
    expect(first.status).toBe(201);
    const [withdrawal, competing] = await Promise.all([
      decide(participantId, owner.token, 'withdrawn'),
      upload(session.id, 1, owner.token),
    ]);
    expect(withdrawal.status).toBe(201);
    expect([201, 403]).toContain(competing.status);
    expect(await db().select().from(recordingSessions)).toMatchObject([
      { status: 'quarantined' },
    ]);
    expect(await db().select().from(audioChunks)).toHaveLength(
      competing.status === 201 ? 2 : 1,
    );
    const retained = await readdir(await namespace());
    expect(retained).toHaveLength(competing.status === 201 ? 2 : 1);
    await app.close();
    await start();
    expect(await readdir(await namespace())).toEqual(retained);
    expect((await upload(session.id, 0, owner.token)).status).toBe(403);
    expect((await upload(session.id, 2, owner.token)).status).toBe(403);
    expect(
      (await openSession(participantId, owner.token, input, key)).status,
    ).toBe(403);
    expect(
      (
        await request(
          'GET',
          `/recording-sessions/${session.id}/chunks/0`,
          owner.token,
        )
      ).status,
    ).toBe(404);
  });

  it('checks the server cutoff and reported meeting and consent bounds', async () => {
    const { owner, meeting, input, session } = await setReady();
    const tooFar = { 'x-chunk-start-ms': '9007199254740800' };
    expect(
      (await upload(session.id, 0, owner.token, flac, tooFar)).status,
    ).toBe(422);
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const [grant] = await db()
      .insert(consentRecords)
      .values({
        participantId: session.participantId,
        eventNumber: 3,
        decision: 'granted',
        noticeVersion,
        recordedAt: old,
      })
      .returning();
    await db()
      .update(participants)
      .set({ consentEventNumber: 3 })
      .where(eq(participants.id, session.participantId));
    await db()
      .update(meetings)
      .set({ startedAt: old })
      .where(eq(meetings.id, meeting.id));
    await db()
      .update(recordingSessions)
      .set({ startedAt: old, consentId: grant!.id })
      .where(eq(recordingSessions.id, session.id));
    const end = Date.now() - 24 * 60 * 60 * 1_000 + 2_000;
    await db()
      .update(meetings)
      .set({ status: 'ended', endedAt: new Date(end) })
      .where(eq(meetings.id, meeting.id));
    expect((await upload(session.id, 0, owner.token)).status).toBe(201);
    const lastOffset = end - old.getTime() - 100;
    expect(
      (
        await upload(session.id, 1, owner.token, flac, {
          'x-chunk-start-ms': String(lastOffset),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await upload(session.id, 2, owner.token, flac, {
          'x-chunk-start-ms': String(lastOffset + 1),
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await openSession(session.participantId, owner.token, {
          ...input,
          consentId: grant!.id,
        })
      ).status,
    ).toBe(409);
    await db()
      .update(meetings)
      .set({ endedAt: new Date(end - 5_000) })
      .where(eq(meetings.id, meeting.id));
    expect((await upload(session.id, 0, owner.token)).status).toBe(409);
    expect((await upload(session.id, 2, owner.token)).status).toBe(409);
  });

  it('detects missing and corrupted committed files without issuing a successful receipt', async () => {
    const { owner, session } = await setReady();
    const original = await upload(session.id, 0, owner.token);
    const [receipt] = await db().select().from(audioChunks);
    const file = join(await namespace(), receipt!.storageKey + '.flac');
    await writeFile(file, Buffer.alloc(flac.length));
    expect((await upload(session.id, 0, owner.token)).status).toBe(503);
    await rm(file);
    await app.close();
    await start();
    expect((await upload(session.id, 0, owner.token)).status).toBe(503);
    expect(await db().select().from(audioChunks)).toHaveLength(1);
    await writeFile(file, flac, { mode: 0o600 });
    const recovered = await upload(session.id, 0, owner.token);
    expect(recovered).toMatchObject({ status: 200, body: original.body });
  });

  it('fails on storage errors and permits a later safe retry', async () => {
    const { owner, session } = await setReady();
    const path = await namespace();
    await rename(path, path + '-offline');
    expect((await upload(session.id, 0, owner.token)).status).toBe(503);
    expect(await db().select().from(audioChunks)).toHaveLength(0);
    await rename(path + '-offline', path);
    expect((await upload(session.id, 0, owner.token)).status).toBe(201);
  });

  it('reconciles files left before a failed receipt commit and preserves committed audio after restart', async () => {
    const { owner, session } = await setReady();
    const first = await upload(session.id, 0, owner.token);
    expect(first.status).toBe(201);
    await db().execute(sql`
      CREATE FUNCTION test_fail_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'test commit failure'; END; $$;
      CREATE CONSTRAINT TRIGGER test_fail_receipt AFTER INSERT ON audio_chunks
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.sequence > 0)
      EXECUTE FUNCTION test_fail_receipt();
    `);
    expect((await upload(session.id, 1, owner.token)).status).toBe(503);
    expect(await db().select().from(audioChunks)).toHaveLength(1);
    const path = await namespace();
    expect(await readdir(path)).toHaveLength(2);
    await writeFile(
      join(path, randomUUID() + '.tmp'),
      Buffer.from('interrupted write'),
      { mode: 0o600 },
    );
    await db().execute(sql`DROP TRIGGER test_fail_receipt ON audio_chunks`);
    await app.close();
    await start();
    expect(await readdir(path)).toHaveLength(1);
    expect(await upload(session.id, 0, owner.token)).toMatchObject({
      status: 200,
      body: first.body,
    });
    expect((await upload(session.id, 1, owner.token)).status).toBe(201);
  });

  it('coordinates startup reconciliation with a file whose receipt is still in progress', async () => {
    const { owner, session } = await setReady();
    const path = await namespace();
    const blocker = new Client({
      connectionString: config().database!.connectionString,
    });
    const restarting = buildServer(config());
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE audio_chunks IN SHARE MODE');
      const pendingUpload = upload(session.id, 0, owner.token);
      await vi.waitFor(async () => expect(await readdir(path)).toHaveLength(1));
      const pendingRestart = restarting.ready();
      await vi.waitFor(async () => {
        const result = await admin.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event = 'advisory'",
          [databaseName],
        );
        expect(result.rowCount).toBe(1);
      });
      await blocker.query('COMMIT');
      expect((await pendingUpload).status).toBe(201);
      await pendingRestart;
      expect(await readdir(path)).toHaveLength(1);
      expect((await upload(session.id, 0, owner.token)).status).toBe(200);
    } finally {
      await blocker.end();
      await restarting.close();
    }
  });

  it('accepts a retry after an interrupted request without creating an incomplete receipt', async () => {
    const { owner, session } = await setReady();
    await new Promise<void>((resolve, reject) => {
      const upload = httpRequest(
        origin + `/api/v1/recording-sessions/${session.id}/chunks/0`,
        {
          method: 'PUT',
          headers: {
            authorization: 'Bearer ' + owner.token,
            'content-type': 'application/octet-stream',
            'content-length': flac.length,
            'x-chunk-start-ms': 0,
            'x-chunk-duration-ms': 100,
            'x-chunk-sha256': digest(flac),
          },
        },
      );
      upload.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ECONNRESET') resolve();
        else reject(error);
      });
      upload.write(flac.subarray(0, 128), () => upload.destroy());
    });
    expect(await db().select().from(audioChunks)).toHaveLength(0);
    expect((await upload(session.id, 0, owner.token)).status).toBe(201);
  });

  it('upgrades a populated Task 2.4 schema and replays the intake migration', async () => {
    await app.close();
    await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    const legacy = await mkdtemp(join(tmpdir(), 'tracemate-pre-audio-'));
    try {
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const entries = journal.entries.slice(0, 4);
      await mkdir(join(legacy, 'meta'));
      await writeFile(
        join(legacy, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries }),
      );
      for (const { tag } of entries)
        await copyFile(
          join(migrationsFolder, tag + '.sql'),
          join(legacy, tag + '.sql'),
        );
      await applyMigrations(config().database!, legacy);
      await start();
      const owner = await account();
      const meeting = await liveMeeting(owner.token);
      const participantId = await attend(meeting.id, owner.token);
      const grant = await decide(participantId, owner.token, 'granted');
      expect(grant.status).toBe(201);
      await app.close();
      await applyMigrations(config().database!);
      await applyMigrations(config().database!);
      await start();
      expect(await db().select().from(consentRecords)).toMatchObject([
        { id: grant.body.id },
      ]);
      expect(
        (
          await openSession(
            participantId,
            owner.token,
            recordingInput(grant.body.id),
          )
        ).status,
      ).toBe(201);
    } finally {
      await rm(legacy, { recursive: true, force: true });
    }
  });
});
