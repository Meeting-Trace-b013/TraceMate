import { randomBytes, randomUUID } from 'node:crypto';
import { hash } from 'bcrypt';
import type {
  AgreementStatus,
  AuthSession,
  Meeting,
  OwnParticipant,
  PolicySet,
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
import { legalTexts } from './legal-text.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
if (!databaseUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');
const admin = new Client({ connectionString: databaseUrl });
const secret = randomBytes(32).toString('base64url');
const password = 'Disposable agreements test password';
const configFor = (name: string) => {
  const url = new URL(databaseUrl);
  url.pathname = `/${name}`;
  return readApiConfig({
    DATABASE_URL: url.href,
    API_LOG_LEVEL: 'silent',
    JWT_SECRET: secret,
  });
};

describe('policy acceptance and account recording consent (ADR 037, FEAT-01)', () => {
  let databaseName: string;
  let app: ReturnType<typeof buildServer>;
  let origin: string;
  let db: Client;
  let nextUser = 0;

  beforeAll(async () => admin.connect());
  afterAll(async () => admin.end());
  beforeEach(async () => {
    databaseName = `tracemate_agreements_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    const config = configFor(databaseName);
    if (!config.database) throw new Error('Missing disposable database.');
    await applyMigrations(config.database);
    app = buildServer(config);
    origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const url = new URL(databaseUrl);
    url.pathname = `/${databaseName}`;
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
  ) {
    const response = await fetch(origin + path, {
      method,
      signal: AbortSignal.timeout(10_000),
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(key ? { 'idempotency-key': key } : {}),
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

  /** An account created the way the API does now, with all three agreements. */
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

  /** Reads the account's realtime stream until it is closed (ADR 038). */
  async function listen(token: string) {
    const controller = new AbortController();
    const stream = await fetch(origin + '/api/v1/events', {
      headers: { authorization: 'Bearer ' + token },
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
        // Closed below.
      }
    })();
    const waitFor = async (fragment: string) => {
      const deadline = Date.now() + 5_000;
      while (!text.includes(fragment) && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 20));
      expect(text).toContain(fragment);
    };
    await waitFor('event: ready');
    return {
      waitFor,
      text: () => text,
      close: async () => {
        controller.abort();
        await reading;
      },
    };
  }

  /** An account that existed before the prompt: no acceptance and no consent. */
  async function existing(label: string) {
    const email = `${label}-${++nextUser}@example.test`;
    await db.query(
      'INSERT INTO users (email, display_name, password_hash) VALUES ($1, $2, $3)',
      [email, label, await hash(password, 4)],
    );
    return signIn(email);
  }

  const status = (token: string) =>
    request<AgreementStatus>('GET', '/api/v1/users/me/agreements', token);
  const answer = (
    token: string,
    body: unknown = {
      termsVersion: currentPolicyVersions.termsVersion,
      privacyVersion: currentPolicyVersions.privacyVersion,
      recording: {
        version: currentPolicyVersions.recordingVersion,
        decision: 'granted',
      },
    },
  ) =>
    request<AgreementStatus | { code: string }>(
      'POST',
      '/api/v1/users/me/agreements',
      token,
      body,
    );
  const count = async (table: string, userId: string) =>
    Number(
      (
        await db.query(`SELECT count(*) FROM ${table} WHERE user_id = $1`, [
          userId,
        ])
      ).rows[0].count,
    );

  it('serves the exact approved text, without a session and never cached', async () => {
    const response = await request<PolicySet>(
      'GET',
      '/api/v1/policies/current',
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const texts = legalTexts();
    expect(response.body).toEqual({
      terms: { version: currentPolicyVersions.termsVersion, text: texts.terms },
      privacy: {
        version: currentPolicyVersions.privacyVersion,
        text: texts.privacy,
      },
      recording: {
        version: currentPolicyVersions.recordingVersion,
        text: texts.recording,
      },
    });
  });

  it('keeps the earlier meeting notice and refuses to change any version of a text', async () => {
    const notices = await db.query(
      'SELECT version FROM consent_notices ORDER BY version',
    );
    expect(notices.rows.map((row) => row.version)).toEqual([
      'recording-v1',
      'recording-v2',
      'recording-v3',
      'recording-v4',
      'recording-v5',
    ]);
    await expect(
      db.query("UPDATE policy_documents SET text = 'changed'"),
    ).rejects.toThrow(/immutable/iu);
    await expect(db.query('DELETE FROM policy_documents')).rejects.toThrow(
      /immutable/iu,
    );
    await expect(
      db.query("UPDATE consent_notices SET text = 'changed'"),
    ).rejects.toThrow(/immutable/iu);
  });

  it('registers only with all three current versions and records them with the account', async () => {
    const email = 'new-member@example.test';
    const register = (body: Record<string, unknown>) =>
      request<{ id: string } | { code: string }>(
        'POST',
        '/api/v1/auth/accounts',
        undefined,
        { email, password, displayName: 'New member', ...body },
      );

    expect((await register({})).status).toBe(400);
    expect(
      (
        await register({
          agreements: { ...currentAgreements, extra: 'x' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await register({
          agreements: {
            termsVersion: currentAgreements.termsVersion,
            privacyVersion: currentAgreements.privacyVersion,
          },
        })
      ).status,
    ).toBe(400);
    for (const key of [
      'termsVersion',
      'privacyVersion',
      'recordingVersion',
    ] as const) {
      const stale = await register({
        agreements: { ...currentAgreements, [key]: 'older-v0' },
      });
      expect(stale.status).toBe(409);
      expect(stale.body).toMatchObject({ code: 'policy_version_stale' });
    }
    // A refused registration leaves no account behind.
    expect((await db.query('SELECT 1 FROM users')).rowCount).toBe(0);

    const created = await register({ agreements: currentAgreements });
    expect(created.status).toBe(201);
    const user = await signIn(email);
    expect(await count('policy_acceptances', user.id)).toBe(2);
    const events = await db.query(
      'SELECT event_number, decision, notice_version FROM account_consents WHERE user_id = $1',
      [user.id],
    );
    expect(events.rows).toEqual([
      {
        event_number: 1,
        decision: 'granted',
        notice_version: currentPolicyVersions.recordingVersion,
      },
    ]);
    expect((await status(user.token)).body).toEqual({
      terms: { version: currentPolicyVersions.termsVersion, accepted: true },
      privacy: {
        version: currentPolicyVersions.privacyVersion,
        accepted: true,
      },
      recording: {
        version: currentPolicyVersions.recordingVersion,
        state: 'consented',
      },
      pending: [],
    });
    // The same email cannot register again, and nothing else is stored.
    expect((await register({ agreements: currentAgreements })).status).toBe(
      409,
    );
    expect(await count('policy_acceptances', user.id)).toBe(2);
  });

  it('asks an account that existed before the prompt for all three, in order', async () => {
    const old = await existing('old');
    expect((await status(old.token)).body).toMatchObject({
      terms: { accepted: false },
      privacy: { accepted: false },
      recording: { state: 'never_asked' },
      pending: ['terms', 'privacy', 'recording'],
    });
  });

  it('records the answer once and never asks again at a later sign-in', async () => {
    const old = await existing('old');
    const first = await answer(old.token);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      recording: { state: 'consented' },
      pending: [],
    });
    // Repeating the answer, or signing in again, adds nothing.
    expect((await answer(old.token)).status).toBe(200);
    const again = await signIn(old.email);
    expect((await status(again.token)).body).toMatchObject({ pending: [] });
    expect(await count('policy_acceptances', old.id)).toBe(2);
    expect(await count('account_consents', old.id)).toBe(1);
  });

  it('asks an account that agreed to the earlier texts again and keeps its earlier answers (DOC-02)', async () => {
    const old = await existing('earlier-versions');
    await db.query(
      `INSERT INTO policy_acceptances (user_id, kind, version)
       VALUES ($1, 'terms', 'terms-v1'), ($1, 'privacy', 'privacy-v1')`,
      [old.id],
    );
    await db.query(
      `INSERT INTO account_consents (user_id, event_number, decision, notice_version)
       VALUES ($1, 1, 'granted', 'recording-v2')`,
      [old.id],
    );
    expect((await status(old.token)).body).toMatchObject({
      terms: { version: 'terms-v4', accepted: false },
      privacy: { version: 'privacy-v4', accepted: false },
      recording: { version: 'recording-v5', state: 'out_of_date' },
      pending: ['terms', 'privacy', 'recording'],
    });
    const answered = await answer(old.token);
    expect(answered.status).toBe(200);
    expect(answered.body).toMatchObject({
      recording: { state: 'consented' },
      pending: [],
    });
    // The earlier acceptances and grant stay, beside the new ones.
    expect(await count('policy_acceptances', old.id)).toBe(4);
    expect(
      (
        await db.query(
          'SELECT notice_version FROM account_consents WHERE user_id = $1 ORDER BY event_number',
          [old.id],
        )
      ).rows.map((row) => row.notice_version),
    ).toEqual(['recording-v2', 'recording-v5']);
  });

  it('asks an account that agreed to the texts with unfilled placeholders again (DOC-03)', async () => {
    const old = await existing('placeholder-versions');
    await db.query(
      `INSERT INTO policy_acceptances (user_id, kind, version)
       VALUES ($1, 'terms', 'terms-v2'), ($1, 'privacy', 'privacy-v2')`,
      [old.id],
    );
    await db.query(
      `INSERT INTO account_consents (user_id, event_number, decision, notice_version)
       VALUES ($1, 1, 'granted', 'recording-v3')`,
      [old.id],
    );
    expect((await status(old.token)).body).toMatchObject({
      terms: { version: 'terms-v4', accepted: false },
      privacy: { version: 'privacy-v4', accepted: false },
      recording: { version: 'recording-v5', state: 'out_of_date' },
      pending: ['terms', 'privacy', 'recording'],
    });
    const answered = await answer(old.token);
    expect(answered.status).toBe(200);
    expect(answered.body).toMatchObject({
      recording: { state: 'consented' },
      pending: [],
    });
    // The earlier acceptances and grant stay, beside the new ones.
    expect(await count('policy_acceptances', old.id)).toBe(4);
    expect(
      (
        await db.query(
          'SELECT notice_version FROM account_consents WHERE user_id = $1 ORDER BY event_number',
          [old.id],
        )
      ).rows.map((row) => row.notice_version),
    ).toEqual(['recording-v3', 'recording-v5']);
  });

  it('asks an account that agreed to privacy-v3 again for every changed text (DOC-20, DOC-22)', async () => {
    const old = await existing('privacy-v3');
    await db.query(
      `INSERT INTO policy_acceptances (user_id, kind, version)
       VALUES ($1, 'terms', 'terms-v3'), ($1, 'privacy', 'privacy-v3')`,
      [old.id],
    );
    await db.query(
      `INSERT INTO account_consents (user_id, event_number, decision, notice_version)
       VALUES ($1, 1, 'granted', 'recording-v4')`,
      [old.id],
    );
    expect((await status(old.token)).body).toMatchObject({
      terms: { version: 'terms-v4', accepted: false },
      privacy: { version: 'privacy-v4', accepted: false },
      recording: { version: 'recording-v5', state: 'out_of_date' },
      pending: ['terms', 'privacy', 'recording'],
    });
    const answered = await answer(old.token);
    expect(answered.status).toBe(200);
    expect(answered.body).toMatchObject({
      recording: { state: 'consented' },
      pending: [],
    });
    expect(await count('policy_acceptances', old.id)).toBe(4);
    expect(await count('account_consents', old.id)).toBe(2);
  });

  it('asks an account that agreed to privacy-v4 for the Terms and the recording notice alone (DOC-22)', async () => {
    const old = await existing('privacy-v4');
    await db.query(
      `INSERT INTO policy_acceptances (user_id, kind, version)
       VALUES ($1, 'terms', 'terms-v3'), ($1, 'privacy', 'privacy-v4')`,
      [old.id],
    );
    await db.query(
      `INSERT INTO account_consents (user_id, event_number, decision, notice_version)
       VALUES ($1, 1, 'granted', 'recording-v4')`,
      [old.id],
    );
    expect((await status(old.token)).body).toMatchObject({
      terms: { version: 'terms-v4', accepted: false },
      privacy: { version: 'privacy-v4', accepted: true },
      recording: { version: 'recording-v5', state: 'out_of_date' },
      pending: ['terms', 'recording'],
    });
    const answered = await answer(old.token);
    expect(answered.status).toBe(200);
    expect(answered.body).toMatchObject({
      recording: { state: 'consented' },
      pending: [],
    });
    // The new Terms acceptance and a new grant are added; earlier ones stay.
    expect(await count('policy_acceptances', old.id)).toBe(3);
    expect(
      (
        await db.query(
          'SELECT notice_version FROM account_consents WHERE user_id = $1 ORDER BY event_number',
          [old.id],
        )
      ).rows.map((row) => row.notice_version),
    ).toEqual(['recording-v4', 'recording-v5']);
  });

  it('lets an existing account decline recording and keeps it from being asked again', async () => {
    const old = await existing('old');
    const declined = await answer(old.token, {
      termsVersion: currentPolicyVersions.termsVersion,
      privacyVersion: currentPolicyVersions.privacyVersion,
      recording: {
        version: currentPolicyVersions.recordingVersion,
        decision: 'declined',
      },
    });
    expect(declined.status).toBe(200);
    expect(declined.body).toMatchObject({
      terms: { accepted: true },
      recording: { state: 'declined' },
      pending: [],
    });
    // This route never overwrites a recording answer given for this version.
    const retry = await answer(old.token);
    expect(retry.body).toMatchObject({ recording: { state: 'declined' } });
    expect(await count('account_consents', old.id)).toBe(1);
  });

  it('refuses stale versions and malformed answers, and needs a session', async () => {
    const old = await existing('old');
    for (const body of [
      {
        termsVersion: 'older-v0',
        privacyVersion: currentPolicyVersions.privacyVersion,
        recording: {
          version: currentPolicyVersions.recordingVersion,
          decision: 'granted',
        },
      },
      {
        termsVersion: currentPolicyVersions.termsVersion,
        privacyVersion: currentPolicyVersions.privacyVersion,
        recording: { version: 'recording-v1', decision: 'granted' },
      },
    ]) {
      const stale = await answer(old.token, body);
      expect(stale.status).toBe(409);
      expect(stale.body).toMatchObject({ code: 'policy_version_stale' });
    }
    for (const body of [
      {},
      {
        termsVersion: currentPolicyVersions.termsVersion,
        privacyVersion: currentPolicyVersions.privacyVersion,
      },
      {
        termsVersion: currentPolicyVersions.termsVersion,
        privacyVersion: currentPolicyVersions.privacyVersion,
        recording: {
          version: currentPolicyVersions.recordingVersion,
          decision: 'withdrawn',
        },
      },
    ]) {
      expect((await answer(old.token, body)).status).toBe(400);
    }
    // Nothing was stored by the refused requests.
    expect(await count('policy_acceptances', old.id)).toBe(0);
    expect(await count('account_consents', old.id)).toBe(0);
    expect((await answer('not-a-token')).status).toBe(401);
    expect((await status('not-a-token')).status).toBe(401);
  });

  it('keeps one account from reading or changing another', async () => {
    const first = await existing('first');
    const second = await existing('second');
    await answer(first.token);
    expect((await status(second.token)).body).toMatchObject({
      pending: ['terms', 'privacy', 'recording'],
    });
    expect(await count('account_consents', second.id)).toBe(0);
  });

  it('grants the live meeting an account attends when it accepts at the sign-in prompt, and not before (ADR 037)', async () => {
    const owner = await registered('owner');
    const leader = await registered('leader');
    const old = await existing('old');
    const project = await request<{ id: string }>(
      'POST',
      '/api/v1/projects',
      owner.token,
      { name: 'Policies' },
      randomUUID(),
    );
    expect(project.status).toBe(201);
    const projectId = project.body.id;
    for (const person of [leader, old]) {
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
    }
    expect(
      (
        await request(
          'PUT',
          `/api/v1/projects/${projectId}/members/${leader.id}`,
          owner.token,
          { roleKey: 'co_leader' },
        )
      ).status,
    ).toBe(200);
    const meeting = await request<Meeting>(
      'POST',
      `/api/v1/projects/${projectId}/meetings`,
      leader.token,
      { title: 'Policies', startsAt: '2026-12-20T17:00:00.000Z' },
      randomUUID(),
    );
    expect(meeting.status).toBe(201);
    const path = `/api/v1/meetings/${meeting.body.id}`;
    expect(
      (await request('PATCH', path, leader.token, { status: 'in_progress' }))
        .status,
    ).toBe(200);
    // An account that never answered joins without consent.
    const attendance = await request<OwnParticipant>(
      'PUT',
      `${path}/participants/me`,
      old.token,
      { conferenceApp: 'teams' },
    );
    expect(attendance.status).toBe(201);
    expect(attendance.body).toMatchObject({
      consentState: 'pending',
      consentId: null,
    });
    // Consent in Settings needs the current Terms and Privacy Policy first.
    const refused = await request<{ code?: string }>(
      'POST',
      '/api/v1/users/me/recording-consent',
      old.token,
      {
        decision: 'granted',
        noticeVersion: currentPolicyVersions.recordingVersion,
      },
      randomUUID(),
    );
    expect(refused).toMatchObject({
      status: 403,
      body: { code: 'policy_acceptance_required' },
    });
    const own = () =>
      request<{ participant: OwnParticipant | null }>(
        'GET',
        `${path}/participants/me`,
        old.token,
      );
    expect((await own()).body.participant).toMatchObject({
      consentState: 'pending',
    });

    // Accepting at the sign-in prompt grants the live attendance, and tells
    // the account's devices and the leader at once (ADR 038).
    const streams = await Promise.all(
      [old.token, leader.token].map((token) => listen(token)),
    );
    try {
      expect((await answer(old.token)).status).toBe(200);
      const granted = (await own()).body.participant;
      expect(granted).toMatchObject({
        consentState: 'granted',
        consentId: expect.any(String),
      });
      const { rows } = await db.query(
        'SELECT source, decision FROM consent_records WHERE id = $1',
        [granted!.consentId],
      );
      expect(rows).toEqual([{ source: 'account', decision: 'granted' }]);
      await streams[0]!.waitFor('"topic":"consent"');
      await streams[1]!.waitFor('"topic":"meeting-consent"');
      expect(streams[1]!.text()).toContain(`"meetingId":"${meeting.body.id}"`);
    } finally {
      await Promise.all(streams.map((stream) => stream.close()));
    }
  }, 30_000);
});
