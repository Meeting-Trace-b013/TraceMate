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
  Project,
  ProjectAiSettings,
  ProjectMember,
  ProjectMemberPage,
  ProjectPage,
  ProjectRoleKey,
} from '@tracemate/contracts';
import { and, eq, sql } from 'drizzle-orm';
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
import {
  readDatabaseConfig,
  type DatabaseConfig,
} from '../src/config/database.js';
import { readApiConfig } from '../src/config/environment.js';
import type { ApiDatabase } from '../src/db/connection.js';
import { applyMigrations, migrationsFolder } from '../src/db/migrations.js';
import {
  authSessions,
  idempotencyKeys,
  projectMembers,
  projects,
  users,
} from '../src/db/schema.js';
import { findProjectRole } from '../src/modules/projects/authorization.js';
import { buildServer } from '../src/server.js';

const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl)
  throw new Error('TEST_DATABASE_URL must point to disposable PostgreSQL.');

const admin = new Client({
  connectionString: testUrl,
  connectionTimeoutMillis: 3_000,
});
const signingSecret = randomBytes(32).toString('base64url');
const projectsPath = '/api/v1/projects';
const roles = ['owner', 'leader', 'reviewer', 'member'] as const;
const defaultSettings: ProjectAiSettings = {
  speechLanguage: 'arabic',
  summaryLanguage: 'meeting_language',
  vocabulary: [],
};

interface Actor {
  id: string;
  email: string;
  token: string;
}

