import { STATUS_CODES } from 'node:http';
import type { APIError } from '@tracemate/contracts';
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  onRequestHookHandler,
} from 'fastify';
import type { IdempotentResult, Outcome } from '../idempotency.js';
import type { ApiDatabase } from '../../db/connection.js';
import { noEvents, type EventPublisher } from '../events/publisher.js';
import {
  isUuid,
  requireProjectCapability,
  sendError,
} from './authorization.js';
import {
  decodeCursor,
  readAiSettings,
  readIdempotencyKey,
  readMemberAdd,
  readMemberRoleChange,
  readProjectCreate,
} from './inputs.js';
import { deleteProject } from './purge.js';
import {
  addMemberByEmail,
  changeMemberRole,
  createProject,
  getProject,
  isProjectMember,
  removeMember,
  listMembers,
  listProjects,
  setAiSettings,
  setProjectArchived,
} from './store.js';

const projectsPath = '/api/v1/projects';
const aiSettingsBodyLimit = 131_072;

function invalidInput(
  reply: FastifyReply,
  message = 'Project input is invalid.',
) {
  return sendError(reply, 400, 'invalid_input', message);
}

export function sendOutcome<T>(reply: FastifyReply, outcome: Outcome<T>) {
  if (outcome.kind === 'failure') {
    if (outcome.extra) {
      return reply.code(outcome.status).send({
        error: STATUS_CODES[outcome.status] ?? 'Request Error',
        message: outcome.message,
        code: outcome.code,
        ...outcome.extra,
      } satisfies APIError);
    }
    return sendError(reply, outcome.status, outcome.code, outcome.message);
  }
  return reply.code(outcome.status).send(outcome.body);
}

export function sendIdempotent<T>(
  reply: FastifyReply,
  result: IdempotentResult<T>,
) {
  if (result.kind === 'key_conflict') {
    return sendError(
      reply,
      409,
      'idempotency_key_conflict',
      'The Idempotency-Key was already used with a different request.',
    );
  }
  if (result.kind === 'replay') {
    return reply.code(result.status).send(result.body);
  }
  return sendOutcome(reply, result);
}

export function requireKey(request: FastifyRequest, reply: FastifyReply) {
  const key = readIdempotencyKey(request.headers['idempotency-key']);
  if (!key) {
    invalidInput(
      reply,
      'An Idempotency-Key header of 1 to 128 printable characters is required.',
    );
  }
  return key;
}

