import type {
  Project,
  ProjectAiSettings,
  ProjectMember,
  ProjectRoleKey,
} from '@tracemate/contracts';
import { and, asc, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  participants,
  meetings,
  projectMembers,
  projects,
  users,
} from '../../db/schema.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Outcome,
  type Transaction,
} from '../idempotency.js';
import {
  hasCapability,
  isProjectRole,
  type Capability,
} from './capabilities.js';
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
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

/**
 * The display name is read from the account at response time. Only callers
 * with `members.read` or `members.invite` see it, and the email stays private.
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
    canReview: row.canReview,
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
        roleKey: 'leader',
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
        isNull(projectMembers.removedAt),
      ),
    );
  return Boolean(membership);
}

/**
 * The account's open projects, or with `archived` the archived projects it
 * leads (FEAT-11, ADR 043). Only its Leader sees an archived project.
 */
export async function listProjects(
  database: ApiDatabase,
  userId: string,
  after: string | null,
  archived = false,
) {
  const rows = await database
    .select({ project: projects })
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(
      and(
        eq(projectMembers.userId, userId),
        isNull(projectMembers.removedAt),
        archived
          ? and(
              isNotNull(projects.archivedAt),
              eq(projectMembers.roleKey, 'leader'),
            )
          : isNull(projects.archivedAt),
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
        isNull(projectMembers.removedAt),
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
  input: { email: string },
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
      digest: digestRequest({ email: input.email, roleKey: 'member' }),
    },
    async (transaction) => {
      const denied = await lockProjectForCapability(
        transaction,
        projectId,
        actorId,
        'members.invite',
      );
      if (denied) return denied;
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
          roleKey: 'member',
        })
        .onConflictDoUpdate({
          target: [projectMembers.projectId, projectMembers.userId],
          set: {
            removedAt: null,
            canReview: false,
          },
          setWhere: sql`${projectMembers.removedAt} IS NOT NULL`,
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

const projectNotFound = () =>
  failure(404, 'project_not_found', 'Project not found.');
const forbidden = () =>
  failure(403, 'forbidden', 'Your project role does not allow this action.');

/** Serialize management writes and recheck authorization after acquiring the lock. */
export async function lockProjectForCapability(
  tx: Transaction,
  projectId: string,
  actorId: string,
  capability: Capability,
) {
  const [project] = await tx
    .select({ id: projects.id, archivedAt: projects.archivedAt })
    .from(projects)
    .where(eq(projects.id, projectId))
    .for('update');
  if (!project) return projectNotFound();

  const [actor] = await tx
    .select({ role: projectMembers.roleKey })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, actorId),
        isNull(projectMembers.removedAt),
      ),
    );
  if (!isProjectRole(actor?.role)) return projectNotFound();
  // Every caller of this lock writes, even one gated by a read capability
  // such as the Host transfer. An archived project takes no write but its own
  // reopening or deletion; rechecked here, an archive that commits first wins
  // (FEAT-11, ADR 043).
  if (
    project.archivedAt &&
    capability !== 'project.archive' &&
    capability !== 'project.delete'
  )
    return actor.role === 'leader'
      ? failure(
          409,
          'project_archived',
          'Reopen the project before you change it.',
        )
      : failure(
          403,
          'project_archived',
          'The project Leader archived this project.',
        );
  if (!hasCapability(actor.role, capability)) return forbidden();
}

/** Change an existing membership. Promoting to leader transfers both roles atomically. */
export function changeMemberRole(
  database: ApiDatabase,
  projectId: string,
  actorId: string,
  userId: string,
  roleKey: ProjectRoleKey,
): Promise<Outcome<ProjectMember>> {
  return database.transaction(async (tx) => {
    const denied = await lockProjectForCapability(
      tx,
      projectId,
      actorId,
      'members.manageRoles',
    );
    if (denied) return denied;

    const target = and(
      eq(projectMembers.projectId, projectId),
      eq(projectMembers.userId, userId),
      isNull(projectMembers.removedAt),
    );
    const [current] = await tx
      .select({ member: projectMembers, displayName: users.displayName })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(target);
    if (!current)
      return failure(404, 'member_not_found', 'Project member not found.');
    if (current.member.roleKey === 'leader')
      return failure(
        409,
        'leadership_transfer_required',
        'Choose another member to transfer leadership.',
      );

    // Any number of members may be Co-Leaders (FR-043, 2026-12-22).
    if (roleKey === 'leader') {
      await tx
        .update(projectMembers)
        .set({ roleKey: 'member' })
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, actorId),
            isNull(projectMembers.removedAt),
          ),
        );
    }
    const [updated] = await tx
      .update(projectMembers)
      .set({ roleKey })
      .where(target)
      .returning();
    if (!updated)
      throw new Error('Project membership disappeared during role change.');
    return {
      kind: 'success',
      status: 200,
      body: toMember(updated, current.displayName),
    };
  });
}

