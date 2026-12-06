import { STATUS_CODES } from 'node:http';
import type { APIError, ProjectRoleKey } from '@tracemate/contracts';
import { and, eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { projectMembers } from '../../db/schema.js';
import {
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
export async function findProjectRole(
  database: ApiDatabase,
  projectId: string,
  userId: string,
): Promise<ProjectRoleKey | undefined> {
  const [membership] = await database
    .select({ roleKey: projectMembers.roleKey })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
      ),
    );
  return isProjectRole(membership?.roleKey) ? membership.roleKey : undefined;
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
  let role: ProjectRoleKey | undefined;
  try {
    role = await findProjectRole(database, projectId, request.identity.user.id);
  } catch {
    request.log.error('Could not verify project membership.');
    return sendError(
      reply,
      503,
      'projects_unavailable',
      'Project access is unavailable.',
    );
  }
  if (!role) return sendError(reply, 404, missing.code, missing.message);
  if (!hasCapability(role, capability)) {
    return sendError(
      reply,
      403,
      'forbidden',
      'Your project role does not allow this action.',
    );
  }
  request.projectAccess = { projectId, userId: request.identity.user.id, role };
}
