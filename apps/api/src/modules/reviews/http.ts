import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { noEvents, type EventPublisher } from '../events/publisher.js';
import {
  authorizeProject,
  isUuid,
  sendError,
} from '../projects/authorization.js';
import { requireKey, sendIdempotent } from '../projects/http.js';
import { decodeCursor } from '../projects/inputs.js';
import { sendMissing } from '../meetings/purge.js';
import { readReviewWrite } from './inputs.js';
import {
  findItemScope,
  itemMissing,
  listReviews,
  writeReview,
} from './store.js';

const path = '/api/v1/extracted-items/:itemId/reviews';
type Params = { itemId: string };

export function registerReviews(
  app: FastifyInstance,
  db: ApiDatabase | null,
  events: EventPublisher = noEvents,
) {
  function scoped(capability: 'reviews.read' | 'reviews.write') {
    return async (
      request: FastifyRequest<{ Params: Params }>,
      reply: FastifyReply,
    ) => {
      reply.header('cache-control', 'no-store');
      const { itemId } = request.params;
      if (!isUuid(itemId))
        return sendError(
          reply,
          400,
          'invalid_input',
          'Extracted item ID is invalid.',
        );
      if (!db)
        return sendError(
          reply,
          503,
          'reviews_unavailable',
          'Reviews are unavailable.',
        );
      const scope = await findItemScope(db, itemId.toLowerCase());
      if (!scope)
        return sendMissing(
          db,
          reply,
          itemId,
          request.identity?.user.id,
          itemMissing,
        );
      return authorizeProject(
        db,
        request,
        reply,
        scope.projectId,
        capability,
        itemMissing,
      );
    };
  }

  app.get<{ Params: Params; Querystring: { cursor?: unknown } }>(
    path,
    { onRequest: [app.authenticate, scoped('reviews.read')] },
    async (request, reply) => {
      if (!db) return;
      const after = decodeCursor(request.query.cursor);
      if (after === undefined)
        return sendError(
          reply,
          400,
          'invalid_cursor',
          'The cursor is invalid.',
        );
      const page = await listReviews(
        db,
        request.params.itemId.toLowerCase(),
        after,
      );
      if (!page)
        return sendError(
          reply,
          400,
          'invalid_cursor',
          'The cursor is invalid for this item.',
        );
      return reply.send(page);
    },
  );

  app.post<{ Params: Params }>(
    path,
    { onRequest: [app.authenticate, scoped('reviews.write')] },
    async (request, reply) => {
      if (!db || !request.projectAccess) return;
      const key = requireKey(request, reply);
      if (!key) return;
      const input = readReviewWrite(request.body);
      if (!input)
        return sendError(
          reply,
          400,
          'invalid_input',
          'The review body is invalid.',
        );
      try {
        const result = await writeReview(
          db,
          request.projectAccess,
          request.params.itemId.toLowerCase(),
          key,
          input,
        );
        if (result.kind === 'success') {
          const { projectId } = request.projectAccess;
          // An approved item joins what every member reads. An edit or a
          // rejection concerns reviewers only.
          events.project(projectId, 'reviews', {
            reviewers: input.action !== 'approve',
          });
          if (result.body.task) events.project(projectId, 'tasks');
        }
        return sendIdempotent(reply, result);
      } catch {
        // PostgreSQL errors can include private review text or task details.
        request.log.error('Could not persist the review transaction.');
        return sendError(
          reply,
          500,
          'review_write_failed',
          'Could not save the review.',
        );
      }
    },
  );
}
