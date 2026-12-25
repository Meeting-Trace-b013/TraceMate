import { STATUS_CODES } from 'node:http';
import type { APIError, ProjectRoleKey } from '@tracemate/contracts';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import {
  deletedProjectMembers,
  projectMembers,
  projects,
} from '../../db/schema.js';
import {
  allowedWhileArchived,
  hasCapability,
  isProjectRole,
  type Capability,
} from './capabilities.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

export interface ProjectAccess {
  projectId: string;
  userId: string;
  role: ProjectRoleKey;
}

declare module 'fastify' {
  interface FastifyRequest {
    projectAccess: ProjectAccess | null;
  }
}

export function sendError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
) {
  return reply.code(status).send({
    error: STATUS_CODES[status] ?? 'Request Error',
    message,
    code,
  } satisfies APIError);
}

/** Reads the caller's current role from PostgreSQL. It never caches a role. */
export async function findProjectMembership(
  database: ApiDatabase,
  projectId: string,
  userId: string,
) {
  const [membership] = await database
    .select({
      role: projectMembers.roleKey,
      canReview: projectMembers.canReview,
      archivedAt: projects.archivedAt,
    })
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
        isNull(projectMembers.removedAt),
      ),
    );
  if (isProjectRole(membership?.role)) {
    return {
      role: membership.role,
      canReview: membership.canReview,
      archived: membership.archivedAt !== null,
    };
  }
}

export const projectDeleted = {
  code: 'project_deleted',
  message: 'The project Leader deleted this project.',
};

export const projectArchived = {
  code: 'project_archived',
  message: 'The project Leader archived this project.',
};

/** Whether the account was a member when the Leader deleted the project. */
export async function wasDeletedMember(
  database: ApiDatabase,
  projectId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await database
    .select({ userId: deletedProjectMembers.userId })
    .from(deletedProjectMembers)
    .where(
      and(
        eq(deletedProjectMembers.projectId, projectId),
        eq(deletedProjectMembers.userId, userId),
      ),
    );
  return Boolean(row);
}

/**
 * Whether the Leader removed this account from the project, which still
 * exists (ADR 040). Reinvitation clears the removal.
 */
export async function wasRemovedMember(
  database: ApiDatabase,
  projectId: string,
  userId: string,
): Promise<boolean> {
  const [row] = await database
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
        isNotNull(projectMembers.removedAt),
      ),
    );
  return Boolean(row);
}

/**
 * Fastify hook for every route under /projects/:projectId.
 * Run it after app.authenticate. Order of outcomes:
 * malformed project ID -> 400, outsider or unknown project -> 404,
 * member without the capability -> 403, otherwise request.projectAccess is set.
 * The identity comes only from the verified session, never from the request.
 */
export function requireProjectCapability(
  database: ApiDatabase | null,
  capability: Capability,
) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const { projectId } = request.params as { projectId?: unknown };
    if (!isUuid(projectId)) {
      return sendError(reply, 400, 'invalid_input', 'Project ID is invalid.');
    }
    return authorizeProject(database, request, reply, projectId, capability);
  };
}

export async function authorizeProject(
  database: ApiDatabase | null,
  request: FastifyRequest,
  reply: FastifyReply,
  projectId: string,
  capability: Capability,
  missing = { code: 'project_not_found', message: 'Project not found.' },
) {
  if (!database || !request.identity) {
    return sendError(
      reply,
      503,
      'projects_unavailable',
      'Project access is unavailable.',
    );
  }

  projectId = projectId.toLowerCase();
  let membership: Awaited<ReturnType<typeof findProjectMembership>>;
  try {
    membership = await findProjectMembership(
      database,
      projectId,
      request.identity.user.id,
    );
  } catch {
    request.log.error('Could not verify project membership.');
    return sendError(
      reply,
      503,
      'projects_unavailable',
      'Project access is unavailable.',
    );
  }
  if (!membership) {
    // A member of a project the Leader deleted is told so, once and for all
    // (FEAT-11, ADR 043). Anyone else gets the usual 404.
    const deleted = await wasDeletedMember(
      database,
      projectId,
      request.identity.user.id,
    ).catch(() => false);
    if (deleted)
      return sendError(reply, 410, projectDeleted.code, projectDeleted.message);
    return sendError(reply, 404, missing.code, missing.message);
  }
  const { role, canReview, archived } = membership;
  // An archived project is read-only for its Leader and closed to everyone
  // else (FEAT-11, ADR 043).
  const reading = request.method === 'GET' || request.method === 'HEAD';
  if (archived && !allowedWhileArchived(role, capability, reading)) {
    return role === 'leader'
      ? sendError(
          reply,
          409,
          projectArchived.code,
          'Reopen the project before you change it.',
        )
      : sendError(reply, 403, projectArchived.code, projectArchived.message);
  }
  if (!hasCapability(role, capability, canReview)) {
    return sendError(
      reply,
      403,
      'forbidden',
      'Your project role does not allow this action.',
    );
  }
  request.projectAccess = { projectId, userId: request.identity.user.id, role };
}
