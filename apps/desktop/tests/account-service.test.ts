import type { ApiResponse } from '../src/main/api-client';
import { deferred } from './fakes/deferred';
import { describe, expect, it } from 'vitest';
import {
  createAccountService,
  describeFailure,
} from '../src/main/account-service';
import {
  apiError,
  authSession,
  fakeTransport,
  fakeVault,
  meeting,
  meetingId,
  now,
  ok,
  otherUserId,
  ownParticipant,
  participant,
  project,
  projectId,
  rosterEntry,
  secretToken,
  user,
  userId,
} from './fakes/api';

const signInPath = 'POST /api/v1/auth/sessions';
const agreements = {
  termsVersion: 'terms-v1',
  privacyVersion: 'privacy-v1',
  recordingVersion: 'recording-v2',
};
const policySet = {
  terms: { version: 'terms-v1', text: '## Terms\n\nText.' },
  privacy: { version: 'privacy-v1', text: '## Privacy\n\nText.' },
  recording: { version: 'recording-v2', text: '**Recording**\n\nText.' },
};
const agreementStatus = {
  terms: { version: 'terms-v1', accepted: true },
  privacy: { version: 'privacy-v1', accepted: true },
  recording: { version: 'recording-v2', state: 'consented' },
  pending: [],
};
const membersPath = `GET /api/v1/projects/${projectId}/members`;

function service(
  routes: Parameters<typeof fakeTransport>[0],
  vault = fakeVault(),
) {
  const api = fakeTransport(routes);
  return {
    ...api,
    vault,
    accounts: createAccountService({
      transport: api.transport,
      vault,
      now: () => now,
    }),
  };
}

async function signedIn(routes: Parameters<typeof fakeTransport>[0]) {
  const setup = service({ [signInPath]: ok(authSession(), 201), ...routes });
  const result = await setup.accounts.signIn({
    email: user.email,
    password: 'correct horse battery',
  });
  expect(result.ok).toBe(true);
  setup.requests.length = 0;
  return setup;
}

describe('sign-in and session state', () => {
  it('signs in, keeps the token in main and returns only the account', async () => {
    const { accounts, vault, requests } = service({
      [signInPath]: ok(authSession(), 201),
    });

    const result = await accounts.signIn({
      email: user.email,
      password: 'correct horse battery',
    });

    expect(result).toEqual({
      ok: true,
      value: { user, expiresAt: '2026-12-07T12:00:00.000Z', remembered: true },
    });
    expect(requests[0]).toMatchObject({
      method: 'POST',
      body: { email: user.email, password: 'correct horse battery' },
    });
    expect(requests[0]?.token).toBeUndefined();
    expect(vault.stored?.accessToken).toBe(secretToken);
    expect(JSON.stringify(result)).not.toContain(secretToken);
    expect(JSON.stringify(await accounts.getSession())).not.toContain(
      secretToken,
    );
  });

  it('reports wrong credentials, a network failure and an unavailable server', async () => {
    const wrong = service({
      [signInPath]: apiError(401, 'invalid_credentials'),
    });
    const offline = service({ [signInPath]: { kind: 'network' } });
    const down = service({ [signInPath]: apiError(503, 'auth_unavailable') });
    const input = { email: user.email, password: 'wrong password!' };

    expect(await wrong.accounts.signIn(input)).toEqual({
      ok: false,
      error: {
        kind: 'invalid-credentials',
        message: 'The email or password is incorrect.',
        code: 'invalid_credentials',
      },
    });
    const network = await offline.accounts.signIn(input);
    expect(!network.ok && network.error.kind).toBe('network');
    const unavailable = await down.accounts.signIn(input);
    expect(!unavailable.ok && unavailable.error.kind).toBe(
      'server-unavailable',
    );
    expect(await wrong.accounts.getSession()).toEqual({ status: 'signed-out' });
  });

  it('rejects a malformed session response without signing in', async () => {
    const { accounts, vault } = service({
      [signInPath]: ok({ accessToken: secretToken, user }, 201),
    });
    const result = await accounts.signIn({ email: user.email, password: 'x' });
    expect(!result.ok && result.error.kind).toBe('invalid-response');
    expect(vault.stored).toBeNull();
    expect(await accounts.getSession()).toEqual({ status: 'signed-out' });
  });

  it('keeps an unencrypted session for this launch only', async () => {
    const { accounts } = service(
      { [signInPath]: ok(authSession(), 201) },
      fakeVault(null, false),
    );
    const result = await accounts.signIn({ email: user.email, password: 'x' });
    expect(result.ok && result.value.remembered).toBe(false);
  });

  it('registers, then signs in with the same credentials', async () => {
    const { accounts, requests } = service({
      'POST /api/v1/auth/accounts': ok(user, 201),
      [signInPath]: ok(authSession(), 201),
    });
    const result = await accounts.register({
      email: user.email,
      password: 'a long enough password',
      displayName: user.displayName,
      agreements,
    });
    expect(result.ok).toBe(true);
    // The three agreed versions travel with the registration.
    expect(requests[0]?.body).toMatchObject({ agreements });
    expect(requests.map((request) => request.path)).toEqual([
      '/api/v1/auth/accounts',
      '/api/v1/auth/sessions',
    ]);
  });

  it('explains a registered email and rejected input', async () => {
    const taken = service({
      'POST /api/v1/auth/accounts': apiError(409, 'email_in_use'),
    });
    const invalid = service({
      'POST /api/v1/auth/accounts': apiError(400, 'invalid_input'),
    });
    const input = {
      email: user.email,
      password: 'a long enough password',
      displayName: user.displayName,
      agreements,
    };
    const first = await taken.accounts.register(input);
    expect(!first.ok && first.error.kind).toBe('email-in-use');
    const second = await invalid.accounts.register(input);
    expect(!second.ok && second.error).toMatchObject({
      kind: 'invalid-input',
      message: 'Server says invalid_input',
    });
  });

  it('names a stale text version so the person reads the new text', async () => {
    const stale = service({
      'POST /api/v1/auth/accounts': apiError(409, 'policy_version_stale'),
    });
    const result = await stale.accounts.register({
      email: user.email,
      password: 'a long enough password',
      displayName: user.displayName,
      agreements,
    });
    expect(!result.ok && result.error).toMatchObject({
      kind: 'conflict',
      code: 'policy_version_stale',
    });
    expect(!result.ok && result.error.message).toMatch(/read the new text/i);
  });

  it('reads the public texts without a session', async () => {
    const { accounts, requests } = service({
      'GET /api/v1/policies/current': ok(policySet),
    });
    const result = await accounts.getPolicies();
    expect(result).toEqual({ ok: true, value: policySet });
    expect(requests[0]?.token).toBeUndefined();
  });

  it('rejects a malformed or failed text response', async () => {
    const malformed = service({
      'GET /api/v1/policies/current': ok({ terms: policySet.terms }),
    });
    const down = service({
      'GET /api/v1/policies/current': apiError(503, 'unavailable'),
    });
    const first = await malformed.accounts.getPolicies();
    expect(!first.ok && first.error.kind).toBe('invalid-response');
    const second = await down.accounts.getPolicies();
    expect(second.ok).toBe(false);
  });

  it('reads and answers the agreements with the session', async () => {
    const { accounts, requests } = await signedIn({
      'GET /api/v1/users/me/agreements': ok({
        ...agreementStatus,
        pending: ['recording'],
      }),
      'POST /api/v1/users/me/agreements': ok(agreementStatus),
    });
    const before = await accounts.getAgreements();
    expect(before.ok && before.value.pending).toEqual(['recording']);
    const answer = {
      termsVersion: 'terms-v1',
      privacyVersion: 'privacy-v1',
      recording: { version: 'recording-v2', decision: 'declined' as const },
    };
    const after = await accounts.acceptAgreements(answer);
    expect(after.ok && after.value.pending).toEqual([]);
    expect(requests[1]).toMatchObject({
      method: 'POST',
      token: secretToken,
      body: answer,
    });
  });

  it('refuses an agreement response the app cannot read', async () => {
    const { accounts } = await signedIn({
      'GET /api/v1/users/me/agreements': ok({ pending: ['other'] }),
    });
    const result = await accounts.getAgreements();
    expect(!result.ok && result.error.kind).toBe('invalid-response');
  });

  it('signs out on the server and forgets the session', async () => {
    const { accounts, requests, vault } = await signedIn({
      'DELETE /api/v1/auth/sessions/current': ok(null, 204),
    });
    expect(await accounts.signOut()).toEqual({ ok: true, value: null });
    expect(requests[0]).toMatchObject({
      method: 'DELETE',
      token: secretToken,
    });
    expect(vault.stored).toBeNull();
    expect(await accounts.getSession()).toEqual({ status: 'signed-out' });
  });

  it('still signs out locally when the server cannot be reached', async () => {
    const { accounts, vault } = await signedIn({
      'DELETE /api/v1/auth/sessions/current': { kind: 'network' },
    });
    expect((await accounts.signOut()).ok).toBe(true);
    expect(vault.stored).toBeNull();
    expect(await accounts.getSession()).toEqual({ status: 'signed-out' });
  });

  it('returns to sign-in when the server revokes the session', async () => {
    const { accounts, vault } = await signedIn({
      'GET /api/v1/projects': apiError(401, 'invalid_session'),
    });
    const result = await accounts.listProjects(null);
    expect(!result.ok && result.error.kind).toBe('signed-out');
    expect(vault.stored).toBeNull();
    expect(await accounts.getSession()).toEqual({ status: 'signed-out' });
  });

  it('drops an expired session without sending its token', async () => {
    const vault = fakeVault();
    const api = fakeTransport({
      [signInPath]: ok(
        authSession({ expiresAt: '2026-12-06T12:00:30.000Z' }),
        201,
      ),
    });
    let clock = now;
    const accounts = createAccountService({
      transport: api.transport,
      vault,
      now: () => clock,
    });
    await accounts.signIn({ email: user.email, password: 'x' });
    clock += 31_000;

    const result = await accounts.listMeetings(projectId, null);
    expect(!result.ok && result.error.kind).toBe('signed-out');
    expect(api.requests).toHaveLength(1);
    expect(vault.stored).toBeNull();
  });
});

