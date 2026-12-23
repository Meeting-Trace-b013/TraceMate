import { randomBytes, randomUUID } from 'node:crypto';
import {
  recorderHeartbeatIntervalMs,
  recorderNoSignalAfterMs,
  type APIError,
  type AuthSession,
  type Meeting,
  type MeetingParticipant,
  type MeetingParticipantPage,
  type OwnAttendance,
  type PauseReason,
  type RecorderPresence,
  type RecordingHeartbeat,
} from '@tracemate/contracts';
import { sql } from 'drizzle-orm';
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

const startOfTest = Date.parse('2026-12-20T17:00:00.000Z');
const recording: RecordingHeartbeat = {
  status: 'recording',
  pauseReason: null,
  muteMode: 'default',
  chunksSaved: 6,
  chunksUploaded: 4,
  chunksWaiting: 2,
};
const pauseReasons: PauseReason[] = [
  'mute_detected',
  'mute_unavailable',
  'manual',
  'device_interrupted',
  'permission_lost',
];

// Each test registers six accounts, and every registration hashes a password.
describe('recorder presence HTTP API (FR-019)', { timeout: 60_000 }, () => {
  let databaseName: string;
  let app: ReturnType<typeof buildServer>;
  let origin: string;
  let nextUser = 0;
  /** The API's clock. Each test moves it instead of waiting. */
  let nowMs = startOfTest;

  beforeAll(async () => admin.connect());
  afterAll(async () => admin.end());
  beforeEach(async () => {
    nowMs = startOfTest;
    databaseName = `tracemate_presence_${randomUUID().replaceAll('-', '')}`;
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
    options: { key?: string; raw?: string; contentType?: string } = {},
  ) {
    const payload =
      options.raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const response = await fetch(origin + path, {
      method,
      signal: AbortSignal.timeout(5_000),
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(payload !== undefined
          ? { 'content-type': options.contentType ?? 'application/json' }
          : {}),
        ...(options.key ? { 'idempotency-key': options.key } : {}),
      },
      body: payload,
    });
    return {
      status: response.status,
      body: (response.status === 204 ? null : await response.json()) as T,
    };
  }

  async function account(label: string) {
    const email = `${label}-${++nextUser}@example.test`;
    const password = 'Disposable presence test password';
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

  /** A live meeting with an owner, a leader, two members and a reviewer. */
  /** A withdrawal in Settings → Privacy & Recording (ADR 037). */
  const withdraw = (user: { token: string }) =>
    request(
      'POST',
      '/api/v1/users/me/recording-consent',
      user.token,
      { decision: 'withdrawn' },
      { key: randomUUID() },
    );

  async function liveMeeting() {
    const [owner, leader, a, b, reviewer, outsider] = await Promise.all(
      ['owner', 'leader', 'member-a', 'member-b', 'reviewer', 'outsider'].map(
        account,
      ),
    );
    if (!owner || !leader || !a || !b || !reviewer || !outsider)
      throw new Error('Account setup failed.');
    const created = await request<{ id: string }>(
      'POST',
      '/api/v1/projects',
      owner.token,
      { name: 'Presence' },
      { key: randomUUID() },
    );
    const projectPath = `/api/v1/projects/${created.body.id}`;
    for (const [user, roleKey] of [
      [leader, 'co_leader'],
      [a, 'member'],
      [b, 'member'],
      [reviewer, 'member'],
    ] as const) {
      expect(
        (
          await request(
            'POST',
            `${projectPath}/members`,
            owner.token,
            { email: user.email },
            { key: randomUUID() },
          )
        ).status,
      ).toBe(201);
      if (roleKey === 'co_leader')
        expect(
          (
            await request(
              'PUT',
              `${projectPath}/members/${user.id}`,
              owner.token,
              { roleKey },
            )
          ).status,
        ).toBe(200);
    }
    const meeting = await request<Meeting>(
      'POST',
      `${projectPath}/meetings`,
      owner.token,
      { title: 'Presence meeting', startsAt: '2026-12-20T17:00:00.000Z' },
      { key: randomUUID() },
    );
    const path = `/api/v1/meetings/${meeting.body.id}`;
    const transition = (token: string, status: string) =>
      request<Meeting>('PATCH', path, token, { status });
    expect((await transition(owner.token, 'in_progress')).status).toBe(200);
    /**
     * Joins in the given consent state. Joining with the account's consent
     * grants the attendance (ADR 037). Pending is a join after a withdrawal in
     * Settings, and withdrawn is a withdrawal after the join.
     */
    async function join(
      user: { token: string },
      state: 'granted' | 'pending' | 'withdrawn' = 'pending',
    ) {
      if (state === 'pending') expect((await withdraw(user)).status).toBe(201);
      const joined = await request<MeetingParticipant>(
        'PUT',
        `${path}/participants/me`,
        user.token,
        { conferenceApp: 'zoom' },
      );
      expect(joined.status).toBe(201);
      expect(joined.body.consentState).toBe(
        state === 'pending' ? 'pending' : 'granted',
      );
      if (state === 'withdrawn')
        expect((await withdraw(user)).status).toBe(201);
      return joined.body;
    }
    return {
      owner,
      leader,
      a,
      b,
      reviewer,
      outsider,
      path,
      transition,
      join,
    };
  }

  const report = (
    path: string,
    token: string | undefined,
    body: unknown = recording,
    options?: { raw?: string; contentType?: string },
  ) =>
    request<RecorderPresence | APIError>(
      'PUT',
      `${path}/participants/me/recording-presence`,
      token,
      body,
      options,
    );
  const listed = async (path: string, token: string) => {
    const page = await request<MeetingParticipantPage>(
      'GET',
      `${path}/participants`,
      token,
    );
    expect(page.status).toBe(200);
    return new Map(page.body.items.map((item) => [item.userId, item]));
  };
  const own = (path: string, token: string) =>
    request<OwnAttendance>('GET', `${path}/participants/me`, token);

  it('keeps the contract timing in one place: a report every 5 s and no signal after 20 s', () => {
    expect(recorderHeartbeatIntervalMs).toBe(5_000);
    expect(recorderNoSignalAfterMs).toBe(20_000);
  });

  it('stores the latest report and shows it to the Host', async () => {
    const meeting = await liveMeeting();
    const a = await meeting.join(meeting.a, 'granted');
    await meeting.join(meeting.b, 'granted');

    // Nobody has reported yet.
    for (const viewer of [meeting.owner]) {
      const before = await listed(meeting.path, viewer.token);
      expect(before.get(meeting.a.id)?.recorderPresence).toBeNull();
      expect(before.get(meeting.b.id)?.recorderPresence).toBeNull();
    }
    expect((await own(meeting.path, meeting.a.token)).body.participant).toEqual(
      expect.objectContaining({
        id: a.id,
        displayName: 'member-a',
        recorderPresence: null,
      }),
    );

    const stored = await report(meeting.path, meeting.a.token);
    expect(stored).toEqual({
      status: 200,
      body: {
        ...recording,
        lastHeartbeatAt: new Date(startOfTest).toISOString(),
      },
    });

    for (const viewer of [meeting.owner]) {
      const after = await listed(meeting.path, viewer.token);
      expect(after.get(meeting.a.id)?.recorderPresence).toEqual(stored.body);
      // Another participant's report is separate, so B is still empty.
      expect(after.get(meeting.b.id)?.recorderPresence).toBeNull();
    }
    expect(
      (await own(meeting.path, meeting.a.token)).body.participant
        ?.recorderPresence,
    ).toEqual(stored.body);
    expect(
      (await own(meeting.path, meeting.b.token)).body.participant
        ?.recorderPresence,
    ).toBeNull();
    // Rejoining returns the same record with its presence.
    expect(
      (
        await request<MeetingParticipant>(
          'PUT',
          `${meeting.path}/participants/me`,
          meeting.a.token,
          { conferenceApp: 'zoom' },
        )
      ).body.recorderPresence,
    ).toEqual(stored.body);
  });

  it('reports idle and each pause reason, and replaces the earlier report', async () => {
    const meeting = await liveMeeting();
    await meeting.join(meeting.a, 'granted');
    const idle: RecordingHeartbeat = {
      status: 'idle',
      pauseReason: null,
      muteMode: 'default',
      chunksSaved: 0,
      chunksUploaded: 0,
      chunksWaiting: 0,
    };
    nowMs += 1_000;
    expect((await report(meeting.path, meeting.a.token, idle)).body).toEqual({
      ...idle,
      lastHeartbeatAt: new Date(nowMs).toISOString(),
    });
    for (const pauseReason of pauseReasons) {
      nowMs += recorderHeartbeatIntervalMs;
      const paused: RecordingHeartbeat = {
        ...recording,
        status: 'paused',
        pauseReason,
      };
      const response = await report(meeting.path, meeting.a.token, paused);
      expect(response).toEqual({
        status: 200,
        body: { ...paused, lastHeartbeatAt: new Date(nowMs).toISOString() },
      });
      const seen = await listed(meeting.path, meeting.owner.token);
      expect(seen.get(meeting.a.id)?.recorderPresence).toMatchObject({
        status: 'paused',
        pauseReason,
      });
    }
    const rows = await app.database!.execute(
      sql`SELECT count(*)::int AS count FROM recorder_presence`,
    );
    expect(rows.rows[0]).toEqual({ count: 1 });
  });

  it('rejects malformed reports and anything the contract keeps on the laptop', async () => {
    const meeting = await liveMeeting();
    await meeting.join(meeting.a, 'granted');
    const paused = { ...recording, status: 'paused' };
    const cases: [string, unknown][] = [
      ['paused without a reason', { ...paused, pauseReason: null }],
      ['paused with an unknown reason', { ...paused, pauseReason: 'asleep' }],
      [
        'the internal desktop reason',
        { ...paused, pauseReason: 'authorization_unavailable' },
      ],
      [
        'recording with a pause reason',
        { ...recording, pauseReason: 'manual' },
      ],
      ['a server-derived status', { ...recording, status: 'no_signal' }],
      ['an unknown status', { ...recording, status: 'sleeping' }],
      ['an unknown mute mode', { ...recording, muteMode: 'loose' }],
      // ADR 042 retired Strict: a heartbeat reports only Default.
      ['the retired Strict mode', { ...recording, muteMode: 'strict' }],
      ['a missing field', { ...recording, chunksWaiting: undefined }],
      ['a negative count', { ...recording, chunksSaved: -1 }],
      ['a fractional count', { ...recording, chunksUploaded: 1.5 }],
      ['a count past the safe range', { ...recording, chunksSaved: 2 ** 53 }],
      ['a numeric string count', { ...recording, chunksSaved: '3' }],
      ['raw mute button text', { ...recording, buttonText: 'Unmute (Ctrl+D)' }],
      ['device details', { ...recording, deviceLabel: 'Realtek Mic' }],
      [
        'a client time',
        { ...recording, lastHeartbeatAt: '2026-12-20T17:00:00Z' },
      ],
      ['another participant', { ...recording, participantId: randomUUID() }],
      ['an array', [recording]],
      ['null', null],
      ['a string', 'recording'],
    ];
    for (const [label, body] of cases) {
      const response = await report(meeting.path, meeting.a.token, body);
      expect(response.status, label).toBe(400);
      expect(response.body, label).toMatchObject({ code: 'invalid_input' });
    }
    expect((await report(meeting.path, meeting.a.token, '{')).status).toBe(400);
    expect(
      (
        await report(meeting.path, meeting.a.token, undefined, {
          raw: '{"status":',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await report(meeting.path, meeting.a.token, undefined, {
          raw: JSON.stringify(recording),
          contentType: 'text/plain',
        })
      ).status,
    ).toBe(415);
    const oversized = await report(meeting.path, meeting.a.token, {
      ...recording,
      note: 'x'.repeat(5_000),
    });
    expect(oversized.status).toBe(413);
    // Nothing was stored by any of the rejected reports.
    expect(
      (await listed(meeting.path, meeting.owner.token)).get(meeting.a.id)
        ?.recorderPresence,
    ).toBeNull();
  });

  it('answers a replay with the same stored report', async () => {
    const meeting = await liveMeeting();
    await meeting.join(meeting.a, 'granted');
    nowMs += 3_000;
    const first = await report(meeting.path, meeting.a.token);
    const replay = await report(meeting.path, meeting.a.token);
    expect(first.status).toBe(200);
    expect(replay).toEqual(first);
    await Promise.all(
      Array.from({ length: 8 }, () => report(meeting.path, meeting.a.token)),
    ).then((responses) => {
      for (const response of responses) expect(response).toEqual(first);
    });
    const rows = await app.database!.execute(
      sql`SELECT count(*)::int AS count FROM recorder_presence`,
    );
    expect(rows.rows[0]).toEqual({ count: 1 });
  });

  it('ignores a report that the server received earlier than the stored one', async () => {
    const meeting = await liveMeeting();
    await meeting.join(meeting.a, 'granted');
    nowMs += 10_000;
    const newer: RecordingHeartbeat = {
      ...recording,
      chunksSaved: 9,
      chunksUploaded: 9,
      chunksWaiting: 0,
    };
    const stored = await report(meeting.path, meeting.a.token, newer);
    expect(stored.status).toBe(200);
    // The older report only reaches the database now. It changes nothing and
    // the answer is the report that stays.
    nowMs -= 4_000;
    const late = await report(meeting.path, meeting.a.token, {
      ...recording,
      status: 'paused',
      pauseReason: 'manual',
      chunksSaved: 2,
    });
    expect(late).toEqual(stored);
    nowMs += 9_000;
    expect(
      (await own(meeting.path, meeting.a.token)).body.participant
        ?.recorderPresence,
    ).toMatchObject({ status: 'recording', chunksSaved: 9 });
    // A report at the same instant replaces it, which keeps replays idempotent.
    nowMs = startOfTest + 10_000;
    expect(
      (
        await report(meeting.path, meeting.a.token, {
          ...recording,
          chunksSaved: 10,
        })
      ).body,
    ).toMatchObject({ chunksSaved: 10 });
  });

  it('derives no signal after 20 seconds and recovers on the next report', async () => {
    const meeting = await liveMeeting();
    await meeting.join(meeting.a, 'granted');
    const paused: RecordingHeartbeat = {
      ...recording,
      status: 'paused',
      pauseReason: 'mute_detected',
    };
    await report(meeting.path, meeting.a.token, paused);
    const sentAt = new Date(nowMs).toISOString();
    const leaderSees = async () =>
      (await listed(meeting.path, meeting.owner.token)).get(meeting.a.id)
        ?.recorderPresence;

    // One missed report and several are still live.
    for (const age of [0, 4_999, 5_000, 10_000, 15_000, 19_999]) {
      nowMs = startOfTest + age;
      expect(await leaderSees(), `${age} ms`).toMatchObject({
        status: 'paused',
        pauseReason: 'mute_detected',
        lastHeartbeatAt: sentAt,
      });
    }
    // Exactly 20 s is the last live instant. One more millisecond is no signal.
    nowMs = startOfTest + recorderNoSignalAfterMs;
    expect(await leaderSees()).toMatchObject({ status: 'paused' });
    nowMs = startOfTest + recorderNoSignalAfterMs + 1;
    const silent: RecorderPresence = {
      status: 'no_signal',
      pauseReason: null,
      muteMode: 'default',
      chunksSaved: 6,
      chunksUploaded: 4,
      chunksWaiting: 2,
      lastHeartbeatAt: sentAt,
    };
    expect(await leaderSees()).toEqual(silent);
    // The member sees the same about themselves, and later is still silent.
    expect(
      (await own(meeting.path, meeting.a.token)).body.participant
        ?.recorderPresence,
    ).toEqual(silent);
    nowMs = startOfTest + 10 * 60_000;
    expect(await leaderSees()).toEqual(silent);

    // The recorder is back. The next report replaces the silence.
    const back = await report(meeting.path, meeting.a.token);
    expect(back.body).toMatchObject({ status: 'recording', pauseReason: null });
    expect(await leaderSees()).toMatchObject({
      status: 'recording',
      lastHeartbeatAt: new Date(nowMs).toISOString(),
    });
  });

  it('lets only the caller report for their own attendance with current consent in a live meeting', async () => {
    const meeting = await liveMeeting();
    // Not authenticated, not a member, not attending.
    expect((await report(meeting.path, undefined)).status).toBe(401);
    expect((await report(meeting.path, meeting.outsider.token)).body).toEqual({
      error: 'Not Found',
      message: 'Meeting not found.',
      code: 'meeting_not_found',
    });
    expect((await report(meeting.path, meeting.outsider.token)).status).toBe(
      404,
    );
    expect(
      (await report('/api/v1/meetings/not-a-uuid', meeting.a.token)).status,
    ).toBe(400);
    expect(
      await report(`/api/v1/meetings/${randomUUID()}`, meeting.a.token),
    ).toMatchObject({ status: 404, body: { code: 'meeting_not_found' } });
    expect(await report(meeting.path, meeting.a.token)).toMatchObject({
      status: 404,
      body: { code: 'participant_not_found' },
    });

    // Pending and withdrawn consent each stop the report.
    await meeting.join(meeting.a);
    expect(await report(meeting.path, meeting.a.token)).toMatchObject({
      status: 403,
      body: { code: 'recording_consent_required' },
    });
    await meeting.join(meeting.b, 'withdrawn');
    expect(await report(meeting.path, meeting.b.token)).toMatchObject({
      status: 403,
      body: { code: 'recording_consent_required' },
    });

    // A report never touches another participant's, and it cannot name one.
    const reviewer = await meeting.join(meeting.reviewer, 'granted');
    expect(reviewer.userId).toBe(meeting.reviewer.id);
    expect((await report(meeting.path, meeting.reviewer.token)).status).toBe(
      200,
    );
    const seen = await listed(meeting.path, meeting.owner.token);
    expect(seen.get(meeting.reviewer.id)?.recorderPresence).toMatchObject({
      status: 'recording',
    });
    expect(seen.get(meeting.a.id)?.recorderPresence).toBeNull();
    expect(seen.get(meeting.b.id)?.recorderPresence).toBeNull();

    // After the meeting ends, a granted participant cannot report.
    expect(
      (await meeting.transition(meeting.owner.token, 'ended')).status,
    ).toBe(200);
    expect(await report(meeting.path, meeting.reviewer.token)).toMatchObject({
      status: 409,
      body: { code: 'meeting_not_live' },
    });
  });

  it('stops a withdrawn participant and a meeting that has not started', async () => {
    const meeting = await liveMeeting();
    await meeting.join(meeting.a, 'granted');
    expect((await report(meeting.path, meeting.a.token)).status).toBe(200);
    // Withdrawn in Settings, for every meeting (ADR 037).
    expect((await withdraw(meeting.a)).status).toBe(201);
    expect(await report(meeting.path, meeting.a.token)).toMatchObject({
      status: 403,
      body: { code: 'recording_consent_required' },
    });
    // A meeting that was scheduled but never started has no attendance.
    const scheduled = await request<Meeting>(
      'POST',
      `/api/v1/projects/${(await request<Meeting>('GET', meeting.path, meeting.leader.token)).body.projectId}/meetings`,
      meeting.leader.token,
      { title: 'Later', startsAt: '2026-12-21T17:00:00.000Z' },
      { key: randomUUID() },
    );
    expect(
      await report(`/api/v1/meetings/${scheduled.body.id}`, meeting.a.token),
    ).toMatchObject({ status: 404, body: { code: 'participant_not_found' } });
  });

  it('lets the Host read everyone and others read themselves', async () => {
    const meeting = await liveMeeting();
    await meeting.join(meeting.a, 'granted');
    await meeting.join(meeting.b, 'granted');
    await meeting.join(meeting.reviewer, 'granted');
    expect((await report(meeting.path, meeting.a.token)).status).toBe(200);
    expect(
      (
        await report(meeting.path, meeting.b.token, {
          ...recording,
          status: 'paused',
          pauseReason: 'manual',
        })
      ).status,
    ).toBe(200);
    for (const viewer of [meeting.owner]) {
      const seen = await listed(meeting.path, viewer.token);
      expect(seen.get(meeting.a.id)?.recorderPresence?.status).toBe(
        'recording',
      );
      expect(seen.get(meeting.b.id)?.recorderPresence).toMatchObject({
        status: 'paused',
        pauseReason: 'manual',
      });
      expect(seen.get(meeting.reviewer.id)?.recorderPresence).toBeNull();
      // Task 3.8: the leader panel names each participant from the account.
      expect(seen.get(meeting.a.id)?.displayName).toBe('member-a');
      expect(seen.get(meeting.b.id)?.displayName).toBe('member-b');
    }
    // A member and a reviewer cannot list the others' presence.
    for (const viewer of [
      meeting.a,
      meeting.b,
      meeting.reviewer,
      meeting.leader,
    ]) {
      expect(
        await request('GET', `${meeting.path}/participants`, viewer.token),
      ).toMatchObject({ status: 403, body: { code: 'meeting_host_required' } });
    }
    expect(
      (
        await request(
          'GET',
          `${meeting.path}/participants`,
          meeting.outsider.token,
        )
      ).status,
    ).toBe(404);
    // Their own presence stays readable, and only theirs.
    expect(
      (await own(meeting.path, meeting.a.token)).body.participant
        ?.recorderPresence,
    ).toMatchObject({ status: 'recording' });
    expect(
      (await own(meeting.path, meeting.b.token)).body.participant
        ?.recorderPresence,
    ).toMatchObject({ status: 'paused', pauseReason: 'manual' });
    expect(
      (await own(meeting.path, meeting.reviewer.token)).body.participant
        ?.recorderPresence,
    ).toBeNull();
    // The leader's own record is separate from the attendees.
    expect(
      (await own(meeting.path, meeting.leader.token)).body.participant,
    ).toBeNull();
  });

  it('does not change consent, attendance, recording sessions or chunks', async () => {
    const meeting = await liveMeeting();
    const a = await meeting.join(meeting.a, 'granted');
    const snapshot = async () => {
      const result = await app.database!.execute(sql`
        SELECT
          (SELECT count(*)::int FROM consent_records) AS consents,
          (SELECT count(*)::int FROM recording_sessions) AS sessions,
          (SELECT count(*)::int FROM audio_chunks) AS chunks,
          (SELECT consent_state FROM participants WHERE id = ${a.id}) AS consent_state,
          (SELECT consent_event_number FROM participants WHERE id = ${a.id}) AS consent_event,
          (SELECT status FROM meetings WHERE id = ${meeting.path.split('/').at(-1)}) AS meeting_status
      `);
      return result.rows[0];
    };
    const before = await snapshot();
    for (const offset of [0, 5_000, 10_000, 21_000, 40_000]) {
      nowMs = startOfTest + offset;
      await report(meeting.path, meeting.a.token);
    }
    // Silence for a long time removes nothing either.
    nowMs += 3_600_000;
    await listed(meeting.path, meeting.owner.token);
    expect(await snapshot()).toEqual(before);
    expect(
      (await own(meeting.path, meeting.a.token)).body.participant,
    ).toMatchObject({ id: a.id, consentState: 'granted' });
  });

  it('enforces the pause-reason rule and the counts in the database itself', async () => {
    const meeting = await liveMeeting();
    const a = await meeting.join(meeting.a, 'granted');
    const insert = (values: string) =>
      app.database!.execute(
        sql.raw(
          `INSERT INTO recorder_presence (participant_id, status, pause_reason, mute_mode, chunks_saved, chunks_uploaded, chunks_waiting, last_heartbeat_at) VALUES ('${a.id}', ${values}, now())`,
        ),
      );
    await expect(
      insert(`'paused', NULL, 'default', 0, 0, 0`),
    ).rejects.toThrow();
    await expect(
      insert(`'recording', 'manual', 'default', 0, 0, 0`),
    ).rejects.toThrow();
    await expect(
      insert(`'no_signal', NULL, 'default', 0, 0, 0`),
    ).rejects.toThrow();
    await expect(insert(`'idle', NULL, 'default', -1, 0, 0`)).rejects.toThrow();
    await expect(
      insert(`'paused', 'manual', 'default', 0, 0, 0`),
    ).resolves.toBeDefined();
  });

  it('keeps the stored report across an API restart', async () => {
    const meeting = await liveMeeting();
    await meeting.join(meeting.a, 'granted');
    const stored = await report(meeting.path, meeting.a.token);
    await app.close();
    app = buildServer(configFor(databaseName), { clock: () => nowMs });
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
    expect(
      (await own(meeting.path, meeting.a.token)).body.participant
        ?.recorderPresence,
    ).toEqual(stored.body);
  });
});