export function removeMember(
  database: ApiDatabase,
  projectId: string,
  actorId: string,
  userId: string,
): Promise<Outcome<null>> {
  return database.transaction(async (tx) => {
    const denied = await lockProjectForCapability(
      tx,
      projectId,
      actorId,
      'members.remove',
    );
    if (denied) return denied;
    const target = and(
      eq(projectMembers.projectId, projectId),
      eq(projectMembers.userId, userId),
      isNull(projectMembers.removedAt),
    );
    const [member] = await tx.select().from(projectMembers).where(target);
    if (!member)
      return failure(404, 'member_not_found', 'Project member not found.');
    if (member.roleKey === 'leader')
      return failure(
        409,
        'leadership_transfer_required',
        'Transfer leadership before removing the Leader.',
      );

    // Lock affected meetings in a stable order, matching the join/write lock order.
    const affected = await tx
      .select({
        id: meetings.id,
        hostUserId: meetings.hostUserId,
        status: meetings.status,
      })
      .from(meetings)
      .where(
        and(
          eq(meetings.projectId, projectId),
          sql`${meetings.status} <> 'ended'`,
        ),
      )
      .orderBy(asc(meetings.id))
      .for('update');
    if (affected.some((meeting) => meeting.hostUserId === userId))
      return failure(
        409,
        'member_hosts_meeting',
        'Transfer hosting or end the meeting before removing this member.',
      );
    const [liveAttendance] = await tx
      .select({ id: participants.id })
      .from(participants)
      .innerJoin(meetings, eq(meetings.id, participants.meetingId))
      .where(
        and(
          eq(participants.projectId, projectId),
          eq(participants.userId, userId),
          eq(meetings.status, 'in_progress'),
        ),
      )
      .limit(1);
    if (liveAttendance)
      return failure(
        409,
        'member_in_live_meeting',
        'End the live meeting before removing this participant.',
      );

    // Keep the membership key for historical attendance and task ownership.
    await tx
      .update(projectMembers)
      .set({ roleKey: 'member', removedAt: sql`clock_timestamp()` })
      .where(target);
    return { kind: 'success', status: 200, body: null };
  });
}

/**
 * Archives the project, or reopens it (FEAT-11, ADR 043). Archiving keeps
 * every meeting, recording and task, makes the project read-only and hides it
 * from everyone but its Leader. Never while a meeting is live. Returns the
 * project and its active members, who hear the change.
 */
export function setProjectArchived(
  database: ApiDatabase,
  projectId: string,
  actorId: string,
  archived: boolean,
): Promise<Outcome<{ project: Project; memberIds: string[] }>> {
  return database.transaction(async (tx) => {
    const denied = await lockProjectForCapability(
      tx,
      projectId,
      actorId,
      'project.archive',
    );
    if (denied) return denied;
    if (archived) {
      // Meetings start and end under the project lock's meeting rows; a
      // meeting that starts first is seen here.
      const [live] = await tx
        .select({ id: meetings.id })
        .from(meetings)
        .where(
          and(
            eq(meetings.projectId, projectId),
            eq(meetings.status, 'in_progress'),
          ),
        )
        .limit(1)
        .for('share');
      if (live)
        return failure(
          409,
          'project_has_live_meeting',
          'End the live meeting before you archive the project.',
        );
    }
    const [updated] = await tx
      .update(projects)
      .set(
        archived
          ? {
              // Archiving again keeps the first time and actor.
              archivedAt: sql`coalesce(${projects.archivedAt}, clock_timestamp())`,
              archivedBy: sql`coalesce(${projects.archivedBy}, ${actorId}::uuid)`,
            }
          : { archivedAt: null, archivedBy: null },
      )
      .where(eq(projects.id, projectId))
      .returning();
    if (!updated) throw new Error('Locked project was not updated.');
    const members = await tx
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          isNull(projectMembers.removedAt),
        ),
      );
    return {
      kind: 'success',
      status: 200,
      body: {
        project: toProject(updated),
        memberIds: members.map(({ userId }) => userId),
      },
    };
  });
}

export function setAiSettings(
  database: ApiDatabase,
  projectId: string,
  actorId: string,
  settings: ProjectAiSettings,
): Promise<Outcome<ProjectAiSettings>> {
  return database.transaction(async (tx) => {
    const denied = await lockProjectForCapability(
      tx,
      projectId,
      actorId,
      'settings.manage',
    );
    if (denied) return denied;
    const [updated] = await tx
      .update(projects)
      .set(settings)
      .where(eq(projects.id, projectId))
      .returning();
    if (!updated) throw new Error('Locked project was not updated.');
    return {
      kind: 'success',
      status: 200,
      body: toProject(updated).aiSettings,
    };
  });
}