describe('restoring a remembered session', () => {
  it('rechecks the stored session with the server', async () => {
    const renamed = { ...user, displayName: 'Mona M.' };
    const { accounts, requests } = service(
      { 'GET /api/v1/users/me': ok(renamed) },
      fakeVault(authSession()),
    );
    expect(await accounts.getSession()).toEqual({
      status: 'signed-in',
      session: {
        user: renamed,
        expiresAt: '2026-12-07T12:00:00.000Z',
        remembered: true,
      },
    });
    expect(requests[0]?.token).toBe(secretToken);
  });

  it('forgets a stored session the server revoked', async () => {
    const vault = fakeVault(authSession());
    const { accounts } = service(
      { 'GET /api/v1/users/me': apiError(401, 'invalid_session') },
      vault,
    );
    expect(await accounts.getSession()).toEqual({ status: 'signed-out' });
    expect(vault.stored).toBeNull();
  });

  it('forgets an expired stored session without contacting the server', async () => {
    const vault = fakeVault(
      authSession({ expiresAt: '2026-12-06T11:59:59.000Z' }),
    );
    const { accounts, requests } = service({}, vault);
    expect(await accounts.getSession()).toEqual({ status: 'signed-out' });
    expect(requests).toHaveLength(0);
    expect(vault.stored).toBeNull();
  });

  it('revokes a remembered session when another sign-in replaces it', async () => {
    const vault = fakeVault(authSession({ accessToken: 'old-token' }));
    const fresh = authSession({ accessToken: 'new-token' });
    const { accounts, requests } = service(
      {
        'GET /api/v1/users/me': ok(user),
        'DELETE /api/v1/auth/sessions/current': ok(null, 204),
        [signInPath]: ok(fresh, 201),
        'GET /api/v1/projects': ok({ items: [], nextCursor: null }),
      },
      vault,
    );
    await accounts.signIn({ email: user.email, password: 'x' });
    await accounts.listProjects(null);

    expect(
      requests.map((request) => `${request.method} ${request.token ?? '-'}`),
    ).toEqual(['GET old-token', 'POST -', 'DELETE old-token', 'GET new-token']);
    expect(vault.stored).toEqual(fresh);
  });

  it('keeps the stored session while offline', async () => {
    const { accounts } = service(
      { 'GET /api/v1/users/me': { kind: 'network' } },
      fakeVault(authSession()),
    );
    expect((await accounts.getSession()).status).toBe('signed-in');
  });
});

