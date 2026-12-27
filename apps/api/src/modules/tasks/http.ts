import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  onRequestHookHandler,
} from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { noEvents, type EventPublisher } from '../events/publisher.js';
import {
  authorizeProject,
  isUuid,
  requireProjectCapability,
  sendError,
} from '../projects/authorization.js';
import { requireKey, sendIdempotent } from '../projects/http.js';
import { decodeCursor } from '../projects/inputs.js';
import {
  readFlag,
  readItemTypes,
  readTaskCreate,
  readTaskUpdate,
} from './inputs.js';
import {
  createTask,
  findTaskScope,
  listApprovedItems,
  listRejectedItems,
  listReviewQueue,
  listTaskHistory,
  listTasks,
  taskMissing,
  updateTask,
} from './store.js';

type ProjectParams = { projectId: string };
type TaskParams = { taskId: string };

const noStore = async (_request: FastifyRequest, reply: FastifyReply) => {
  reply.header('cache-control', 'no-store');
};

async function requireJson(request: FastifyRequest, reply: FastifyReply) {
  const contentType = request.headers['content-type'];
  if (
    contentType &&
    contentType.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json'
  )
    return sendError(
      reply,
      415,
      'unsupported_media_type',
      'Use an application/json request body.',
    );
}

function errorHandler(
  error: Error & { statusCode?: number },
  request: FastifyRequest,
  reply: FastifyReply,
) {
  if (error.statusCode === 400)
    return sendError(
      reply,
      400,
      'invalid_input',
      'The task request is invalid.',
    );
  if (error.statusCode === 413)
    return sendError(
      reply,
      413,
      'body_too_large',
      'The task request exceeds the size limit.',
    );
  if (error.statusCode === 415)
    return sendError(
      reply,
      415,
      'unsupported_media_type',
      'Use an application/json request body.',
    );
  // PostgreSQL errors can include task text, so none of it is logged.
  request.log.error('Task request failed.');
  return sendError(
    reply,
    500,
    'unexpected_error',
    'An unexpected error occurred.',
  );
}

const invalidCursor = (
  reply: FastifyReply,
  message = 'The cursor is invalid.',
) => sendError(reply, 400, 'invalid_cursor', message);

/**
 * Tasks (FR-016, FR-030) and the project's extracted items by review state
 * (FR-015, FR-017): the review queue, the approved and the rejected. Project
 * routes use `requireProjectCapability`; a task route finds the task's
 * project first and authorizes against it, so an outsider sees 404.
 */
