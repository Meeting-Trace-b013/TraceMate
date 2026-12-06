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
  ConsentNotice,
  ConsentRecord,
  Meeting,
  MeetingPage,
  MeetingParticipant,
  MeetingParticipantPage,
} from '@tracemate/contracts';
import { eq } from 'drizzle-orm';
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
      { email, password, displayName: label },
    );
    expect(registration.status).toBe(201);
    const signedIn = await request<AuthSession>(
      'POST',
      '/api/v1/auth/sessions',
      undefined,
      { email, password },
    );
    expect(signedIn.status).toBe(201);
    return { id: signedIn.body.user.id, token: signedIn.body.accessToken };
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
    request<MeetingParticipant>('PUT', `${path}/participants/me`, token, {
      conferenceApp,
    });
  const consent = (
    participantId: string,
    token: string,
    decision: string,
    noticeVersion: string,
    key: string = randomUUID(),
  ) =>
    request<ConsentRecord>(
      `POST`,
      `/api/v1/participants/${participantId}/consents`,
      token,
      { decision, noticeVersion },
      key,
    );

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

    const joined = await Promise.all(
      Array.from({ length: 5 }, () => attend(path, owner.token)),
    );
    expect(joined.map((response) => response.status).sort()).toEqual([
      200, 200, 200, 200, 201,
    ]);
    expect(joined.map((response) => response.body)).toEqual(
      Array(5).fill(joined[0]!.body),
    );
    expect(joined[0]?.body).toMatchObject({
      consentState: 'pending',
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
    expect((await attend(path, owner.token)).body).toEqual(joined[0]?.body);
    const attendance = await request<MeetingParticipantPage>(
      'GET',
      `${path}/participants`,
      owner.token,
    );
    expect(attendance.body).toEqual({
      items: [joined[0]?.body],
      nextCursor: null,
    });
  });

  it('serializes an end racing a first join and accepts delayed withdrawal', async () => {
    const owner = await account('owner');
    const member = await account('member');
    const scope = await project(owner.token);
    expect(
      (
        await request('PUT', `${scope}/members/${member.id}`, owner.token, {
          roleKey: 'member',
        })
      ).status,
    ).toBe(201);
    const created = await schedule(scope, owner.token);
    const path = meetingPath(created.body);
    const started = await transition(path, owner.token, 'in_progress');
    expect(started.status).toBe(200);
    const own = await attend(path, owner.token);
    const { body: notice } = await request<ConsentNotice>(
      'GET',
      `${path}/consent-notice`,
      owner.token,
    );
    expect(
      (await consent(own.body.id, owner.token, 'granted', notice.version))
        .status,
    ).toBe(201);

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
    expect(
      (await consent(own.body.id, owner.token, 'withdrawn', notice.version))
        .status,
    ).toBe(201);
    expect((await attend(path, owner.token)).body.consentState).toBe(
      'withdrawn',
    );
  });

  it('enforces all meeting roles, project isolation and participant ownership', async () => {
    const owner = await account('owner');
    const scope = await project(owner.token);
    const leader = await account('leader');
    const reviewer = await account('reviewer');
    const member = await account('member');
    const outsider = await account('outsider');
    const actors = { owner, leader, reviewer, member, outsider };
    for (const role of ['leader', 'reviewer', 'member'] as const) {
      expect(
        (
          await request(
            'PUT',
            `${scope}/members/${actors[role].id}`,
            owner.token,
            { roleKey: role },
          )
        ).status,
      ).toBe(201);
    }
    const created = await schedule(scope, leader.token);
    expect(created.status).toBe(201);
    const path = meetingPath(created.body);
    expect((await transition(path, leader.token, 'in_progress')).status).toBe(
      200,
    );
    const first = await attend(path, member.token);
    expect(first.status).toBe(201);
    const notice = await request<ConsentNotice>(
      'GET',
      `${path}/consent-notice`,
      member.token,
    );
    expect(notice.status).toBe(200);

    const secondProject = await project(outsider.token);
    const unrelated = await schedule(secondProject, outsider.token);
    expect(unrelated.status).toBe(201);
    for (const [role, actor] of Object.entries(actors)) {
      const outside = role === 'outsider';
      const manages = role === 'owner' || role === 'leader';
      const canRead = outside ? 404 : 200;
      expect(
        (await request('GET', `${scope}/meetings`, actor.token)).status,
      ).toBe(canRead);
      expect((await request('GET', path, actor.token)).status).toBe(canRead);
      expect(
        (await request('GET', `${path}/consent-notice`, actor.token)).status,
      ).toBe(canRead);
      expect(
        (await request('GET', `${path}/participants`, actor.token)).status,
      ).toBe(outside ? 404 : manages ? 200 : 403);
      expect((await schedule(scope, actor.token)).status).toBe(
        outside ? 404 : manages ? 201 : 403,
      );
      expect((await transition(path, actor.token, 'in_progress')).status).toBe(
        outside ? 404 : manages ? 200 : 403,
      );
      expect((await attend(path, actor.token)).status).toBe(
        outside ? 404 : role === 'member' ? 200 : 201,
      );
      if (role !== 'member') {
        expect(
          (
            await consent(
              first.body.id,
              actor.token,
              'granted',
              notice.body.version,
            )
          ).status,
        ).toBe(404);
      }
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
      expect(
        (
          await consent(
            first.body.id,
            token ?? '',
            'declined',
            notice.body.version,
          )
        ).status,
      ).toBe(401);
    }
  });

  it('preserves consent history and authoritative state across retries and restart', async () => {
    const owner = await account('owner');
    const scope = await project(owner.token);
    const path = meetingPath((await schedule(scope, owner.token)).body);
    expect((await transition(path, owner.token, 'in_progress')).status).toBe(
      200,
    );
    const joined = await attend(path, owner.token);
    const id = joined.body.id;
    const { body: notice } = await request<ConsentNotice>(
      'GET',
      `${path}/consent-notice`,
      owner.token,
    );
    expect(notice.text).toContain('Recording is optional.');
    expect(joined.body.consentState).toBe('pending');

    const retryKey = randomUUID();
    expect(
      (await consent(id, owner.token, 'granted', 'stale-version', retryKey))
        .status,
    ).toBe(409);
    expect((await attend(path, owner.token)).body.consentState).toBe('pending');

    const denied = await consent(
      id,
      owner.token,
      'declined',
      notice.version,
      retryKey,
    );
    expect(denied.status).toBe(201);
    expect((await attend(path, owner.token)).body.consentState).toBe(
      'declined',
    );
    const grantKey = randomUUID();
    const grants = await Promise.all(
      Array.from({ length: 4 }, () =>
        consent(id, owner.token, 'granted', notice.version, grantKey),
      ),
    );
    expect(grants[0]?.status).toBe(201);
    expect(grants).toEqual(Array(4).fill(grants[0]));
    expect(
      (await consent(id, owner.token, 'withdrawn', notice.version, grantKey))
        .status,
    ).toBe(409);
    expect((await attend(path, owner.token)).body.consentState).toBe('granted');

    const simultaneous = await Promise.all([
      consent(id, owner.token, 'withdrawn', notice.version),
      consent(id, owner.token, 'granted', notice.version),
    ]);
    expect(simultaneous[0]?.status).toBe(201);
    expect([201, 409]).toContain(simultaneous[1]?.status);
    expect(
      (await consent(id, owner.token, 'granted', notice.version)).status,
    ).toBe(409);
    expect(
      await consent(id, owner.token, 'granted', notice.version, grantKey),
    ).toEqual(grants[0]);
    expect((await transition(path, owner.token, 'ended')).status).toBe(200);
    expect(
      (await consent(id, owner.token, 'withdrawn', notice.version)).status,
    ).toBe(201);

    await app.close();
    await start();
    const after = await attend(path, owner.token);
    expect(after).toMatchObject({
      status: 200,
      body: { id, consentState: 'withdrawn', recorderPresence: null },
    });
    expect(after.body.joinedAt).toBe(joined.body.joinedAt);
    const db = app.database!;
    const events = (
      await db
        .select()
        .from(consentRecords)
        .where(eq(consentRecords.participantId, id))
    ).sort((a, b) => a.eventNumber - b.eventNumber);
    expect(events.map((event) => event.eventNumber)).toEqual(
      events.map((_, index) => index + 1),
    );
    expect(events.slice(0, 2).map((event) => event.decision)).toEqual([
      'declined',
      'granted',
    ]);
    expect(events.at(-1)?.decision).toBe('withdrawn');
    expect(
      events.filter((event) => event.id === grants[0]?.body.id),
    ).toHaveLength(1);
    expect(
      events.every((event) => event.noticeVersion === notice.version),
    ).toBe(true);
    await expect(
      db
        .update(consentRecords)
        .set({ decision: 'granted' })
        .where(eq(consentRecords.id, events[0]!.id)),
    ).rejects.toThrow();
    await expect(
      db
        .update(consentNotices)
        .set({ text: 'Changed' })
        .where(eq(consentNotices.version, notice.version)),
    ).rejects.toThrow();
    const [row] = await db
      .select()
      .from(participants)
      .where(eq(participants.id, id));
    expect(row).toMatchObject({
      consentState: 'withdrawn',
      consentEventNumber: events.length,
    });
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
        const [project] = await tx
          .insert(projects)
          .values({ name: 'Legacy project' })
          .returning();
        await tx.insert(projectMembers).values({
          projectId: project!.id,
          userId: user!.id,
          roleKey: 'owner',
        });
        return project!;
      });

      await applyMigrations(database);
      await applyMigrations(database);
      expect(await db.select().from(projects)).toEqual([legacyProject]);
      expect(
        await db
          .select({ roleKey: projectMembers.roleKey })
          .from(projectMembers),
      ).toEqual([{ roleKey: 'owner' }]);
      expect(await db.select().from(consentNotices)).toHaveLength(1);
      expect(await db.select().from(consentRecords)).toEqual([]);
    } finally {
      await legacyApp?.close();
      await admin.query(`DROP DATABASE "${legacyName}" WITH (FORCE)`);
      await rm(fixture, { recursive: true, force: true });
    }
  });
});