describe('projects', () => {
  it('lists projects with the caller role from the member list', async () => {
    const second = project({
      id: '77777777-7777-4777-8777-777777777777',
      name: 'Second',
    });
    const member = (id: string, roleKey: string) => ({
      projectId,
      userId: id,
      displayName: 'Mona Adel',
      roleKey,
      canReview: false,
      joinedAt: '2026-12-01T09:00:00.000Z',
    });
    const { accounts, requests } = await signedIn({
      'GET /api/v1/projects': ok({
        items: [project(), second],
        nextCursor: 'next',
      }),
      [membersPath]: ok({
        items: [member(otherUserId, 'leader')],
        nextCursor: 'page 2',
      }),
      [`${membersPath}?cursor=page%202`]: ok({
        items: [member(userId, 'leader')],
        nextCursor: null,
      }),
      [`GET /api/v1/projects/${second.id}/members`]: apiError(
        404,
        'project_not_found',
      ),
    });

    const result = await accounts.listProjects(null);
    expect(result).toEqual({
      ok: true,
      value: {
        items: [{ project: project(), role: 'leader' }],
        nextCursor: 'next',
      },
    });
    expect(requests.every((request) => request.token === secretToken)).toBe(
      true,
    );
  });

  it('drops a late project page after switching accounts without looking up any roles', async () => {
    const pending = deferred<ApiResponse>();
    const switched = authSession({
      user: { ...user, id: otherUserId },
      accessToken: 'new-session',
    });
    let signingIn = 0;
    const { accounts, requests } = service({
      [signInPath]: () => ok(signingIn++ === 0 ? authSession() : switched, 201),
      'DELETE /api/v1/auth/sessions/current': ok(null, 204),
      'GET /api/v1/projects': () => pending.promise,
    });
    const credentials = {
      email: user.email,
      password: 'correct horse battery',
    };
    await accounts.signIn(credentials);
    const listing = accounts.listProjects(null);
    await Promise.resolve();
    await accounts.signIn(credentials);
    pending.resolve(ok({ items: [project()], nextCursor: null }));
    expect(await listing).toMatchObject({
      ok: false,
      error: { kind: 'signed-out' },
    });
    expect(requests.some((request) => request.path.endsWith('/members'))).toBe(
      false,
    );
    expect(await accounts.getSession()).toMatchObject({
      status: 'signed-in',
      session: { user: switched.user },
    });
  });

  it('sends scoped roster and settings operations using the signed-in token', async () => {
    const memberPath = `/api/v1/projects/${projectId}/members`;
    const member = {
      projectId,
      userId: otherUserId,
      displayName: 'سارة أحمد',
      roleKey: 'member',
      canReview: false,
      joinedAt: project().createdAt,
    };
    const settings = {
      ...project().aiSettings,
      vocabulary: ['فريق', 'TraceMate'],
    };
    const { accounts, requests } = await signedIn({
      [`GET /api/v1/projects/${projectId}`]: ok(project()),
      [`GET ${memberPath}?cursor=next%2F`]: ok({
        items: [member],
        nextCursor: null,
      }),
      [`POST ${memberPath}`]: ok(member, 201),
      [`PUT ${memberPath}/${otherUserId}`]: ok({
        ...member,
        roleKey: 'leader',
      }),
      [`PUT /api/v1/projects/${projectId}/ai-settings`]: ok(settings),
    });
    expect((await accounts.getProject(projectId)).ok).toBe(true);
    expect((await accounts.listProjectMembers(projectId, 'next/')).ok).toBe(
      true,
    );
    expect(
      (
        await accounts.addProjectMember(projectId, {
          email: 'example@example.test',
          requestId: 'retry-key',
        })
      ).ok,
    ).toBe(true);
    expect(
      (await accounts.updateProjectMemberRole(projectId, otherUserId, 'leader'))
        .ok,
    ).toBe(true);
    expect((await accounts.updateProjectSettings(projectId, settings)).ok).toBe(
      true,
    );
    expect(requests.map(({ token }) => token)).toEqual(
      Array(5).fill(secretToken),
    );
    expect(requests[2]).toMatchObject({
      method: 'POST',
      idempotencyKey: 'retry-key',
      body: { email: 'example@example.test' },
    });
    expect(requests[3]?.body).toEqual({ roleKey: 'leader' });
    expect(requests[4]?.body).toEqual(settings);
  });

  it('reads the project and the caller’s current role again (FIX-06)', async () => {
    const own = (roleKey: string) => ({
      projectId,
      userId,
      displayName: user.displayName,
      roleKey,
      canReview: false,
      joinedAt: project().createdAt,
    });
    let role = 'leader';
    const { accounts, requests } = await signedIn({
      [`GET /api/v1/projects/${projectId}`]: ok(project()),
      [membersPath]: () => ok({ items: [own(role)], nextCursor: null }),
    });
    expect(await accounts.getProjectSummary(projectId)).toEqual({
      ok: true,
      value: { project: project(), role: 'leader' },
    });
    // A Leader changed the role since. Nothing is cached.
    role = 'member';
    expect(await accounts.getProjectSummary(projectId)).toEqual({
      ok: true,
      value: { project: project(), role: 'member' },
    });
    expect(requests).toHaveLength(4);
    expect(requests.every((request) => request.token === secretToken)).toBe(
      true,
    );
  });

  it('reports a lost project and a missing session from the role read', async () => {
    const { accounts } = await signedIn({
      [`GET /api/v1/projects/${projectId}`]: apiError(404, 'project_not_found'),
      [membersPath]: apiError(404, 'project_not_found'),
    });
    expect(await accounts.getProjectSummary(projectId)).toMatchObject({
      ok: false,
      error: { code: 'project_not_found' },
    });
    const signedOut = service({});
    expect(await signedOut.accounts.getProjectSummary(projectId)).toMatchObject(
      { ok: false, error: { kind: 'signed-out' } },
    );
    expect(signedOut.requests).toHaveLength(0);
  });

  it('rejects another project in a roster response and invalidates a revoked session', async () => {
    const { accounts, vault } = await signedIn({
      [membersPath]: ok({
        items: [
          {
            projectId: otherUserId,
            userId,
            displayName: 'Mona Adel',
            roleKey: 'member',
            canReview: false,
            joinedAt: project().createdAt,
          },
        ],
        nextCursor: null,
      }),
      [`PUT /api/v1/projects/${projectId}/ai-settings`]: apiError(
        401,
        'invalid_session',
      ),
    });
    expect(await accounts.listProjectMembers(projectId, null)).toMatchObject({
      ok: false,
      error: { kind: 'invalid-response' },
    });
    expect(
      await accounts.updateProjectSettings(projectId, project().aiSettings),
    ).toMatchObject({
      ok: false,
      error: { kind: 'signed-out' },
    });
    expect(vault.stored).toBeNull();
  });

  it('passes the list cursor through', async () => {
    const { accounts, requests } = await signedIn({
      'GET /api/v1/projects?cursor=abc%2F%3D': ok({
        items: [],
        nextCursor: null,
      }),
    });
    expect(await accounts.listProjects('abc/=')).toEqual({
      ok: true,
      value: { items: [], nextCursor: null },
    });
    expect(requests).toHaveLength(1);
  });

  it('rejects a project page with an unexpected shape', async () => {
    const { accounts } = await signedIn({
      'GET /api/v1/projects': ok({
        items: [{ id: projectId }],
        nextCursor: null,
      }),
    });
    const result = await accounts.listProjects(null);
    expect(!result.ok && result.error.kind).toBe('invalid-response');
  });

  it('creates a project with the submission key and reads the current role even on a creation replay', async () => {
    const { accounts, requests } = await signedIn({
      'POST /api/v1/projects': ok(project(), 201),
      [`GET /api/v1/projects/${projectId}/members`]: ok({
        items: [
          {
            projectId,
            userId,
            displayName: user.displayName,
            roleKey: 'member',
            canReview: false,
            joinedAt: project().createdAt,
          },
        ],
        nextCursor: null,
      }),
    });
    const result = await accounts.createProject({
      name: 'Graduation project',
      requestId: 'request-1',
    });
    expect(result).toEqual({
      ok: true,
      value: { project: project(), role: 'member' },
    });
    expect(requests[0]).toMatchObject({
      body: { name: 'Graduation project' },
      idempotencyKey: 'request-1',
    });
  });

  it('archives and reopens a project and lists the archived ones it leads (FR-050)', async () => {
    const archivedAt = '2026-12-25T10:00:00.000Z';
    const leader = {
      projectId,
      userId,
      displayName: 'Mona Adel',
      roleKey: 'leader',
      canReview: false,
      joinedAt: '2026-12-01T09:00:00.000Z',
    };
    const { accounts, requests } = await signedIn({
      [`POST /api/v1/projects/${projectId}/archive`]: ok(
        project({ archivedAt }),
      ),
      [`DELETE /api/v1/projects/${projectId}/archive`]: ok(project()),
      'GET /api/v1/projects?archived=true': ok({
        items: [project({ archivedAt })],
        nextCursor: 'next',
      }),
      'GET /api/v1/projects?cursor=next&archived=true': ok({
        items: [],
        nextCursor: null,
      }),
      [membersPath]: ok({ items: [leader], nextCursor: null }),
    });

    expect(await accounts.archiveProject(projectId)).toEqual({
      ok: true,
      value: project({ archivedAt }),
    });
    expect(await accounts.reopenProject(projectId)).toEqual({
      ok: true,
      value: project(),
    });
    expect(await accounts.listArchivedProjects(null)).toEqual({
      ok: true,
      value: {
        items: [{ project: project({ archivedAt }), role: 'leader' }],
        nextCursor: 'next',
      },
    });
    expect(await accounts.listArchivedProjects('next')).toEqual({
      ok: true,
      value: { items: [], nextCursor: null },
    });
    expect(requests.map((request) => request.path)).toContain(
      '/api/v1/projects?cursor=next&archived=true',
    );
  });

  it('refuses an archive answer that does not match the request', async () => {
    const { accounts } = await signedIn({
      [`POST /api/v1/projects/${projectId}/archive`]: ok(project()),
      [`DELETE /api/v1/projects/${projectId}/archive`]: ok(
        project({ archivedAt: '2026-12-25T10:00:00.000Z' }),
      ),
    });
    for (const result of [
      await accounts.archiveProject(projectId),
      await accounts.reopenProject(projectId),
    ])
      expect(!result.ok && result.error.kind).toBe('invalid-response');
  });

  it('says why an archived or deleted project is closed, and leaves it out of the list', async () => {
    const second = project({
      id: '77777777-7777-4777-8777-777777777777',
      name: 'Second',
    });
    const third = project({
      id: '88888888-8888-4888-8888-888888888888',
      name: 'Third',
    });
    const { accounts } = await signedIn({
      'GET /api/v1/projects': ok({
        items: [second, third],
        nextCursor: null,
      }),
      [`GET /api/v1/projects/${second.id}/members`]: apiError(
        403,
        'project_archived',
      ),
      [`GET /api/v1/projects/${third.id}/members`]: apiError(
        410,
        'project_deleted',
      ),
      [`GET /api/v1/projects/${projectId}`]: apiError(410, 'project_deleted'),
      [`POST /api/v1/projects/${projectId}/meetings`]: apiError(
        409,
        'project_archived',
      ),
      [`DELETE /api/v1/projects/${projectId}`]: apiError(
        409,
        'project_has_live_meeting',
      ),
    });
    expect(await accounts.listProjects(null)).toEqual({
      ok: true,
      value: { items: [], nextCursor: null },
    });
    const read = await accounts.getProject(projectId);
    expect(!read.ok && read.error).toEqual({
      kind: 'gone',
      code: 'project_deleted',
      message: 'The project Leader deleted this project.',
    });
    const created = await accounts.createMeeting(projectId, {
      title: 'Sync',
      startsAt: '2026-12-26T10:00:00.000Z',
      requestId: 'request-1',
    } as never);
    expect(!created.ok && created.error).toMatchObject({
      kind: 'conflict',
      code: 'project_archived',
      message:
        'This project is archived. Reopen it from Settings before you change it.',
    });
    const deleted = await accounts.deleteProject(projectId);
    expect(!deleted.ok && deleted.error).toMatchObject({
      kind: 'conflict',
      code: 'project_has_live_meeting',
    });
  });

  it('shows outsiders the same not-found result as an unknown project', async () => {
    const { accounts } = await signedIn({
      [`GET /api/v1/projects/${projectId}/meetings`]: apiError(
        404,
        'project_not_found',
      ),
    });
    const result = await accounts.listMeetings(projectId, null);
    expect(!result.ok && result.error).toMatchObject({
      kind: 'not-found',
      code: 'project_not_found',
    });
  });
});

