import { createHash } from 'node:crypto';
import type {
  Project,
  ProjectAiSettings,
  ProjectMember,
  ProjectRoleKey,
} from '@tracemate/contracts';
import { and, asc, eq, gt, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  idempotencyKeys,
  projectMembers,
  projects,
  users,
} from '../../db/schema.js';
import { isProjectRole } from './capabilities.js';
import { encodeCursor, pageSize } from './inputs.js';

type Transaction = Parameters<Parameters<ApiDatabase['transaction']>[0]>[0];
type ProjectRow = typeof projects.$inferSelect;
type MemberRow = typeof projectMembers.$inferSelect;
type RetryRow = typeof idempotencyKeys.$inferSelect;

const addMemberOperation = 'addProjectMemberByEmail';

/** A rejected outcome. The service maps `code` to an HTTP error. */
export interface Failure {
  kind: 'failure';
  status: 404 | 409 | 422;
  code: string;
  message: string;
}
interface Success<T> {
  kind: 'success';
  status: 200 | 201;
  body: T;
}
export type Outcome<T> = Success<T> | Failure;

function failure(
  status: Failure['status'],
  code: string,
  message: string,
): Failure {
  return { kind: 'failure', status, code, message };
}

export function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.createdAt.toISOString(),
    aiSettings: {
      speechLanguage: row.speechLanguage as ProjectAiSettings['speechLanguage'],
      summaryLanguage:
        row.summaryLanguage as ProjectAiSettings['summaryLanguage'],
      vocabulary: row.vocabulary,
    },
  };
}

function toMember(row: MemberRow): ProjectMember {
  if (!isProjectRole(row.roleKey)) {
    throw new Error('Stored project role is not supported.');
  }
  return {
    projectId: row.projectId,
    userId: row.userId,
    roleKey: row.roleKey,
    joinedAt: row.joinedAt.toISOString(),
  };
}

export function digestRequest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

class Rollback extends Error {
  constructor(readonly outcome: Failure) {
    super(outcome.code);
  }
}

export interface IdempotencyScope {
  actorId: string;
  operation: string;
  resource: string;
  key: string;
  digest: string;
}

export type IdempotentResult<T> =
  | Outcome<T>
  | { kind: 'replay'; status: 200 | 201; body: T }
  | { kind: 'key_conflict' };

function replayRetry<T>(
  record: RetryRow | undefined,
  digest: string,
): IdempotentResult<T> {
  if (
    !record ||
    record.requestDigest !== digest ||
    record.responseStatus === null
  ) {
    return { kind: 'key_conflict' };
  }
  return {
    kind: 'replay',
    status: record.responseStatus as 200 | 201,
    body: record.responseBody as T,
  };
}

/**
 * Runs `work` once per (actor, operation, resource, key). The key row is
 * committed with the write, so concurrent retries produce a single result.
 * A failed attempt rolls the key back so the client can retry after fixing it.
 */
async function runIdempotent<T>(
  database: ApiDatabase,
  scope: IdempotencyScope,
  work: (transaction: Transaction) => Promise<Outcome<T>>,
): Promise<IdempotentResult<T>> {
  try {
    return await database.transaction(async (transaction) => {
      const keyScope = and(
        eq(idempotencyKeys.actorId, scope.actorId),
        eq(idempotencyKeys.operation, scope.operation),
        eq(idempotencyKeys.key, scope.key),
      );
      const canonicalScope = and(
        keyScope,
        eq(idempotencyKeys.resource, scope.resource),
      );

      if (scope.operation === addMemberOperation) {
        // Earlier releases used the URL spelling as a text key. Keep those
        // results readable without rewriting them. An existing canonical row
        // takes precedence, followed by the oldest stored alias.
        const [existing] = await transaction
          .select()
          .from(idempotencyKeys)
          .where(
            and(
              keyScope,
              sql`lower(${idempotencyKeys.resource}) = ${scope.resource}`,
            ),
          )
          .orderBy(
            sql`${idempotencyKeys.resource} <> ${scope.resource}`,
            asc(idempotencyKeys.createdAt),
            asc(idempotencyKeys.resource),
          )
          .limit(1);
        if (existing) return replayRetry<T>(existing, scope.digest);
      }

      const claimed = await transaction
        .insert(idempotencyKeys)
        .values({
          actorId: scope.actorId,
          operation: scope.operation,
          resource: scope.resource,
          key: scope.key,
          requestDigest: scope.digest,
        })
        .onConflictDoNothing()
        .returning({ key: idempotencyKeys.key });

      if (claimed.length === 0) {
        const [existing] = await transaction
          .select()
          .from(idempotencyKeys)
          .where(canonicalScope);
        return replayRetry<T>(existing, scope.digest);
      }

      const outcome = await work(transaction);
      if (outcome.kind === 'failure') throw new Rollback(outcome);
      await transaction
        .update(idempotencyKeys)
        .set({ responseStatus: outcome.status, responseBody: outcome.body })
        .where(canonicalScope);
      return outcome;
    });
  } catch (error) {
    if (error instanceof Rollback) return error.outcome;
    throw error;
  }
}

