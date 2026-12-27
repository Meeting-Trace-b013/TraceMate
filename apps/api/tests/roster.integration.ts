import { randomBytes, randomUUID } from 'node:crypto';
import {
  appStaleAfterMs,
  connectionLostAfterMs,
  microphoneStaleAfterMs,
  type APIError,
  type AuthSession,
  type Meeting,
  type MeetingRosterEntry,
  type MeetingRosterPage,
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

const startOfTest = Date.parse('2026-12-22T17:00:00.000Z');

// Each test registers several accounts, and every registration hashes a password.
describe(
  'meeting panel roster and microphone readiness (FR-039)',
  {
    timeout: 60_000,
  },
  () => {
    let databaseName: string;
    let app: ReturnType<typeof buildServer>;
    let origin: string;
    let nextUser = 0;
    let nowMs = startOfTest;

    beforeAll(async () => admin.connect());
    afterAll(async () => admin.end());
    beforeEach(async () => {
      nowMs = startOfTest;
      databaseName = `tracemate_roster_${randomUUID().replaceAll('-', '')}`;
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      const config = configFor(databaseName);
      if (!config.database) throw new Error('Missing disposable database.');
      await applyMigrations(config.database);
      app = buildServer(config, { clock: () => nowMs });
      origin = await app.listen({ host: '127.0.0.1', port: 0 });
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
      const password = 'Disposable roster test password';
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

    const consent = (
      user: { token: string },
      decision: 'withdrawn' | 'granted',
    ) =>
      request(
        'POST',
        '/api/v1/users/me/recording-consent',
        user.token,
        decision === 'withdrawn'
          ? { decision }
          : { decision, noticeVersion: currentAgreements.recordingVersion },
        randomUUID(),
      );

    /**
     * A live meeting hosted by a Member, so the project Leader reads the panel
     * without hosting or attending.
     */
    async function liveMeeting() {
      const [leader, coLeader, host, member, outsider] = await Promise.all(
        ['leader', 'co-leader', 'host', 'member', 'outsider'].map(account),
      );
      if (!leader || !coLeader || !host || !member || !outsider)
        throw new Error('Account setup failed.');
      const project = await request<{ id: string }>(
        'POST',
        '/api/v1/projects',
        leader.token,
        { name: 'Roster' },
        randomUUID(),
      );
      const projectPath = `/api/v1/projects/${project.body.id}`;
      for (const user of [coLeader, host, member])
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
      expect(
        (
          await request(
            'PUT',
            `${projectPath}/members/${coLeader.id}`,
            leader.token,
            { roleKey: 'co_leader' },
          )
        ).status,
      ).toBe(200);
      const meeting = await request<Meeting>(
        'POST',
        `${projectPath}/meetings`,
        host.token,
        { title: 'Roster meeting', startsAt: '2026-12-22T17:00:00.000Z' },
        randomUUID(),
      );
      expect(meeting.status).toBe(201);
      const path = `/api/v1/meetings/${meeting.body.id}`;
      expect(
        (await request('PATCH', path, host.token, { status: 'in_progress' }))
          .status,
      ).toBe(200);
      const join = async (user: { token: string }) => {
        const joined = await request(
          'PUT',
          `${path}/participants/me`,
          user.token,
          { conferenceApp: 'zoom' },
        );
        expect(joined.status).toBe(201);
      };
      const roster = (user: { token: string }, query = '') =>
        request<MeetingRosterPage | APIError>(
          'GET',
          `${path}/roster${query}`,
          user.token,
        );
      const microphone = (user: { token: string }, body: unknown) =>
        request<{ microphone: string } | APIError>(
          'PUT',
          `${path}/participants/me/microphone`,
          user.token,
          body,
        );
      return {
        leader,
        coLeader,
        host,
        member,
        outsider,
        projectPath,
        path,
        join,
        roster,
        microphone,
      };
    }

    function entries(page: MeetingRosterPage | APIError) {
      if (!('items' in page))
        throw new Error(`Expected a roster: ${page.code}`);
      return new Map<string, MeetingRosterEntry>(
        page.items.map((item) => [item.displayName, item]),
      );
    }

    it('lists every current member, joined or not, to the Host', async () => {
      const t = await liveMeeting();
      await t.join(t.host);
      const read = await t.roster(t.host);
      expect(read.status).toBe(200);
      const rows = entries(read.body);
      expect([...rows.keys()].sort()).toEqual([
        'co-leader',
        'host',
        'leader',
        'member',
      ]);
      const host = rows.get('host')!;
      expect(host).toMatchObject({
        userId: t.host.id,
        projectRole: 'member',
        isHost: true,
        consent: 'consented',
        microphone: 'unknown',
        conferenceApp: 'zoom',
        recorderPresence: null,
      });
      expect(host.participantId).toEqual(expect.any(String));
      expect(host.joinedAt).toEqual(expect.any(String));
      // Not joined: no attendance, consent from the account, nothing else.
      expect(rows.get('leader')).toEqual({
        userId: t.leader.id,
        displayName: 'leader',
        projectRole: 'leader',
        isHost: false,
        participantId: null,
        joinedAt: null,
        conferenceApp: null,
        consent: 'consented',
        microphone: 'unknown',
        recorderPresence: null,
        online: false,
        connectionLost: false,
        present: false,
        intervals: [],
      });
      expect(host).toMatchObject({
        present: true,
        intervals: [{ leftAt: null, leaveReason: null }],
      });
      expect(rows.get('co-leader')?.projectRole).toBe('co_leader');
      expect((read.body as MeetingRosterPage).nextCursor).toBeNull();
    });

    it('keeps a joined participant who has recorded nothing, and their attendance after the end', async () => {
      const t = await liveMeeting();
      await t.join(t.host);
      await t.join(t.member);
      const row = async () => entries((await t.roster(t.host)).body);
      const live = (await row()).get('member')!;
      expect(live).toMatchObject({
        present: true,
        intervals: [{ leftAt: null }],
      });
      expect(
        (await request('PATCH', t.path, t.host.token, { status: 'ended' }))
          .status,
      ).toBe(200);
      expect(
        (
          await request(
            'PUT',
            `/api/v1/participants/${live.participantId}/no-audio`,
            t.member.token,
          )
        ).status,
      ).toBe(200);
      expect((await row()).get('member')).toMatchObject({
        participantId: live.participantId,
        joinedAt: live.joinedAt,
        intervals: [
          { leftAt: expect.any(String), leaveReason: 'meeting_ended' },
        ],
      });
    });

    it('lets the Leader and the Co-Leader read it without hosting or joining, and nobody else', async () => {
      const t = await liveMeeting();
      expect((await t.roster(t.leader)).status).toBe(200);
      // FEAT-08: the Co-Leader sees the panel too.
      expect((await t.roster(t.coLeader)).status).toBe(200);
      const denied = await t.roster(t.member);
      expect(denied.status).toBe(403);
      expect((denied.body as APIError).code).toBe('meeting_panel_forbidden');
      expect((await t.roster(t.outsider)).status).toBe(404);
      expect((await t.roster(t.host, '?cursor=not-a-cursor')).status).toBe(400);
    });

    it('shows one consent word per member from the meeting or the account', async () => {
      const t = await liveMeeting();
      await t.join(t.host);
      await t.join(t.member);
      // Joined, then withdrew in Settings: Withdrawn in this meeting.
      expect((await consent(t.member, 'withdrawn')).status).toBe(201);
      // Never joined, withdrew in Settings: Withdrawn from the account.
      expect((await consent(t.coLeader, 'withdrawn')).status).toBe(201);
      let rows = entries((await t.roster(t.host)).body);
      expect(rows.get('member')?.consent).toBe('withdrawn');
      expect(rows.get('co-leader')?.consent).toBe('withdrawn');
      expect(rows.get('leader')?.consent).toBe('consented');
      // Joining after a withdrawal records no grant: No consent.
      await t.join(t.coLeader);
      rows = entries((await t.roster(t.host)).body);
      expect(rows.get('co-leader')?.consent).toBe('no_consent');
      // Agreeing again reaches both the meeting and the panel.
      expect((await consent(t.member, 'granted')).status).toBe(201);
      rows = entries((await t.roster(t.host)).body);
      expect(rows.get('member')?.consent).toBe('consented');
    });

    it('stores microphone readiness, reads a stale report as unknown and keeps it private', async () => {
      const t = await liveMeeting();
      await t.join(t.member);
      const reported = await t.microphone(t.member, {
        microphone: 'no_device',
      });
      expect(reported).toEqual({
        status: 200,
        body: { microphone: 'no_device' },
      });
      expect(
        entries((await t.roster(t.host)).body).get('member')?.microphone,
      ).toBe('no_device');
      nowMs += microphoneStaleAfterMs;
      expect(
        entries((await t.roster(t.host)).body).get('member')?.microphone,
      ).toBe('no_device');
      nowMs += 1;
      expect(
        entries((await t.roster(t.host)).body).get('member')?.microphone,
      ).toBe('unknown');
      expect(
        (await t.microphone(t.member, { microphone: 'ready' })).status,
      ).toBe(200);
      expect(
        entries((await t.roster(t.leader)).body).get('member')?.microphone,
      ).toBe('ready');
      // A person without consent may still report: it opens no microphone.
      expect((await consent(t.member, 'withdrawn')).status).toBe(201);
      expect(
        (await t.microphone(t.member, { microphone: 'no_permission' })).status,
      ).toBe(200);

      // Exactly one known field, from someone who joined a live meeting.
      for (const body of [
        { microphone: 'muted' },
        { microphone: 'ready', deviceName: 'USB Mic' },
        {},
        'ready',
      ]) {
        const bad = await t.microphone(t.member, body);
        expect(bad.status).toBe(400);
      }
      const absent = await t.microphone(t.leader, { microphone: 'ready' });
      expect(absent.status).toBe(404);
      expect((absent.body as APIError).code).toBe('participant_not_found');
      expect(
        (await t.microphone(t.outsider, { microphone: 'ready' })).status,
      ).toBe(404);
      expect(
        (await request('PATCH', t.path, t.host.token, { status: 'ended' }))
          .status,
      ).toBe(200);
      const ended = await t.microphone(t.member, { microphone: 'ready' });
      expect(ended.status).toBe(409);
      expect((ended.body as APIError).code).toBe('meeting_not_live');
    });

    // One run of TraceMate per account unless a test names another device.
    const laptop = randomUUID();
    const presence = (
      user: { token: string },
      method: 'PUT' | 'DELETE',
      device: string = laptop,
    ) =>
      request<APIError | null>(
        method,
        `/api/v1/users/me/presence/${device}`,
        user.token,
      );
    const online = async (
      t: Awaited<ReturnType<typeof liveMeeting>>,
      name: string,
    ) => entries((await t.roster(t.leader)).body).get(name)?.online;

    it('shows whose TraceMate is running from its reports, and never the time (FEAT-08)', async () => {
      const t = await liveMeeting();
      expect(await online(t, 'member')).toBe(false);
      expect(await presence(t.member, 'PUT')).toEqual({
        status: 204,
        body: null,
      });
      expect(await online(t, 'member')).toBe(true);
      for (const method of ['PUT', 'DELETE', 'PUT'])
        expect(
          (
            await fetch(`${origin}/api/v1/users/me/presence/${laptop}`, {
              method,
              headers: { authorization: `Bearer ${t.member.token}` },
            })
          ).headers.get('cache-control'),
        ).toBe('no-store');
      // Online without joining: it is the app, not attendance.
      expect(
        entries((await t.roster(t.leader)).body).get('member'),
      ).toMatchObject({
        participantId: null,
        online: true,
      });
      nowMs += appStaleAfterMs;
      expect(await online(t, 'member')).toBe(true);
      nowMs += 1;
      expect(await online(t, 'member')).toBe(false);
      expect((await presence(t.member, 'PUT')).status).toBe(204);
      expect(await online(t, 'member')).toBe(true);
      // Two devices: signing out on one leaves the account online.
      const desktop = randomUUID();
      expect((await presence(t.member, 'PUT', desktop)).status).toBe(204);
      expect((await presence(t.member, 'DELETE')).status).toBe(204);
      expect(await online(t, 'member')).toBe(true);
      // Signing out on the last one clears it at once, whatever the case.
      expect(
        (await presence(t.member, 'DELETE', desktop.toUpperCase())).status,
      ).toBe(204);
      expect(await online(t, 'member')).toBe(false);
      // Another account cannot clear this one's device.
      expect((await presence(t.member, 'PUT')).status).toBe(204);
      expect((await presence(t.host, 'DELETE')).status).toBe(204);
      expect(await online(t, 'member')).toBe(true);
      expect((await presence(t.member, 'DELETE')).status).toBe(204);
      // A signed-out request is refused, and the report takes no body.
      expect(
        (await request('PUT', `/api/v1/users/me/presence/${laptop}`)).status,
      ).toBe(401);
      for (const bad of [
        request('PUT', `/api/v1/users/me/presence/${laptop}`, t.member.token, {
          seenAt: '2030-01-01T00:00:00.000Z',
        }),
        request(
          'PUT',
          '/api/v1/users/me/presence/not-a-device',
          t.member.token,
        ),
      ])
        expect((await bad).status).toBe(400);
      expect(await online(t, 'member')).toBe(false);
      const row = entries((await t.roster(t.leader)).body).get('member')!;
      expect(Object.keys(row)).not.toContain('appSeenAt');
      expect(JSON.stringify(row)).not.toContain('seen');
    });

    it('marks a member whose reports just stopped, long before they count as gone', async () => {
      const t = await liveMeeting();
      const connection = async () => {
        const row = entries((await t.roster(t.leader)).body).get('member')!;
        return [row.online, row.connectionLost];
      };
      expect(await connection()).toEqual([false, false]);
      await presence(t.member, 'PUT');
      nowMs += connectionLostAfterMs;
      expect(await connection()).toEqual([true, false]);
      nowMs += 1;
      expect(await connection()).toEqual([true, true]);
      // Another device that still reports keeps the account connected.
      const desktop = randomUUID();
      await presence(t.member, 'PUT', desktop);
      expect(await connection()).toEqual([true, false]);
      nowMs += appStaleAfterMs + 1;
      expect(await connection()).toEqual([false, false]);
    });

    it('lets a joined Leader or Co-Leader take hosting only from a Host who is gone (FEAT-08)', async () => {
      const t = await liveMeeting();
      await t.join(t.host);
      await t.join(t.member);
      const takeOver = (user: { id: string; token: string }) =>
        request<Meeting | APIError>('PUT', `${t.path}/host`, user.token, {
          userId: user.id,
        });
      expect((await presence(t.host, 'PUT')).status).toBe(204);
      // Not joined yet.
      let refused = await takeOver(t.coLeader);
      expect(refused.status).toBe(409);
      expect((refused.body as APIError).code).toBe('host_target_ineligible');
      await t.join(t.coLeader);
      await t.join(t.leader);
      // The Host is online: nobody overrides them.
      for (const user of [t.coLeader, t.leader]) {
        refused = await takeOver(user);
        expect(refused.status).toBe(409);
        expect((refused.body as APIError).code).toBe('host_active');
      }
      // A Member never takes over, and nobody hands hosting to someone else.
      nowMs += appStaleAfterMs + 1;
      refused = await takeOver(t.member);
      expect(refused.status).toBe(403);
      expect((refused.body as APIError).code).toBe('meeting_host_required');
      refused = await request('PUT', `${t.path}/host`, t.coLeader.token, {
        userId: t.member.id,
      });
      expect(refused.status).toBe(403);
      expect((refused.body as APIError).code).toBe('meeting_host_required');
      expect(entries((await t.roster(t.leader)).body).get('host')?.isHost).toBe(
        true,
      );
      // Concurrent takeovers: exactly one wins, and the other is told why.
      // Both takers' TraceMate is running, as it is while they use it.
      expect((await presence(t.coLeader, 'PUT')).status).toBe(204);
      expect((await presence(t.leader, 'PUT')).status).toBe(204);
      const [first, second] = await Promise.all([
        takeOver(t.coLeader),
        takeOver(t.leader),
      ]);
      const results = [first, second];
      const winners = results.filter((result) => result.status === 200);
      expect(winners).toHaveLength(1);
      const loser = results.find((result) => result.status !== 200)!;
      // The winner is now a Host whose TraceMate is running.
      expect(loser.status).toBe(409);
      expect((loser.body as APIError).code).toBe('host_active');
      const winner = winners[0]!.body as Meeting;
      const rows = entries((await t.roster(t.leader)).body);
      expect(
        [...rows.values()].filter((row) => row.isHost).map((row) => row.userId),
      ).toEqual([winner.hostUserId]);
      // The new Host is the Host: the previous Host is a participant now.
      expect((await t.roster(t.host)).status).toBe(403);
      expect(rows.get('host')?.participantId).toEqual(expect.any(String));
    });

    it('gives every Co-Leader the panel, and two racing Co-Leaders leave exactly one Host (FR-043)', async () => {
      const t = await liveMeeting();
      // A second Co-Leader (FR-043, 2026-12-22).
      expect(
        (
          await request(
            'PUT',
            `${t.projectPath}/members/${t.member.id}`,
            t.leader.token,
            { roleKey: 'co_leader' },
          )
        ).status,
      ).toBe(200);
      for (const user of [t.coLeader, t.member])
        expect((await t.roster(user)).status).toBe(200);
      await t.join(t.host);
      await t.join(t.coLeader);
      await t.join(t.member);
      // The Host's TraceMate never reported; both Co-Leaders' run.
      expect((await presence(t.coLeader, 'PUT')).status).toBe(204);
      expect((await presence(t.member, 'PUT')).status).toBe(204);
      const takeOver = (user: { id: string; token: string }) =>
        request<Meeting | APIError>('PUT', `${t.path}/host`, user.token, {
          userId: user.id,
        });
      const results = await Promise.all([
        takeOver(t.coLeader),
        takeOver(t.member),
      ]);
      const winners = results.filter((result) => result.status === 200);
      expect(winners).toHaveLength(1);
      const loser = results.find((result) => result.status !== 200)!;
      expect(loser.status).toBe(409);
      expect((loser.body as APIError).code).toBe('host_active');
      const winner = winners[0]!.body as Meeting;
      const rows = entries((await t.roster(t.leader)).body);
      expect(
        [...rows.values()].filter((row) => row.isHost).map((row) => row.userId),
      ).toEqual([winner.hostUserId]);
      // The other Co-Leader keeps the panel without hosting.
      const other = winner.hostUserId === t.coLeader.id ? t.member : t.coLeader;
      expect((await t.roster(other)).status).toBe(200);
    });

    it('allows a takeover only while the meeting is live (FEAT-08)', async () => {
      const t = await liveMeeting();
      await t.join(t.host);
      await t.join(t.coLeader);
      expect(
        (await request('PATCH', t.path, t.host.token, { status: 'ended' }))
          .status,
      ).toBe(200);
      const ended = await request<APIError>(
        'PUT',
        `${t.path}/host`,
        t.coLeader.token,
        {
          userId: t.coLeader.id,
        },
      );
      expect(ended.status).toBe(409);
      expect(ended.body.code).toBe('meeting_not_live');
    });

    it('follows Host transfer, leadership transfer and removal', async () => {
      const t = await liveMeeting();
      await t.join(t.host);
      await t.join(t.member);
      // Host transfer: the new Host gains the panel, the previous Host loses it.
      expect(
        (
          await request('PUT', `${t.path}/host`, t.host.token, {
            userId: t.member.id,
          })
        ).status,
      ).toBe(200);
      expect((await t.roster(t.member)).status).toBe(200);
      expect((await t.roster(t.host)).status).toBe(403);
      expect(
        entries((await t.roster(t.leader)).body).get('member')?.isHost,
      ).toBe(true);
      // Leadership transfer: the panel follows the Leader role.
      expect(
        (
          await request(
            'PUT',
            `${t.projectPath}/members/${t.coLeader.id}`,
            t.leader.token,
            { roleKey: 'leader' },
          )
        ).status,
      ).toBeLessThan(300);
      expect((await t.roster(t.coLeader)).status).toBe(200);
      expect((await t.roster(t.leader)).status).toBe(403);
      // A removed member leaves the roster.
      expect(
        (
          await request(
            'DELETE',
            `${t.projectPath}/members/${t.leader.id}`,
            t.coLeader.token,
          )
        ).status,
      ).toBe(204);
      expect(entries((await t.roster(t.member)).body).has('leader')).toBe(
        false,
      );
    });
  },
);