describe('projects, membership and roles', () => {
  let app: ReturnType<typeof buildServer>;
  let databaseName: string | undefined;
  let database: ApiDatabase;
  let config: DatabaseConfig;
  let accountNumber = 0;

  beforeAll(async () => admin.connect());
  afterAll(async () => admin.end());

  beforeEach(async () => {
    const name = `tracemate_test_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`create database "${name}"`);
    databaseName = name;
    const url = new URL(testUrl);
    url.pathname = `/${name}`;
    const env = {
      DATABASE_URL: url.toString(),
      API_LOG_LEVEL: 'silent',
      JWT_SECRET: signingSecret,
    };
    const databaseConfig = readDatabaseConfig(env);
    app = buildServer(readApiConfig(env));
    if (!databaseConfig || !app.database)
      throw new Error('Database config was not loaded.');
    config = databaseConfig;
    database = app.database;
    await app.ready();
    await applyMigrations(config);
  });

  afterEach(async () => {
    try {
      await app.close();
    } finally {
      if (databaseName) {
        await admin.query(`drop database "${databaseName}" with (force)`);
        databaseName = undefined;
      }
    }
  });

  /** Creates an account and a real session row, then signs the token the API verifies. */
  async function createActor(label: string): Promise<Actor> {
    accountNumber += 1;
    const email = `${label}-${accountNumber}@example.test`;
    const [user] = await database
      .insert(users)
      .values({
        email,
        displayName: label,
        passwordHash: 'synthetic-hash-for-testing',
      })
      .returning({ id: users.id });
    if (!user) throw new Error('Test account was not created.');
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + 24 * 60 * 60;
    const [session] = await database
      .insert(authSessions)
      .values({ userId: user.id, expiresAt: new Date(exp * 1000) })
      .returning({ id: authSessions.id });
    if (!session) throw new Error('Test session was not created.');
    const token = app.jwt.sign({ sub: user.id, jti: session.id, iat, exp });
    return { id: user.id, email, token };
  }

  function call(
    actor: Actor | null,
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    payload?: object,
    headers: Record<string, string> = {},
  ) {
    return app.inject({
      method,
      url,
      payload,
      headers: {
        ...(actor ? { authorization: `Bearer ${actor.token}` } : {}),
        ...headers,
      },
    });
  }

  const withKey = (key: string = randomUUID()) => ({ 'idempotency-key': key });
  const projectUrl = (project: Project | string, suffix = '') =>
    `${projectsPath}/${typeof project === 'string' ? project : project.id}${suffix}`;

  async function createProject(actor: Actor, name = 'Capstone') {
    const response = await call(
      actor,
      'POST',
      projectsPath,
      { name },
      withKey(),
    );
    expect(response.statusCode).toBe(201);
    return response.json<Project>();
  }

  async function addMember(
    owner: Actor,
    project: Project,
    member: Actor,
    roleKey: ProjectRoleKey,
  ) {
    const response = await call(
      owner,
      'PUT',
      projectUrl(project, `/members/${member.id}`),
      { roleKey },
    );
    expect(response.statusCode).toBe(201);
    return response.json<ProjectMember>();
  }

  /** One project with a user in every role. */
  async function projectWithAllRoles() {
    const owner = await createActor('owner');
    const leader = await createActor('leader');
    const reviewer = await createActor('reviewer');
    const member = await createActor('member');
    const project = await createProject(owner);
    await addMember(owner, project, leader, 'leader');
    await addMember(owner, project, reviewer, 'reviewer');
    await addMember(owner, project, member, 'member');
    return { owner, leader, reviewer, member, project };
  }

  const storedRoles = async (projectId: string) =>
    Object.fromEntries(
      (
        await database
          .select()
          .from(projectMembers)
          .where(eq(projectMembers.projectId, projectId))
      ).map((row) => [row.userId, row.roleKey]),
    );
  const countRows = async (table: typeof projects | typeof projectMembers) =>
    (await database.select().from(table)).length;

  describe('post-merge live HTTP regressions', () => {
    const projectId = '83a376b2-aece-464e-8e9c-6cd355f35bf7';
    const uppercaseId = projectId.toUpperCase();
    const mixedCaseId = '83A376b2-Aece-464e-8e9C-6cd355F35bf7';
    let origin: string;

    beforeEach(async () => {
      origin = await app.listen({ host: '127.0.0.1', port: 0 });
    });

    async function request(
      actor: Actor | null,
      method: 'GET' | 'POST' | 'PUT',
      path: string,
      body?: string,
      headers: Record<string, string> = {},
    ) {
      const response = await fetch(origin + path, {
        method,
        signal: AbortSignal.timeout(3_000),
        headers: {
          ...(actor ? { authorization: `Bearer ${actor.token}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        body,
      });
      const responseBody: unknown = await response.json();
      return { status: response.status, body: responseBody };
    }

    async function createOwnerWithFixedProject() {
      const owner = await createActor('owner');
      await database.transaction(async (transaction) => {
        await transaction
          .insert(projects)
          .values({ id: projectId, name: 'Fixed project' });
        await transaction.insert(projectMembers).values({
          projectId,
          userId: owner.id,
          roleKey: 'owner',
        });
      });
      return owner;
    }

    it('replays membership per logical project regardless of UUID casing', async () => {
      const owner = await createOwnerWithFixedProject();
      const guest = await createActor('guest');
      const other = await createProject(owner, 'Other project');
      const key = withKey('cased-retry');
      const input = JSON.stringify({ email: guest.email, roleKey: 'member' });
      const first = await request(
        owner,
        'POST',
        projectUrl(uppercaseId, '/members'),
        input,
        key,
      );
      expect(first.status).toBe(201);

      for (const id of [projectId, mixedCaseId]) {
        const replay = await request(
          owner,
          'POST',
          projectUrl(id, '/members'),
          input,
          key,
        );
        expect(replay).toEqual(first);
      }
      const [retry] = await database
        .select({ resource: idempotencyKeys.resource })
        .from(idempotencyKeys)
        .where(eq(idempotencyKeys.key, 'cased-retry'));
      expect(retry?.resource).toBe(projectId);

      const changedInput = JSON.stringify({
        email: guest.email,
        roleKey: 'reviewer',
      });
      const conflict = await request(
        owner,
        'POST',
        projectUrl(uppercaseId, '/members'),
        changedInput,
        key,
      );
      expect(conflict.status).toBe(409);
      expect(conflict.body).toMatchObject({ code: 'idempotency_key_conflict' });

      const otherResult = await request(
        owner,
        'POST',
        projectUrl(other, '/members'),
        changedInput,
        key,
      );
      expect(otherResult.status).toBe(201);
      expect(otherResult.body).toMatchObject({
        projectId: other.id,
        roleKey: 'reviewer',
      });
      expect(await storedRoles(projectId)).toEqual({
        [owner.id]: 'owner',
        [guest.id]: 'member',
      });
    });

    it('commits one membership for concurrent retries with mixed UUID casing', async () => {
      const owner = await createOwnerWithFixedProject();
      const guest = await createActor('guest');
      const key = withKey('cased-concurrent');
      const input = JSON.stringify({ email: guest.email, roleKey: 'member' });
      const retries = [
        projectId,
        uppercaseId,
        mixedCaseId,
        uppercaseId,
        projectId,
      ];
      const results = await Promise.all(
        retries.map((id) =>
          request(owner, 'POST', projectUrl(id, '/members'), input, key),
        ),
      );
      expect(results.map(({ status }) => status)).toEqual(
        retries.map(() => 201),
      );
      for (const result of results) {
        expect(result.body).toEqual(results[0]?.body);
      }
      expect(await countRows(projectMembers)).toBe(2);
    });

    it('prefers a canonical retry record or the oldest persisted case variant', async () => {
      const owner = await createOwnerWithFixedProject();
      const firstGuest = await createActor('first');
      const secondGuest = await createActor('second');
      const input = JSON.stringify({
        email: firstGuest.email,
        roleKey: 'member',
      });
      const otherInput = JSON.stringify({
        email: secondGuest.email,
        roleKey: 'member',
      });
      const endpoint = projectUrl(projectId, '/members');
      const first = await request(
        owner,
        'POST',
        endpoint,
        input,
        withKey('old-key'),
      );
      expect(first.status).toBe(201);
      const second = await request(
        owner,
        'POST',
        endpoint,
        otherInput,
        withKey('other-key'),
      );
      expect(second.status).toBe(201);

      await database
        .update(idempotencyKeys)
        .set({
          resource: uppercaseId,
          createdAt: new Date('2026-01-01T00:00:00Z'),
        })
        .where(eq(idempotencyKeys.key, 'old-key'));
      await database
        .update(idempotencyKeys)
        .set({
          resource: mixedCaseId,
          key: 'old-key',
          createdAt: new Date('2026-01-02T00:00:00Z'),
        })
        .where(eq(idempotencyKeys.key, 'other-key'));

      expect(
        await request(owner, 'POST', endpoint, input, withKey('old-key')),
      ).toEqual(first);
      const conflict = await request(
        owner,
        'POST',
        projectUrl(mixedCaseId, '/members'),
        otherInput,
        withKey('old-key'),
      );
      expect(conflict.status).toBe(409);
      expect(conflict.body).toMatchObject({ code: 'idempotency_key_conflict' });

      await database
        .update(idempotencyKeys)
        .set({ resource: projectId })
        .where(
          and(
            eq(idempotencyKeys.resource, mixedCaseId),
            eq(idempotencyKeys.key, 'old-key'),
          ),
        );
      expect(
        await request(
          owner,
          'POST',
          projectUrl(uppercaseId, '/members'),
          otherInput,
          withKey('old-key'),
        ),
      ).toEqual(second);
      expect(await countRows(projectMembers)).toBe(3);
    });

    it('rejects malformed Unicode and duplicate vocabulary while round-tripping valid terms', async () => {
      const owner = await createActor('owner');
      const project = await createProject(owner);
      const path = projectUrl(project, '/ai-settings');
      const vocabulary = ['جامعة', 'API', 'مهندس API', '𐐷', '🧪'];
      const settings = {
        ...defaultSettings,
        speechLanguage: 'mixed',
        vocabulary,
      };
      const updated = await request(
        owner,
        'PUT',
        path,
        JSON.stringify(settings),
      );
      expect(updated).toEqual({ status: 200, body: settings });

      for (const invalid of [
        ['\ud800', '\ud801'],
        ['\udfff'],
        ['\udfff\ud800'],
        ['prefix\ud800suffix'],
        ['جامعة', '  جامعة  '],
      ]) {
        const response = await request(
          owner,
          'PUT',
          path,
          JSON.stringify({ ...settings, vocabulary: invalid }),
        );
        expect(response.status).toBe(422);
        expect(response.body).toMatchObject({ code: 'invalid_vocabulary' });
      }

      const persisted = await request(owner, 'GET', projectUrl(project));
      expect(persisted.status).toBe(200);
      expect(persisted.body).toMatchObject({ aiSettings: settings });
      const [row] = await database
        .select({ vocabulary: projects.vocabulary })
        .from(projects)
        .where(eq(projects.id, project.id));
      expect(row?.vocabulary).toEqual(vocabulary);
    });

    it('authenticates and checks project capabilities before parsing scoped write bodies', async () => {
      const { owner, member, project } = await projectWithAllRoles();
      const outsider = await createActor('outsider');
      const unknown = randomUUID();
      const routes = [
        { method: 'POST', suffix: '/members', limit: 4_096 },
        { method: 'PUT', suffix: `/members/${member.id}`, limit: 4_096 },
        { method: 'PUT', suffix: '/ai-settings', limit: 131_072 },
      ] as const;
      for (const { method, suffix, limit } of routes) {
        const path = projectUrl(project, suffix);
        for (const { body, type, status, code } of [
          {
            body: '{',
            type: 'application/json',
            status: 400,
            code: 'invalid_input',
          },
          {
            body: 'plain text',
            type: 'text/plain',
            status: 415,
            code: 'unsupported_media_type',
          },
          {
            body: JSON.stringify('x'.repeat(limit)),
            type: 'application/json',
            status: 413,
            code: 'body_too_large',
          },
        ]) {
          const headers = { 'content-type': type };
          const denied = await request(outsider, method, path, body, headers);
          expect(denied.status).toBe(404);
          expect(denied.body).toMatchObject({ code: 'project_not_found' });
          expect(
            await request(
              outsider,
              method,
              projectUrl(unknown, suffix),
              body,
              headers,
            ),
          ).toEqual(denied);
          expect(
            (await request(member, method, path, body, headers)).status,
          ).toBe(403);
          expect(
            (await request(null, method, path, body, headers)).status,
          ).toBe(401);
          const authorized = await request(owner, method, path, body, headers);
          expect(authorized.status).toBe(status);
          expect(authorized.body).toMatchObject({ code });
        }
      }
      expect(await countRows(projectMembers)).toBe(4);
    });
  });

  describe('project creation and retrieval', () => {
    it('creates a project whose creator is the only owner and applies default settings', async () => {
      const owner = await createActor('owner');
      const response = await call(
        owner,
        'POST',
        projectsPath,
        { name: '  Capstone  ' },
        withKey('create-1'),
      );
      expect(response.statusCode).toBe(201);
      expect(response.headers['cache-control']).toBe('no-store');
      const project = response.json<Project>();
      expect(project).toEqual({
        id: expect.any(String),
        name: 'Capstone',
        createdAt: expect.stringMatching(/Z$/u),
        aiSettings: defaultSettings,
      });
      expect(await database.select().from(projectMembers)).toEqual([
        {
          projectId: project.id,
          userId: owner.id,
          roleKey: 'owner',
          joinedAt: expect.any(Date),
        },
      ]);

      const read = await call(owner, 'GET', projectUrl(project));
      expect(read.statusCode).toBe(200);
      expect(read.json()).toEqual(project);
      const listed = await call(owner, 'GET', projectsPath);
      expect(listed.json<ProjectPage>()).toEqual({
        items: [project],
        nextCursor: null,
      });
    });

    it.each([
      ['missing name', {}],
      ['empty name', { name: '' }],
      ['blank name', { name: '   ' }],
      ['non-string name', { name: 5 }],
      ['overlong name', { name: 'x'.repeat(101) }],
      ['control character', { name: 'bad\u0000name' }],
      ['client supplied owner', { name: 'Capstone', ownerId: randomUUID() }],
      ['array body', ['Capstone']],
    ])('rejects %s without creating a project', async (_label, payload) => {
      const owner = await createActor('owner');
      const response = await call(
        owner,
        'POST',
        projectsPath,
        payload,
        withKey(),
      );
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: 'invalid_input' });
      expect(await countRows(projects)).toBe(0);
    });

    it('requires a bounded Idempotency-Key', async () => {
      const owner = await createActor('owner');
      const invalidHeaders: Record<string, string>[] = [
        {},
        { 'idempotency-key': 'x'.repeat(129) },
      ];
      for (const headers of invalidHeaders) {
        const response = await call(
          owner,
          'POST',
          projectsPath,
          { name: 'A' },
          headers,
        );
        expect(response.statusCode).toBe(400);
      }
      expect(await countRows(projects)).toBe(0);
    });

    it('replays the original creation for an identical retry and rejects a changed request', async () => {
      const owner = await createActor('owner');
      const other = await createActor('other');
      const first = await call(
        owner,
        'POST',
        projectsPath,
        { name: 'One' },
        withKey('same-key'),
      );
      const replay = await call(
        owner,
        'POST',
        projectsPath,
        { name: 'One' },
        withKey('same-key'),
      );
      expect(first.statusCode).toBe(201);
      expect(replay.statusCode).toBe(201);
      expect(replay.json()).toEqual(first.json());
      expect(await countRows(projects)).toBe(1);

      const changed = await call(
        owner,
        'POST',
        projectsPath,
        { name: 'Two' },
        withKey('same-key'),
      );
      expect(changed.statusCode).toBe(409);
      expect(changed.json()).toMatchObject({
        code: 'idempotency_key_conflict',
      });
      expect(await countRows(projects)).toBe(1);

      // Keys are scoped to the actor, so another account can use the same key.
      const independent = await call(
        other,
        'POST',
        projectsPath,
        { name: 'One' },
        withKey('same-key'),
      );
      expect(independent.statusCode).toBe(201);
      expect(independent.json<Project>().id).not.toBe(first.json<Project>().id);
    });

    it('does not replay a creation to a caller who no longer belongs to the project', async () => {
      const owner = await createActor('owner');
      const first = await call(
        owner,
        'POST',
        projectsPath,
        { name: 'One' },
        withKey('lost-access'),
      );
      const project = first.json<Project>();
      // Simulate revoked access. No product operation removes members yet.
      await database.execute(
        sql`alter table project_members disable trigger project_members_owner_is_immutable`,
      );
      await database
        .delete(projectMembers)
        .where(eq(projectMembers.projectId, project.id));

      const replay = await call(
        owner,
        'POST',
        projectsPath,
        { name: 'One' },
        withKey('lost-access'),
      );
      expect(replay.statusCode).toBe(404);
      expect(replay.json()).toMatchObject({ code: 'project_not_found' });
    });

    it('pages project and membership lists with opaque cursors', async () => {
      const owner = await createActor('owner');
      await database.transaction(async (transaction) => {
        const created = await transaction
          .insert(projects)
          .values(
            Array.from({ length: 51 }, (_, index) => ({ name: `P${index}` })),
          )
          .returning({ id: projects.id });
        await transaction.insert(projectMembers).values(
          created.map((row) => ({
            projectId: row.id,
            userId: owner.id,
            roleKey: 'owner',
          })),
        );
      });
      const first = (
        await call(owner, 'GET', projectsPath)
      ).json<ProjectPage>();
      expect(first.items).toHaveLength(50);
      expect(first.nextCursor).toEqual(expect.any(String));
      const second = (
        await call(owner, 'GET', `${projectsPath}?cursor=${first.nextCursor}`)
      ).json<ProjectPage>();
      expect(second.items).toHaveLength(1);
      expect(second.nextCursor).toBeNull();
      expect(
        new Set([...first.items, ...second.items].map((item) => item.id)).size,
      ).toBe(51);
      expect(
        (await call(owner, 'GET', `${projectsPath}?cursor=bad!`)).statusCode,
      ).toBe(400);

      const target = first.items[0] as Project;
      await database.insert(users).values(
        Array.from({ length: 52 }, (_, index) => ({
          email: `bulk-${index}@example.test`,
          displayName: 'Bulk',
          passwordHash: 'synthetic-hash-for-testing',
        })),
      );
      const bulk = await database.select({ id: users.id }).from(users);
      await database.insert(projectMembers).values(
        bulk
          .filter((row) => row.id !== owner.id)
          .map((row) => ({
            projectId: target.id,
            userId: row.id,
            roleKey: 'member',
          })),
      );
      const page1 = (
        await call(owner, 'GET', projectUrl(target, '/members'))
      ).json<ProjectMemberPage>();
      expect(page1.items).toHaveLength(50);
      const page2 = (
        await call(
          owner,
          'GET',
          projectUrl(target, `/members?cursor=${page1.nextCursor}`),
        )
      ).json<ProjectMemberPage>();
      expect(page2.items).toHaveLength(3);
      expect(page2.nextCursor).toBeNull();
      expect(
        new Set([...page1.items, ...page2.items].map((item) => item.userId))
          .size,
      ).toBe(53);
    });
  });

  describe('member identity (FIX-01)', () => {
    it('returns display names to every role without exposing emails', async () => {
      const { owner, leader, reviewer, member, project } =
        await projectWithAllRoles();
      const arabic = 'سارة أحمد عبد الرحمن';
      const long = 'ل'.repeat(100);
      await database
        .update(users)
        .set({ displayName: arabic })
        .where(eq(users.id, reviewer.id));
      await database
        .update(users)
        .set({ displayName: long })
        .where(eq(users.id, member.id));
      // Display names are not unique; the roster keeps both accounts apart.
      await database
        .update(users)
        .set({ displayName: 'leader' })
        .where(eq(users.id, owner.id));
      const expected = new Map([
        [owner.id, 'leader'],
        [leader.id, 'leader'],
        [reviewer.id, arabic],
        [member.id, long],
      ]);
      const emails = [owner, leader, reviewer, member].map((a) => a.email);

      for (const actor of [owner, leader, reviewer, member]) {
        const response = await call(
          actor,
          'GET',
          projectUrl(project, '/members'),
        );
        expect(response.statusCode).toBe(200);
        const body = response.json<ProjectMemberPage>();
        expect(
          new Map(body.items.map((item) => [item.userId, item.displayName])),
        ).toEqual(expected);
        for (const item of body.items) {
          expect(Object.keys(item).sort()).toEqual([
            'displayName',
            'joinedAt',
            'projectId',
            'roleKey',
            'userId',
          ]);
        }
        for (const email of emails) expect(response.body).not.toContain(email);
      }

      const added = await createActor('added');
      await database
        .update(users)
        .set({ displayName: 'Added Person' })
        .where(eq(users.id, added.id));
      const addResponse = await call(
        owner,
        'POST',
        projectUrl(project, '/members'),
        { email: added.email, roleKey: 'member' },
        withKey(),
      );
      expect(addResponse.statusCode).toBe(201);
      expect(addResponse.json<ProjectMember>().displayName).toBe(
        'Added Person',
      );
      expect(addResponse.body).not.toContain(added.email);

      const changed = await call(
        owner,
        'PUT',
        projectUrl(project, `/members/${reviewer.id}`),
        { roleKey: 'leader' },
      );
      expect(changed.statusCode).toBe(200);
      expect(changed.json<ProjectMember>()).toMatchObject({
        userId: reviewer.id,
        displayName: arabic,
        roleKey: 'leader',
      });

      const outsider = await createActor('outsider');
      const hidden = await call(
        outsider,
        'GET',
        projectUrl(project, '/members'),
      );
      expect(hidden.statusCode).toBe(404);
      expect(hidden.body).not.toContain(arabic);
    });
  });

  describe('authentication and cross-project isolation', () => {
    it('requires a valid session for every operation', async () => {
      const { project, owner } = await projectWithAllRoles();
      const requests = [
        ['GET', projectsPath, undefined],
        ['POST', projectsPath, { name: 'A' }],
        ['GET', projectUrl(project), undefined],
        ['GET', projectUrl(project, '/members'), undefined],
        [
          'POST',
          projectUrl(project, '/members'),
          { email: owner.email, roleKey: 'member' },
        ],
        [
          'PUT',
          projectUrl(project, `/members/${owner.id}`),
          { roleKey: 'member' },
        ],
        ['PUT', projectUrl(project, '/ai-settings'), defaultSettings],
      ] as const;
      for (const [method, url, payload] of requests) {
        const anonymous = await call(null, method, url, payload, withKey());
        expect(anonymous.statusCode, `${method} ${url}`).toBe(401);
        const forged = await app.inject({
          method,
          url,
          payload,
          headers: {
            authorization: 'Bearer invalid.token.value',
            ...withKey(),
          },
        });
        expect(forged.statusCode, `${method} ${url}`).toBe(401);
      }
    });

    it('hides every protected project resource from an outsider with the same 404', async () => {
      const { project } = await projectWithAllRoles();
      const outsider = await createActor('outsider');
      const ownProject = await createProject(outsider, 'Other project');
      const unknown = randomUUID();

      const attempts = [
        ['GET', (id: string) => projectUrl(id), undefined],
        ['GET', (id: string) => projectUrl(id, '/members'), undefined],
        // A malformed body must not reveal the project either.
        ['POST', (id: string) => projectUrl(id, '/members'), {}],
        [
          'PUT',
          (id: string) => projectUrl(id, `/members/${outsider.id}`),
          { roleKey: 'owner' },
        ],
        ['PUT', (id: string) => projectUrl(id, '/ai-settings'), {}],
      ] as const;
      for (const [method, url, payload] of attempts) {
        const hidden = await call(
          outsider,
          method,
          url(project.id),
          payload,
          withKey(),
        );
        const missing = await call(
          outsider,
          method,
          url(unknown),
          payload,
          withKey(),
        );
        expect(hidden.statusCode, `${method} ${url(project.id)}`).toBe(404);
        expect(hidden.json()).toMatchObject({ code: 'project_not_found' });
        expect(hidden.json()).toEqual(missing.json());
      }

      const listed = (
        await call(outsider, 'GET', projectsPath)
      ).json<ProjectPage>();
      expect(listed.items.map((item) => item.id)).toEqual([ownProject.id]);
      // Membership in another project grants nothing here.
      const add = await call(
        outsider,
        'PUT',
        projectUrl(project, `/members/${outsider.id}`),
        { roleKey: 'member' },
      );
      expect(add.statusCode).toBe(404);
      expect(Object.keys(await storedRoles(project.id))).not.toContain(
        outsider.id,
      );
    });

    it('rejects malformed identifiers before touching project data', async () => {
      const owner = await createActor('owner');
      const project = await createProject(owner);
      expect(
        (await call(owner, 'GET', projectUrl('not-a-uuid'))).statusCode,
      ).toBe(400);
      const badUser = await call(
        owner,
        'PUT',
        projectUrl(project, '/members/not-a-uuid'),
        { roleKey: 'member' },
      );
      expect(badUser.statusCode).toBe(400);
    });
  });

  describe('role capabilities and privilege escalation', () => {
    it.each(roles)(
      'enforces the capability matrix for %s on the server',
      async (role) => {
        const fixture = await projectWithAllRoles();
        const actor = fixture[role];
        const target = await createActor('target');
        const { project } = fixture;
        const isOwner = role === 'owner';

        expect((await call(actor, 'GET', projectUrl(project))).statusCode).toBe(
          200,
        );
        const members = await call(
          actor,
          'GET',
          projectUrl(project, '/members'),
        );
        expect(members.statusCode).toBe(200);
        expect(members.json<ProjectMemberPage>().items).toHaveLength(4);

        const add = await call(
          actor,
          'POST',
          projectUrl(project, '/members'),
          { email: target.email, roleKey: 'member' },
          withKey(),
        );
        const upsert = await call(
          actor,
          'PUT',
          projectUrl(project, `/members/${target.id}`),
          { roleKey: 'reviewer' },
        );
        const settings = await call(
          actor,
          'PUT',
          projectUrl(project, '/ai-settings'),
          {
            ...defaultSettings,
            speechLanguage: 'english',
          },
        );
        expect([
          add.statusCode,
          upsert.statusCode,
          settings.statusCode,
        ]).toEqual(isOwner ? [201, 200, 200] : [403, 403, 403]);
        if (!isOwner) {
          expect(add.json()).toMatchObject({ code: 'forbidden' });
          expect(await storedRoles(project.id)).not.toHaveProperty(target.id);
          const stored = await getSettings(project.id);
          expect(stored).toEqual(defaultSettings);
        }
      },
    );

    async function getSettings(projectId: string) {
      const [row] = await database
        .select()
        .from(projects)
        .where(eq(projects.id, projectId));
      return {
        speechLanguage: row?.speechLanguage,
        summaryLanguage: row?.summaryLanguage,
        vocabulary: row?.vocabulary,
      };
    }

    it('prevents members and leaders from escalating their own or others roles', async () => {
      const { owner, leader, member, reviewer, project } =
        await projectWithAllRoles();
      const before = await storedRoles(project.id);

      for (const [actor, roleKey] of [
        [member, 'leader'],
        [member, 'owner'],
        [leader, 'owner'],
        [reviewer, 'leader'],
      ] as const) {
        const own = await call(
          actor,
          'PUT',
          projectUrl(project, `/members/${actor.id}`),
          { roleKey },
        );
        expect(own.statusCode).toBe(403);
      }
      // Identity headers and query parameters are never trusted.
      const spoofed = await call(
        member,
        'PUT',
        projectUrl(project, `/members/${member.id}?userId=${owner.id}`),
        { roleKey: 'leader' },
        { 'x-user-id': owner.id, 'x-project-role': 'owner' },
      );
      expect(spoofed.statusCode).toBe(403);
      expect(await storedRoles(project.id)).toEqual(before);
    });

    it('keeps ownership fixed because transfer is not an approved policy', async () => {
      const { owner, leader, project } = await projectWithAllRoles();
      const before = await storedRoles(project.id);

      const promote = await call(
        owner,
        'PUT',
        projectUrl(project, `/members/${leader.id}`),
        { roleKey: 'owner' },
      );
      expect(promote.statusCode).toBe(422);
      expect(promote.json()).toMatchObject({
        code: 'ownership_transfer_unsupported',
      });
      const demote = await call(
        owner,
        'PUT',
        projectUrl(project, `/members/${owner.id}`),
        { roleKey: 'member' },
      );
      expect(demote.statusCode).toBe(422);
      expect(demote.json()).toMatchObject({ code: 'owner_role_immutable' });
      const invite = await call(
        owner,
        'POST',
        projectUrl(project, '/members'),
        { email: (await createActor('guest')).email, roleKey: 'owner' },
        withKey(),
      );
      expect(invite.statusCode).toBe(422);
      expect(invite.json()).toMatchObject({
        code: 'ownership_transfer_unsupported',
      });

      // Repeating the current ownership is an identical request.
      const same = await call(
        owner,
        'PUT',
        projectUrl(project, `/members/${owner.id}`),
        { roleKey: 'owner' },
      );
      expect(same.statusCode).toBe(200);
      expect(await storedRoles(project.id)).toEqual(before);
      expect(
        Object.values(before).filter((role) => role === 'owner'),
      ).toHaveLength(1);
    });

    it('applies a role change to the next request', async () => {
      const { owner, member, project } = await projectWithAllRoles();
      for (const roleKey of ['reviewer', 'leader', 'member'] as const) {
        const changed = await call(
          owner,
          'PUT',
          projectUrl(project, `/members/${member.id}`),
          { roleKey },
        );
        expect(changed.statusCode).toBe(200);
        expect(await findProjectRole(database, project.id, member.id)).toBe(
          roleKey,
        );
        const listed = (
          await call(member, 'GET', projectUrl(project, '/members'))
        ).json<ProjectMemberPage>();
        expect(
          listed.items.find((item) => item.userId === member.id)?.roleKey,
        ).toBe(roleKey);
      }
      // The role is read from PostgreSQL each time, not from the token.
      await database
        .update(projectMembers)
        .set({ roleKey: 'reviewer' })
        .where(
          and(
            eq(projectMembers.projectId, project.id),
            eq(projectMembers.userId, member.id),
          ),
        );
      expect(await findProjectRole(database, project.id, member.id)).toBe(
        'reviewer',
      );
      expect(
        await findProjectRole(database, project.id, randomUUID()),
      ).toBeUndefined();
    });
  });

  describe('membership by registered email', () => {
    it('adds an existing account by normalized email and rejects duplicates', async () => {
      const owner = await createActor('owner');
      const guest = await createActor('guest');
      const project = await createProject(owner);
      const url = projectUrl(project, '/members');

      const added = await call(
        owner,
        'POST',
        url,
        { email: `  ${guest.email.toUpperCase()} `, roleKey: 'reviewer' },
        withKey('add-1'),
      );
      expect(added.statusCode).toBe(201);
      expect(added.json<ProjectMember>()).toEqual({
        projectId: project.id,
        userId: guest.id,
        displayName: 'guest',
        roleKey: 'reviewer',
        joinedAt: expect.stringMatching(/Z$/u),
      });

      const duplicate = await call(
        owner,
        'POST',
        url,
        { email: guest.email, roleKey: 'leader' },
        withKey(),
      );
      expect(duplicate.statusCode).toBe(409);
      expect(duplicate.json()).toMatchObject({ code: 'already_member' });
      expect((await storedRoles(project.id))[guest.id]).toBe('reviewer');

      const replay = await call(
        owner,
        'POST',
        url,
        { email: `  ${guest.email.toUpperCase()} `, roleKey: 'reviewer' },
        withKey('add-1'),
      );
      expect(replay.statusCode).toBe(201);
      expect(replay.json()).toEqual(added.json());
      const changed = await call(
        owner,
        'POST',
        url,
        { email: guest.email, roleKey: 'member' },
        withKey('add-1'),
      );
      expect(changed.statusCode).toBe(409);
      expect(changed.json()).toMatchObject({
        code: 'idempotency_key_conflict',
      });
      expect(await countRows(projectMembers)).toBe(2);
    });

    it('reports an unregistered email and validates the request body', async () => {
      const owner = await createActor('owner');
      const project = await createProject(owner);
      const url = projectUrl(project, '/members');

      const unknown = await call(
        owner,
        'POST',
        url,
        { email: 'nobody@example.test', roleKey: 'member' },
        withKey(),
      );
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json()).toMatchObject({ code: 'account_not_found' });

      for (const payload of [
        { email: owner.email },
        { roleKey: 'member' },
        { email: 'not-an-email', roleKey: 'member' },
        { email: owner.email, roleKey: 'admin' },
        { email: owner.email, roleKey: 'member', userId: randomUUID() },
      ]) {
        const response = await call(owner, 'POST', url, payload, withKey());
        expect(response.statusCode).toBe(400);
      }
      expect(await countRows(projectMembers)).toBe(1);
      expect(await database.select().from(idempotencyKeys)).toHaveLength(1);
    });

    it('creates, replaces and repeats a membership with PUT', async () => {
      const owner = await createActor('owner');
      const guest = await createActor('guest');
      const project = await createProject(owner);
      const url = projectUrl(project, `/members/${guest.id}`);

      const created = await call(owner, 'PUT', url, { roleKey: 'member' });
      expect(created.statusCode).toBe(201);
      const repeated = await call(owner, 'PUT', url, { roleKey: 'member' });
      expect(repeated.statusCode).toBe(200);
      expect(repeated.json()).toEqual(created.json());
      const replaced = await call(owner, 'PUT', url, { roleKey: 'leader' });
      expect(replaced.statusCode).toBe(200);
      expect(replaced.json<ProjectMember>()).toEqual({
        ...created.json<ProjectMember>(),
        roleKey: 'leader',
      });

      const unknown = await call(
        owner,
        'PUT',
        projectUrl(project, `/members/${randomUUID()}`),
        { roleKey: 'member' },
      );
      expect(unknown.statusCode).toBe(404);
      expect(unknown.json()).toMatchObject({ code: 'account_not_found' });
      for (const payload of [
        {},
        { roleKey: 'admin' },
        { roleKey: 'member', extra: 1 },
      ]) {
        expect((await call(owner, 'PUT', url, payload)).statusCode).toBe(400);
      }
    });
  });

  describe('project settings', () => {
    it('stores language and vocabulary settings and trims entries', async () => {
      const owner = await createActor('owner');
      const project = await createProject(owner);
      const response = await call(
        owner,
        'PUT',
        projectUrl(project, '/ai-settings'),
        {
          speechLanguage: 'mixed',
          summaryLanguage: 'english',
          vocabulary: ['  TraceMate  ', 'مشروع التخرج'],
        },
      );
      expect(response.statusCode).toBe(200);
      const expected = {
        speechLanguage: 'mixed',
        summaryLanguage: 'english',
        vocabulary: ['TraceMate', 'مشروع التخرج'],
      };
      expect(response.json()).toEqual(expected);
      const read = (
        await call(owner, 'GET', projectUrl(project))
      ).json<Project>();
      expect(read.aiSettings).toEqual(expected);
    });

    it.each([
      ['unknown speech language', { speechLanguage: 'french' }, 400],
      ['unknown summary language', { summaryLanguage: 'mixed' }, 400],
      ['non-array vocabulary', { vocabulary: 'TraceMate' }, 400],
      ['non-string entry', { vocabulary: [1] }, 400],
      ['unexpected field', { extra: true }, 400],
      ['blank entry', { vocabulary: ['  '] }, 422],
      ['duplicate entries', { vocabulary: ['API', ' API '] }, 422],
      ['overlong entry', { vocabulary: ['x'.repeat(101)] }, 422],
      [
        'too many entries',
        {
          vocabulary: Array.from(
            { length: 201 },
            (_, index) => `term-${index}`,
          ),
        },
        422,
      ],
    ])(
      'rejects %s and keeps the stored settings',
      async (_label, change, status) => {
        const owner = await createActor('owner');
        const project = await createProject(owner);
        const response = await call(
          owner,
          'PUT',
          projectUrl(project, '/ai-settings'),
          {
            ...defaultSettings,
            ...change,
          },
        );
        expect(response.statusCode).toBe(status);
        const read = (
          await call(owner, 'GET', projectUrl(project))
        ).json<Project>();
        expect(read.aiSettings).toEqual(defaultSettings);
      },
    );

    it('rejects a missing field and an oversized body', async () => {
      const owner = await createActor('owner');
      const project = await createProject(owner);
      const url = projectUrl(project, '/ai-settings');
      expect(
        (await call(owner, 'PUT', url, { speechLanguage: 'arabic' }))
          .statusCode,
      ).toBe(400);
      const huge = await call(owner, 'PUT', url, {
        ...defaultSettings,
        vocabulary: ['x'.repeat(140_000)],
      });
      expect(huge.statusCode).toBe(413);
    });
  });

  describe('concurrent membership changes', () => {
    it('adds one account once when many owners requests race', async () => {
      const owner = await createActor('owner');
      const guest = await createActor('guest');
      const project = await createProject(owner);
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          call(
            owner,
            'POST',
            projectUrl(project, '/members'),
            { email: guest.email, roleKey: 'member' },
            withKey(),
          ),
        ),
      );
      expect(results.map((r) => r.statusCode).sort()).toEqual([
        201, 409, 409, 409, 409, 409,
      ]);
      expect(await countRows(projectMembers)).toBe(2);
    });

    it('serves concurrent retries with one key from a single write', async () => {
      const owner = await createActor('owner');
      const guest = await createActor('guest');
      const project = await createProject(owner);
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          call(
            owner,
            'POST',
            projectUrl(project, '/members'),
            { email: guest.email, roleKey: 'leader' },
            withKey('shared'),
          ),
        ),
      );
      expect(results.map((r) => r.statusCode)).toEqual(Array(6).fill(201));
      for (const result of results) {
        expect(result.json()).toEqual(results[0]?.json());
      }
      expect(await countRows(projectMembers)).toBe(2);

      const created = await Promise.all(
        Array.from({ length: 6 }, () =>
          call(
            owner,
            'POST',
            projectsPath,
            { name: 'Racing' },
            withKey('create-race'),
          ),
        ),
      );
      expect(created.map((r) => r.statusCode)).toEqual(Array(6).fill(201));
      expect(new Set(created.map((r) => r.json<Project>().id)).size).toBe(1);
      expect(await countRows(projects)).toBe(2);
    });

    it('settles competing role assignments to one valid membership', async () => {
      const owner = await createActor('owner');
      const guest = await createActor('guest');
      const project = await createProject(owner);
      const requested = [
        'leader',
        'reviewer',
        'member',
        'leader',
        'reviewer',
        'member',
      ] as const;
      const results = await Promise.all(
        requested.map((roleKey) =>
          call(owner, 'PUT', projectUrl(project, `/members/${guest.id}`), {
            roleKey,
          }),
        ),
      );
      expect(results.map((r) => r.statusCode).sort()).toEqual([
        200, 200, 200, 200, 200, 201,
      ]);
      const stored = await storedRoles(project.id);
      expect(Object.keys(stored)).toHaveLength(2);
      expect(requested).toContain(stored[guest.id]);
    });

    it('never produces a second owner under concurrent promotion attempts', async () => {
      const { owner, leader, reviewer, member, project } =
        await projectWithAllRoles();
      const results = await Promise.all(
        [leader, reviewer, member, leader, reviewer].map((target) =>
          call(owner, 'PUT', projectUrl(project, `/members/${target.id}`), {
            roleKey: 'owner',
          }),
        ),
      );
      expect(results.map((r) => r.statusCode)).toEqual(Array(5).fill(422));
      const stored = await storedRoles(project.id);
      expect(
        Object.entries(stored).filter(([, role]) => role === 'owner'),
      ).toEqual([[owner.id, 'owner']]);
    });
  });

  describe('database integrity rules', () => {
    it('enforces unique memberships, one owner and valid values in PostgreSQL', async () => {
      const { owner, leader, project } = await projectWithAllRoles();
      const guest = await createActor('guest');

      await expect(
        database.insert(projectMembers).values({
          projectId: project.id,
          userId: leader.id,
          roleKey: 'member',
        }),
      ).rejects.toMatchObject({ cause: { code: '23505' } });
      await expect(
        database.insert(projectMembers).values({
          projectId: project.id,
          userId: guest.id,
          roleKey: 'owner',
        }),
      ).rejects.toMatchObject({ cause: { code: '23505' } });
      await expect(
        database.insert(projectMembers).values({
          projectId: project.id,
          userId: guest.id,
          roleKey: 'admin',
        }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
      await expect(
        database
          .update(projectMembers)
          .set({ roleKey: 'member' })
          .where(eq(projectMembers.userId, owner.id)),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
      await expect(
        database
          .delete(projectMembers)
          .where(eq(projectMembers.userId, owner.id)),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
      await expect(
        database.insert(projects).values({ name: 'Ownerless' }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
      await expect(
        database.insert(projects).values({ name: ' padded ' }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
      await expect(
        database
          .update(projects)
          .set({ speechLanguage: 'french' })
          .where(eq(projects.id, project.id)),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
      await expect(
        database.delete(users).where(eq(users.id, owner.id)),
      ).rejects.toMatchObject({ cause: { code: '23503' } });
      expect(Object.keys(await storedRoles(project.id))).toHaveLength(4);
    });

    it('deletes a project together with its memberships', async () => {
      const { project } = await projectWithAllRoles();
      await database.delete(projects).where(eq(projects.id, project.id));
      expect(await countRows(projectMembers)).toBe(0);
      expect(await database.select().from(users)).toHaveLength(4);
    });
  });

  describe('migration compatibility', () => {
    it('upgrades the Task 2.2 schema without changing accounts or sessions', async () => {
      const upgradeName = `${databaseName}_up`;
      await admin.query(`create database "${upgradeName}"`);
      const url = new URL(testUrl as string);
      url.pathname = `/${upgradeName}`;
      const upgradeConfig = { connectionString: url.toString() };
      const client = new Client({
        connectionString: upgradeConfig.connectionString,
        connectionTimeoutMillis: 3_000,
      });
      const folder = await mkdtemp(join(tmpdir(), 'tracemate-task-2-2-'));
      try {
        await mkdir(join(folder, 'meta'));
        const journal = JSON.parse(
          await readFile(
            join(migrationsFolder, 'meta', '_journal.json'),
            'utf8',
          ),
        ) as { entries: unknown[] };
        await writeFile(
          join(folder, 'meta', '_journal.json'),
          JSON.stringify({ ...journal, entries: journal.entries.slice(0, 2) }),
        );
        for (const file of [
          '0000_initialize_users.sql',
          '0001_auth_sessions.sql',
        ]) {
          await copyFile(join(migrationsFolder, file), join(folder, file));
        }
        await applyMigrations(upgradeConfig, folder);

        await client.connect();
        const created = await client.query<{ id: string }>(
          `insert into users (email, display_name, password_hash)
           values ('old@example.test', 'Old', 'synthetic-hash-for-testing')
           returning id`,
        );
        await client.query(
          `insert into auth_sessions (user_id, expires_at)
           values ($1, now() + interval '1 hour')`,
          [created.rows[0]?.id],
        );

        await applyMigrations(upgradeConfig);
        const counts = await client.query(
          `select
             (select count(*)::int from users) as users,
             (select count(*)::int from auth_sessions) as sessions,
             (select count(*)::int from projects) as projects,
             (select count(*)::int from project_members) as members,
             (select count(*)::int from drizzle.__drizzle_migrations) as migrations`,
        );
        expect(counts.rows).toEqual([
          { users: 1, sessions: 1, projects: 0, members: 0, migrations: 16 },
        ]);
      } finally {
        await client.end();
        await rm(folder, { recursive: true, force: true });
        await admin.query(`drop database "${upgradeName}" with (force)`);
      }
    });
  });
});