describe('meetings and joining', () => {
  const ownPath = `GET /api/v1/meetings/${meetingId}/participants/me`;
  const own = (state?: 'granted' | 'pending' | 'withdrawn') =>
    ok({
      meetingStatus: 'in_progress',
      recordingStartedAt: '2026-01-01T00:00:00.000Z',
      participant: state ? ownParticipant({ consentState: state }) : null,
    });
  const joinPath = `PUT /api/v1/meetings/${meetingId}/participants/me`;
  const consentPath = 'POST /api/v1/users/me/recording-consent';
  const consentReadPath = 'GET /api/v1/users/me/recording-consent';
  const status = (
    state: 'consented' | 'withdrawn' | 'never_asked' = 'consented',
  ) => ({
    noticeVersion: 'recording-v2',
    state,
    decidedAt: state === 'never_asked' ? null : '2026-12-06T11:05:01.000Z',
  });

  it('lists meetings in every state', async () => {
    const items = [
      meeting({ status: 'scheduled', startedAt: null }),
      meeting(),
      meeting({ status: 'ended', endedAt: '2026-12-06T11:30:00.000Z' }),
    ];
    const { accounts } = await signedIn({
      [`GET /api/v1/projects/${projectId}/meetings`]: ok({
        items,
        nextCursor: null,
      }),
    });
    expect(await accounts.listMeetings(projectId, null)).toEqual({
      ok: true,
      value: { items, nextCursor: null },
    });
  });

  it('reads the account recording consent for Settings (ADR 037)', async () => {
    const { accounts, requests } = await signedIn({
      [consentReadPath]: ok(status()),
    });
    expect(await accounts.getRecordingConsent()).toEqual({
      ok: true,
      value: { status: status(), withdrawalPending: false },
    });
    expect(requests[0]).toMatchObject({ method: 'GET', token: secretToken });

    const odd = await signedIn({
      [consentReadPath]: ok({ ...status(), state: 'granted' }),
    });
    const read = await odd.accounts.getRecordingConsent();
    expect(!read.ok && read.error.kind).toBe('invalid-response');
  });

  it('sends a grant with the notice shown and its request key', async () => {
    const { accounts, requests } = await signedIn({
      [consentPath]: ok(status(), 201),
    });
    expect(
      await accounts.changeRecordingConsent({
        decision: 'granted',
        noticeVersion: 'recording-v2',
        requestId: 'grant-1',
      }),
    ).toEqual({
      ok: true,
      value: { status: status(), withdrawalPending: false },
    });
    expect(requests[0]).toMatchObject({
      method: 'POST',
      body: { decision: 'granted', noticeVersion: 'recording-v2' },
      idempotencyKey: 'grant-1',
    });
  });

  it('sends a withdrawal with the time it was decided', async () => {
    const { accounts, requests } = await signedIn({
      [consentPath]: ok(status('withdrawn'), 201),
    });
    expect(
      await accounts.sendRecordingConsent(
        { decision: 'withdrawn', decidedAt: '2026-12-06T11:05:00.000Z' },
        'withdraw-1',
      ),
    ).toEqual({ ok: true, value: status('withdrawn') });
    expect(requests[0]).toMatchObject({
      body: { decision: 'withdrawn', decidedAt: '2026-12-06T11:05:00.000Z' },
      idempotencyKey: 'withdraw-1',
    });
  });

  it('explains a grant the server refuses', async () => {
    const policies = await signedIn({
      [consentPath]: apiError(403, 'policy_acceptance_required'),
    });
    const refused = await policies.accounts.changeRecordingConsent({
      decision: 'granted',
      noticeVersion: 'recording-v2',
      requestId: 'grant-1',
    });
    expect(!refused.ok && refused.error).toMatchObject({
      kind: 'forbidden',
      code: 'policy_acceptance_required',
      message:
        'Accept the current Terms and Privacy Policy before you agree to recording.',
    });
    const stale = await signedIn({
      [consentPath]: apiError(409, 'policy_version_stale'),
    });
    const changed = await stale.accounts.changeRecordingConsent({
      decision: 'granted',
      noticeVersion: 'recording-v1',
      requestId: 'grant-2',
    });
    expect(!changed.ok && changed.error).toMatchObject({
      kind: 'conflict',
      code: 'policy_version_stale',
    });
  });

  it('reads the grant that opened the current consent window with attendance', async () => {
    const { accounts } = await signedIn({ [ownPath]: own('granted') });
    expect(await accounts.getOwnAttendance(meetingId)).toEqual({
      ok: true,
      value: {
        meetingStatus: 'in_progress',
        recordingStartedAt: '2026-01-01T00:00:00.000Z',
        participant: ownParticipant({ consentState: 'granted' }),
      },
    });
    // A grant without its record is not trusted.
    const missing = await signedIn({
      [ownPath]: ok({
        meetingStatus: 'in_progress',
        recordingStartedAt: '2026-01-01T00:00:00.000Z',
        participant: ownParticipant({
          consentState: 'granted',
          consentId: null,
        }),
      }),
    });
    const read = await missing.accounts.getOwnAttendance(meetingId);
    expect(!read.ok && read.error.kind).toBe('invalid-response');
  });

  it('schedules a meeting with the submission key and checks the created meeting', async () => {
    const created = meeting({
      status: 'scheduled',
      startedAt: null,
      startsAt: '2026-12-08T09:30:00.000Z',
    });
    const createPath = `POST /api/v1/projects/${projectId}/meetings`;
    const { accounts, requests } = await signedIn({
      [createPath]: ok(created, 201),
    });
    const input = {
      title: 'Weekly sync',
      startsAt: '2026-12-08T09:30:00.000Z',
      requestId: 'meeting-1',
    };
    expect(await accounts.createMeeting(projectId, input)).toEqual({
      ok: true,
      value: created,
    });
    expect(requests[0]).toMatchObject({
      method: 'POST',
      body: { title: 'Weekly sync', startsAt: '2026-12-08T09:30:00.000Z' },
      idempotencyKey: 'meeting-1',
      token: secretToken,
    });
    expect(requests[0]?.body).not.toHaveProperty('requestId');

    // A replay can return current meeting state. Cross-project data is invalid.
    for (const body of [{ ...created, projectId: otherUserId }]) {
      const other = await signedIn({ [createPath]: ok(body, 201) });
      const result = await other.accounts.createMeeting(projectId, input);
      expect(!result.ok && result.error.kind).toBe('invalid-response');
    }
    const denied = await signedIn({ [createPath]: apiError(403, 'forbidden') });
    const refused = await denied.accounts.createMeeting(projectId, input);
    expect(!refused.ok && refused.error.kind).toBe('forbidden');
  });

  it('starts and ends a meeting with PATCH and explains a lifecycle conflict', async () => {
    const path = `PATCH /api/v1/meetings/${meetingId}`;
    const { accounts, requests } = await signedIn({
      [path]: (request) =>
        ok(
          (request.body as { status: string }).status === 'ended'
            ? meeting({ status: 'ended', endedAt: '2026-12-06T12:00:00.000Z' })
            : meeting(),
        ),
    });
    expect(await accounts.transitionMeeting(meetingId, 'in_progress')).toEqual({
      ok: true,
      value: meeting(),
    });
    expect(await accounts.transitionMeeting(meetingId, 'ended')).toMatchObject({
      ok: true,
      value: { status: 'ended' },
    });
    expect(requests.map(({ method, body }) => [method, body])).toEqual([
      ['PATCH', { status: 'in_progress' }],
      ['PATCH', { status: 'ended' }],
    ]);

    const skipped = await signedIn({
      [path]: apiError(409, 'invalid_meeting_transition'),
    });
    const conflict = await skipped.accounts.transitionMeeting(
      meetingId,
      'ended',
    );
    expect(!conflict.ok && conflict.error).toMatchObject({
      kind: 'conflict',
      code: 'invalid_meeting_transition',
      message:
        'This meeting has already moved to another state. Refresh to see its current status.',
    });

    // A response in another state than the one requested is not trusted.
    const mismatch = await signedIn({ [path]: ok(meeting()) });
    const wrong = await mismatch.accounts.transitionMeeting(meetingId, 'ended');
    expect(!wrong.ok && wrong.error.kind).toBe('invalid-response');
  });

  it('joins without a consent decision and checks the attendance is the caller’s', async () => {
    const joinPath = `PUT /api/v1/meetings/${meetingId}/participants/me`;
    const { accounts, requests } = await signedIn({
      [joinPath]: ok(ownParticipant({ conferenceApp: 'teams' }), 201),
    });
    expect(await accounts.attendMeeting(meetingId, 'teams')).toEqual({
      ok: true,
      value: ownParticipant({ conferenceApp: 'teams' }),
    });
    expect(requests).toEqual([
      expect.objectContaining({
        method: 'PUT',
        body: { conferenceApp: 'teams' },
        token: secretToken,
      }),
    ]);
    expect(requests[0]?.idempotencyKey).toBeUndefined();

    const someoneElse = await signedIn({
      [joinPath]: ok(ownParticipant({ userId: otherUserId }), 201),
    });
    const foreign = await someoneElse.accounts.attendMeeting(meetingId, 'zoom');
    expect(!foreign.ok && foreign.error.kind).toBe('invalid-response');

    const ended = await signedIn({
      [joinPath]: apiError(409, 'meeting_not_live'),
    });
    const late = await ended.accounts.attendMeeting(meetingId, 'zoom');
    expect(!late.ok && late.error).toMatchObject({
      kind: 'conflict',
      code: 'meeting_not_live',
    });

    const signedOut = service({});
    const none = await signedOut.accounts.attendMeeting(meetingId, 'zoom');
    expect(!none.ok && none.error.kind).toBe('signed-out');
    expect(signedOut.requests).toHaveLength(0);
  });

  it('leaves with DELETE and passes on the Host refusal (FEAT-09)', async () => {
    const leavePath = `DELETE /api/v1/meetings/${meetingId}/participants/me`;
    const { accounts, requests } = await signedIn({
      [leavePath]: ok(null, 204),
    });
    expect(await accounts.leaveMeeting(meetingId)).toEqual({
      ok: true,
      value: null,
    });
    expect(requests).toEqual([
      expect.objectContaining({ method: 'DELETE', token: secretToken }),
    ]);

    const hosting = await signedIn({
      [leavePath]: apiError(409, 'host_must_transfer'),
    });
    const refused = await hosting.accounts.leaveMeeting(meetingId);
    expect(!refused.ok && refused.error).toMatchObject({
      kind: 'conflict',
      code: 'host_must_transfer',
    });

    // A body on a leave is not what the server promises.
    const odd = await signedIn({ [leavePath]: ok({ left: true }, 200) });
    const strange = await odd.accounts.leaveMeeting(meetingId);
    expect(!strange.ok && strange.error.kind).toBe('invalid-response');

    const signedOut = service({});
    const none = await signedOut.accounts.leaveMeeting(meetingId);
    expect(!none.ok && none.error.kind).toBe('signed-out');
    expect(signedOut.requests).toHaveLength(0);
  });

  it('deletes a meeting and reads a deleted one as gone (FR-048)', async () => {
    const deletePath = `DELETE /api/v1/meetings/${meetingId}`;
    const { accounts, requests } = await signedIn({
      [deletePath]: ok(null, 204),
    });
    expect(await accounts.deleteMeeting(meetingId)).toEqual({
      ok: true,
      value: null,
    });
    expect(requests).toEqual([
      expect.objectContaining({
        method: 'DELETE',
        path: `/api/v1/meetings/${meetingId}`,
        token: secretToken,
      }),
    ]);

    const live = await signedIn({
      [deletePath]: apiError(409, 'meeting_live'),
    });
    const refused = await live.accounts.deleteMeeting(meetingId);
    expect(!refused.ok && refused.error).toEqual({
      kind: 'conflict',
      code: 'meeting_live',
      message: 'This meeting is live. End it before you delete it.',
    });

    const member = await signedIn({ [deletePath]: apiError(403, 'forbidden') });
    const denied = await member.accounts.deleteMeeting(meetingId);
    expect(!denied.ok && denied.error.kind).toBe('forbidden');

    const deleted = await signedIn({
      [`GET /api/v1/meetings/${meetingId}`]: apiError(410, 'meeting_deleted'),
    });
    const read = await deleted.accounts.getMeeting(meetingId);
    expect(!read.ok && read.error).toEqual({
      kind: 'gone',
      code: 'meeting_deleted',
      message: 'The project Leader deleted this meeting.',
    });
  });

  it('reads one roster page with each join and leave (FEAT-09)', async () => {
    const rosterPath = `GET /api/v1/meetings/${meetingId}/roster`;
    const stays = [
      {
        joinedAt: '2026-12-06T11:05:00.000Z',
        leftAt: '2026-12-06T11:20:00.000Z',
        leaveReason: 'left',
      },
    ];
    const page = {
      items: [rosterEntry({ present: false, intervals: stays as never })],
      nextCursor: null,
    };
    const { accounts, requests } = await signedIn({
      [`${rosterPath}?cursor=c2`]: ok(page),
    });
    expect(await accounts.listMeetingRoster(meetingId, 'c2')).toEqual({
      ok: true,
      value: page,
    });
    expect(requests[0]).toMatchObject({ method: 'GET', token: secretToken });

    // Presence that disagrees with the stays is not trusted.
    const odd = await signedIn({
      [rosterPath]: ok({
        items: [rosterEntry({ present: true, intervals: stays as never })],
        nextCursor: null,
      }),
    });
    const read = await odd.accounts.listMeetingRoster(meetingId, null);
    expect(!read.ok && read.error.kind).toBe('invalid-response');

    const member = await signedIn({
      [rosterPath]: apiError(403, 'meeting_panel_forbidden'),
    });
    const refused = await member.accounts.listMeetingRoster(meetingId, null);
    expect(!refused.ok && refused.error.kind).toBe('forbidden');
  });

  it('validates the participant response', async () => {
    const { accounts } = await signedIn({
      [joinPath]: ok(ownParticipant({ consentState: 'maybe' as 'pending' })),
    });
    const joined = await accounts.attendMeeting(meetingId, 'zoom');
    expect(!joined.ok && joined.error.kind).toBe('invalid-response');
    // The list's participant shape lacks the grant: not the caller's own.
    const plain = await signedIn({ [joinPath]: ok(participant(), 201) });
    const read = await plain.accounts.attendMeeting(meetingId, 'zoom');
    expect(!read.ok && read.error.kind).toBe('invalid-response');
  });
});