export function registerProjects(
  app: FastifyInstance,
  database: ApiDatabase | null,
  events: EventPublisher = noEvents,
): void {
  app.decorateRequest('projectAccess', null);

  const noStore = async (_request: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const errorHandler = (
    error: Error & { statusCode?: number },
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    if (error.statusCode === 400) return invalidInput(reply);
    if (error.statusCode === 413) {
      return sendError(
        reply,
        413,
        'body_too_large',
        'Project request exceeds the size limit.',
      );
    }
    if (error.statusCode === 415) {
      return sendError(
        reply,
        415,
        'unsupported_media_type',
        'Use an application/json request body.',
      );
    }
    request.log.error('Project request failed.');
    return sendError(
      reply,
      500,
      'unexpected_error',
      'An unexpected error occurred.',
    );
  };
  const readOptions = { onRequest: noStore, errorHandler };
  const requireJson = async (request: FastifyRequest, reply: FastifyReply) => {
    const contentType = request.headers['content-type'];
    if (
      contentType &&
      contentType.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json'
    ) {
      return sendError(
        reply,
        415,
        'unsupported_media_type',
        'Use an application/json request body.',
      );
    }
  };
  const writeOptions = (
    authorize: onRequestHookHandler[] = [],
    bodyLimit = 4_096,
  ) => ({
    bodyLimit,
    errorHandler,
    onRequest: [noStore, ...authorize, requireJson],
  });
  const guard = (
    capability: Parameters<typeof requireProjectCapability>[1],
  ) => [app.authenticate, requireProjectCapability(database, capability)];

  /**
   * A membership was added or changed (ADR 038). Every member of the project
   * hears it on `members`. The account itself also hears it on `projects`, so
   * its project list and its own role update at once.
   */
  function announceMembership(projectId: string, userId: string) {
    events.project(projectId, 'members', { alsoUserIds: [userId] });
    events.users([userId], 'projects', projectId);
  }

  app.get(
    projectsPath,
    { ...readOptions, preHandler: app.authenticate },
    async (request, reply) => {
      if (!database || !request.identity) return invalidSession(reply);
      const query = request.query as { cursor?: unknown; archived?: unknown };
      const cursor = decodeCursor(query.cursor);
      if (cursor === undefined)
        return invalidInput(reply, 'Cursor is invalid.');
      // `archived=true` lists the archived projects the caller leads (FEAT-11).
      if (
        query.archived !== undefined &&
        query.archived !== 'true' &&
        query.archived !== 'false'
      )
        return invalidInput(reply, 'Archived must be true or false.');
      return reply.send(
        await listProjects(
          database,
          request.identity.user.id,
          cursor,
          query.archived === 'true',
        ),
      );
    },
  );

  app.post(
    projectsPath,
    { ...writeOptions(), preHandler: app.authenticate },
    async (request, reply) => {
      if (!database || !request.identity) return invalidSession(reply);
      const key = requireKey(request, reply);
      if (!key) return reply;
      const input = readProjectCreate(request.body);
      if (!input) return invalidInput(reply);

      const actorId = request.identity.user.id;
      const result = await createProject(database, actorId, input.name, key);
      if (
        result.kind === 'replay' &&
        !(await isProjectMember(database, result.body.id, actorId))
      ) {
        return sendError(reply, 404, 'project_not_found', 'Project not found.');
      }
      if (result.kind === 'success') {
        events.users([actorId], 'projects', result.body.id);
      }
      return sendIdempotent(reply, result);
    },
  );

  app.get(
    `${projectsPath}/:projectId`,
    { ...readOptions, preHandler: guard('project.read') },
    async (request, reply) => {
      if (!database || !request.projectAccess) return invalidSession(reply);
      const project = await getProject(
        database,
        request.projectAccess.projectId,
      );
      if (!project) {
        return sendError(reply, 404, 'project_not_found', 'Project not found.');
      }
      return reply.send(project);
    },
  );

  app.get(
    `${projectsPath}/:projectId/members`,
    { ...readOptions, preHandler: guard('members.read') },
    async (request, reply) => {
      if (!database || !request.projectAccess) return invalidSession(reply);
      const cursor = decodeCursor(
        (request.query as { cursor?: unknown }).cursor,
      );
      if (cursor === undefined)
        return invalidInput(reply, 'Cursor is invalid.');
      return reply.send(
        await listMembers(database, request.projectAccess.projectId, cursor),
      );
    },
  );

  app.post(
    `${projectsPath}/:projectId/members`,
    writeOptions(guard('members.invite')),
    async (request, reply) => {
      if (!database || !request.projectAccess) return invalidSession(reply);
      const key = requireKey(request, reply);
      if (!key) return reply;
      const input = readMemberAdd(request.body);
      if (!input) return invalidInput(reply);

      const { projectId } = request.projectAccess;
      const result = await addMemberByEmail(
        database,
        request.projectAccess.userId,
        projectId,
        input,
        key,
      );
      if (result.kind === 'success') {
        announceMembership(projectId, result.body.userId);
      }
      return sendIdempotent(reply, result);
    },
  );

  app.put(
    `${projectsPath}/:projectId/members/:userId`,
    writeOptions(guard('members.manageRoles')),
    async (request, reply) => {
      if (!database || !request.projectAccess) return invalidSession(reply);
      const { userId } = request.params as { userId?: unknown };
      if (!isUuid(userId)) return invalidInput(reply, 'User ID is invalid.');
      const input = readMemberRoleChange(request.body);
      if (!input) return invalidInput(reply);

      const { projectId, userId: actorId } = request.projectAccess;
      const outcome = await changeMemberRole(
        database,
        projectId,
        actorId,
        userId,
        input.roleKey,
      );
      if (outcome.kind === 'success') {
        announceMembership(projectId, outcome.body.userId);
        if (input.roleKey === 'leader')
          events.users([actorId], 'projects', projectId);
      }
      return sendOutcome(reply, outcome);
    },
  );

  app.delete(
    `${projectsPath}/:projectId/members/:userId`,
    { ...readOptions, preHandler: guard('members.remove') },
    async (request, reply) => {
      if (!database || !request.projectAccess) return invalidSession(reply);
      const { userId } = request.params as { userId?: unknown };
      if (!isUuid(userId)) return invalidInput(reply, 'User ID is invalid.');
      const { projectId, userId: actorId } = request.projectAccess;
      const target = userId.toLowerCase();
      const outcome = await removeMember(database, projectId, actorId, target);
      if (outcome.kind === 'success') {
        announceMembership(projectId, target);
        return reply.code(204).send();
      }
      return sendOutcome(reply, outcome);
    },
  );

  app.delete(
    `${projectsPath}/:projectId`,
    { ...readOptions, preHandler: guard('project.delete') },
    async (request, reply) => {
      if (!database || !request.projectAccess) return invalidSession(reply);
      const { projectId, userId } = request.projectAccess;
      const outcome = await deleteProject(database, projectId, userId);
      if (outcome.kind === 'success') {
        // Members hear it on `projects`: their list, any open page of it and
        // any recording of it on their desktop follow (FEAT-11, ADR 043).
        events.users(outcome.body.memberIds, 'projects', projectId);
        return reply.code(204).send();
      }
      return sendOutcome(reply, outcome);
    },
  );

  // Archiving keeps the history and makes it read-only; reopening undoes it
  // (FEAT-11, ADR 043). Both answer the project and tell its members.
  for (const [method, archived] of [
    ['POST', true],
    ['DELETE', false],
  ] as const) {
    app.route({
      method,
      url: `${projectsPath}/:projectId/archive`,
      ...readOptions,
      preHandler: guard('project.archive'),
      handler: async (request, reply) => {
        if (!database || !request.projectAccess) return invalidSession(reply);
        const { projectId, userId } = request.projectAccess;
        const outcome = await setProjectArchived(
          database,
          projectId,
          userId,
          archived,
        );
        if (outcome.kind === 'failure') return sendOutcome(reply, outcome);
        events.users(outcome.body.memberIds, 'projects', projectId);
        events.project(projectId, 'members');
        return reply.send(outcome.body.project);
      },
    });
  }

  app.put(
    `${projectsPath}/:projectId/ai-settings`,
    writeOptions(guard('settings.manage'), aiSettingsBodyLimit),
    async (request, reply) => {
      if (!database || !request.projectAccess) return invalidSession(reply);
      const input = readAiSettings(request.body);
      if (input.kind === 'malformed') return invalidInput(reply);
      if (input.kind === 'invalid_vocabulary') {
        return sendError(
          reply,
          422,
          'invalid_vocabulary',
          'Vocabulary allows up to 200 unique, well-formed Unicode entries of 1 to 100 characters.',
        );
      }
      const outcome = await setAiSettings(
        database,
        request.projectAccess.projectId,
        request.projectAccess.userId,
        input.settings,
      );
      return sendOutcome(reply, outcome);
    },
  );
}

function invalidSession(reply: FastifyReply) {
  reply.header('www-authenticate', 'Bearer');
  return sendError(
    reply,
    401,
    'invalid_session',
    'A valid session is required.',
  );
}
