import type {
  Project,
  ProjectAiSettings,
  ProjectMember,
  ProjectRoleKey,
} from '@tracemate/contracts';
import { and, asc, eq, gt } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import { projectMembers, projects, users } from '../../db/schema.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Outcome,
} from '../idempotency.js';
import { isProjectRole } from './capabilities.js';
import { encodeCursor, pageSize } from './inputs.js';

type ProjectRow = typeof projects.$inferSelect;
type MemberRow = typeof projectMembers.$inferSelect;

const addMemberOperation = 'addProjectMemberByEmail';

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

/**
 * The display name is read from the account at response time. Only callers
 * with `members.read` or `members.manage` see it, and the email stays private.
 */
function toMember(row: MemberRow, displayName: string): ProjectMember {
  if (!isProjectRole(row.roleKey)) {
    throw new Error('Stored project role is not supported.');
  }
  return {
    projectId: row.projectId,
    userId: row.userId,
    displayName,
    roleKey: row.roleKey,
    joinedAt: row.joinedAt.toISOString(),
  };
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
    .select({ member: projectMembers, displayName: users.displayName })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        after ? gt(projectMembers.userId, after) : undefined,
      ),
    )
    .orderBy(asc(projectMembers.userId))
    .limit(pageSize + 1);
  const page = rows
    .slice(0, pageSize)
    .map((row) => toMember(row.member, row.displayName));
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
      caseInsensitiveResource: true,
      resource: projectId,
      key,
      digest: digestRequest(input),
    },
    async (transaction) => {
      const [account] = await transaction
        .select({ id: users.id, displayName: users.displayName })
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
      return {
        kind: 'success',
        status: 201,
        body: toMember(created, account.displayName),
      };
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
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(eq(users.id, userId));
    if (!account) return accountNotFound();
    const member = (row: MemberRow) => toMember(row, account.displayName);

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
        return { kind: 'success', status: 200, body: member(current) };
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
      return { kind: 'success', status: 201, body: member(created) };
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
      return { kind: 'success', status: 200, body: member(current) };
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
    return { kind: 'success', status: 200, body: member(updated) };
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