export function registerTasks(
  app: FastifyInstance,
  db: ApiDatabase | null,
  events: EventPublisher = noEvents,
) {
  const guard = (capability: Parameters<typeof requireProjectCapability>[1]) =>
    [
      app.authenticate,
      requireProjectCapability(db, capability),
    ] as onRequestHookHandler[];

  /** Finds the task's project, then authorizes the caller as a member of it. */
  const taskScope: onRequestHookHandler = async (request, reply) => {
    const { taskId } = request.params as TaskParams;
    if (!isUuid(taskId))
      return sendError(reply, 400, 'invalid_input', 'Task ID is invalid.');
    if (!db)
      return sendError(
        reply,
        503,
        'tasks_unavailable',
        'Tasks are unavailable.',
      );
    const scope = await findTaskScope(db, taskId.toLowerCase());
    if (!scope)
      return sendError(reply, 404, taskMissing.code, taskMissing.message);
    return authorizeProject(
      db,
      request,
      reply,
      scope.projectId,
      'tasks.read',
      taskMissing,
    );
  };

  app.get<{
    Params: ProjectParams;
    Querystring: {
      cursor?: unknown;
      mine?: unknown;
      includeCancelled?: unknown;
    };
  }>(
    '/api/v1/projects/:projectId/tasks',
    { onRequest: [noStore, ...guard('tasks.read')], errorHandler },
    async (request, reply) => {
      if (!db || !request.projectAccess) return;
      const after = decodeCursor(request.query.cursor);
      const mine = readFlag(request.query.mine);
      const includeCancelled = readFlag(request.query.includeCancelled);
      if (after === undefined) return invalidCursor(reply);
      if (mine === undefined || includeCancelled === undefined)
        return sendError(
          reply,
          400,
          'invalid_input',
          'Use true or false for mine and includeCancelled.',
        );
      const { projectId, userId } = request.projectAccess;
      const page = await listTasks(
        db,
        projectId,
        userId,
        { mine, includeCancelled },
        after,
      );
      if (!page)
        return invalidCursor(reply, 'The cursor is invalid for this project.');
      return reply.send(page);
    },
  );

  app.post<{ Params: ProjectParams }>(
    '/api/v1/projects/:projectId/tasks',
    {
      bodyLimit: 16_384,
      onRequest: [noStore, ...guard('tasks.manage'), requireJson],
      errorHandler,
    },
    async (request, reply) => {
      if (!db || !request.projectAccess) return;
      const key = requireKey(request, reply);
      if (!key) return;
      const input = readTaskCreate(request.body);
      if (!input)
        return sendError(reply, 400, 'invalid_input', 'The task is invalid.');
      const { projectId, userId } = request.projectAccess;
      const result = await createTask(db, projectId, userId, key, input);
      if (result.kind === 'success') events.project(projectId, 'tasks');
      return sendIdempotent(reply, result);
    },
  );

  app.patch<{ Params: TaskParams }>(
    '/api/v1/tasks/:taskId',
    {
      bodyLimit: 16_384,
      onRequest: [noStore, app.authenticate, taskScope, requireJson],
      errorHandler,
    },
    async (request, reply) => {
      if (!db || !request.projectAccess) return;
      const key = requireKey(request, reply);
      if (!key) return;
      const input = readTaskUpdate(request.body);
      if (!input)
        return sendError(
          reply,
          400,
          'invalid_input',
          'The task change is invalid.',
        );
      const { projectId, userId } = request.projectAccess;
      const result = await updateTask(
        db,
        projectId,
        userId,
        request.params.taskId.toLowerCase(),
        key,
        input,
      );
      if (result.kind === 'success') events.project(projectId, 'tasks');
      return sendIdempotent(reply, result);
    },
  );

  app.get<{ Params: TaskParams; Querystring: { cursor?: unknown } }>(
    '/api/v1/tasks/:taskId/history',
    { onRequest: [noStore, app.authenticate, taskScope], errorHandler },
    async (request, reply) => {
      if (!db || !request.projectAccess) return;
      const after = decodeCursor(request.query.cursor);
      if (after === undefined) return invalidCursor(reply);
      const page = await listTaskHistory(
        db,
        request.params.taskId.toLowerCase(),
        after,
      );
      if (!page)
        return invalidCursor(reply, 'The cursor is invalid for this task.');
      return reply.send(page);
    },
  );

  app.get<{ Params: ProjectParams; Querystring: { cursor?: unknown } }>(
    '/api/v1/projects/:projectId/review-queue',
    { onRequest: [noStore, ...guard('reviews.read')], errorHandler },
    async (request, reply) => {
      if (!db || !request.projectAccess) return;
      const after = decodeCursor(request.query.cursor);
      if (after === undefined) return invalidCursor(reply);
      const page = await listReviewQueue(
        db,
        request.projectAccess.projectId,
        after,
      );
      if (!page)
        return invalidCursor(reply, 'The cursor is invalid for this project.');
      return reply.send(page);
    },
  );

  // Rejected suggestions and the reasons are for reviewers, like the queue.
  app.get<{ Params: ProjectParams; Querystring: { cursor?: unknown } }>(
    '/api/v1/projects/:projectId/rejected-items',
    { onRequest: [noStore, ...guard('reviews.read')], errorHandler },
    async (request, reply) => {
      if (!db || !request.projectAccess) return;
      const after = decodeCursor(request.query.cursor);
      if (after === undefined) return invalidCursor(reply);
      const page = await listRejectedItems(
        db,
        request.projectAccess.projectId,
        after,
      );
      if (!page)
        return invalidCursor(reply, 'The cursor is invalid for this project.');
      return reply.send(page);
    },
  );

  // Approved items are shared results, so whoever reads summaries reads them.
  app.get<{
    Params: ProjectParams;
    Querystring: { cursor?: unknown; types?: unknown };
  }>(
    '/api/v1/projects/:projectId/approved-items',
    { onRequest: [noStore, ...guard('summaries.read')], errorHandler },
    async (request, reply) => {
      if (!db || !request.projectAccess) return;
      const after = decodeCursor(request.query.cursor);
      if (after === undefined) return invalidCursor(reply);
      const types = readItemTypes(request.query.types);
      if (types === undefined)
        return sendError(
          reply,
          400,
          'invalid_input',
          'Name each item type once, separated by commas.',
        );
      const page = await listApprovedItems(
        db,
        request.projectAccess.projectId,
        types ?? undefined,
        after,
      );
      if (!page)
        return invalidCursor(reply, 'The cursor is invalid for this project.');
      return reply.send(page);
    },
  );
}