export function createProject(
  database: ApiDatabase,
  actorId: string,
  name: string,
  key: string,
) {
  return runIdempotent<Project>(
    database,
    {
      actorId,
      operation: 'createProject',
      resource: 'projects',
      key,
      digest: digestRequest({ name }),
    },
    async (transaction) => {
      const [project] = await transaction
        .insert(projects)
        .values({ name })
        .returning();
      if (!project) throw new Error('Project insert returned no row.');
      await transaction.insert(projectMembers).values({
        projectId: project.id,
        userId: actorId,
        roleKey: 'owner',
      });
      return { kind: 'success', status: 201, body: toProject(project) };
    },
  );
}

/** A replayed creation is shown only while the caller still belongs to it. */
export async function isProjectMember(
  database: ApiDatabase,
  projectId: string,
  userId: string,
): Promise<boolean> {
  const [membership] = await database
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
      ),
    );
  return Boolean(membership);
}

export async function listProjects(
  database: ApiDatabase,
  userId: string,
  after: string | null,
) {
  const rows = await database
    .select({ project: projects })
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(
      and(
        eq(projectMembers.userId, userId),
        after ? gt(projects.id, after) : undefined,
      ),
    )
    .orderBy(asc(projects.id))
    .limit(pageSize + 1);
  const page = rows.slice(0, pageSize).map((row) => toProject(row.project));
  const last = page.at(-1);
  return {
    items: page,
    nextCursor: rows.length > pageSize && last ? encodeCursor(last.id) : null,
  };
}

export async function getProject(
  database: ApiDatabase,
  projectId: string,
): Promise<Project | undefined> {
  const [project] = await database
    .select()
    .from(projects)
    .where(eq(projects.id, projectId));
  return project ? toProject(project) : undefined;
}

export async function listMembers(
  database: ApiDatabase,
  projectId: string,
  after: string | null,
) {
  const rows = await database
    .select()
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        after ? gt(projectMembers.userId, after) : undefined,
      ),
    )
    .orderBy(asc(projectMembers.userId))
    .limit(pageSize + 1);
  const page = rows.slice(0, pageSize).map(toMember);
  const last = page.at(-1);
  return {
    items: page,
    nextCursor:
      rows.length > pageSize && last ? encodeCursor(last.userId) : null,
  };
}

const accountNotFound = () =>
  failure(404, 'account_not_found', 'No registered account has that email.');
const alreadyMember = () =>
  failure(409, 'already_member', 'The account is already a project member.');

export function addMemberByEmail(
  database: ApiDatabase,
  actorId: string,
  projectId: string,
  input: { email: string; roleKey: ProjectRoleKey },
  key: string,
) {
  return runIdempotent<ProjectMember>(
    database,
    {
      actorId,
      operation: addMemberOperation,
      resource: projectId,
      key,
      digest: digestRequest(input),
    },
    async (transaction) => {
      const [account] = await transaction
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, input.email));
      if (!account) return accountNotFound();

      const [created] = await transaction
        .insert(projectMembers)
        .values({
          projectId,
          userId: account.id,
          roleKey: input.roleKey,
        })
        .onConflictDoNothing({
          target: [projectMembers.projectId, projectMembers.userId],
        })
        .returning();
      if (!created) return alreadyMember();
      return { kind: 'success', status: 201, body: toMember(created) };
    },
  );
}

/**
 * Create or replace one membership. There is no ownership transfer: the owner
 * row is immutable and no other account can receive the owner role.
 */
export function setMembership(
  database: ApiDatabase,
  projectId: string,
  userId: string,
  roleKey: ProjectRoleKey,
): Promise<Outcome<ProjectMember>> {
  return database.transaction(async (transaction) => {
    const [account] = await transaction
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId));
    if (!account) return accountNotFound();

    if (roleKey === 'owner') {
      const [current] = await transaction
        .select()
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, userId),
          ),
        );
      if (current?.roleKey === 'owner') {
        return { kind: 'success', status: 200, body: toMember(current) };
      }
      return failure(
        422,
        'ownership_transfer_unsupported',
        'The owner role cannot be assigned. Ownership transfer is not defined.',
      );
    }

    const [created] = await transaction
      .insert(projectMembers)
      .values({ projectId, userId, roleKey })
      .onConflictDoNothing({
        target: [projectMembers.projectId, projectMembers.userId],
      })
      .returning();
    if (created) {
      return { kind: 'success', status: 201, body: toMember(created) };
    }

    const [current] = await transaction
      .select()
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, userId),
        ),
      )
      .for('update');
    if (!current) return alreadyMember();
    if (current.roleKey === roleKey) {
      return { kind: 'success', status: 200, body: toMember(current) };
    }
    if (current.roleKey === 'owner') {
      return failure(
        422,
        'owner_role_immutable',
        'The project owner role cannot be changed.',
      );
    }
    const [updated] = await transaction
      .update(projectMembers)
      .set({ roleKey })
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, userId),
        ),
      )
      .returning();
    if (!updated) return alreadyMember();
    return { kind: 'success', status: 200, body: toMember(updated) };
  });
}

export async function setAiSettings(
  database: ApiDatabase,
  projectId: string,
  settings: ProjectAiSettings,
): Promise<ProjectAiSettings | undefined> {
  const [updated] = await database
    .update(projects)
    .set({
      speechLanguage: settings.speechLanguage,
      summaryLanguage: settings.summaryLanguage,
      vocabulary: settings.vocabulary,
    })
    .where(eq(projects.id, projectId))
    .returning();
  return updated ? toProject(updated).aiSettings : undefined;
}