describe('tasks (FR-016, FR-030)', () => {
  const taskId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const changeId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const task = (overrides: Record<string, unknown> = {}) => ({
    id: taskId,
    projectId,
    sourceItemId: null,
    sourceMeetingId: null,
    evidenceSegmentIds: [],
    title: 'مراجعة the survey',
    description: null,
    assigneeId: userId,
    dueAt: '2026-12-24T21:59:59.999Z',
    status: 'todo',
    priority: 'high',
    overdue: false,
    revision: 1,
    ...overrides,
  });
  const tasksPath = `/api/v1/projects/${projectId}/tasks`;

  it('lists tasks with only the filters asked for, and checks the project', async () => {
    const { accounts, requests } = await signedIn({
      [`GET ${tasksPath}`]: ok({ items: [task()], nextCursor: 'next' }),
      [`GET ${tasksPath}?mine=true&includeCancelled=true&cursor=a%2Fb`]: ok({
        items: [],
        nextCursor: null,
      }),
    });
    expect(
      await accounts.listTasks(projectId, {
        mine: false,
        includeCancelled: false,
        cursor: null,
      }),
    ).toEqual({ ok: true, value: { items: [task()], nextCursor: 'next' } });
    expect(
      await accounts.listTasks(projectId, {
        mine: true,
        includeCancelled: true,
        cursor: 'a/b',
      }),
    ).toMatchObject({ ok: true });
    expect(requests.map((request) => request.token)).toEqual([
      secretToken,
      secretToken,
    ]);

    for (const bad of [
      task({ projectId: otherUserId }),
      task({ status: 'archived' }),
      task({ priority: 'urgent' }),
      task({ revision: 0 }),
      task({ overdue: 'no' }),
      task({ title: '' }),
    ]) {
      const other = await signedIn({
        [`GET ${tasksPath}`]: ok({ items: [bad], nextCursor: null }),
      });
      const result = await other.accounts.listTasks(projectId, {
        mine: false,
        includeCancelled: false,
        cursor: null,
      });
      expect(!result.ok && result.error.kind).toBe('invalid-response');
    }
  });

  it('creates and changes a task with its key, never sending the key in the body', async () => {
    const patchPath = `PATCH /api/v1/tasks/${taskId}`;
    const { accounts, requests } = await signedIn({
      [`POST ${tasksPath}`]: ok(task(), 201),
      [patchPath]: ok(task({ status: 'blocked', revision: 2 })),
    });
    expect(
      await accounts.createTask(projectId, {
        title: 'مراجعة the survey',
        priority: 'high',
        requestId: 'task-1',
      }),
    ).toEqual({ ok: true, value: task() });
    expect(
      await accounts.updateTask(taskId, {
        expectedRevision: 1,
        status: 'blocked',
        note: 'Waiting.',
        requestId: 'task-2',
      }),
    ).toMatchObject({ ok: true, value: { status: 'blocked' } });
    expect(
      requests.map(({ method, body, idempotencyKey }) => [
        method,
        body,
        idempotencyKey,
      ]),
    ).toEqual([
      ['POST', { title: 'مراجعة the survey', priority: 'high' }, 'task-1'],
      [
        'PATCH',
        { expectedRevision: 1, status: 'blocked', note: 'Waiting.' },
        'task-2',
      ],
    ]);

    const wrongTask = await signedIn({
      [patchPath]: ok(task({ id: changeId })),
    });
    const mismatch = await wrongTask.accounts.updateTask(taskId, {
      expectedRevision: 1,
      status: 'done',
      requestId: 'task-3',
    });
    expect(!mismatch.ok && mismatch.error.kind).toBe('invalid-response');

    const stale = await signedIn({
      [patchPath]: {
        kind: 'error',
        status: 409,
        error: {
          error: 'Conflict',
          code: 'revision_conflict',
          message: 'The task changed.',
        },
      },
    });
    const conflict = await stale.accounts.updateTask(taskId, {
      expectedRevision: 1,
      status: 'done',
      requestId: 'task-4',
    });
    expect(!conflict.ok && conflict.error).toMatchObject({
      kind: 'conflict',
      code: 'revision_conflict',
    });
    const denied = await signedIn({ [patchPath]: apiError(403, 'forbidden') });
    const refused = await denied.accounts.updateTask(taskId, {
      expectedRevision: 1,
      status: 'cancelled',
      requestId: 'task-5',
    });
    expect(!refused.ok && refused.error.kind).toBe('forbidden');
  });

  it('reads a task history and refuses an entry of another task', async () => {
    const path = `GET /api/v1/tasks/${taskId}/history`;
    const entry = {
      id: changeId,
      taskId,
      actorId: userId,
      actorName: 'Mona Member',
      recordedAt: '2026-12-23T10:00:00.000Z',
      note: null,
      changes: { status: { from: 'todo', to: 'done' } },
    };
    const { accounts } = await signedIn({
      [path]: ok({ items: [entry], nextCursor: null }),
    });
    expect(await accounts.listTaskHistory(taskId, null)).toEqual({
      ok: true,
      value: { items: [entry], nextCursor: null },
    });
    for (const bad of [
      { ...entry, taskId: changeId },
      { ...entry, changes: {} },
      { ...entry, changes: { overdue: { from: false, to: true } } },
      { ...entry, changes: { status: { to: 'done' } } },
    ]) {
      const other = await signedIn({
        [path]: ok({ items: [bad], nextCursor: null }),
      });
      const result = await other.accounts.listTaskHistory(taskId, null);
      expect(!result.ok && result.error.kind).toBe('invalid-response');
    }
  });
});

