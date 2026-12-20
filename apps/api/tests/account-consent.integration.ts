import { randomBytes, randomUUID } from 'node:crypto';
import { hash } from 'bcrypt';
import type {
  AuthSession,
  Meeting,
  MeetingParticipant,
  RecordingConsentStatus,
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
import { currentPolicyVersions } from '../src/modules/auth/policies.js';
import { buildServer } from '../src/server.js';
import { currentAgreements } from './agreements.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const secret = randomBytes(32).toString('base64url');
const password = 'Disposable account consent test password';
const consentPath = '/api/v1/users/me/recording-consent';
const notice = currentPolicyVersions.recordingVersion;

describe('account recording consent in Settings (ADR 037, FEAT-02 and FEAT-03)', () => {
  let databaseName: string;
  let app: ReturnType<typeof buildServer>;
  let origin: string;
  let db: Client;
  let nextUser = 0;

  beforeAll(async () => admin.connect());
  afterAll(async () => admin.end());
  beforeEach(async () => {
    databaseName = `tracemate_consent_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    const url = new URL(databaseUrl!);
    url.pathname = `/${databaseName}`;
    const config = readApiConfig({
      DATABASE_URL: url.href,
      API_LOG_LEVEL: 'silent',
      JWT_SECRET: secret,
    });
    if (!config.database) throw new Error('Missing disposable database.');
    await applyMigrations(config.database);
    app = buildServer(config);
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
    db = new Client({ connectionString: url.href });
    await db.connect();
  });
  afterEach(async () => {
    await db.end();
    try {
      await app.close();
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
    headers: Record<string, string> = {},
  ) {
    const response = await fetch(origin + path, {
      method,
      signal: AbortSignal.timeout(10_000),
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: response.status,
      headers: response.headers,
      body: (response.status === 204 ? null : await response.json()) as T,
    };
  }

  const signIn = async (email: string) => {
    const response = await request<AuthSession>(
      'POST',
      '/api/v1/auth/sessions',
      undefined,
      { email, password },
    );
    expect(response.status).toBe(201);
    return {
      id: response.body.user.id,
      token: response.body.accessToken,
      email,
    };
  };

  /** An account registered now: all three agreements, consent granted. */
  async function registered(label: string) {
    const email = `${label}-${++nextUser}@example.test`;
    const response = await request('POST', '/api/v1/auth/accounts', undefined, {
      email,
      password,
      displayName: label,
      agreements: currentAgreements,
    });
    expect(response.status).toBe(201);
    return signIn(email);
  }

  /** An account from before the prompt: no acceptance and no consent. */
  async function existing(label: string) {
    const email = `${label}-${++nextUser}@example.test`;
    await db.query(
      'INSERT INTO users (email, display_name, password_hash) VALUES ($1, $2, $3)',
      [email, label, await hash(password, 4)],
    );
    return signIn(email);
  }

  const read = (token: string) =>
    request<RecordingConsentStatus>('GET', consentPath, token);
  const change = (token: string, body: unknown, key: string = randomUUID()) =>
    request<RecordingConsentStatus & { code?: string }>(
      'POST',
      consentPath,
      token,
      body,
      key,
    );
  const grant = (token: string, key?: string) =>
    change(token, { decision: 'granted', noticeVersion: notice }, key);
  const withdraw = (token: string, decidedAt?: string, key?: string) =>
    change(
      token,
      decidedAt
        ? { decision: 'withdrawn', decidedAt }
        : { decision: 'withdrawn' },
      key,
    );

  const accountEvents = async (userId: string) =>
    (
      await db.query(
        'SELECT event_number, decision, notice_version FROM account_consents WHERE user_id = $1 ORDER BY event_number',
        [userId],
      )
    ).rows;
  const meetingRecords = async (participantId: string) =>
    (
      await db.query(
        `SELECT event_number, decision, notice_version, source, recorded_at
         FROM consent_records WHERE participant_id = $1 ORDER BY event_number`,
        [participantId],
      )
    ).rows as {
      event_number: number;
      decision: string;
      notice_version: string;
      source: string;
      recorded_at: Date;
    }[];
  const consentState = async (participantId: string) =>
    (
      await db.query('SELECT consent_state FROM participants WHERE id = $1', [
        participantId,
      ])
    ).rows[0].consent_state as string;

  /** A project whose leader starts meetings, with the given people as members. */
  async function project(...members: { id: string; email: string }[]) {
    const owner = await registered('owner');
    const leader = await registered('leader');
    const created = await request<{ id: string }>(
      'POST',
      '/api/v1/projects',
      owner.token,
      { name: 'Consent' },
      randomUUID(),
    );
    expect(created.status).toBe(201);
    const projectId = created.body.id;
    for (const [person, roleKey] of [
      [leader, 'co_leader'],
      ...members.map((member) => [member, 'member'] as const),
    ] as const) {
      expect(
        (
          await request(
            'POST',
            `/api/v1/projects/${projectId}/members`,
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
              `/api/v1/projects/${projectId}/members/${person.id}`,
              owner.token,
              { roleKey },
            )
          ).status,
        ).toBe(200);
    }
    return { projectId, owner, leader };
  }

  async function liveMeeting(
    scope: Awaited<ReturnType<typeof project>>,
    title = 'Weekly',
  ) {
    const meeting = await request<Meeting>(
      'POST',
      `/api/v1/projects/${scope.projectId}/meetings`,
      scope.leader.token,
      { title, startsAt: '2026-12-20T17:00:00.000Z' },
      randomUUID(),
    );
    expect(meeting.status).toBe(201);
    expect(
      (
        await request(
          'PATCH',
          `/api/v1/meetings/${meeting.body.id}`,
          scope.leader.token,
          { status: 'in_progress' },
        )
      ).status,
    ).toBe(200);
    return meeting.body.id;
  }

  async function join(meetingId: string, token: string) {
    const response = await request<MeetingParticipant>(
      'PUT',
      `/api/v1/meetings/${meetingId}/participants/me`,
      token,
      { conferenceApp: 'teams' },
    );
    expect(response.status).toBe(201);
    return response.body.id;
  }

  const end = async (meetingId: string, token: string) =>
    expect(
      (
        await request('PATCH', `/api/v1/meetings/${meetingId}`, token, {
          status: 'ended',
        })
      ).status,
    ).toBe(200);

  it('reads the state of a registered account and of one from before the prompt', async () => {
    const member = await registered('member');
    const response = await read(member.token);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.body).toMatchObject({
      noticeVersion: notice,
      state: 'consented',
    });
    expect(Date.parse(response.body.decidedAt!)).toBeGreaterThan(0);

    const old = await existing('old');
    expect((await read(old.token)).body).toEqual({
      noticeVersion: notice,
      state: 'never_asked',
      decidedAt: null,
    });
    expect((await request('GET', consentPath)).status).toBe(401);
  });

  it('withdraws and grants again: a withdrawal is not final, and repeating either changes nothing', async () => {
    const member = await registered('member');

    const withdrawn = await withdraw(member.token);
    expect(withdrawn.status).toBe(201);
    expect(withdrawn.body.state).toBe('withdrawn');
    expect((await withdraw(member.token)).status).toBe(200);

    const again = await grant(member.token);
    expect(again.status).toBe(201);
    expect(again.body.state).toBe('consented');
    // A second device or a double click opens no second window.
    expect((await grant(member.token)).status).toBe(200);
    expect(await accountEvents(member.id)).toEqual([
      { event_number: 1, decision: 'granted', notice_version: notice },
      { event_number: 2, decision: 'withdrawn', notice_version: notice },
      { event_number: 3, decision: 'granted', notice_version: notice },
    ]);
  });

  it('replays the same key and refuses the key with a different body', async () => {
    const member = await registered('member');
    const key = randomUUID();
    const first = await withdraw(member.token, undefined, key);
    expect(first.status).toBe(201);
    // The grant in between does not change what the key answered.
    expect((await grant(member.token)).status).toBe(201);
    const replay = await withdraw(member.token, undefined, key);
    expect(replay).toMatchObject({ status: 201, body: first.body });
    expect((await read(member.token)).body.state).toBe('consented');
    const conflict = await grant(member.token, key);
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({ code: 'idempotency_key_conflict' });
  });

  it('refuses a grant before the Terms and Privacy Policy, a stale notice and malformed requests', async () => {
    const old = await existing('old');
    const refused = await grant(old.token);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'policy_acceptance_required' });
    // A withdrawal is never blocked.
    expect((await withdraw(old.token)).status).toBe(201);

    const member = await registered('member');
    const stale = await change(member.token, {
      decision: 'granted',
      noticeVersion: 'recording-v1',
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'policy_version_stale' });

    for (const body of [
      {},
      { decision: 'granted' },
      { decision: 'declined', noticeVersion: notice },
      { decision: 'withdrawn', noticeVersion: notice },
      { decision: 'withdrawn', decidedAt: '2026-12-16T10:00:00+02:00' },
      { decision: 'granted', noticeVersion: notice, extra: true },
    ])
      expect(
        (await change(member.token, body)).status,
        JSON.stringify(body),
      ).toBe(400);
    const unkeyed = await request('POST', consentPath, member.token, {
      decision: 'withdrawn',
    });
    expect(unkeyed.status).toBe(400);
    const wrongType = await request(
      'POST',
      consentPath,
      member.token,
      { decision: 'withdrawn' },
      randomUUID(),
      { 'content-type': 'text/plain' },
    );
    expect(wrongType.status).toBe(415);
    expect(
      (
        await request(
          'POST',
          consentPath,
          undefined,
          { decision: 'withdrawn' },
          randomUUID(),
        )
      ).status,
    ).toBe(401);
    // Nothing of the refused requests was stored.
    expect(await accountEvents(member.id)).toHaveLength(1);
  });

  it('copies the account grant into a meeting on joining it, as the account (FEAT-03)', async () => {
    const member = await registered('member');
    const scope = await project(member);
    const meetingId = await liveMeeting(scope);
    const participantId = await join(meetingId, member.token);
    expect(await consentState(participantId)).toBe('granted');
    expect(await meetingRecords(participantId)).toMatchObject([
      {
        event_number: 1,
        decision: 'granted',
        notice_version: notice,
        source: 'account',
      },
    ]);
    // Already consented and already granted: nothing is appended anywhere.
    expect((await grant(member.token)).status).toBe(200);
    expect(await accountEvents(member.id)).toHaveLength(1);
    expect(await meetingRecords(participantId)).toHaveLength(1);
  });

  it('copies a grant into each live meeting the person attends without one, as the account', async () => {
    const member = await registered('member');
    const scope = await project(member);
    const meetingId = await liveMeeting(scope);
    // Without consent, joining grants nothing.
    expect((await withdraw(member.token)).status).toBe(201);
    const participantId = await join(meetingId, member.token);
    expect(await consentState(participantId)).toBe('pending');

    // The account grants again, and the meeting gains its grant.
    const granted = await grant(member.token);
    expect(granted.status).toBe(201);
    expect(await accountEvents(member.id)).toHaveLength(3);
    expect(await consentState(participantId)).toBe('granted');
    expect(await meetingRecords(participantId)).toMatchObject([
      {
        event_number: 1,
        decision: 'granted',
        notice_version: notice,
        source: 'account',
      },
    ]);
    // A row that already holds a grant gets no second one.
    expect((await grant(member.token)).status).toBe(200);
    expect(await meetingRecords(participantId)).toHaveLength(1);

    // A meeting that is not live is left alone.
    const scheduled = await request<Meeting>(
      'POST',
      `/api/v1/projects/${scope.projectId}/meetings`,
      scope.leader.token,
      { title: 'Later', startsAt: '2026-12-21T17:00:00.000Z' },
      randomUUID(),
    );
    expect(scheduled.status).toBe(201);
    expect(
      (
        await db.query(
          'SELECT count(*)::int AS n FROM participants WHERE meeting_id = $1',
          [scheduled.body.id],
        )
      ).rows[0].n,
    ).toBe(0);
  });

  it('closes the grant of every meeting live at the decision and leaves ended ones alone, quarantining nothing', async () => {
    const member = await registered('member');
    const scope = await project(member);
    const first = await liveMeeting(scope, 'First');
    const second = await liveMeeting(scope, 'Second');
    const ended = await liveMeeting(scope, 'Ended');
    const rows = {
      first: await join(first, member.token),
      second: await join(second, member.token),
      ended: await join(ended, member.token),
    };
    // Joining granted each one already.
    expect((await grant(member.token)).status).toBe(200);
    await end(ended, scope.leader.token);

    const withdrawn = await withdraw(member.token);
    expect(withdrawn.status).toBe(201);
    expect(await consentState(rows.first)).toBe('withdrawn');
    expect(await consentState(rows.second)).toBe('withdrawn');
    // Its capture ended before the decision: nothing after it to stop.
    expect(await consentState(rows.ended)).toBe('granted');
    for (const id of [rows.first, rows.second])
      expect(await meetingRecords(id)).toMatchObject([
        { event_number: 1, decision: 'granted', source: 'account' },
        { event_number: 2, decision: 'withdrawn', source: 'account' },
      ]);

    // Granting again in the live meetings opens a new window in each.
    expect((await grant(member.token)).status).toBe(201);
    expect(await meetingRecords(rows.first)).toMatchObject([
      { decision: 'granted' },
      { decision: 'withdrawn' },
      { decision: 'granted', source: 'account' },
    ]);
    expect(await consentState(rows.ended)).toBe('granted');
  }, 30_000);

  it('uses the earlier of the decision time and the arrival, and never closes a window before it opened', async () => {
    const member = await registered('member');
    const scope = await project(member);
    const meetingId = await liveMeeting(scope);
    const participantId = await join(meetingId, member.token);
    const [opened] = await meetingRecords(participantId);

    // Decided offline, after the grant: that moment closes the window.
    const decidedAt = new Date(opened!.recorded_at.getTime() + 5);
    // Establish that the synthetic offline decision is in the past on the
    // database clock, even if the fixture reaches this point in one tick.
    await expect
      .poll(async () => {
        const { rows } = await db.query<{ after_decision: boolean }>(
          'SELECT clock_timestamp() > $1::timestamptz AS after_decision',
          [decidedAt.toISOString()],
        );
        return rows[0]?.after_decision;
      })
      .toBe(true);

    expect((await withdraw(member.token, decidedAt.toISOString())).status).toBe(
      201,
    );
    const { rows: offline } = await db.query(
      `SELECT recorded_at = $2::timestamptz AS at_decision
       FROM consent_records WHERE participant_id = $1 AND event_number = 2`,
      [participantId, decidedAt.toISOString()],
    );
    expect(offline).toEqual([{ at_decision: true }]);

    // A time before the grant is clamped to the grant, and one in the future
    // to the arrival.
    expect((await grant(member.token)).status).toBe(201);
    const reopened = (await meetingRecords(participantId))[2]!;
    expect(
      (await withdraw(member.token, '2026-01-01T00:00:00.000Z')).status,
    ).toBe(201);
    expect((await meetingRecords(participantId))[3]!.recorded_at).toEqual(
      reopened.recorded_at,
    );
    expect((await grant(member.token)).status).toBe(201);
    const {
      rows: [before],
    } = await db.query<{ at: string }>('SELECT clock_timestamp()::text AS at');
    expect(
      (await withdraw(member.token, '2099-01-01T00:00:00.000Z')).status,
    ).toBe(201);
    const { rows } = await db.query(
      `SELECT recorded_at BETWEEN $2::timestamptz AND clock_timestamp() AS at_receipt
       FROM consent_records WHERE participant_id = $1 AND event_number = 6`,
      [participantId, before!.at],
    );
    expect(rows).toEqual([{ at_receipt: true }]);

    // The account history stays in order.
    const times = (
      await db.query(
        'SELECT recorded_at FROM account_consents WHERE user_id = $1 ORDER BY event_number',
        [member.id],
      )
    ).rows.map((row: { recorded_at: Date }) => row.recorded_at.getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  }, 30_000);

  it('serializes two withdrawals across meetings without a deadlock or a second record', async () => {
    const member = await registered('member');
    const scope = await project(member);
    const meetings = [
      await liveMeeting(scope, 'A'),
      await liveMeeting(scope, 'B'),
      await liveMeeting(scope, 'C'),
    ];
    const rows = [];
    for (const meetingId of meetings)
      rows.push(await join(meetingId, member.token));
    const results = await Promise.all([
      withdraw(member.token),
      withdraw(member.token),
      withdraw(member.token),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 200, 201]);
    for (const id of rows) {
      expect(await consentState(id)).toBe('withdrawn');
      expect(await meetingRecords(id)).toHaveLength(2);
    }
    expect(await accountEvents(member.id)).toHaveLength(2);
  }, 30_000);

  it('leaves another account and its meetings untouched', async () => {
    const member = await registered('member');
    const other = await registered('other');
    const scope = await project(member, other);
    const meetingId = await liveMeeting(scope);
    const mine = await join(meetingId, member.token);
    const theirs = await join(meetingId, other.token);
    expect(await consentState(mine)).toBe('granted');
    expect(await consentState(theirs)).toBe('granted');
    expect((await withdraw(member.token)).status).toBe(201);
    expect(await consentState(mine)).toBe('withdrawn');
    expect((await read(other.token)).body.state).toBe('consented');
    expect(await consentState(theirs)).toBe('granted');
    expect(await meetingRecords(theirs)).toHaveLength(1);
  }, 30_000);
});
