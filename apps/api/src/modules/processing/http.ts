import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { meetings, processingJobs } from '../../db/schema.js';
import { meetingMissing } from '../meetings/store.js';
import {
  authorizeProject,
  isUuid,
  sendError,
} from '../projects/authorization.js';
import type { Capability } from '../projects/capabilities.js';
import { requireKey, sendIdempotent } from '../projects/http.js';
import { getCoverage, jobMissing, requestProcessing, toJob } from './store.js';

function unavailable(reply: FastifyReply) {
  return sendError(
    reply,
    503,
    'processing_unavailable',
    'Processing is unavailable.',
  );
}

export function registerProcessing(
  app: FastifyInstance,
  database: ApiDatabase | null,
  enabled: boolean,
) {
  function scoped(resource: 'jobId' | 'meetingId', capability: Capability) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      reply.header('cache-control', 'no-store');
      const id = (request.params as Record<string, unknown>)[resource];
      if (!isUuid(id))
        return sendError(
          reply,
          400,
          'invalid_input',
          'The resource ID is invalid.',
        );
      if (!database) return unavailable(reply);
      const missing = resource === 'meetingId' ? meetingMissing : jobMissing;
      const [row] =
        resource === 'meetingId'
          ? await database
              .select({ projectId: meetings.projectId })
              .from(meetings)
              .where(eq(meetings.id, id))
          : await database
              .select({ projectId: meetings.projectId })
              .from(processingJobs)
              .innerJoin(meetings, eq(meetings.id, processingJobs.meetingId))
              .where(eq(processingJobs.id, id));
      if (!row) return sendError(reply, 404, missing.code, missing.message);
      return authorizeProject(
        database,
        request,
        reply,
        row.projectId,
        capability,
        missing,
      );
    };
  }

  void app.register((routes, _options, done) => {
    routes.setErrorHandler(
      (error: Error & { statusCode?: number }, request, reply) => {
        if (
          error.statusCode &&
          error.statusCode >= 400 &&
          error.statusCode < 500
        )
          return sendError(
            reply,
            error.statusCode,
            'invalid_input',
            'The processing request is invalid.',
          );
        request.log.error('Processing request failed.');
        return unavailable(reply);
      },
    );

    routes.get<{ Params: { meetingId: string } }>(
      '/api/v1/meetings/:meetingId/recording-coverage',
      {
        onRequest: [
          app.authenticate,
          scoped('meetingId', 'recordings.readCoverage'),
        ],
      },
      async (request, reply) => {
        if (!database || !request.projectAccess) return unavailable(reply);
        const coverage = await getCoverage(
          database,
          request.params.meetingId.toLowerCase(),
          request.projectAccess.projectId,
        );
        if (!coverage)
          return sendError(
            reply,
            404,
            meetingMissing.code,
            meetingMissing.message,
          );
        return coverage;
      },
    );

    routes.post<{ Params: { meetingId: string } }>(
      '/api/v1/meetings/:meetingId/processing-jobs',
      {
        bodyLimit: 1024,
        onRequest: [
          app.authenticate,
          scoped('meetingId', 'processing.request'),
        ],
      },
      async (request, reply) => {
        if (!database || !request.projectAccess) return unavailable(reply);
        const key = requireKey(request, reply);
        if (!key) return;
        if (request.body !== undefined)
          return sendError(
            reply,
            400,
            'invalid_input',
            'Finalize does not accept a request body.',
          );
        return sendIdempotent(
          reply,
          await requestProcessing(
            database,
            request.params.meetingId.toLowerCase(),
            request.projectAccess,
            key,
            enabled,
          ),
        );
      },
    );

    routes.get<{ Params: { jobId: string } }>(
      '/api/v1/processing-jobs/:jobId',
      {
        onRequest: [app.authenticate, scoped('jobId', 'processing.read')],
      },
      async (request, reply) => {
        if (!database) return unavailable(reply);
        const [job] = await database
          .select()
          .from(processingJobs)
          .where(eq(processingJobs.id, request.params.jobId));
        if (!job)
          return sendError(reply, 404, jobMissing.code, jobMissing.message);
        return toJob(job);
      },
    );
    done();
  });
}
