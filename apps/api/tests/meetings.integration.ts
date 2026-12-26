import { randomBytes, randomUUID } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AuthSession,
  Meeting,
  MeetingPage,
  MeetingParticipantPage,
  OwnParticipant,
  RecordingConsentStatus,
} from '@tracemate/contracts';
import { desc, eq, sql } from 'drizzle-orm';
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
import { applyMigrations, migrationsFolder } from '../src/db/migrations.js';
import {
  consentNotices,
  consentRecords,
  participants,
  projectMembers,
  projects,
  users,
} from '../src/db/schema.js';
import { buildServer } from '../src/server.js';
import { currentAgreements } from './agreements.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const secret = randomBytes(32).toString('base64url');
const projectsPath = '/api/v1/projects';
const configFor = (name: string) => {
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  return readApiConfig({
    DATABASE_URL: url.href,
    API_LOG_LEVEL: 'silent',
    JWT_SECRET: secret,
  });
};

describe('meeting and consent HTTP API', () => {
  let databaseName: string;
  let app: ReturnType<typeof buildServer>;
  let origin: string;
  let nextUser = 0;

  async function start() {
    app = buildServer(configFor(databaseName));
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  }

  beforeAll(async () => admin.connect());
  afterAll(async () => admin.end());
  beforeEach(async () => {
    databaseName = `tracemate_meetings_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    const { database } = configFor(databaseName);
    if (!database) throw new Error('Missing disposable database.');
    await applyMigrations(database);
    await start();
  });
  afterEach(async () => {
    try {
      await app?.close();
    } finally {
      if (databaseName)
        await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    }
  });

  async function request<T>(
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    key?: string,
  ) {
    const response = await fetch(origin + path, {
      method,
      signal: AbortSignal.timeout(5_000),
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: response.status,
      body: (response.status === 204 ? null : await response.json()) as T,
      cache: response.headers.get('cache-control'),
    };
  }

  async function account(label: string) {
    const email = `${label}-${++nextUser}@example.test`;
    const password = 'Disposable meeting test password';
    const registration = await request(
      'POST',
      '/api/v1/auth/accounts',
      undefined,
      { email, password, displayName: label, agreements: currentAgreements },
    );
    expect(registration.status).toBe(201);
    const signedIn = await request<AuthSession>(
      'POST',
      '/api/v1/auth/sessions',
      undefined,
      { email, password },
    );
    expect(signedIn.status).toBe(201);
    return {
      id: signedIn.body.user.id,
      token: signedIn.body.accessToken,
      email,
    };
  }

  async function project(token: string) {
    const created = await request<{ id: string }>(
      'POST',
      projectsPath,
      token,
      { name: 'Meetings' },
      randomUUID(),
    );
    expect(created.status).toBe(201);
    return `${projectsPath}/${created.body.id}`;
  }

  async function invite(
    scope: string,
    token: string,
    member: { email: string },
  ) {
    const result = await request(
      'POST',
      `${scope}/members`,
      token,
      { email: member.email },
      randomUUID(),
    );
    expect(result.status).toBe(201);
  }

  async function setRole(
    scope: string,
    token: string,
    member: { id: string },
    roleKey: string,
  ) {
    return request('PUT', `${scope}/members/${member.id}`, token, { roleKey });
  }

  async function coLeaderOf(scope: string, ownerToken: string) {
    const leader = await account('co-leader');
    await invite(scope, ownerToken, leader);
    expect((await setRole(scope, ownerToken, leader, 'co_leader')).status).toBe(
      200,
    );
    return leader;
  }

  const startsAt = '2026-12-20T17:00:00.000Z';
  const schedule = (path: string, token: string, key: string = randomUUID()) =>
    request<Meeting>(
      'POST',
      `${path}/meetings`,
      token,
      { title: '  Project meeting  ', startsAt },
      key,
    );
  const meetingPath = (meeting: Meeting) => `/api/v1/meetings/${meeting.id}`;
  const transition = (path: string, token: string, status: string) =>
    request<Meeting>('PATCH', path, token, { status });
  const attend = (path: string, token: string, conferenceApp = 'teams') =>
    request<OwnParticipant>('PUT', `${path}/participants/me`, token, {
      conferenceApp,
    });
  /** Settings → Privacy & recording, for the whole account (ADR 037). */
  const changeConsent = (
    token: string,
    body:
      { decision: 'withdrawn'; decidedAt?: string } | { decision: 'granted' },
    key: string = randomUUID(),
  ) =>
    request<RecordingConsentStatus>(
      'POST',
      '/api/v1/users/me/recording-consent',
      token,
      body.decision === 'granted'
        ? { ...body, noticeVersion: currentAgreements.recordingVersion }
        : body,
      key,
    );

  it('reads only the caller attendance and current meeting status without creating attendance', async () => {
    const owner = await account('owner');
    const member = await account('member');
    const outsider = await account('outsider');
    const projects = await project(owner.token);
    const user = await request<{ email: string }>(
      'GET',
      '/api/v1/users/me',
      member.token,
    );
    expect(
      (
        await request(
          'POST',
          projects + '/members',
          owner.token,
          { email: user.body.email, roleKey: 'member' },
          randomUUID(),
        )
      ).status,
    ).toBe(201);
    const scheduled = await schedule(projects, owner.token);
    const path = meetingPath(scheduled.body);
    const own = path + '/participants/me';
    expect(await request('GET', own, member.token)).toMatchObject({
      status: 200,
      body: {
        meetingStatus: 'scheduled',
        meetingEndedAt: null,
        participant: null,
      },
      cache: 'no-store',
    });
    expect((await request('GET', own, outsider.token)).status).toBe(404);
    expect((await request('GET', own)).status).toBe(401);
    expect((await transition(path, owner.token, 'in_progress')).status).toBe(
      200,
    );
    expect((await attend(path, owner.token)).status).toBe(201);
    expect((await request('GET', own, member.token)).body).toEqual({
      meetingStatus: 'in_progress',
      recordingStartedAt: null,
      meetingEndedAt: null,
      recordingStoppedAt: null,
      participant: null,
    });
    // Joining with the account's recording consent grants the attendance at
    // once (ADR 037). The answer names the grant a recording will cite.
    const joined = await attend(path, member.token);
    expect(joined.status).toBe(201);
    expect(joined.body).toMatchObject({
      consentState: 'granted',
      consentId: expect.any(String),
      recorderPresence: null,
    });
    expect((await request('GET', own, member.token)).body).toMatchObject({
      participant: {
        id: joined.body.id,
        consentState: 'granted',
        consentId: joined.body.consentId,
      },
    });
    const ended = await transition(path, owner.token, 'ended');
    expect(ended.status).toBe(200);
    // The recorder trims its final chunk to this authoritative end (FIX-03).
    expect((await request('GET', own, member.token)).body).toMatchObject({
      meetingStatus: 'ended',
      meetingEndedAt: ended.body.endedAt,
    });
    // A withdrawal made after the end leaves the ended meeting alone: its
    // capture ended first.
    expect(
      (await changeConsent(member.token, { decision: 'withdrawn' })).status,
    ).toBe(201);
    expect((await request('GET', own, member.token)).body).toMatchObject({
      meetingStatus: 'ended',
      participant: {
        id: joined.body.id,
        consentState: 'granted',
        consentId: joined.body.consentId,
      },
    });
  });

  it('binds live HTTP pagination to its original resource and scope', async () => {
    const { token } = await account('owner');
    const first = await project(token);
    const second = await project(token);
    const firstId = first.split('/').at(-1)!;
    const db = app.database!;
    const meeting = (await schedule(first, token)).body;
    expect(
      (await transition(meetingPath(meeting), token, 'in_progress')).status,
    ).toBe(200);
    await db.execute(sql`INSERT INTO meetings (project_id, host_user_id, title, starts_at)
      SELECT ${firstId}::uuid, ${meeting.hostUserId}::uuid, 'Page fixture ' || n, now() FROM generate_series(1, 50) AS n`);
    const page = await request<MeetingPage>('GET', first + '/meetings', token);
    expect(page.status).toBe(200);
    expect(page.body.items).toHaveLength(50);
    const cursor = page.body.nextCursor!;
    expect(cursor).toBeTruthy();
    const next = await request<MeetingPage>(
      'GET',
      `${projectsPath}/${firstId.toUpperCase()}/meetings?cursor=${cursor}`,
      token,
    );
    expect(next.status).toBe(200);
    expect(next.body.items).toHaveLength(1);
    expect(next.body.nextCursor).toBeNull();
    expect(page.body.items.map(({ id }) => id)).not.toContain(
      next.body.items[0]?.id,
    );

    for (const path of [
      second + '/meetings',
      meetingPath(meeting) + '/participants',
      first + '/members',
      projectsPath,
    ]) {
      expect(
        (await request('GET', path + '?cursor=' + cursor, token)).status,
      ).toBe(400);
    }
    const [version, , signature] = cursor.split('.');
    const changed = `${version}.${Buffer.from(randomUUID()).toString('base64url')}.${signature}`;
    for (const invalid of [
      changed,
      cursor + 'x',
      'not!base64',
      Buffer.from(meeting.id).toString('base64url'),
    ]) {
      expect(
        (await request('GET', first + '/meetings?cursor=' + invalid, token))
          .status,
      ).toBe(400);
    }

    const otherMeeting = (
      await request<Meeting>(
        'POST',
        first + '/meetings',
        token,
        { title: 'Another meeting', startsAt },
        randomUUID(),
      )
    ).body;
    await db.execute(sql`
      WITH fixture_users AS (
        INSERT INTO users (email, display_name, password_hash)
        SELECT 'cursor-fixture-' || n || '@example.test', 'Cursor fixture', 'unused'
        FROM generate_series(1, 51) AS n
        RETURNING id
      ), fixture_members AS (
        INSERT INTO project_members (project_id, user_id, role_key)
        SELECT ${firstId}::uuid, id, 'member' FROM fixture_users
        RETURNING project_id, user_id
      )
      INSERT INTO participants (meeting_id, project_id, user_id, conference_app)
      SELECT ${meeting.id}::uuid, project_id, user_id, 'teams' FROM fixture_members
    `);
    const attendance = await request<MeetingParticipantPage>(
      'GET',
      meetingPath(meeting) + '/participants',
      token,
    );
    expect(attendance.status).toBe(200);
    expect(attendance.body.items).toHaveLength(50);
    const attendanceCursor = attendance.body.nextCursor!;
    expect(attendanceCursor).toBeTruthy();
    const attendanceNext = await request<MeetingParticipantPage>(
      'GET',
      meetingPath({ ...meeting, id: meeting.id.toUpperCase() }) +
        '/participants?cursor=' +
        attendanceCursor,
      token,
    );
    expect(attendanceNext.status).toBe(200);
    expect(attendanceNext.body.items).toHaveLength(1);
    expect(attendanceNext.body.nextCursor).toBeNull();
    // Every page carries the account display name (Task 3.8).
    expect(
      new Set(
        [...attendance.body.items, ...attendanceNext.body.items].map(
          (item) => item.displayName,
        ),
      ),
    ).toEqual(new Set(['Cursor fixture']));
    for (const path of [
      first + '/meetings',
      meetingPath(otherMeeting) + '/participants',
    ]) {
      expect(
        (await request('GET', path + '?cursor=' + attendanceCursor, token))
          .status,
      ).toBe(400);
    }
  });

  it('schedules valid RFC 3339 UTC case variants and rejects invalid input over HTTP', async () => {
    const { token } = await account('owner');
    const scope = await project(token);
    const key = randomUUID();
    const scheduleAt = (title: string, startsAt: string) =>
      request<Meeting>(
        'POST',
        scope + '/meetings',
        token,
        { title, startsAt },
        key,
      );
    const first = await scheduleAt(
      '  Project meeting  ',
      '2028-02-29t12:30:00.125456Z',
    );
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      title: 'Project meeting',
      startsAt: '2028-02-29T12:30:00.125Z',
    });
    expect(
      await scheduleAt('Project meeting', '2028-02-29T12:30:00.125z'),
    ).toEqual(first);
    for (const title of ['   ', '\t\n', 'Line\nbreak', '\ud800']) {
      expect((await scheduleAt(title, '2028-02-29T12:30:00Z')).status).toBe(
        400,
      );
    }
    for (const value of [
      '2027-02-29T12:30:00Z',
      '2028-02-29T24:00:00Z',
      '2028-02-29T12:30:60Z',
      '2028-02-29T12:30:00+00:00',
      '0000-01-01T00:00:00Z',
    ]) {
      expect((await scheduleAt('Meeting', value)).status).toBe(400);
    }
  });

  it('schedules, reads and serializes idempotent lifecycle transitions', async () => {
    const owner = await account('owner');
    const scope = await project(owner.token);
    const key = randomUUID();
    const created = await Promise.all(
      Array.from({ length: 4 }, () => schedule(scope, owner.token, key)),
    );
    const first = created[0]!;
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      title: 'Project meeting',
      startsAt,
      status: 'scheduled',
      startedAt: null,
      endedAt: null,
    });
    expect(created).toEqual(Array(4).fill(first));
    const path = meetingPath(first.body);
    const list = await request<MeetingPage>(
      'GET',
      `${scope}/meetings`,
      owner.token,
    );
    expect(list.body).toEqual({ items: [first.body], nextCursor: null });
    expect((await request('GET', path, owner.token)).body).toEqual(first.body);
    expect(
      (await request('GET', `${scope}/meetings?cursor=bad`, owner.token))
        .status,
    ).toBe(400);
    expect(
      (
        await request(
          'POST',
          `${scope}/meetings`,
          owner.token,
          { title: 'Different', startsAt },
          key,
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await request(
          'POST',
          `${scope}/meetings`,
          owner.token,
          { title: 'Invalid date', startsAt: '2026-02-30T15:00:00Z' },
          randomUUID(),
        )
      ).status,
    ).toBe(400);
    expect((await attend(path, owner.token)).status).toBe(409);
    expect((await transition(path, owner.token, 'ended')).status).toBe(409);
    expect((await transition(path, owner.token, 'scheduled')).status).toBe(400);

    const started = await Promise.all(
      Array.from({ length: 4 }, () =>
        transition(path, owner.token, 'in_progress'),
      ),
    );
    expect(started[0]?.status).toBe(200);
    expect(started).toEqual(Array(4).fill(started[0]));
    expect(started[0]?.body).toMatchObject({
      startsAt,
      status: 'in_progress',
      startedAt: expect.any(String),
      endedAt: null,
    });
    expect(await transition(path, owner.token, 'in_progress')).toEqual(
      started[0],
    );

    const joined = await Promise.all(
      Array.from({ length: 5 }, () => attend(path, owner.token)),
    );
    expect(joined.map((response) => response.status).sort()).toEqual([
      200, 200, 200, 200, 201,
    ]);
    expect(joined.map((response) => response.body)).toEqual(
      Array(5).fill(joined[0]!.body),
    );
    // Concurrent first joins copy one grant from the account (ADR 037).
    expect(joined[0]?.body).toMatchObject({
      displayName: 'owner',
      consentState: 'granted',
      consentId: expect.any(String),
      conferenceApp: 'teams',
      recorderPresence: null,
    });
    expect((await attend(path, owner.token, 'zoom')).body).toEqual(
      joined[0]?.body,
    );

    const ended = await Promise.all(
      Array.from({ length: 4 }, () => transition(path, owner.token, 'ended')),
    );
    expect(ended[0]?.status).toBe(200);
    expect(ended).toEqual(Array(4).fill(ended[0]));
    expect(ended[0]?.body).toMatchObject({
      startsAt,
      status: 'ended',
      startedAt: started[0]?.body.startedAt,
      endedAt: expect.any(String),
    });
    expect(Date.parse(ended[0]!.body.endedAt!)).toBeGreaterThanOrEqual(
      Date.parse(started[0]!.body.startedAt!),
    );
    expect((await transition(path, owner.token, 'in_progress')).status).toBe(
      409,
    );
    // The end closed the stay that the join opened (FEAT-09); nothing else
    // about the attendance changed.
    const afterEnd: OwnParticipant = {
      ...joined[0]!.body,
      present: false,
      intervals: [
        {
          joinedAt: joined[0]!.body.intervals![0]!.joinedAt,
          leftAt: ended[0]!.body.endedAt,
          leaveReason: 'meeting_ended',
        },
      ],
    };
    expect((await attend(path, owner.token)).body).toEqual(afterEnd);
    const attendance = await request<MeetingParticipantPage>(
      'GET',
      `${path}/participants`,
      owner.token,
    );
    // Only the person's own answer names their grant.
    const listed: Partial<OwnParticipant> = { ...afterEnd };
    delete listed.consentId;
    delete listed.consentGrantedAt;
    expect(attendance.body).toEqual({ items: [listed], nextCursor: null });
  });

  it('serializes an end racing a first join and accepts a withdrawal decided before the end', async () => {
    const owner = await account('owner');
    const member = await account('member');
    const scope = await project(owner.token);
    await invite(scope, owner.token, member);
    const created = await schedule(scope, owner.token);
    const path = meetingPath(created.body);
    const started = await transition(path, owner.token, 'in_progress');
    expect(started.status).toBe(200);
    const own = await attend(path, owner.token);
    expect(own.body.consentState).toBe('granted');

    const [ended, joined] = await Promise.all([
      transition(path, owner.token, 'ended'),
      attend(path, member.token),
    ]);
    expect(ended.status).toBe(200);
    expect([201, 409]).toContain(joined.status);
    if (joined.status === 201) {
      expect(Date.parse(joined.body.joinedAt)).toBeLessThanOrEqual(
        Date.parse(ended.body.endedAt!),
      );
      expect((await attend(path, member.token)).body).toEqual(joined.body);
    } else {
      expect((await attend(path, member.token)).status).toBe(409);
    }
    // Decided offline before the end and delivered after it: the meeting was
    // live at that moment, so its grant is closed.
    const decidedAt = new Date(
      Date.parse(ended.body.endedAt!) - 1,
    ).toISOString();
    expect(
      (await changeConsent(owner.token, { decision: 'withdrawn', decidedAt }))
        .status,
    ).toBe(201);
    expect((await attend(path, owner.token)).body).toMatchObject({
      consentState: 'withdrawn',
      consentId: null,
    });
  });

  it('enforces all meeting roles, project isolation and participant ownership', async () => {
    const owner = await account('owner');
    const scope = await project(owner.token);
    const leader = await account('leader');
    const reviewer = await account('reviewer');
    const member = await account('member');
    const outsider = await account('outsider');
    const actors = { owner, leader, reviewer, member, outsider };
    for (const actor of [leader, reviewer, member])
      await invite(scope, owner.token, actor);
    expect(
      (await setRole(scope, owner.token, leader, 'co_leader')).status,
    ).toBe(200);
    const created = await schedule(scope, leader.token);
    expect(created.status).toBe(201);
    const path = meetingPath(created.body);
    expect((await transition(path, leader.token, 'in_progress')).status).toBe(
      200,
    );
    const first = await attend(path, member.token);
    expect(first.status).toBe(201);

    const secondProject = await project(outsider.token);
    const unrelated = await schedule(secondProject, outsider.token);
    expect(unrelated.status).toBe(201);
    for (const [role, actor] of Object.entries(actors)) {
      const outside = role === 'outsider';
      const manages = role === 'leader';
      const canRead = outside ? 404 : 200;
      expect(
        (await request('GET', `${scope}/meetings`, actor.token)).status,
      ).toBe(canRead);
      expect((await request('GET', path, actor.token)).status).toBe(canRead);
      // Consent is given in Settings now (FEAT-03): the meeting consent notice
      // and the per-meeting consent routes are gone for every role.
      expect(
        (await request('GET', `${path}/consent-notice`, actor.token)).status,
      ).toBe(404);
      expect(
        (
          await request(
            'POST',
            `/api/v1/participants/${first.body.id}/consents`,
            actor.token,
            { decision: 'granted', noticeVersion: 'recording-v1' },
            randomUUID(),
          )
        ).status,
      ).toBe(404);
      expect(
        (await request('GET', `${path}/participants`, actor.token)).status,
      ).toBe(outside ? 404 : manages ? 200 : 403);
      expect((await schedule(scope, actor.token)).status).toBe(
        outside ? 404 : manages ? 200 : 409,
      );
      expect((await transition(path, actor.token, 'in_progress')).status).toBe(
        outside ? 404 : manages ? 200 : 403,
      );
      expect((await attend(path, actor.token)).status).toBe(
        outside ? 404 : role === 'member' ? 200 : 201,
      );
    }

    const unknown = `/api/v1/meetings/${randomUUID()}`;
    for (const pathToHide of [path, unknown]) {
      const response = await request('PATCH', pathToHide, outsider.token, {
        status: 'ended',
      });
      expect(response).toMatchObject({
        status: 404,
        body: { code: 'meeting_not_found' },
        cache: 'no-store',
      });
    }
    expect(
      (await request('GET', meetingPath(unrelated.body), owner.token)).status,
    ).toBe(404);

    const expires = Math.floor(Date.now() / 1000) - 1;
    const expired = app.jwt.sign({
      sub: owner.id,
      jti: randomUUID(),
      iat: expires - 86400,
      exp: expires,
    });
    expect(
      (await request('DELETE', '/api/v1/auth/sessions/current', owner.token))
        .status,
    ).toBe(204);
    for (const token of [undefined, 'invalid-token', expired, owner.token]) {
      expect((await request('GET', path, token)).status).toBe(401);
      expect((await attend(path, token ?? '')).status).toBe(401);
    }
    // This one creates five accounts (bcrypt, cost 12) and walks every role, so
    // a loaded Windows machine took longer than the 5 s default once (FIX-07).
  }, 30_000);

  it('transfers one Host atomically and leaves project roles, consent and recording intact', async () => {
    const owner = await account('project-leader');
    const scope = await project(owner.token);
    const coLeader = await coLeaderOf(scope, owner.token);
    const member = await account('member-host');
    const outsider = await account('outsider');
    await invite(scope, owner.token, member);
    const created = await schedule(scope, member.token);
    expect(created).toMatchObject({
      status: 201,
      body: { hostUserId: member.id, recordingStartedAt: null },
    });
    const path = meetingPath(created.body);
    const start = (actor: { token: string }) =>
      transition(path, actor.token, 'in_progress');
    const transfer = (actor: { token: string }, target: { id: string }) =>
      request<Meeting>('PUT', path + '/host', actor.token, {
        userId: target.id,
      });
    const group = (actor: { token: string }, recording: boolean) =>
      request<Meeting>('PUT', path + '/recording', actor.token, { recording });
    const roster = (actor: { token: string }) =>
      request('GET', path + '/participants', actor.token);
    const coverage = (actor: { token: string }) =>
      request('GET', path + '/recording-coverage', actor.token);
    const finalize = (actor: { token: string }) =>
      request('POST', path + '/processing-jobs', actor.token, {}, randomUUID());
    const remove = (actor: { token: string }, target: { id: string }) =>
      request('DELETE', scope + '/members/' + target.id, actor.token);

    expect((await start(owner)).status).toBe(403);
    expect((await start(coLeader)).status).toBe(403);
    expect((await start(member)).status).toBe(200);
    expect((await transfer(member, outsider)).status).toBe(409);
    expect((await transfer(member, owner)).status).toBe(409);
    await attend(path, owner.token);
    await attend(path, coLeader.token);
    const own = await attend(path, member.token);
    for (const actor of [owner, coLeader]) {
      expect((await group(actor, true)).status).toBe(403);
      expect((await roster(actor)).status).toBe(403);
      expect((await coverage(actor)).status).toBe(403);
      expect((await finalize(actor)).status).toBe(403);
      expect((await transfer(actor, member)).status).toBe(403);
    }
    expect((await group(outsider, true)).status).toBe(404);
    expect((await remove(coLeader, member)).status).toBe(403);
    expect((await remove(owner, member)).body).toMatchObject({
      code: 'member_hosts_meeting',
    });
    expect((await remove(owner, coLeader)).body).toMatchObject({
      code: 'member_in_live_meeting',
    });
    expect((await setRole(scope, owner.token, coLeader, 'leader')).status).toBe(
      200,
    );
    expect(
      (await request<Meeting>('GET', path, coLeader.token)).body.hostUserId,
    ).toBe(member.id);

    const recording = await group(member, true);
    expect(recording).toMatchObject({
      status: 200,
      body: { recordingStartedAt: expect.any(String) },
    });
    const changes = await Promise.all([
      transfer(member, owner),
      transfer(member, coLeader),
    ]);
    expect(changes.map(({ status }) => status).sort()).toEqual([200, 403]);
    const winner = changes[0]?.status === 200 ? owner : coLeader;
    const current = await request<Meeting>('GET', path, winner.token);
    expect(current.body).toMatchObject({
      hostUserId: winner.id,
      recordingStartedAt: recording.body.recordingStartedAt,
    });
    expect((await attend(path, member.token)).body).toEqual(own.body);
    expect((await roster(member)).status).toBe(403);
    expect((await group(member, false)).status).toBe(403);
    expect((await finalize(member)).status).toBe(403);
    expect((await roster(winner)).status).toBe(200);
    expect((await coverage(winner)).status).toBe(200);
    expect((await transition(path, winner.token, 'ended')).status).toBe(200);
    expect((await finalize(winner)).body).toMatchObject({
      code: 'recordings_incomplete',
    });
    expect((await remove(coLeader, member)).status).toBe(204);
    expect((await request('GET', path, member.token)).status).toBe(404);
    const historical = await app
      .database!.select()
      .from(participants)
      .where(eq(participants.id, own.body.id));
    expect(historical).toMatchObject([
      { userId: member.id, consentState: 'granted' },
    ]);
    await invite(scope, coLeader.token, member);
    expect((await request('GET', path, member.token)).status).toBe(200);
  }, 30_000);

  it('keeps a Member-hosted meeting and group recording live when the Host signs out', async () => {
    const leader = await account('leader');
    const member = await account('member');
    const scope = await project(leader.token);
    await invite(scope, leader.token, member);
    const path = meetingPath((await schedule(scope, member.token)).body);
    expect((await transition(path, member.token, 'in_progress')).status).toBe(
      200,
    );
    const started = await request<Meeting>(
      'PUT',
      path + '/recording',
      member.token,
      { recording: true },
    );
    expect(started.status).toBe(200);
    expect(
      (await request('DELETE', '/api/v1/auth/sessions/current', member.token))
        .status,
    ).toBe(204);
    expect(
      (await request<Meeting>('GET', path, leader.token)).body,
    ).toMatchObject({
      status: 'in_progress',
      hostUserId: member.id,
      recordingStartedAt: started.body.recordingStartedAt,
    });
    expect((await transition(path, leader.token, 'ended')).status).toBe(403);
  });

  it('copies the account consent into the attendance and keeps its history across retries and restart (ADR 037)', async () => {
    const owner = await account('owner');
    const scope = await project(owner.token);
    const path = meetingPath((await schedule(scope, owner.token)).body);
    expect((await transition(path, owner.token, 'in_progress')).status).toBe(
      200,
    );
    const joined = await attend(path, owner.token);
    expect(joined.status).toBe(201);
    expect(joined.body.consentState).toBe('granted');
    const id = joined.body.id;
    const firstGrant = joined.body.consentId;
    /** The server's own record of the grant a response names. */
    const grantTime = async (grant: string | null) =>
      (
        await app
          .database!.select({ at: consentRecords.recordedAt })
          .from(consentRecords)
          .where(eq(consentRecords.id, grant!))
      )[0]!.at.toISOString();
    expect(joined.body.consentGrantedAt).toBe(await grantTime(firstGrant));

    // Joining again, or from several devices at once, copies no second grant.
    const again = await Promise.all(
      Array.from({ length: 4 }, () => attend(path, owner.token)),
    );
    for (const response of again)
      expect(response).toMatchObject({
        status: 200,
        body: { id, consentState: 'granted', consentId: firstGrant },
      });

    // A withdrawal in Settings closes the live meeting's grant, and joining
    // again does not reopen it.
    expect(
      (await changeConsent(owner.token, { decision: 'withdrawn' })).status,
    ).toBe(201);
    expect((await attend(path, owner.token)).body).toMatchObject({
      consentState: 'withdrawn',
      consentId: null,
      consentGrantedAt: null,
    });
    // Consent given again opens a new window in the same attendance.
    const regrantKey = randomUUID();
    const regranted = await changeConsent(
      owner.token,
      { decision: 'granted' },
      regrantKey,
    );
    expect(regranted).toMatchObject({
      status: 201,
      body: { state: 'consented' },
    });
    expect(
      await changeConsent(owner.token, { decision: 'granted' }, regrantKey),
    ).toEqual(regranted);
    const reopened = await attend(path, owner.token);
    expect(reopened.body).toMatchObject({ id, consentState: 'granted' });
    expect(reopened.body.consentId).not.toBe(firstGrant);
    expect(reopened.body.consentGrantedAt).toBe(
      await grantTime(reopened.body.consentId),
    );

    // An account without consent joins as pending, and its grant reaches the
    // live meeting it attends when given.
    const member = await account('member');
    await invite(scope, owner.token, member);
    expect(
      (await changeConsent(member.token, { decision: 'withdrawn' })).status,
    ).toBe(201);
    const pending = await attend(path, member.token);
    expect(pending.body).toMatchObject({
      consentState: 'pending',
      consentId: null,
    });
    expect(
      (await changeConsent(member.token, { decision: 'granted' })).status,
    ).toBe(201);
    expect((await attend(path, member.token)).body).toMatchObject({
      id: pending.body.id,
      consentState: 'granted',
      consentId: expect.any(String),
    });

    expect((await transition(path, owner.token, 'ended')).status).toBe(200);
    await app.close();
    await start();
    const after = await attend(path, owner.token);
    expect(after).toMatchObject({
      status: 200,
      body: {
        id,
        consentState: 'granted',
        consentId: reopened.body.consentId,
        recorderPresence: null,
      },
    });
    expect(after.body.joinedAt).toBe(joined.body.joinedAt);
    const db = app.database!;
    const events = (
      await db
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.participantId, id))
    ).sort((a, b) => a.eventNumber - b.eventNumber);
    expect(
      events.map(({ eventNumber, decision, source, noticeVersion }) => ({
        eventNumber,
        decision,
        source,
        noticeVersion,
      })),
    ).toEqual(
      ['granted', 'withdrawn', 'granted'].map((decision, index) => ({
        eventNumber: index + 1,
        decision,
        source: 'account',
        noticeVersion: currentAgreements.recordingVersion,
      })),
    );
    expect(events[0]?.id).toBe(firstGrant);
    expect(events[2]?.id).toBe(reopened.body.consentId);
    await expect(
      db
        .update(consentRecords)
        .set({ decision: 'granted' })
        .where(eq(consentRecords.id, events[1]!.id)),
    ).rejects.toThrow();
    await expect(
      db
        .update(consentNotices)
        .set({ text: 'Changed' })
        .where(eq(consentNotices.version, currentAgreements.recordingVersion)),
    ).rejects.toThrow();
    const [row] = await db
      .select()
      .from(participants)
      .where(eq(participants.id, id));
    expect(row).toMatchObject({
      consentState: 'granted',
      consentEventNumber: 3,
    });
  });

  it('names the grant that opened the current window, also after a second grant in it from before FEAT-03', async () => {
    const owner = await account('owner');
    const scope = await project(owner.token);
    const path = meetingPath((await schedule(scope, owner.token)).body);
    expect((await transition(path, owner.token, 'in_progress')).status).toBe(
      200,
    );
    const joined = await attend(path, owner.token);
    const opener = joined.body.consentId;
    expect(opener).toEqual(expect.any(String));
    // A newer notice accepted in the meeting used to append a second grant
    // to a granted attendance. It opened no new window.
    const db = app.database!;
    await db
      .insert(consentNotices)
      .values({ version: 'recording-v9', text: 'A later notice.' });
    await db.insert(consentRecords).values({
      participantId: joined.body.id,
      eventNumber: 2,
      decision: 'granted',
      noticeVersion: 'recording-v9',
    });
    await db
      .update(participants)
      .set({ consentEventNumber: 2 })
      .where(eq(participants.id, joined.body.id));
    expect((await attend(path, owner.token)).body.consentId).toBe(opener);
    // After a withdrawal and a new grant, the new grant opens the window.
    expect(
      (await changeConsent(owner.token, { decision: 'withdrawn' })).status,
    ).toBe(201);
    expect(
      (await changeConsent(owner.token, { decision: 'granted' })).status,
    ).toBe(201);
    const [latest] = await db
      .select()
      .from(consentRecords)
      .where(eq(consentRecords.participantId, joined.body.id))
      .orderBy(desc(consentRecords.eventNumber))
      .limit(1);
    expect(latest).toMatchObject({ eventNumber: 4, decision: 'granted' });
    expect((await attend(path, owner.token)).body.consentId).toBe(latest!.id);
  });

  it('upgrades a populated Task 2.3 database and replays migrations once', async () => {
    const legacyName = `tracemate_upgrade_${randomUUID().replaceAll('-', '')}`;
    const fixture = await mkdtemp(join(tmpdir(), 'tracemate-task24-'));
    const { database } = configFor(legacyName);
    if (!database) throw new Error('Missing disposable database.');
    await admin.query(`CREATE DATABASE "${legacyName}"`);
    let legacyApp: ReturnType<typeof buildServer> | undefined;
    try {
      await mkdir(join(fixture, 'meta'));
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8'),
      ) as { entries: { tag: string }[] };
      const entries = journal.entries.slice(0, 3);
      await writeFile(
        join(fixture, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries }),
      );
      for (const { tag } of entries)
        await copyFile(
          join(migrationsFolder, `${tag}.sql`),
          join(fixture, `${tag}.sql`),
        );
      await applyMigrations(database, fixture);
      legacyApp = buildServer(configFor(legacyName));
      const db = legacyApp.database!;
      const legacyProject = await db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({
            email: 'legacy@example.test',
            displayName: 'Legacy',
            passwordHash: 'test-hash',
          })
          .returning();
        const projectId = randomUUID();
        await tx.execute(
          sql`insert into projects (id, name) values (${projectId}, 'Legacy project')`,
        );
        await tx.execute(sql`insert into project_members (project_id, user_id, role_key)
          values (${projectId}, ${user!.id}, 'owner')`);
        return { id: projectId, legacyOwnerId: user!.id };
      });

      await applyMigrations(database);
      await applyMigrations(database);
      expect(await db.select().from(projects)).toMatchObject([legacyProject]);
      expect(
        await db
          .select({ roleKey: projectMembers.roleKey })
          .from(projectMembers),
      ).toEqual([{ roleKey: 'leader' }]);
      // recording-v1 for meetings, recording-v2 to recording-v5 for the
      // account (ADR 037, DOC-02, DOC-03, DOC-22).
      expect(await db.select().from(consentNotices)).toHaveLength(5);
      expect(await db.select().from(consentRecords)).toEqual([]);
    } finally {
      await legacyApp?.close();
      await admin.query(`DROP DATABASE "${legacyName}" WITH (FORCE)`);
      await rm(fixture, { recursive: true, force: true });
    }
  });
});
