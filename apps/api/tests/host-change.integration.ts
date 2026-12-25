/**
 * Automatic Host change (FR-048) over HTTP against disposable PostgreSQL.
 * The sweep runs on its real timer, and the clock it judges silence by is
 * moved by the tests, in steps as short as the desktop's own reports.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  appPresenceIntervalMs,
  hostGoneAfterMs,
  type AuthSession,
  type Meeting,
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
  vi,
} from 'vitest';
import { readApiConfig } from '../src/config/environment.js';
import { applyMigrations } from '../src/db/migrations.js';
import {
  appPresence,
  consentRecords,
  meetingRecordingWindows,
  projectMembers,
} from '../src/db/schema.js';
import { replaceGoneHosts } from '../src/modules/meetings/host-change.js';
import { buildServer } from '../src/server.js';
import { currentAgreements } from './agreements.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const secret = randomBytes(32).toString('base64url');
const configFor = (name: string) => {
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  return readApiConfig({
    DATABASE_URL: url.href,
    API_LOG_LEVEL: 'silent',
    JWT_SECRET: secret,
  });
};

const sweepMs = 20;
interface User {
  id: string;
  token: string;
  email: string;
  device: string;
}

// Each test registers several accounts, and every registration hashes a password.
describe('automatic Host change (FR-048)', { timeout: 60_000 }, () => {
  let databaseName: string;
  let app: ReturnType<typeof buildServer>;
  let origin: string;
  let nextUser = 0;
  let nowMs = 0;

  async function start(attendanceSweepIntervalMs = sweepMs) {
    await app?.close();
    app = buildServer(configFor(databaseName), {
      clock: () => nowMs,
      attendanceSweepIntervalMs,
    });
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
  }

  beforeAll(async () => admin.connect());
  afterAll(async () => admin.end());
  beforeEach(async () => {
    // Joins are stamped by PostgreSQL, so the moved clock starts at its time.
    nowMs = Date.now();
    databaseName = `tracemate_hosts_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    await applyMigrations(configFor(databaseName).database!);
    await start();
  });
  afterEach(async () => {
    try {
      await app?.close();
    } finally {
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
    const response = await fetch(origin + '/api/v1' + path, {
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
    };
  }

  async function account(label: string): Promise<User> {
    const email = `${label}-${++nextUser}@example.test`;
    const password = 'Disposable host change password';
    expect(
      (
        await request('POST', '/auth/accounts', undefined, {
          email,
          password,
          displayName: label,
          agreements: currentAgreements,
        })
      ).status,
    ).toBe(201);
    const signedIn = await request<AuthSession>(
      'POST',
      '/auth/sessions',
      undefined,
      { email, password },
    );
    return {
      id: signedIn.body.user.id,
      token: signedIn.body.accessToken,
      email,
      device: randomUUID(),
    };
  }

  const report = async (user: User, device = user.device) =>
    expect(
      (await request('PUT', `/users/me/presence/${device}`, user.token)).status,
    ).toBe(204);

  /** A live, recorded meeting hosted by a Member. Only the Host has joined. */
  async function liveMeeting() {
    const [leader, coLeader, host, first, second] = (await Promise.all(
      ['leader', 'co-leader', 'host', 'first', 'second'].map(account),
    )) as [User, User, User, User, User];
    const project = await request<{ id: string }>(
      'POST',
      '/projects',
      leader.token,
      { name: 'Hosting' },
      randomUUID(),
    );
    const projectPath = `/projects/${project.body.id}`;
    for (const user of [coLeader, host, first, second])
      expect(
        (
          await request(
            'POST',
            `${projectPath}/members`,
            leader.token,
            { email: user.email },
            randomUUID(),
          )
        ).status,
      ).toBe(201);
    await app
      .database!.update(projectMembers)
      .set({ roleKey: 'co_leader' })
      .where(eq(projectMembers.userId, coLeader.id));
    const meeting = await request<Meeting>(
      'POST',
      `${projectPath}/meetings`,
      host.token,
      { title: 'Stand-up', startsAt: '2026-12-25T10:00:00.000Z' },
      randomUUID(),
    );
    expect(meeting.status).toBe(201);
    const path = `/meetings/${meeting.body.id}`;
    const join = async (user: User) => {
      await report(user);
      const joined = await request(
        'PUT',
        `${path}/participants/me`,
        user.token,
        {
          conferenceApp: 'zoom',
        },
      );
      expect([200, 201]).toContain(joined.status);
    };
    expect(
      (await request('PATCH', path, host.token, { status: 'in_progress' }))
        .status,
    ).toBe(200);
    await join(host);
    const record = (user: User, recording: boolean) =>
      request('PUT', `${path}/recording`, user.token, { recording });
    expect((await record(host, true)).status).toBe(200);
    // Setting up took a few real seconds, and the Host's join is stamped with
    // them. The Host's last report comes after it, as in a running app.
    nowMs = Date.now() + 1_000;
    await report(host);
    const hostId = async () =>
      (await request<Meeting>('GET', path, leader.token)).body.hostUserId;
    return {
      leader,
      coLeader,
      host,
      first,
      second,
      path,
      join,
      record,
      hostId,
    };
  }

  /** Moves the clock while these people's TraceMates keep reporting. */
  async function pass(ms: number, reporting: readonly User[]) {
    for (let left = ms; left > 0; left -= appPresenceIntervalMs) {
      nowMs += Math.min(left, appPresenceIntervalMs);
      for (const user of reporting) await report(user);
    }
  }
  /** Long enough for several sweeps to have finished. */
  const sweeps = () => new Promise((resolve) => setTimeout(resolve, 400));
  const becomes = (read: () => Promise<string>, user: User) =>
    vi.waitFor(async () => expect(await read()).toBe(user.id), {
      timeout: 5_000,
      interval: 25,
    });

  it('moves hosting to the Leader after 60 seconds and changes nothing else', async () => {
    const t = await liveMeeting();
    // The Leader joins last and still comes first.
    for (const user of [t.first, t.coLeader, t.leader]) await t.join(user);
    const db = app.database!;
    const before = {
      windows: await db.select().from(meetingRecordingWindows),
      consent: await db.select().from(consentRecords),
    };
    const here = [t.first, t.coLeader, t.leader];
    await pass(hostGoneAfterMs - 1, here);
    await sweeps();
    expect(await t.hostId()).toBe(t.host.id);

    await pass(1, here);
    await becomes(t.hostId, t.leader);
    expect({
      windows: await db.select().from(meetingRecordingWindows),
      consent: await db.select().from(consentRecords),
    }).toEqual(before);

    // The previous Host is back as a participant: hosting does not return.
    await t.join(t.host);
    await pass(hostGoneAfterMs, [...here, t.host]);
    await sweeps();
    expect(await t.hostId()).toBe(t.leader.id);
    expect((await t.record(t.host, false)).status).toBe(403);
    expect((await t.record(t.leader, false)).status).toBe(200);
  });

  it('chooses a Co-Leader before a Member, then the Member who joined first', async () => {
    const t = await liveMeeting();
    for (const user of [t.second, t.first, t.coLeader]) await t.join(user);
    // The Leader runs TraceMate but is not in this meeting.
    await pass(hostGoneAfterMs, [t.leader, t.second, t.first, t.coLeader]);
    await becomes(t.hostId, t.coLeader);
    await pass(hostGoneAfterMs, [t.leader, t.second, t.first]);
    await becomes(t.hostId, t.second);
  });

  it('keeps a Host whose TraceMate runs on any device', async () => {
    const t = await liveMeeting();
    await t.join(t.leader);
    const phone = { ...t.host, device: randomUUID() };
    await report(phone);
    await pass(3 * hostGoneAfterMs, [t.leader, phone]);
    await sweeps();
    expect(await t.hostId()).toBe(t.host.id);
  });

  it('waits for someone who is connected and in the meeting', async () => {
    const t = await liveMeeting();
    for (const user of [t.leader, t.first]) await t.join(user);
    // The Leader leaves, and the Member's TraceMate stops with the Host's.
    expect(
      (await request('DELETE', `${t.path}/participants/me`, t.leader.token))
        .status,
    ).toBe(204);
    await pass(2 * hostGoneAfterMs, [t.leader, t.second]);
    await sweeps();
    expect(await t.hostId()).toBe(t.host.id);
    await t.join(t.second);
    await becomes(t.hostId, t.second);
  });

  it('moves hosting 60 seconds after the Host signed out everywhere', async () => {
    const t = await liveMeeting();
    await t.join(t.first);
    expect(
      (
        await request(
          'DELETE',
          `/users/me/presence/${t.host.device}`,
          t.host.token,
        )
      ).status,
    ).toBe(204);
    await pass(hostGoneAfterMs - 5_000, [t.first]);
    await sweeps();
    expect(await t.hostId()).toBe(t.host.id);
    await pass(10_000, [t.first]);
    await becomes(t.hostId, t.first);
  });

  it('gives the Host time to report after the server or its connection was away', async () => {
    const t = await liveMeeting();
    await t.join(t.leader);
    // Nobody could reach the server for five minutes. The Leader is first back.
    nowMs += 5 * 60_000;
    await t.join(t.leader);
    await pass(45_000, [t.leader]);
    await sweeps();
    expect(await t.hostId()).toBe(t.host.id);
    await report(t.host);
    await pass(45_000, [t.leader, t.host]);
    await sweeps();
    expect(await t.hostId()).toBe(t.host.id);

    // A restarted server starts counting again as well.
    await pass(45_000, [t.leader]);
    await start();
    await pass(45_000, [t.leader]);
    await sweeps();
    expect(await t.hostId()).toBe(t.host.id);
    await pass(15_000, [t.leader]);
    await becomes(t.hostId, t.leader);
  });

  it('keeps the Host while nobody at all reaches the server', async () => {
    const t = await liveMeeting();
    await t.join(t.leader);
    await pass(hostGoneAfterMs, [t.leader, t.host]);
    // The Leader reported last, just before the server was cut off.
    nowMs += 16_000;
    await report(t.leader);
    nowMs += 44_500;
    await sweeps();
    expect(await t.hostId()).toBe(t.host.id);
  });

  it('leaves an ended meeting and a Host who never reported alone', async () => {
    const t = await liveMeeting();
    await t.join(t.leader);
    // As if the Host ran an older desktop, which sends no reports.
    await app
      .database!.delete(appPresence)
      .where(eq(appPresence.userId, t.host.id));
    await pass(2 * hostGoneAfterMs, [t.leader]);
    await sweeps();
    expect(await t.hostId()).toBe(t.host.id);

    await report(t.host);
    expect(
      (await request('PATCH', t.path, t.host.token, { status: 'ended' }))
        .status,
    ).toBe(200);
    await pass(2 * hostGoneAfterMs, [t.leader]);
    await sweeps();
    expect(await t.hostId()).toBe(t.host.id);
  });

  it('changes the Host once when several checks run together', async () => {
    await start(0);
    const t = await liveMeeting();
    for (const user of [t.first, t.leader]) await t.join(user);
    await pass(hostGoneAfterMs, [t.first, t.leader]);
    const runs = await Promise.all(
      [1, 2, 3].map(() => replaceGoneHosts(app.database!, nowMs)),
    );
    // A check that found the project busy leaves it to the next one.
    const changes = runs.flat();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      previousHostUserId: t.host.id,
      newHostUserId: t.leader.id,
    });
    expect(await replaceGoneHosts(app.database!, nowMs)).toEqual([]);
    expect(await t.hostId()).toBe(t.leader.id);
  });
});
