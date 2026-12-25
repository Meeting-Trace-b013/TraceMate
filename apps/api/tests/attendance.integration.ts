import { randomBytes, randomUUID } from 'node:crypto';
import {
  appStaleAfterMs,
  type APIError,
  type AuthSession,
  type Meeting,
  type MeetingRosterPage,
  type OwnAttendance,
} from '@tracemate/contracts';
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

const startOfTest = Date.parse('2026-12-25T10:00:00.000Z');

// Each test registers several accounts, and every registration hashes a password.
describe(
  'leaving and rejoining a live meeting (FEAT-09)',
  { timeout: 60_000 },
  () => {
    let databaseName: string;
    let app: ReturnType<typeof buildServer>;
    let origin: string;
    let nextUser = 0;
    let nowMs = startOfTest;

    async function start(attendanceSweepIntervalMs = 0) {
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
      nowMs = startOfTest;
      databaseName = `tracemate_stays_${randomUUID().replaceAll('-', '')}`;
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      const config = configFor(databaseName);
      if (!config.database) throw new Error('Missing disposable database.');
      await applyMigrations(config.database);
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
      };
    }

    async function account(label: string) {
      const email = `${label}-${++nextUser}@example.test`;
      const password = 'Disposable attendance test password';
      expect(
        (
          await request('POST', '/api/v1/auth/accounts', undefined, {
            email,
            password,
            displayName: label,
            agreements: currentAgreements,
          })
        ).status,
      ).toBe(201);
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

    type User = Awaited<ReturnType<typeof account>>;

    /** A live meeting the Leader hosts, with two Members. */
    async function liveMeeting() {
      const [leader, member, other] = await Promise.all(
        ['leader', 'member', 'other'].map(account),
      );
      if (!leader || !member || !other)
        throw new Error('Account setup failed.');
      const project = await request<{ id: string }>(
        'POST',
        '/api/v1/projects',
        leader.token,
        { name: 'Stays' },
        randomUUID(),
      );
      const projectPath = `/api/v1/projects/${project.body.id}`;
      for (const user of [member, other])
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
      const meeting = await request<Meeting>(
        'POST',
        `${projectPath}/meetings`,
        leader.token,
        { title: 'Stand-up', startsAt: '2026-12-25T10:00:00.000Z' },
        randomUUID(),
      );
      expect(meeting.status).toBe(201);
      const path = `/api/v1/meetings/${meeting.body.id}`;
      expect(
        (await request('PATCH', path, leader.token, { status: 'in_progress' }))
          .status,
      ).toBe(200);
      const join = (user: User) =>
        request<{ present: boolean } | APIError>(
          'PUT',
          `${path}/participants/me`,
          user.token,
          { conferenceApp: 'zoom' },
        );
      const leave = (user: User) =>
        request<APIError | null>(
          'DELETE',
          `${path}/participants/me`,
          user.token,
        );
      const own = async (user: User) => {
        const read = await request<OwnAttendance>(
          'GET',
          `${path}/participants/me`,
          user.token,
        );
        expect(read.status).toBe(200);
        return read.body.participant;
      };
      const roster = async (user: User) => {
        const read = await request<MeetingRosterPage>(
          'GET',
          `${path}/roster`,
          user.token,
        );
        expect(read.status).toBe(200);
        return new Map(read.body.items.map((item) => [item.displayName, item]));
      };
      const report = (user: User, device: string) =>
        request('PUT', `/api/v1/users/me/presence/${device}`, user.token);
      return { leader, member, other, path, join, leave, own, roster, report };
    }

    it('leaves, keeps the stay, and opens a new stay on rejoin', async () => {
      const t = await liveMeeting();
      expect((await t.join(t.member)).status).toBe(201);
      expect(await t.own(t.member)).toMatchObject({
        present: true,
        intervals: [{ leftAt: null, leaveReason: null }],
      });

      expect((await t.leave(t.member)).status).toBe(204);
      const left = await t.own(t.member);
      expect(left).toMatchObject({
        present: false,
        intervals: [{ leftAt: expect.any(String), leaveReason: 'left' }],
      });
      // Leaving twice changes nothing.
      expect((await t.leave(t.member)).status).toBe(204);
      expect((await t.own(t.member))?.intervals).toEqual(left?.intervals);

      const rejoined = await t.join(t.member);
      expect(rejoined.status).toBe(200);
      expect(rejoined.body).toMatchObject({ present: true });
      const after = await t.own(t.member);
      expect(after?.intervals).toHaveLength(2);
      expect(after?.intervals?.[0]).toEqual(left?.intervals?.[0]);
      expect(after?.intervals?.[1]).toMatchObject({
        leftAt: null,
        leaveReason: null,
      });
      // The first join stays the attendance's join time.
      expect(after?.joinedAt).toBe(left?.joinedAt);
      // Joining while present keeps the one open stay.
      expect((await t.join(t.member)).status).toBe(200);
      expect((await t.own(t.member))?.intervals).toHaveLength(2);
    });

    it('shows the panel who is present, who left and who never joined', async () => {
      const t = await liveMeeting();
      await t.join(t.leader);
      await t.join(t.member);
      await t.leave(t.member);
      const rows = await t.roster(t.leader);
      expect(rows.get('leader')).toMatchObject({ present: true });
      expect(rows.get('member')).toMatchObject({
        present: false,
        microphone: 'unknown',
        intervals: [{ leaveReason: 'left' }],
      });
      expect(rows.get('other')).toMatchObject({
        present: false,
        intervals: [],
      });
    });

    it('forgets the microphone report of someone who left', async () => {
      const t = await liveMeeting();
      await t.join(t.leader);
      await t.join(t.member);
      expect(
        (
          await request(
            'PUT',
            `${t.path}/participants/me/microphone`,
            t.member.token,
            { microphone: 'ready' },
          )
        ).status,
      ).toBe(200);
      expect((await t.roster(t.leader)).get('member')?.microphone).toBe(
        'ready',
      );
      await t.leave(t.member);
      expect((await t.roster(t.leader)).get('member')?.microphone).toBe(
        'unknown',
      );
    });

    it('refuses Leave to the Host, to someone who never joined and after the end', async () => {
      const t = await liveMeeting();
      await t.join(t.leader);
      const host = await t.leave(t.leader);
      expect(host.status).toBe(409);
      expect(host.body).toMatchObject({ code: 'host_must_transfer' });
      expect((await t.own(t.leader))?.present).toBe(true);

      const never = await t.leave(t.member);
      expect(never.status).toBe(404);
      expect(never.body).toMatchObject({ code: 'participant_not_found' });

      await t.join(t.member);
      expect(
        (await request('PATCH', t.path, t.leader.token, { status: 'ended' }))
          .status,
      ).toBe(200);
      const ended = await t.leave(t.member);
      expect(ended.status).toBe(409);
      expect(ended.body).toMatchObject({ code: 'meeting_not_live' });
    });

    it('closes every open stay at the meeting end and keeps earlier leaves', async () => {
      const t = await liveMeeting();
      await t.join(t.leader);
      await t.join(t.member);
      await t.join(t.other);
      await t.leave(t.other);
      const ended = await request<Meeting>('PATCH', t.path, t.leader.token, {
        status: 'ended',
      });
      expect(ended.status).toBe(200);
      for (const user of [t.leader, t.member])
        expect((await t.own(user))?.intervals).toEqual([
          expect.objectContaining({
            leftAt: ended.body.endedAt,
            leaveReason: 'meeting_ended',
          }),
        ]);
      expect((await t.own(t.other))?.intervals).toEqual([
        expect.objectContaining({ leaveReason: 'left' }),
      ]);
    });

    it('hands hosting only to someone present while live', async () => {
      const t = await liveMeeting();
      await t.join(t.leader);
      await t.join(t.member);
      await t.leave(t.member);
      const refused = await request<APIError>(
        'PUT',
        `${t.path}/host`,
        t.leader.token,
        { userId: t.member.id },
      );
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('host_target_ineligible');
      await t.join(t.member);
      expect(
        (
          await request('PUT', `${t.path}/host`, t.leader.token, {
            userId: t.member.id,
          })
        ).status,
      ).toBe(200);
      // The former Host may now leave.
      expect((await t.leave(t.leader)).status).toBe(204);
    });

    it('marks someone disconnected when their TraceMate comes back after the stale limit', async () => {
      const t = await liveMeeting();
      const laptop = randomUUID();
      expect((await t.report(t.member, laptop)).status).toBe(204);
      await t.join(t.member);
      const lastSeen = nowMs;

      // Reports within the limit keep the stay open.
      nowMs += appStaleAfterMs;
      expect((await t.report(t.member, laptop)).status).toBe(204);
      expect((await t.own(t.member))?.present).toBe(true);

      // A restart after a longer gap: the stay closed while it was quiet.
      nowMs += appStaleAfterMs + 1;
      expect((await t.report(t.member, randomUUID())).status).toBe(204);
      const stays = (await t.own(t.member))?.intervals;
      expect(stays).toEqual([
        expect.objectContaining({ leaveReason: 'disconnected' }),
      ]);
      expect(Date.parse(stays![0]!.leftAt!)).toBeGreaterThanOrEqual(
        Math.min(lastSeen + appStaleAfterMs, Date.parse(stays![0]!.joinedAt)),
      );
      // The room joins again by itself.
      expect((await t.join(t.member)).body).toMatchObject({ present: true });
    });

    it('closes stays of a TraceMate that stopped reporting, on the sweep', async () => {
      await start(25);
      const t = await liveMeeting();
      await t.report(t.member, randomUUID());
      await t.join(t.member);
      // Someone whose app never reported is left as they are.
      await t.join(t.other);
      nowMs += appStaleAfterMs + 1;
      await vi.waitFor(
        async () =>
          expect((await t.own(t.member))?.intervals).toEqual([
            expect.objectContaining({ leaveReason: 'disconnected' }),
          ]),
        { timeout: 5_000, interval: 50 },
      );
      expect((await t.own(t.other))?.present).toBe(true);
    });

    it('ends the stay at once on sign-out of the last running TraceMate', async () => {
      const t = await liveMeeting();
      const [laptop, desktop] = [randomUUID(), randomUUID()];
      await t.report(t.member, laptop);
      await t.report(t.member, desktop);
      await t.join(t.member);
      // Another running TraceMate keeps the person present.
      expect(
        (
          await request(
            'DELETE',
            `/api/v1/users/me/presence/${laptop}`,
            t.member.token,
          )
        ).status,
      ).toBe(204);
      expect((await t.own(t.member))?.present).toBe(true);
      await request(
        'DELETE',
        `/api/v1/users/me/presence/${desktop}`,
        t.member.token,
      );
      expect((await t.own(t.member))?.intervals).toEqual([
        expect.objectContaining({ leaveReason: 'disconnected' }),
      ]);
    });
  },
);