describe('review queue and reviews (FR-015)', () => {
  const itemId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const jobId = 'abababab-abab-4bab-8bab-abababababab';
  const lineId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const otherLine = 'f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0';
  const reviewId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const taskId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const item = (overrides: Record<string, unknown> = {}) => ({
    id: itemId,
    meetingId,
    processingJobId: jobId,
    typeKey: 'task',
    title: 'مراجعة the survey',
    details: { ownerMention: 'Sara', deadline: '2026-12-24' },
    revision: 1,
    duplicateOfTaskId: null,
    original: {
      title: 'مراجعة the survey',
      details: { ownerMention: 'Sara', deadline: '2026-12-24' },
      evidenceSegmentIds: [lineId],
    },
    reviewStatus: 'pending',
    evidenceSegmentIds: [lineId],
    warnings: ['unclear_owner'],
    ...overrides,
  });
  const line = {
    segmentId: lineId,
    speakerName: 'Sara Ahmed',
    startMs: 61_000,
    text: 'I will review the survey by Friday.',
  };
  const entry = (overrides: Record<string, unknown> = {}) => ({
    item: item(),
    meetingTitle: 'Weekly sync',
    evidence: [line],
    ...overrides,
  });
  const queuePath = `GET /api/v1/projects/${projectId}/review-queue`;
  const reviewPath = `POST /api/v1/extracted-items/${itemId}/reviews`;

  it('reads the queue and refuses an entry the server should not send', async () => {
    const { accounts } = await signedIn({
      [queuePath]: ok({ items: [entry()], nextCursor: 'next' }),
      [`${queuePath}?cursor=a%2Fb`]: ok({ items: [], nextCursor: null }),
    });
    expect(await accounts.listReviewQueue(projectId, null)).toEqual({
      ok: true,
      value: { items: [entry()], nextCursor: 'next' },
    });
    expect(await accounts.listReviewQueue(projectId, 'a/b')).toMatchObject({
      ok: true,
    });

    for (const bad of [
      entry({ item: item({ reviewStatus: 'approved' }) }),
      entry({ item: item({ typeKey: 'idea' }) }),
      entry({ item: item({ revision: 0 }) }),
      entry({ item: item({ warnings: ['unclear_owner', 'unclear_owner'] }) }),
      // A pending item without evidence must say so, and one with evidence must not.
      entry({ item: item({ evidenceSegmentIds: [] }), evidence: [] }),
      entry({ item: item({ warnings: ['missing_evidence'] }) }),
      entry({ item: item({ details: { score: Number.POSITIVE_INFINITY } }) }),
      entry({ item: item({ duplicateOfTaskId: 'not-a-uuid' }) }),
      entry({ evidence: [{ ...line, segmentId: otherLine }] }),
      entry({ evidence: [line, line] }),
      entry({ evidence: [{ ...line, startMs: -1 }] }),
      entry({ meetingTitle: null }),
    ]) {
      const other = await signedIn({
        [queuePath]: ok({ items: [bad], nextCursor: null }),
      });
      const result = await other.accounts.listReviewQueue(projectId, null);
      expect(!result.ok && result.error.kind).toBe('invalid-response');
    }

    const denied = await signedIn({ [queuePath]: apiError(403, 'forbidden') });
    const refused = await denied.accounts.listReviewQueue(projectId, null);
    expect(!refused.ok && refused.error.kind).toBe('forbidden');
  });

  it('reads approved items of the asked types and rejected items with their decision', async () => {
    const decision = {
      reviewerName: 'منى Adel',
      recordedAt: '2026-12-20T10:00:00.000Z',
    };
    const approved = (overrides: Record<string, unknown> = {}) => ({
      item: {
        id: itemId,
        meetingId,
        processingJobId: jobId,
        typeKey: 'decision',
        title: 'Use the shared template',
        details: {},
        revision: 2,
        reviewStatus: 'approved',
        evidenceSegmentIds: [lineId],
        ...overrides,
      },
      meetingTitle: 'Weekly sync',
      evidence: [line],
      decision,
    });
    const rejected = (overrides: Record<string, unknown> = {}) => ({
      ...entry({ item: item({ reviewStatus: 'rejected', revision: 2 }) }),
      decision: { ...decision, reason: null },
      ...overrides,
    });
    const approvedPath = `GET /api/v1/projects/${projectId}/approved-items`;
    const rejectedPath = `GET /api/v1/projects/${projectId}/rejected-items`;
    const read = async (path: string, items: unknown[]) => {
      const { accounts } = await signedIn({
        [path]: ok({ items, nextCursor: null }),
      });
      return path.startsWith(rejectedPath)
        ? accounts.listRejectedItems(projectId, 'a/b')
        : accounts.listApprovedItems(projectId, {
            types: ['decision', 'question'],
            cursor: 'a/b',
          });
    };
    const approvedQuery = `${approvedPath}?types=decision%2Cquestion&cursor=a%2Fb`;
    const rejectedQuery = `${rejectedPath}?cursor=a%2Fb`;
    expect(await read(approvedQuery, [approved()])).toEqual({
      ok: true,
      value: { items: [approved()], nextCursor: null },
    });
    expect(await read(rejectedQuery, [rejected()])).toEqual({
      ok: true,
      value: { items: [rejected()], nextCursor: null },
    });
    for (const [path, bad] of [
      [approvedQuery, approved({ reviewStatus: 'pending' })],
      [approvedQuery, approved({ evidenceSegmentIds: [] })],
      // Not a type that was asked for.
      [approvedQuery, approved({ typeKey: 'problem' })],
      [approvedQuery, { ...approved(), decision: undefined }],
      [rejectedQuery, rejected({ item: item() })],
      [rejectedQuery, rejected({ decision })],
      [rejectedQuery, rejected({ evidence: [line, line] })],
    ] as const) {
      const result = await read(path, [bad]);
      expect(!result.ok && result.error.kind, path).toBe('invalid-response');
    }
  });

  it('sends a review with its key and checks the answer is for that item', async () => {
    const approvedItem = item({ reviewStatus: 'approved', revision: 2 });
    const review = {
      id: reviewId,
      extractedItemId: itemId,
      reviewerId: userId,
      action: 'approve',
      resultingRevision: 2,
      recordedAt: '2026-12-23T10:00:00.000Z',
      reason: null,
    };
    const task = {
      id: taskId,
      projectId,
      sourceItemId: itemId,
      sourceMeetingId: meetingId,
      evidenceSegmentIds: [lineId],
      title: 'مراجعة the survey',
      description: null,
      assigneeId: null,
      dueAt: null,
      status: 'todo',
      priority: null,
      overdue: false,
      revision: 1,
    };
    const { accounts, requests } = await signedIn({
      [reviewPath]: ok({ review, item: approvedItem, task }, 201),
    });
    expect(
      await accounts.reviewItem(itemId, {
        action: 'approve',
        expectedRevision: 1,
        duplicate: 'separate',
        requestId: 'review-1',
      }),
    ).toEqual({ ok: true, value: { review, item: approvedItem, task } });
    expect(
      requests.map(({ method, path, body, idempotencyKey }) => [
        method,
        path,
        body,
        idempotencyKey,
      ]),
    ).toContainEqual([
      'POST',
      `/api/v1/extracted-items/${itemId}/reviews`,
      { action: 'approve', expectedRevision: 1, duplicate: 'separate' },
      'review-1',
    ]);

    for (const bad of [
      {
        review: { ...review, extractedItemId: reviewId },
        item: approvedItem,
        task,
      },
      {
        review,
        item: item({ id: reviewId, reviewStatus: 'approved', revision: 2 }),
        task,
      },
      { review, item: approvedItem, task: { ...task, status: 'started' } },
      // The item must be at the review's revision and in the state it set.
      { review, item: item({ reviewStatus: 'approved', revision: 3 }), task },
      { review, item: item({ revision: 2 }), task },
      { review: { ...review, action: 'merge' }, item: approvedItem, task },
    ]) {
      const other = await signedIn({ [reviewPath]: ok(bad, 201) });
      const result = await other.accounts.reviewItem(itemId, {
        action: 'approve',
        expectedRevision: 1,
        requestId: 'review-2',
      });
      expect(!result.ok && result.error.kind).toBe('invalid-response');
    }

    const stale = await signedIn({
      [reviewPath]: {
        kind: 'error',
        status: 409,
        error: {
          error: 'Conflict',
          message: 'The extracted item revision changed.',
          code: 'revision_conflict',
        },
      },
    });
    const conflict = await stale.accounts.reviewItem(itemId, {
      action: 'reject',
      expectedRevision: 1,
      requestId: 'review-3',
    });
    expect(!conflict.ok && conflict.error).toMatchObject({
      kind: 'conflict',
      code: 'revision_conflict',
    });
  });
});

describe('describeFailure', () => {
  it('maps transport and HTTP failures to actionable kinds', () => {
    expect(describeFailure({ kind: 'configuration' }).kind).toBe(
      'configuration',
    );
    expect(describeFailure(apiError(403, 'forbidden')).kind).toBe('forbidden');
    expect(describeFailure(apiError(500, 'unexpected_error')).kind).toBe(
      'server-unavailable',
    );
    expect(
      describeFailure({ kind: 'error', status: 502, error: null }),
    ).toEqual({
      kind: 'server-unavailable',
      message:
        'The TraceMate server is unavailable right now. Try again in a moment.',
    });
    expect(describeFailure(apiError(418, 'teapot')).kind).toBe(
      'invalid-response',
    );
  });
});
