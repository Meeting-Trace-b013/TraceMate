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
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type {
  AudioChunkMetadata,
  AuthSession,
  Meeting,
  MeetingParticipant,
  OwnAttendance,
  OwnParticipant,
  MeetingRecordingCoverage,
  RecordingEvidence,
  RecordingSession,
  RecordingSessionCreate,
  RecordingStatus,
} from '@tracemate/contracts';
import { encodeFlac } from '@tracemate/shared';
import { hash } from 'bcrypt';
import { and, desc, eq, sql } from 'drizzle-orm';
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
  attendanceIntervals,
  audioChunks,
  audioStorageIdentity,
  consentRecords,
  meetings,
  meetingRecordingWindows,
  participants,
  projectMembers,
  recordingSessions,
  users,
} from '../src/db/schema.js';
import { storageIdentityFile } from '../src/modules/recordings/storage.js';
import { buildServer } from '../src/server.js';
import { currentAgreements } from './agreements.js';
import { audioVolumeSupported } from './platform.js';

const exec = promisify(execFile);
const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const jwt = randomBytes(32).toString('base64url');
const digest = (bytes: Buffer) =>
  createHash('sha256').update(bytes).digest('hex');
const noticeVersion = 'recording-v1';
const accountNotice = currentAgreements.recordingVersion;

describe.skipIf(!audioVolumeSupported)(
  'recording and FLAC intake over HTTP and PostgreSQL',
  () => {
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

    function config(storage = root, overrides: NodeJS.ProcessEnv = {}) {
      const url = new URL(databaseUrl!);
      url.pathname = '/' + databaseName;
      return readApiConfig({
        DATABASE_URL: url.href,
        JWT_SECRET: jwt,
        API_LOG_LEVEL: 'silent',
        API_AUDIO_STORAGE_DIRECTORY: storage,
        ...overrides,
      });
    }

    async function start(overrides: NodeJS.ProcessEnv = {}) {
      app = buildServer(config(root, overrides));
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
      olderSchema = false;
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
        body: (response.status === 204 ? null : await response.json()) as T,
      };
    }

    function keyed(key = randomUUID()) {
      return { 'idempotency-key': key };
    }

    // True while the database holds an older schema. Registration writes the
    // policy tables of migration 0014, which an older schema does not have, so
    // such a database gets its account row directly, as it had one before.
    let olderSchema = false;

    async function account() {
      const input = {
        email: randomUUID() + '@example.test',
        password: 'Disposable recording password',
        displayName: 'Test participant',
        agreements: currentAgreements,
      };
      if (olderSchema) {
        await db()
          .insert(users)
          .values({
            email: input.email,
            displayName: input.displayName,
            passwordHash: await hash(input.password, 4),
          });
      } else {
        expect(
          (await request('POST', '/auth/accounts', undefined, input)).status,
        ).toBe(201);
      }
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

    async function liveMeeting(token: string, legacyUserId?: string) {
      if (legacyUserId) {
        const projectId = randomUUID();
        const id = randomUUID();
        await db().transaction(async (tx) => {
          await tx.execute(
            sql`insert into projects (id, name) values (${projectId}, 'Audio tests')`,
          );
          await tx.execute(sql`insert into project_members (project_id, user_id, role_key)
            values (${projectId}, ${legacyUserId}, 'owner')`);
          await tx.execute(sql`insert into meetings (id, project_id, title, starts_at, started_at, status)
            values (${id}, ${projectId}, 'Audio intake', now(), now(), 'in_progress')`);
        });
        return { projectId, id };
      }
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
      expect(
        (
          await request(
            'PUT',
            '/meetings/' + result.body.id + '/recording',
            token,
            { recording: true },
          )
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

    /**
     * Attendance written straight into an older schema. Joining reads the
     * account's consent (ADR 037), whose tables that schema does not have yet.
     */
    async function seedAttendance(
      meeting: { id: string; projectId: string },
      userId: string,
    ) {
      const { rows } = await db().execute<{ id: string }>(
        sql`INSERT INTO participants (meeting_id, project_id, user_id, conference_app)
          VALUES (${meeting.id}, ${meeting.projectId}, ${userId}, 'teams')
          RETURNING id`,
      );
      return rows[0]!.id;
    }

    // Consent is given and withdrawn in Settings, for the account (ADR 037).
    // Joining a live meeting with it copies a grant into the attendance.
    const changeConsent = (token: string, body: unknown, key = randomUUID()) =>
      request<{ state: string }>(
        'POST',
        '/users/me/recording-consent',
        token,
        body,
        keyed(key),
      );
    const regrant = { decision: 'granted', noticeVersion: accountNotice };
    const withdrawal = { decision: 'withdrawn' };

    /** The attendance's latest grant: the one a recording names. */
    async function latestGrant(participantId: string) {
      const [grant] = await db()
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.participantId, participantId))
        .orderBy(desc(consentRecords.eventNumber))
        .limit(1);
      expect(grant?.decision).toBe('granted');
      return grant!;
    }

    function recordingInput(
      consentId: string,
      startedAt: string,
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

    /** A live meeting attended with a grant two minutes old, not recording yet. */
    async function prepare(grantedAt = new Date(Date.now() - 120_000)) {
      const owner = await account();
      const meeting = await liveMeeting(owner.token);
      // Move capture timing away from the wall clock so immediate uploads
      // remain deterministic. The attendance's only grant is seeded directly,
      // two minutes back, in this disposable database. The account withdraws
      // first so joining copies no grant of its own, and agrees again after,
      // which copies none either: the attendance already has a current one.
      expect((await changeConsent(owner.token, withdrawal)).status).toBe(201);
      const participantId = await attend(meeting.id, owner.token);
      const startedAt = grantedAt;
      await db()
        .update(meetings)
        .set({ startedAt })
        .where(eq(meetings.id, meeting.id));
      await db()
        .update(meetingRecordingWindows)
        .set({ startedAt })
        .where(eq(meetingRecordingWindows.meetingId, meeting.id));
      const [backdated] = await db()
        .insert(consentRecords)
        .values({
          participantId,
          eventNumber: 1,
          decision: 'granted',
          noticeVersion: accountNotice,
          source: 'account',
          recordedAt: startedAt,
        })
        .returning();
      await db()
        .update(participants)
        .set({ consentState: 'granted', consentEventNumber: 1 })
        .where(eq(participants.id, participantId));
      expect((await changeConsent(owner.token, regrant)).status).toBe(201);
      expect(
        await db()
          .select({ id: consentRecords.id })
          .from(consentRecords)
          .where(eq(consentRecords.participantId, participantId)),
      ).toEqual([{ id: backdated!.id }]);
      const input = recordingInput(backdated!.id, startedAt.toISOString());
      return { owner, meeting, participantId, input };
    }

    async function setReady(grantedAt?: Date) {
      const { owner, meeting, participantId, input } = await prepare(grantedAt);
      const key = randomUUID();
      const opened = await openSession(participantId, owner.token, input, key);
      expect(opened.status).toBe(201);
      return {
        owner,
        meeting,
        participantId,
        input,
        key,
        session: opened.body,
      };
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
      const entries = (await readdir(root, { withFileTypes: true })).filter(
        (entry) => entry.isDirectory(),
      );
      expect(entries).toHaveLength(1);
      return join(root, entries[0]!.name);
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
      expect(
        (await openSession(participantId, owner.token, input)).status,
      ).toBe(409);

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
      // Joining with the account's consent grants the attendance (ADR 037).
      const theirParticipant = await attend(meeting.id, member.token);
      const theirGrant = await latestGrant(theirParticipant);
      expect(theirGrant.source).toBe('account');
      // The database validates capture timing on its own clock. The runner and
      // a Docker-hosted PostgreSQL can disagree even during an immediate replay.
      const theirInput = recordingInput(
        theirGrant.id,
        theirGrant.recordedAt.toISOString(),
      );
      const other = await openSession(
        theirParticipant,
        member.token,
        theirInput,
      );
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

    it('still opens a session recorded in the retired Strict mode, with that mode (ADR 042)', async () => {
      const { owner, participantId, input } = await prepare();
      const opened = await openSession(participantId, owner.token, {
        ...input,
        muteMode: 'strict',
      });
      expect(opened.status).toBe(201);
      expect(opened.body).toMatchObject({ muteMode: 'strict' });
      expect(
        (
          await openSession(participantId, owner.token, {
            ...input,
            muteMode: 'loose' as never,
          })
        ).status,
      ).toBe(400);
    });

    it('requires both a Host-started window and the Host’s own account consent', async () => {
      const owner = await account();
      const project = await request<{ id: string }>(
        'POST',
        '/projects',
        owner.token,
        { name: 'Consent gates' },
        keyed(),
      );
      const meeting = await request<Meeting>(
        'POST',
        `/projects/${project.body.id}/meetings`,
        owner.token,
        { title: 'Consent gates', startsAt: '2026-03-02T12:00:00Z' },
        keyed(),
      );
      const path = `/meetings/${meeting.body.id}`;
      expect(
        (await request('PATCH', path, owner.token, { status: 'in_progress' }))
          .status,
      ).toBe(200);
      const joined = await request<OwnParticipant>(
        'PUT',
        path + '/participants/me',
        owner.token,
        { conferenceApp: 'other' },
      );
      const participantId = joined.body.id;
      const time = async () =>
        (await request<{ serverTime: string }>('GET', '/time', owner.token))
          .body.serverTime;
      const before = recordingInput(joined.body.consentId!, await time());
      expect(
        await openSession(participantId, owner.token, before),
      ).toMatchObject({
        status: 403,
        body: { code: 'group_recording_inactive' },
      });
      expect((await changeConsent(owner.token, withdrawal)).status).toBe(201);
      expect(
        (
          await request('PUT', path + '/recording', owner.token, {
            recording: true,
          })
        ).status,
      ).toBe(200);
      expect(
        await openSession(
          participantId,
          owner.token,
          recordingInput(joined.body.consentId!, await time()),
        ),
      ).toMatchObject({
        status: 403,
        body: { code: 'recording_consent_required' },
      });
      expect((await changeConsent(owner.token, regrant)).status).toBe(201);
      const again = await request<OwnParticipant>(
        'PUT',
        path + '/participants/me',
        owner.token,
        { conferenceApp: 'other' },
      );
      expect(
        (
          await request('PUT', path + '/recording', owner.token, {
            recording: false,
          })
        ).status,
      ).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(
        await openSession(
          participantId,
          owner.token,
          recordingInput(again.body.consentId!, await time()),
        ),
      ).toMatchObject({
        status: 403,
        body: { code: 'group_recording_inactive' },
      });
    });

    it('reports the Host’s stop at the exact point where it stops accepting audio (FR-040)', async () => {
      const ready = await setReady();
      const { token } = ready.owner;
      const path = '/meetings/' + ready.meeting.id;
      const record = (recording: boolean) =>
        request<Meeting>('PUT', path + '/recording', token, { recording });
      const own = async () =>
        (await request<OwnAttendance>('GET', path + '/participants/me', token))
          .body;
      expect((await own()).recordingStoppedAt).toBeNull();
      expect((await record(false)).status).toBe(200);
      const stopped = await own();
      expect(stopped).toMatchObject({
        meetingStatus: 'in_progress',
        recordingStartedAt: null,
        recordingStoppedAt: expect.any(String),
      });
      const lastOffset =
        Date.parse(stopped.recordingStoppedAt!) -
        Date.parse(ready.input.startedAt) -
        100;
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(
        await upload(ready.session.id, 0, token, flac, {
          'x-chunk-start-ms': String(lastOffset + 2),
        }),
      ).toMatchObject({
        status: 422,
        body: { code: 'invalid_recording_timing' },
      });
      expect(
        (
          await upload(ready.session.id, 0, token, flac, {
            'x-chunk-start-ms': String(lastOffset),
          })
        ).status,
      ).toBe(201);

      // A new window keeps the earlier stop readable until its own stop.
      expect((await record(true)).status).toBe(200);
      const again = await own();
      expect(again.recordingStoppedAt).toBe(stopped.recordingStoppedAt);
      expect(Date.parse(again.recordingStartedAt!)).toBeGreaterThan(
        Date.parse(stopped.recordingStoppedAt!),
      );
      const ended = await request<Meeting>('PATCH', path, token, {
        status: 'ended',
      });
      expect(await own()).toMatchObject({
        meetingEndedAt: ended.body.endedAt,
        recordingStoppedAt: ended.body.endedAt,
      });
    });

    it('tells owners and leaders when a recording session is opened (FIX-07)', async () => {
      const ready = await setReady();
      const controller = new AbortController();
      const stream = await fetch(origin + '/api/v1/events', {
        headers: { authorization: 'Bearer ' + ready.owner.token },
        signal: controller.signal,
      });
      expect(stream.status).toBe(200);
      let text = '';
      const reading = (async () => {
        const reader = stream.body!.getReader();
        const decoder = new TextDecoder();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            text += decoder.decode(value, { stream: true });
          }
        } catch {
          // Aborted below.
        }
      })();
      try {
        const deadline = Date.now() + 5_000;
        while (!text.includes('event: ready') && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 20));
        expect(text).toContain('event: ready');
        // The same key replays the open session. The answer is still a success,
        // and every successful open is announced to the people who may see it.
        expect(
          (
            await openSession(
              ready.participantId,
              ready.owner.token,
              ready.input,
              ready.key,
            )
          ).status,
        ).toBe(201);
        while (!text.includes('"topic":"attendance"') && Date.now() < deadline)
          await new Promise((resolve) => setTimeout(resolve, 20));
        expect(text).toContain('"topic":"attendance"');
        expect(text).toContain(`"meetingId":"${ready.meeting.id}"`);
      } finally {
        controller.abort();
        await reading;
      }
    });

    it('keeps an open session usable after consent is given again while it stands', async () => {
      const { owner, participantId, input, key, session } = await setReady();
      expect((await upload(session.id, 0, owner.token)).status).toBe(201);

      // A second device or a double click changes nothing: no new window.
      const again = await changeConsent(owner.token, regrant);
      expect(again).toMatchObject({
        status: 200,
        body: { state: 'consented' },
      });
      expect((await latestGrant(participantId)).id).toBe(input.consentId);

      expect(
        await openSession(participantId, owner.token, input, key),
      ).toMatchObject({ status: 201, body: session });
      const next = await upload(session.id, 1, owner.token, alternateFlac, {
        'x-chunk-start-ms': '100',
      });
      expect(next.status).toBe(201);
      expect(await db().select().from(audioChunks)).toHaveLength(2);
    });

    it('takes chunks of an open session after Leave but opens no new one until the person joins again (FEAT-09)', async () => {
      const { owner, meeting, participantId, input, session } =
        await setReady();
      expect((await upload(session.id, 0, owner.token)).status).toBe(201);
      // The Host cannot leave, so the stay of a Member who chose Leave is
      // written directly.
      const closeAs = (leaveReason: 'left' | 'disconnected') =>
        db()
          .update(attendanceIntervals)
          .set({ leftAt: new Date(), leaveReason })
          .where(eq(attendanceIntervals.participantId, participantId));
      await closeAs('left');

      const next = await upload(session.id, 1, owner.token, alternateFlac, {
        'x-chunk-start-ms': '100',
      });
      expect(next.status).toBe(201);
      const refused = await openSession(participantId, owner.token, input);
      expect(refused.status).toBe(409);
      expect(refused.body).toMatchObject({ code: 'participant_left' });

      // A desktop that was only disconnected is not held back: this request
      // reaches the open-session check.
      await closeAs('disconnected');
      expect(
        (await openSession(participantId, owner.token, input)).body,
      ).toMatchObject({ code: 'recording_already_open' });

      // Joining again lifts the refusal.
      await closeAs('left');
      expect(
        (
          await request(
            'PUT',
            `/meetings/${meeting.id}/participants/me`,
            owner.token,
            { conferenceApp: 'teams' },
          )
        ).status,
      ).toBe(200);
      expect(
        (await openSession(participantId, owner.token, input)).body,
      ).toMatchObject({ code: 'recording_already_open' });
    });

    it('keeps capture, consent and the recording window through an emergency Host takeover (FEAT-08)', async () => {
      const { owner, meeting, participantId, session } = await setReady();
      expect((await upload(session.id, 0, owner.token)).status).toBe(201);
      const coLeader = await account();
      expect(
        (
          await request(
            'POST',
            `/projects/${meeting.projectId}/members`,
            owner.token,
            { email: coLeader.email, roleKey: 'member' },
            keyed(),
          )
        ).status,
      ).toBe(201);
      expect(
        (
          await request(
            'PUT',
            `/projects/${meeting.projectId}/members/${coLeader.userId}`,
            owner.token,
            { roleKey: 'co_leader' },
          )
        ).status,
      ).toBe(200);
      await attend(meeting.id, coLeader.token);
      const device = randomUUID();
      const snapshot = async () => ({
        windows: await db()
          .select()
          .from(meetingRecordingWindows)
          .where(eq(meetingRecordingWindows.meetingId, meeting.id)),
        sessions: await db().select().from(recordingSessions),
        consent: await db()
          .select()
          .from(consentRecords)
          .orderBy(consentRecords.id),
        participants: await db()
          .select()
          .from(participants)
          .orderBy(participants.id),
      });
      // The Host's TraceMate is running: no takeover.
      expect(
        (await request('PUT', `/users/me/presence/${device}`, owner.token))
          .status,
      ).toBe(204);
      expect(
        await request('PUT', `/meetings/${meeting.id}/host`, coLeader.token, {
          userId: coLeader.userId,
        }),
      ).toMatchObject({ status: 409, body: { code: 'host_active' } });
      // The Host signs out. Their desktop still holds an upload token, as a
      // device does while a sign-out finishes its last upload.
      expect(
        (await request('DELETE', `/users/me/presence/${device}`, owner.token))
          .status,
      ).toBe(204);
      const before = await snapshot();
      const taken = await request<Meeting>(
        'PUT',
        `/meetings/${meeting.id}/host`,
        coLeader.token,
        { userId: coLeader.userId },
      );
      expect(taken).toMatchObject({
        status: 200,
        body: { hostUserId: coLeader.userId, status: 'in_progress' },
      });
      // Only the Host changed: the same window, sessions, consent and attendance.
      expect(await snapshot()).toEqual(before);
      expect(
        before.windows.filter((row) => row.stoppedAt === null),
      ).toHaveLength(1);
      const next = await upload(session.id, 1, owner.token, alternateFlac, {
        'x-chunk-start-ms': '100',
      });
      expect(next.status).toBe(201);
      expect(await db().select().from(audioChunks)).toHaveLength(2);
      expect(
        await db()
          .select({ id: recordingSessions.id })
          .from(recordingSessions)
          .where(eq(recordingSessions.participantId, participantId)),
      ).toEqual([{ id: session.id }]);
      // The new Host holds the Host's controls; the previous Host does not.
      expect(
        (
          await request(
            'PUT',
            `/meetings/${meeting.id}/recording`,
            owner.token,
            {
              recording: false,
            },
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await request(
            'PUT',
            `/meetings/${meeting.id}/recording`,
            coLeader.token,
            { recording: false },
          )
        ).status,
      ).toBe(200);
    });

    it.each([
      {
        layout: 'contiguous',
        lengths: [16000, 16000, 12345],
        offsets: [0, 1000, 2000],
      },
      {
        layout: 'interrupted',
        lengths: [1601, 16000, 12345],
        offsets: [0, 1990, 2990],
      },
    ])(
      'accepts $layout chunks from the desktop FLAC encoder',
      async ({ lengths, offsets }) => {
        const { owner, session } = await setReady();
        // An interruption seals the short chunk and advances the next offset,
        // while sequence and the sample-derived duration still follow ADR 018.
        let startSample = 0;
        for (const [sequence, length] of lengths.entries()) {
          const samples = new Int16Array(length);
          for (let index = 0; index < length; index += 1) {
            const time = (startSample + index) / 16000;
            samples[index] = Math.round(
              8000 * Math.sin(2 * Math.PI * 220 * time) +
                2000 * Math.sin(2 * Math.PI * 1330 * time),
            );
          }
          const bytes = Buffer.from(
            encodeFlac(samples, {
              sampleRate: 16000,
              md5: (pcm) => createHash('md5').update(pcm).digest(),
            }),
          );
          const startOffsetMs = offsets[sequence]!;
          const durationMs = Math.ceil(length / 16);
          const receipt = await upload(
            session.id,
            sequence,
            owner.token,
            bytes,
            {
              'x-chunk-start-ms': String(startOffsetMs),
              'x-chunk-duration-ms': String(durationMs),
            },
          );
          expect(receipt.status).toBe(201);
          expect(receipt.body).toMatchObject({
            sessionId: session.id,
            sequence,
            startOffsetMs,
            durationMs,
            byteLength: bytes.length,
            sha256: digest(bytes),
          });
          const [row] = await db()
            .select()
            .from(audioChunks)
            .where(eq(audioChunks.sequence, sequence));
          expect(
            await readFile(join(await namespace(), row!.storageKey + '.flac')),
          ).toEqual(bytes);
          startSample += length;
        }
        expect(await db().select().from(audioChunks)).toHaveLength(3);
      },
    );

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

    it('requires authenticated ownership and judges uploads by the consent window without exposing other projects', async () => {
      const { owner, meeting, participantId, session, input } =
        await setReady();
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
      // A session names a grant of its own attendance.
      expect(
        (await openSession(otherParticipant, outsider.token, input)).status,
      ).toBe(403);
      expect((await changeConsent(outsider.token, withdrawal)).status).toBe(
        201,
      );
      expect(
        (await openSession(otherParticipant, outsider.token, input)).status,
      ).toBe(403);
      expect((await changeConsent(owner.token, withdrawal)).status).toBe(201);
      // ADR 037 replaced "every upload after a no is refused": audio captured
      // before the decision is kept (C4), and audio captured after it is refused.
      expect((await upload(session.id, 0, owner.token)).status).toBe(201);
      const afterWindow = { 'x-chunk-start-ms': '130000' };
      expect(
        (await upload(session.id, 1, owner.token, flac, afterWindow)).status,
      ).toBe(403);
      // The participant keeps one open session.
      expect(
        await openSession(participantId, owner.token, input),
      ).toMatchObject({
        status: 409,
        body: { code: 'recording_already_open' },
      });
      expect(
        (await request('GET', `/meetings/${meeting.id}`, outsider.token))
          .status,
      ).toBe(404);
    });

    it('serializes a withdrawal with uploads and keeps the audio captured before it across a restart (ADR 037)', async () => {
      const { owner, participantId, session, input, key } = await setReady();
      const first = await upload(session.id, 0, owner.token);
      expect(first.status).toBe(201);
      const [withdrawn, competing] = await Promise.all([
        changeConsent(owner.token, withdrawal),
        upload(session.id, 1, owner.token, alternateFlac, {
          'x-chunk-start-ms': '100',
        }),
      ]);
      expect(withdrawn.status).toBe(201);
      // Captured two minutes before the withdrawal, whichever commits first.
      expect(competing.status).toBe(201);
      expect(await db().select().from(recordingSessions)).toMatchObject([
        { status: 'open' },
      ]);
      expect(await db().select().from(audioChunks)).toHaveLength(2);
      const retained = await readdir(await namespace());
      expect(retained).toHaveLength(2);
      await app.close();
      await start();
      expect(await readdir(await namespace())).toEqual(retained);
      expect(await upload(session.id, 0, owner.token)).toMatchObject({
        status: 200,
        body: first.body,
      });
      // Captured after it: refused.
      expect(
        (
          await upload(session.id, 2, owner.token, flac, {
            'x-chunk-start-ms': '130000',
          })
        ).status,
      ).toBe(403);
      expect(
        await openSession(participantId, owner.token, input, key),
      ).toMatchObject({ status: 201, body: session });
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

    const seal = (
      sessionId: string,
      token: string,
      expectedChunkCount: number,
    ) =>
      request<RecordingStatus>(
        'PUT',
        `/recording-sessions/${sessionId}/finalization`,
        token,
        { expectedChunkCount, captureGaps: [], clockSamples: [] },
      );
    async function endedCoverage(meetingId: string, token: string) {
      await db()
        .update(meetings)
        .set({ status: 'ended', endedAt: new Date() })
        .where(eq(meetings.id, meetingId));
      const coverage = await request<MeetingRecordingCoverage>(
        'GET',
        `/meetings/${meetingId}/recording-coverage`,
        token,
      );
      expect(coverage.status).toBe(200);
      return coverage.body;
    }

    it('keeps audio captured before a Settings withdrawal, refuses audio after it and counts the session complete (ADR 037)', async () => {
      const { owner, meeting, participantId, session, input } =
        await setReady();
      expect((await upload(session.id, 0, owner.token)).status).toBe(201);
      // Decided offline one second into the recording: that moment closes it.
      const decidedAt = new Date(
        Date.parse(session.startedAt) + 1_000,
      ).toISOString();
      const withdrawn = await changeConsent(owner.token, {
        decision: 'withdrawn',
        decidedAt,
      });
      expect(withdrawn.status).toBe(201);
      // Nothing is quarantined, and the attendance reads withdrawn.
      expect(await db().select().from(recordingSessions)).toMatchObject([
        { status: 'open' },
      ]);
      expect(
        await db()
          .select({ state: participants.consentState })
          .from(participants),
      ).toEqual([{ state: 'withdrawn' }]);

      // Captured before the decision and delivered after it, as an offline
      // queue or a restart does: accepted.
      expect(
        (
          await upload(session.id, 1, owner.token, alternateFlac, {
            'x-chunk-start-ms': '100',
          })
        ).status,
      ).toBe(201);
      // Inside the clock uncertainty and the 2-second tolerance: accepted.
      expect(
        (
          await upload(session.id, 2, owner.token, flac, {
            'x-chunk-start-ms': '2800',
          })
        ).status,
      ).toBe(201);
      // Past them: refused with the consent error, and nothing is stored.
      const after = await upload(session.id, 3, owner.token, flac, {
        'x-chunk-start-ms': '3000',
      });
      expect(after.status).toBe(403);
      expect(after.body).toMatchObject({ code: 'recording_consent_required' });
      expect(await db().select().from(audioChunks)).toHaveLength(3);
      // The participant keeps the one session it opened.
      expect(
        (await openSession(participantId, owner.token, input)).status,
      ).toBe(409);

      // The desktop seals what it kept, after the withdrawal.
      const sealed = await seal(session.id, owner.token, 3);
      expect(sealed.status).toBe(200);
      expect(sealed.body).toMatchObject({
        session: { status: 'finalized', continuesSessionId: null },
        missingSequenceRanges: [],
      });
      // The part before the withdrawal is complete, not missing audio.
      expect(await endedCoverage(meeting.id, owner.token)).toMatchObject({
        uploadReady: true,
        eligibleForFinalization: true,
        expectedParticipants: [{ participantId, uploadStatus: 'complete' }],
      });
    });

    it('takes audio of a later consent window into the same session and refuses the gap between (ADR 037, FEAT-03)', async () => {
      const { owner, meeting, participantId, session } = await setReady();
      const started = Date.parse(session.startedAt);
      expect((await upload(session.id, 0, owner.token)).status).toBe(201);
      // Withdrawn one second in, decided offline, then given again in Settings.
      expect(
        (
          await changeConsent(owner.token, {
            ...withdrawal,
            decidedAt: new Date(started + 1_000).toISOString(),
          })
        ).status,
      ).toBe(201);
      expect((await changeConsent(owner.token, regrant)).status).toBe(201);
      const grant = await latestGrant(participantId);
      expect(grant).toMatchObject({ eventNumber: 3, source: 'account' });
      const reopensAt = grant.recordedAt.getTime() - started;

      // Captured in the gap, past the tolerance: refused, and nothing stored.
      expect(
        await upload(session.id, 1, owner.token, flac, {
          'x-chunk-start-ms': '60000',
        }),
      ).toMatchObject({
        status: 403,
        body: { code: 'recording_consent_required' },
      });
      // Begun just before the new grant: it belongs to the closed window.
      expect(
        (
          await upload(session.id, 1, owner.token, flac, {
            'x-chunk-start-ms': String(reopensAt - 50),
          })
        ).status,
      ).toBe(403);
      // Captured after the new grant: the same session takes it.
      await delay(300);
      expect(
        (
          await upload(session.id, 1, owner.token, alternateFlac, {
            'x-chunk-start-ms': String(reopensAt + 50),
          })
        ).status,
      ).toBe(201);
      expect(await db().select().from(recordingSessions)).toHaveLength(1);
      expect(await db().select().from(audioChunks)).toHaveLength(2);

      // One complete track. The gap is a pause in consent, not missing audio.
      expect((await seal(session.id, owner.token, 2)).status).toBe(200);
      expect(await endedCoverage(meeting.id, owner.token)).toMatchObject({
        uploadReady: true,
        expectedParticipants: [
          {
            participantId,
            uploadStatus: 'complete',
            sessions: [{ sessionId: session.id }],
          },
        ],
      });
    });

    it('opens a session after a withdrawal for audio captured before it, as an offline desktop does (ADR 037)', async () => {
      const { owner, participantId, input } = await prepare();
      const started = Date.parse(input.startedAt);
      expect(
        (
          await changeConsent(owner.token, {
            ...withdrawal,
            decidedAt: new Date(started + 1_000).toISOString(),
          })
        ).status,
      ).toBe(201);
      // Begun after the window closed: refused.
      expect(
        await openSession(participantId, owner.token, {
          ...input,
          startedAt: new Date(started + 5_000).toISOString(),
        }),
      ).toMatchObject({
        status: 403,
        body: { code: 'recording_consent_required' },
      });
      // Begun inside it: opened, and its audio is taken.
      const opened = await openSession(participantId, owner.token, input);
      expect(opened.status).toBe(201);
      expect((await upload(opened.body.id, 0, owner.token)).status).toBe(201);
    });

    describe('the recording evidence of an attendance (REC-06)', () => {
      const evidence = (participantId: string, token?: string) =>
        request<RecordingEvidence & { code?: string }>(
          'GET',
          `/participants/${participantId}/recording-evidence`,
          token,
        );

      it('names every consent window and recording window in order', async () => {
        const { owner, meeting, participantId, input } = await prepare();
        const before = await evidence(participantId, owner.token);
        expect(before.status).toBe(200);
        expect(before.headers.get('cache-control')).toBe('no-store');
        expect(before.body).toEqual({
          participantId,
          meetingId: meeting.id,
          meetingStartedAt: input.startedAt,
          meetingEndedAt: null,
          uploadsOpen: true,
          consentWindows: [
            {
              consentId: input.consentId,
              grantedAt: input.startedAt,
              closedAt: null,
            },
          ],
          recordingWindows: [{ startedAt: input.startedAt, stoppedAt: null }],
        });

        expect((await changeConsent(owner.token, withdrawal)).status).toBe(201);
        expect((await changeConsent(owner.token, regrant)).status).toBe(201);
        for (const recording of [false, true])
          expect(
            (
              await request(
                'PUT',
                `/meetings/${meeting.id}/recording`,
                owner.token,
                { recording },
              )
            ).status,
          ).toBe(200);
        const after = (await evidence(participantId, owner.token)).body;
        expect(after.consentWindows).toHaveLength(2);
        expect(after.consentWindows[0]).toMatchObject({
          consentId: input.consentId,
          closedAt: expect.any(String),
        });
        expect(after.consentWindows[1]).toMatchObject({
          consentId: (await latestGrant(participantId)).id,
          closedAt: null,
        });
        expect(after.recordingWindows).toMatchObject([
          { startedAt: input.startedAt, stoppedAt: expect.any(String) },
          { stoppedAt: null },
        ]);
      });

      it('names a start the server takes under the key of the refused request', async () => {
        const { owner, meeting, participantId, input } = await prepare();
        // The Host pressed record a minute after the consent.
        const pressed = Date.parse(input.startedAt) + 60_000;
        await db()
          .update(meetingRecordingWindows)
          .set({ startedAt: new Date(pressed) })
          .where(eq(meetingRecordingWindows.meetingId, meeting.id));
        const key = randomUUID();
        const early = {
          ...input,
          startedAt: new Date(pressed - 30).toISOString(),
        };
        expect(
          await openSession(participantId, owner.token, early, key),
        ).toMatchObject({
          status: 403,
          body: { code: 'group_recording_inactive' },
        });
        const [window] = (await evidence(participantId, owner.token)).body
          .recordingWindows;
        const corrected = { ...input, startedAt: window!.startedAt };
        const opened = await openSession(
          participantId,
          owner.token,
          corrected,
          key,
        );
        expect(opened.status).toBe(201);
        // The key now stands for the corrected request alone.
        expect(
          (await openSession(participantId, owner.token, corrected, key)).body,
        ).toEqual(opened.body);
        expect(
          await openSession(participantId, owner.token, early, key),
        ).toMatchObject({
          status: 409,
          body: { code: 'idempotency_key_conflict' },
        });
        expect(await db().select().from(recordingSessions)).toHaveLength(1);
      });

      it('says when the upload window has closed', async () => {
        const day = 24 * 60 * 60 * 1_000;
        const old = new Date(Date.now() - 2 * day);
        const { owner, meeting, participantId } = await prepare(old);
        const openAfterEnding = async (endedAt: number) => {
          await db()
            .update(meetings)
            .set({ status: 'ended', endedAt: new Date(endedAt) })
            .where(eq(meetings.id, meeting.id));
          return (await evidence(participantId, owner.token)).body.uploadsOpen;
        };
        expect(await openAfterEnding(Date.now() - day + 60_000)).toBe(true);
        expect(await openAfterEnding(Date.now() - day - 5_000)).toBe(false);
      });

      it('answers only the person it is about', async () => {
        const { participantId } = await prepare();
        const stranger = await account();
        expect((await evidence(participantId)).status).toBe(401);
        expect(await evidence(participantId, stranger.token)).toMatchObject({
          status: 404,
          body: { code: 'participant_not_found' },
        });
        expect((await evidence('not-an-id', stranger.token)).status).toBe(400);
        expect((await evidence(randomUUID(), stranger.token)).status).toBe(404);
      });
    });

    describe('a first upload after the meeting ended (ADR 027)', () => {
      const day = 24 * 60 * 60 * 1_000;
      /** Ends the meeting, with its recording window, at `endedAt`. */
      async function end(meetingId: string, endedAt: Date) {
        await db()
          .update(meetings)
          .set({ status: 'ended', endedAt })
          .where(eq(meetings.id, meetingId));
        await db()
          .update(meetingRecordingWindows)
          .set({ stoppedAt: endedAt })
          .where(eq(meetingRecordingWindows.meetingId, meetingId));
      }

      it('opens the session, takes the audio up to the end and counts it complete', async () => {
        const { owner, meeting, participantId, input } = await prepare();
        const started = Date.parse(input.startedAt);
        await end(meeting.id, new Date(started + 1_000));
        const key = randomUUID();
        const opened = await openSession(
          participantId,
          owner.token,
          input,
          key,
        );
        expect(opened.status).toBe(201);
        // A lost answer is replayed, as in a live meeting.
        expect(
          (await openSession(participantId, owner.token, input, key)).body,
        ).toEqual(opened.body);

        expect((await upload(opened.body.id, 0, owner.token)).status).toBe(201);
        const at = (ms: number) => ({ 'x-chunk-start-ms': String(ms) });
        expect(
          (await upload(opened.body.id, 1, owner.token, flac, at(900))).status,
        ).toBe(201);
        // Audio from after the end is still refused.
        expect(
          (await upload(opened.body.id, 2, owner.token, flac, at(901))).status,
        ).toBe(422);
        expect((await seal(opened.body.id, owner.token, 2)).status).toBe(200);
        const coverage = await request<MeetingRecordingCoverage>(
          'GET',
          `/meetings/${meeting.id}/recording-coverage`,
          owner.token,
        );
        expect(coverage.body).toMatchObject({
          eligibleForFinalization: true,
          expectedParticipants: [{ participantId, uploadStatus: 'complete' }],
        });
      });

      it('refuses a recording that began at or after the end', async () => {
        const { owner, meeting, participantId, input } = await prepare();
        const ended = new Date(Date.parse(input.startedAt) + 1_000);
        await end(meeting.id, ended);
        for (const late of [0, 5_000])
          expect(
            await openSession(participantId, owner.token, {
              ...input,
              startedAt: new Date(ended.getTime() + late).toISOString(),
            }),
          ).toMatchObject({
            status: 422,
            body: { code: 'invalid_recording_timing' },
          });
        expect(await db().select().from(recordingSessions)).toEqual([]);
      });

      it('refuses audio recorded outside the Host’s window or without consent', async () => {
        const { owner, meeting, participantId, input } = await prepare();
        const started = Date.parse(input.startedAt);
        await end(meeting.id, new Date(started + 60_000));
        await db()
          .update(meetingRecordingWindows)
          .set({ stoppedAt: new Date(started + 1_000) })
          .where(eq(meetingRecordingWindows.meetingId, meeting.id));
        const at = (ms: number) => ({
          ...input,
          startedAt: new Date(started + ms).toISOString(),
        });
        expect(
          await openSession(participantId, owner.token, at(2_000)),
        ).toMatchObject({
          status: 403,
          body: { code: 'group_recording_inactive' },
        });
        expect(
          await openSession(participantId, owner.token, {
            ...input,
            consentId: randomUUID(),
          }),
        ).toMatchObject({
          status: 403,
          body: { code: 'recording_consent_required' },
        });
        const stranger = await account();
        expect(
          (await openSession(participantId, stranger.token, input)).status,
        ).toBeGreaterThanOrEqual(403);
        expect(await db().select().from(recordingSessions)).toEqual([]);
      });

      it('closes 24 hours after the end', async () => {
        const old = new Date(Date.now() - 2 * day);
        const { owner, meeting, participantId, input } = await prepare(old);
        await end(meeting.id, new Date(Date.now() - day - 5_000));
        expect(
          await openSession(participantId, owner.token, input),
        ).toMatchObject({
          status: 409,
          body: { code: 'upload_window_closed' },
        });
        await end(meeting.id, new Date(Date.now() - day + 60_000));
        expect(
          (await openSession(participantId, owner.token, input)).status,
        ).toBe(201);
      });

      /**
       * Makes the recorder a Member the Leader then removes through the API.
       * The fixture's recorder created the project, so a new Leader takes over
       * first, in one transaction as the deferred one-Leader check requires.
       */
      async function removeRecorder(projectId: string, userId: string) {
        const leader = await account();
        await db().transaction(async (tx) => {
          await tx
            .update(projectMembers)
            .set({ roleKey: 'member' })
            .where(
              and(
                eq(projectMembers.projectId, projectId),
                eq(projectMembers.userId, userId),
              ),
            );
          await tx
            .insert(projectMembers)
            .values({ projectId, userId: leader.userId, roleKey: 'leader' });
        });
        expect(
          (
            await request(
              'DELETE',
              `/projects/${projectId}/members/${userId}`,
              leader.token,
            )
          ).status,
        ).toBe(204);
      }

      it('lets a removed member finish a session opened before the removal (FIX-10)', async () => {
        const { owner, meeting, session } = await setReady();
        expect((await upload(session.id, 0, owner.token)).status).toBe(201);
        await end(meeting.id, new Date(Date.parse(session.startedAt) + 1_000));
        await removeRecorder(meeting.projectId, owner.userId);
        // Access to the project is gone.
        expect(
          (await request('GET', `/meetings/${meeting.id}`, owner.token)).status,
        ).toBe(404);

        const at = (ms: number) => ({ 'x-chunk-start-ms': String(ms) });
        expect(
          (await upload(session.id, 1, owner.token, flac, at(900))).status,
        ).toBe(201);
        // The meeting's bounds still judge each chunk.
        expect(
          (await upload(session.id, 2, owner.token, flac, at(901))).status,
        ).toBe(422);
        expect((await seal(session.id, owner.token, 2)).status).toBe(200);
      });

      it('lets a removed member open the late first session of a meeting they attended, and nothing else (FIX-10)', async () => {
        const { owner, meeting, participantId, input } = await prepare();
        const started = Date.parse(input.startedAt);
        await end(meeting.id, new Date(started + 1_000));
        await removeRecorder(meeting.projectId, owner.userId);

        // Begun after the end: refused, as for a member.
        expect(
          await openSession(participantId, owner.token, {
            ...input,
            startedAt: new Date(started + 5_000).toISOString(),
          }),
        ).toMatchObject({
          status: 422,
          body: { code: 'invalid_recording_timing' },
        });
        const opened = await openSession(participantId, owner.token, input);
        expect(opened.status).toBe(201);
        expect((await upload(opened.body.id, 0, owner.token)).status).toBe(201);
        expect((await seal(opened.body.id, owner.token, 1)).status).toBe(200);

        // Another account still cannot use this attendance.
        const stranger = await account();
        expect(
          (await openSession(participantId, stranger.token, input)).status,
        ).toBe(404);
        expect((await upload(opened.body.id, 1, stranger.token)).status).toBe(
          404,
        );
      });
    });

    it('opens a linked session after a new grant in the same meeting and counts both (ADR 037)', async () => {
      const { owner, meeting, participantId, session } = await setReady();
      expect((await upload(session.id, 0, owner.token)).status).toBe(201);
      const decidedAt = new Date(
        Date.parse(session.startedAt) + 1_000,
      ).toISOString();
      expect(
        (await changeConsent(owner.token, { decision: 'withdrawn', decidedAt }))
          .status,
      ).toBe(201);
      expect((await seal(session.id, owner.token, 1)).status).toBe(200);

      const granted = await changeConsent(owner.token, regrant);
      expect(granted.status).toBe(201);
      expect(granted.body.state).toBe('consented');
      const [grant] = await db()
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.participantId, participantId))
        .orderBy(desc(consentRecords.eventNumber))
        .limit(1);
      expect(grant).toMatchObject({
        decision: 'granted',
        source: 'account',
        noticeVersion: currentAgreements.recordingVersion,
      });

      // The new window starts at the new grant, with no backfill of the gap.
      await delay(200);
      const tooEarly = await openSession(
        participantId,
        owner.token,
        recordingInput(grant!.id, decidedAt),
      );
      expect(tooEarly.status).toBe(422);
      const reopened = await openSession(
        participantId,
        owner.token,
        recordingInput(
          grant!.id,
          new Date(grant!.recordedAt.getTime() + 1).toISOString(),
        ),
      );
      expect(reopened.status).toBe(201);
      expect(reopened.body.continuesSessionId).toBe(session.id);
      expect((await upload(reopened.body.id, 0, owner.token)).status).toBe(201);
      expect((await seal(reopened.body.id, owner.token, 1)).status).toBe(200);

      // One participant track of two complete sessions with a consent gap.
      const coverage = await endedCoverage(meeting.id, owner.token);
      expect(coverage).toMatchObject({ uploadReady: true });
      expect(coverage.expectedParticipants).toHaveLength(1);
      expect(coverage.expectedParticipants[0]).toMatchObject({
        participantId,
        uploadStatus: 'complete',
      });
      expect(
        coverage.expectedParticipants[0]!.sessions.map(
          (s) => s.sessionId,
        ).sort(),
      ).toEqual([session.id, reopened.body.id].sort());
    });

    it('checks the server cutoff and reported meeting and consent bounds', async () => {
      // Granted, started and recording since two days ago.
      const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
      const { owner, meeting, input, session } = await setReady(old);
      const tooFar = { 'x-chunk-start-ms': '9007199254740800' };
      expect(
        (await upload(session.id, 0, owner.token, flac, tooFar)).status,
      ).toBe(422);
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
        (await openSession(session.participantId, owner.token, input)).status,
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

    it('keeps reconciliation behind an active upload even after the owner connection is lost', async () => {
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
        await vi.waitFor(async () => {
          const result = await admin.query(
            `SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'
            AND query LIKE 'insert into "audio_chunks" %'`,
            [databaseName],
          );
          expect(result.rowCount).toBe(1);
        });
        expect(await readdir(path)).toHaveLength(1);
        const ownerLock = await admin.query<{ pid: number }>(
          `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted AND objsubid = 2
          AND database = (SELECT oid FROM pg_database WHERE datname = $1)`,
          [databaseName],
        );
        await admin.query('SELECT pg_terminate_backend($1)', [
          ownerLock.rows[0]!.pid,
        ]);
        const pendingRestart = restarting.ready();
        await vi.waitFor(async () => {
          const result = await admin.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event = 'advisory'",
            [databaseName],
          );
          expect(result.rowCount).toBe(1);
        });
        await blocker.query('COMMIT');
        expect((await pendingUpload).status).toBe(503);
        await pendingRestart;
        expect(await readdir(path)).toHaveLength(0);
        expect((await upload(session.id, 0, owner.token)).status).toBe(503);
      } finally {
        await blocker.end();
        await restarting.close();
      }
      await app.close();
      await start();
      expect((await upload(session.id, 0, owner.token)).status).toBe(201);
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

    it('binds a durable marker and rejects different, missing and inconsistent volume identities', async () => {
      const { owner, session } = await setReady();
      const first = await upload(session.id, 0, owner.token);
      expect(first.status).toBe(201);
      const [identity] = await db().select().from(audioStorageIdentity);
      expect(identity?.volumeId).toMatch(/^[0-9a-f-]{36}$/);
      const marker = join(root, storageIdentityFile);
      const stored = await readFile(marker, 'utf8');
      expect(stored).toBe(
        identity!.namespace + ' ' + identity!.volumeId + '\n',
      );
      await rm(marker);
      expect((await upload(session.id, 0, owner.token)).status).toBe(503);
      await writeFile(marker, stored, { mode: 0o600 });
      await app.close();

      const other = await mkdtemp(join(tmpdir(), 'tracemate-wrong-volume-'));
      try {
        for (const [storage, contents] of [
          [other, undefined],
          [root, undefined],
          [root, identity!.namespace + ' ' + randomUUID() + '\n'],
          [root, 'incomplete'],
        ] as const) {
          if (storage === root) {
            await rm(marker, { force: true });
            if (contents) await writeFile(marker, contents, { mode: 0o600 });
          }
          const invalid = buildServer(config(storage));
          try {
            await expect(
              invalid.listen({ host: '127.0.0.1', port: 0 }),
            ).rejects.toThrow(/storage identity/i);
          } finally {
            await invalid.close();
          }
        }
        expect(await readdir(other)).toEqual([]);
        await writeFile(marker, stored, { mode: 0o600 });
        await start();
        expect(await upload(session.id, 0, owner.token)).toMatchObject({
          status: 200,
          body: first.body,
        });
        expect(await db().select().from(audioStorageIdentity)).toEqual([
          identity,
        ]);
      } finally {
        await rm(other, { recursive: true, force: true });
      }
    });

    it('allows only one storage owner during concurrent first initialization', async () => {
      await db().update(audioStorageIdentity).set({ volumeId: null });
      await app.close();
      await rm(join(root, storageIdentityFile));
      const starters = [buildServer(config()), buildServer(config())];
      try {
        const results = await Promise.allSettled(
          starters.map((candidate) =>
            candidate.listen({ host: '127.0.0.1', port: 0 }),
          ),
        );
        expect(results.map(({ status }) => status).sort()).toEqual([
          'fulfilled',
          'rejected',
        ]);
        const rejected = results.find((result) => result.status === 'rejected');
        expect(rejected?.reason).toMatchObject({
          message: 'Another API instance owns the audio volume.',
        });
        const winner =
          starters[
            results.findIndex((result) => result.status === 'fulfilled')
          ]!;
        const [identity] = await winner
          .database!.select()
          .from(audioStorageIdentity);
        expect(await readFile(join(root, storageIdentityFile), 'utf8')).toBe(
          identity!.namespace + ' ' + identity!.volumeId + '\n',
        );
      } finally {
        await Promise.all(starters.map((candidate) => candidate.close()));
      }
      await start();
    });

    it('forces synchronous commit of a withdrawal with asynchronous database defaults', async () => {
      const { owner, session } = await setReady();
      expect((await upload(session.id, 0, owner.token)).status).toBe(201);
      const url = new URL(config().database!.connectionString);
      url.searchParams.set('options', '-c synchronous_commit=off');
      await app.close();
      await start({ DATABASE_URL: url.href });
      await db().execute(sql`
      CREATE TABLE withdrawal_commit_observations (source text, setting text);
      CREATE FUNCTION observe_withdrawal_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO withdrawal_commit_observations VALUES(TG_TABLE_NAME,current_setting('synchronous_commit'));
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER observe_withdrawal AFTER INSERT ON consent_records
      FOR EACH ROW WHEN (NEW.decision = 'withdrawn') EXECUTE FUNCTION observe_withdrawal_commit();
    `);
      const baseline = await db().execute<{ synchronous_commit: string }>(
        sql`SHOW synchronous_commit`,
      );
      expect(baseline.rows[0]?.synchronous_commit).toBe('off');
      const key = randomUUID();
      const first = await changeConsent(owner.token, withdrawal, key);
      expect(first.status).toBe(201);
      expect(await changeConsent(owner.token, withdrawal, key)).toMatchObject({
        status: 201,
        body: first.body,
      });
      expect(
        (
          await db().execute(
            sql`SELECT * FROM withdrawal_commit_observations ORDER BY source`,
          )
        ).rows,
      ).toEqual([{ source: 'consent_records', setting: 'on' }]);
      await app.close();
      await start({ DATABASE_URL: url.href });
      // A withdrawal quarantines nothing: the audio before it is kept (C4).
      expect(await db().select().from(recordingSessions)).toMatchObject([
        { status: 'open' },
      ]);
      expect((await upload(session.id, 0, owner.token)).status).toBe(200);
    });

    it('runs a controlled decoder wrapper without parent credentials or configuration', async () => {
      const { owner, session } = await setReady();
      const { stdout } = await exec('which', ['ffmpeg']);
      const shim = await mkdtemp(join(tmpdir(), 'tracemate-ffmpeg-shim-'));
      const marker = join(shim, 'ran');
      try {
        const names = [
          'JWT_SECRET',
          'DATABASE_URL',
          'JWT_SECRET_FILE',
          'GROQ_API_KEY',
          'GEMINI_API_KEY',
          'UNRELATED_TRACE_TEST',
        ];
        const checks = names.map(
          (name) => 'test -z "${' + name + '+present}" || exit 99',
        );
        const source = [
          '#!/bin/sh',
          ...checks,
          'touch ' + JSON.stringify(marker),
          'exec ' + JSON.stringify(stdout.trim()) + ' "$@"',
        ].join('\n');
        await writeFile(join(shim, 'ffmpeg'), source, { mode: 0o700 });
        for (const name of names)
          vi.stubEnv(name, 'test sentinel present in API only');
        vi.stubEnv('PATH', shim + ':' + process.env.PATH);
        expect((await upload(session.id, 0, owner.token)).status).toBe(201);
        expect(await readFile(marker, 'utf8')).toBe('');
      } finally {
        vi.unstubAllEnvs();
        await rm(shim, { recursive: true, force: true });
      }
    });

    it('bounds authenticated body reception and recovers slots after overload, timeout and disconnect', async () => {
      const { owner, session } = await setReady();
      await app.close();
      await start({
        API_AUDIO_UPLOAD_SLOTS: '2',
        API_AUDIO_BODY_TIMEOUT_MS: '1400',
      });

      function partial(sequence: number) {
        let client: ReturnType<typeof httpRequest>;
        const response = new Promise<number | 'disconnected'>(
          (resolve, reject) => {
            client = httpRequest(
              origin +
                `/api/v1/recording-sessions/${session.id}/chunks/${sequence}`,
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
              (response) => {
                response.resume();
                response.on('end', () => resolve(response.statusCode!));
              },
            );
            client.on('error', (error: NodeJS.ErrnoException) => {
              if (error.code === 'ECONNRESET') resolve('disconnected');
              else reject(error);
            });
            client.write(flac.subarray(0, 128));
          },
        );
        return { response, destroy: () => client.destroy() };
      }

      const slow = partial(0);
      const disconnected = partial(1);
      try {
        await vi.waitFor(async () => {
          const overload = await upload(session.id, 2, owner.token, flac, {
            'x-chunk-sha256': '0'.repeat(64),
          });
          expect(overload.status).toBe(429);
          expect(overload.headers.get('retry-after')).toBe('1');
        });
        expect((await upload(session.id, 2, undefined)).status).toBe(401);
        disconnected.destroy();
        expect(await disconnected.response).toBe('disconnected');
        await vi.waitFor(async () => {
          const recovery = await upload(session.id, 2, owner.token, flac, {
            'x-chunk-sha256': '0'.repeat(64),
          });
          expect(recovery.status).toBe(422);
        });
        expect((await upload(session.id, 2, owner.token)).status).toBe(201);
        expect(await slow.response).toBe(408);
        // Exercise both returned slots together after the remaining body expires.
        await delay(20);
        const uploads = await Promise.all([
          upload(session.id, 0, owner.token),
          upload(session.id, 1, owner.token),
        ]);
        expect(uploads.map(({ status }) => status)).toEqual([201, 201]);
        expect(await db().select().from(audioChunks)).toHaveLength(3);
      } finally {
        slow.destroy();
        disconnected.destroy();
      }
    });

    async function migrateLegacy(entryCount: number) {
      olderSchema = true;
      await app.close();
      await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      await rm(root, { recursive: true, force: true });
      await mkdir(root, { mode: 0o700 });
      const legacy = await mkdtemp(
        join(tmpdir(), 'tracemate-pre-audio-binding-'),
      );
      try {
        const journal = JSON.parse(
          await readFile(
            join(migrationsFolder, 'meta', '_journal.json'),
            'utf8',
          ),
        ) as {
          entries: { tag: string }[];
        };
        const entries = journal.entries.slice(0, entryCount);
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
      } finally {
        await rm(legacy, { recursive: true, force: true });
      }
      await start({ API_AUDIO_STORAGE_DIRECTORY: undefined });
    }

    it('upgrades a populated Task 2.4 schema and replays the intake migrations', async () => {
      await migrateLegacy(4);
      const owner = await account();
      const meeting = await liveMeeting(owner.token, owner.userId);
      const participantId = await seedAttendance(meeting, owner.userId);
      // The grant is written directly: the consent route checks the policy
      // tables, which this older schema does not have yet.
      const recordedAt = new Date();
      // Raw SQL names only the columns of the older schema: the Drizzle
      // table also lists `source`, which migration 0015 adds.
      const [grant] = (
        await db().execute<{ id: string }>(
          sql`INSERT INTO consent_records
              (participant_id, event_number, decision, notice_version, recorded_at)
            VALUES (${participantId}, 1, 'granted', ${noticeVersion}, ${recordedAt.toISOString()})
            RETURNING id`,
        )
      ).rows;
      await db()
        .update(participants)
        .set({ consentState: 'granted', consentEventNumber: 1 })
        .where(eq(participants.id, participantId));
      olderSchema = false;
      await app.close();
      await applyMigrations(config().database!);
      await applyMigrations(config().database!);
      await start();
      expect(await db().select().from(consentRecords)).toMatchObject([
        { id: grant!.id },
      ]);
      expect(
        (
          await openSession(
            participantId,
            owner.token,
            recordingInput(grant!.id, recordedAt.toISOString()),
          )
        ).status,
      ).toBe(201);
    });

    it('adopts a populated pre-binding Task 2.5 volume only after verifying all receipts', async () => {
      await migrateLegacy(5);
      const owner = await account();
      const meeting = await liveMeeting(owner.token, owner.userId);
      const participantId = await seedAttendance(meeting, owner.userId);
      const startedAt = new Date(Date.now() - 60_000);
      await db()
        .update(meetings)
        .set({ startedAt })
        .where(eq(meetings.id, meeting.id));
      // Raw SQL names only the columns of the older schema: the Drizzle
      // table also lists `source`, which migration 0015 adds.
      const [grant] = (
        await db().execute<{ id: string }>(
          sql`INSERT INTO consent_records
              (participant_id, event_number, decision, notice_version, recorded_at)
            VALUES (${participantId}, 1, 'granted', ${noticeVersion}, ${startedAt.toISOString()})
            RETURNING id`,
        )
      ).rows;
      await db()
        .update(participants)
        .set({ consentState: 'granted', consentEventNumber: 1 })
        .where(eq(participants.id, participantId));
      // Raw SQL names only the columns that exist at schema 0005. The Drizzle
      // table also lists the manifest columns that migration 0007 adds.
      const inserted = await db().execute<{ id: string }>(
        sql`INSERT INTO recording_sessions
            (participant_id, consent_id, started_at, clock_uncertainty_ms, mute_mode)
          VALUES (${participantId}, ${grant!.id}, ${startedAt.toISOString()}, 0, 'default')
          RETURNING id`,
      );
      const session = { id: inserted.rows[0]!.id };
      const key = randomUUID();
      const [receipt] = await db()
        .insert(audioChunks)
        .values({
          sessionId: session.id,
          sequence: 0,
          startOffsetMs: 0,
          durationMs: 100,
          byteLength: flac.length,
          sha256: digest(flac),
          storageKey: key,
        })
        .returning();
      const identity = await db().execute<{ namespace: string }>(
        sql`SELECT namespace FROM audio_storage_identity`,
      );
      const path = join(root, identity.rows[0]!.namespace);
      await mkdir(path, { mode: 0o700 });
      await app.close();
      await applyMigrations(config().database!);
      const missing = buildServer(config());
      try {
        await expect(missing.ready()).rejects.toMatchObject({ code: 'ENOENT' });
        expect((await readdir(root)).sort()).toEqual([
          identity.rows[0]!.namespace,
        ]);
      } finally {
        await missing.close();
      }
      await writeFile(join(path, key + '.flac'), flac, { mode: 0o600 });
      await start();
      expect(await db().select().from(audioChunks)).toEqual([receipt]);
      expect((await upload(session.id, 0, owner.token)).status).toBe(200);
      expect(
        (await db().select().from(audioStorageIdentity))[0]?.volumeId,
      ).toBeTruthy();
    });
  },
);
