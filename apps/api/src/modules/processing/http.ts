import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import {
  meetings,
  processingJobs,
  summaryLanguageTags,
} from '../../db/schema.js';
import { noEvents, type EventPublisher } from '../events/publisher.js';
import { hostRequired } from '../meetings/authorization.js';
import { sendOutcome } from '../projects/http.js';
import { sendMissing } from '../meetings/purge.js';
import { meetingMissing } from '../meetings/store.js';
import {
  authorizeProject,
  isUuid,
  sendError,
} from '../projects/authorization.js';
import { type Capability } from '../projects/capabilities.js';
import { requireKey, sendIdempotent } from '../projects/http.js';
import { decodeCursor } from '../projects/inputs.js';
import { readFinalizeRequest } from './omissions.js';
import { isRerunMode, requestRerun } from './rerun.js';
import { readSummary, readTranscriptPage } from './results-read.js';
import {
  getCoverage,
  getJob,
  getLatestJob,
  isRetryableLockError,
  jobMissing,
  requestProcessing,
} from './store.js';

function unavailable(reply: FastifyReply) {
  return sendError(
    reply,
    503,
    'processing_unavailable',
    'Processing is unavailable.',
  );
}

/**
 * Who was left out of a job, and why, is for the current Host, who reads
 * coverage. Other project members still see `inputCoverage`, so they know the
 * results are partial, but the per-participant lists are empty. A request
 * without a resolved role gets the empty lists too.
 */
export function withheldFromViewer<
  T extends { omissions: unknown[]; partialInputs?: unknown[] },
>(request: FastifyRequest, body: T): T {
  if (request.isMeetingHost) return body;
  return {
    ...body,
    omissions: [],
    ...(body.partialInputs ? { partialInputs: [] } : {}),
  };
}

declare module 'fastify' {
  interface FastifyRequest {
    isMeetingHost?: boolean;
  }
}

export function registerProcessing(
  app: FastifyInstance,
  database: ApiDatabase | null,
  events: EventPublisher = noEvents,
) {
  /**
   * Resolves the resource's project, then applies the capability table. An
   * unknown resource and an outsider get the same 404.
   */
  function scoped(
    resource: 'jobId' | 'meetingId',
    capability: Capability,
    missing: { code: string; message: string },
    hostOnly = false,
  ) {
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
      let projectId: string | undefined;
      let hostUserId: string | undefined;
      try {
        const [row] =
          resource === 'meetingId'
            ? await database
                .select({
                  projectId: meetings.projectId,
                  hostUserId: meetings.hostUserId,
                })
                .from(meetings)
                .where(eq(meetings.id, id.toLowerCase()))
            : await database
                .select({
                  projectId: meetings.projectId,
                  hostUserId: meetings.hostUserId,
                })
                .from(processingJobs)
                .innerJoin(meetings, eq(meetings.id, processingJobs.meetingId))
                .where(eq(processingJobs.id, id.toLowerCase()));
        projectId = row?.projectId;
        hostUserId = row?.hostUserId;
      } catch {
        request.log.error('Could not resolve a processing resource.');
        return unavailable(reply);
      }
      if (!projectId)
        return sendMissing(
          database,
          reply,
          id,
          request.identity?.user.id,
          missing,
        );
      await authorizeProject(
        database,
        request,
        reply,
        projectId,
        capability,
        missing,
      );
      if (reply.sent) return;
      request.isMeetingHost = hostUserId === request.projectAccess?.userId;
      if (hostOnly && !request.isMeetingHost)
        return sendOutcome(reply, hostRequired());
    };
  }

  void app.register((routes, _options, done) => {
    // An empty body with a JSON content type is the same as no body.
    routes.addContentTypeParser(
      'application/json',
      { parseAs: 'string', bodyLimit: 1024 },
      (_request, body, next) => {
        if (body === '') return next(null, undefined);
        try {
          next(null, JSON.parse(body as string));
        } catch {
          const error = new Error('Invalid JSON.') as Error & {
            statusCode: number;
          };
          error.statusCode = 400;
          next(error, undefined);
        }
      },
    );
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
          scoped('meetingId', 'meetings.read', meetingMissing, true),
        ],
      },
      async (request, reply) => {
        if (!database || !request.projectAccess) return unavailable(reply);
        const coverage = await getCoverage(
          database,
          request.params.meetingId.toLowerCase(),
          request.projectAccess,
        );
        return sendOutcome(reply, coverage);
      },
    );

    routes.post<{ Params: { meetingId: string } }>(
      '/api/v1/meetings/:meetingId/processing-jobs',
      {
        // Room for two lists of 50 participant IDs (FIX-04), also when a
        // client indents its JSON.
        bodyLimit: 8192,
        onRequest: [
          app.authenticate,
          scoped('meetingId', 'meetings.read', meetingMissing, true),
        ],
      },
      async (request, reply) => {
        if (!database || !request.projectAccess) return unavailable(reply);
        const key = requireKey(request, reply);
        if (!key) return;
        const choice = readFinalizeRequest(request.body);
        if (!choice)
          return sendError(
            reply,
            400,
            'invalid_input',
            'Send no body, {} or {"omitParticipantIds": [...], "processAvailableParticipantIds": [...]} with up to 50 distinct participant IDs in each list and none in both.',
          );
        try {
          const meetingId = request.params.meetingId.toLowerCase();
          const result = await requestProcessing(
            database,
            meetingId,
            request.projectAccess,
            key,
            choice,
          );
          if (result.kind === 'success') {
            events.project(request.projectAccess.projectId, 'processing', {
              meetingId,
            });
          }
          return sendIdempotent(reply, result);
        } catch (error) {
          if (!isRetryableLockError(error)) throw error;
          reply.header('retry-after', '2');
          return sendError(
            reply,
            503,
            'processing_busy',
            'An upload or consent change is in progress. Retry shortly.',
          );
        }
      },
    );

    routes.post<{ Params: { jobId: string } }>(
      '/api/v1/processing-jobs/:jobId/reruns',
      {
        bodyLimit: 1024,
        onRequest: [
          app.authenticate,
          scoped('jobId', 'meetings.read', jobMissing, true),
        ],
      },
      async (request, reply) => {
        if (!database || !request.projectAccess) return unavailable(reply);
        const key = requireKey(request, reply);
        if (!key) return;
        const body = request.body;
        const mode =
          typeof body === 'object' && body !== null && !Array.isArray(body)
            ? (body as Record<string, unknown>)
            : undefined;
        if (!mode || Object.keys(mode).length !== 1 || !isRerunMode(mode.mode))
          return sendError(
            reply,
            400,
            'invalid_input',
            'Send {"mode": "resume_from_checkpoint" | "from_start" | "analysis_only" | "include_late_audio"}.',
          );
        try {
          const jobId = request.params.jobId.toLowerCase();
          const result = await requestRerun(
            database,
            jobId,
            request.projectAccess,
            mode.mode,
            key,
            new Date(),
          );
          if (result.kind === 'success') events.job(jobId);
          return sendIdempotent(reply, result);
        } catch (error) {
          if (!isRetryableLockError(error)) throw error;
          reply.header('retry-after', '2');
          return sendError(
            reply,
            503,
            'processing_busy',
            'An upload or consent change is in progress. Retry shortly.',
          );
        }
      },
    );

    routes.get<{ Params: { meetingId: string } }>(
      '/api/v1/meetings/:meetingId/processing-jobs/latest',
      {
        onRequest: [
          app.authenticate,
          scoped('meetingId', 'processing.read', jobMissing),
        ],
      },
      async (request, reply) => {
        if (!database) return unavailable(reply);
        const job = await getLatestJob(
          database,
          request.params.meetingId.toLowerCase(),
        );
        if (!job)
          return sendError(reply, 404, jobMissing.code, jobMissing.message);
        return withheldFromViewer(request, job);
      },
    );

    routes.get<{ Params: { jobId: string } }>(
      '/api/v1/processing-jobs/:jobId',
      {
        onRequest: [
          app.authenticate,
          scoped('jobId', 'processing.read', jobMissing),
        ],
      },
      async (request, reply) => {
        if (!database) return unavailable(reply);
        const job = await getJob(database, request.params.jobId.toLowerCase());
        if (!job)
          return sendError(reply, 404, jobMissing.code, jobMissing.message);
        return withheldFromViewer(request, job);
      },
    );

    routes.get<{
      Params: { jobId: string };
      Querystring: { cursor?: unknown };
    }>(
      '/api/v1/processing-jobs/:jobId/transcript-segments',
      {
        onRequest: [
          app.authenticate,
          scoped('jobId', 'transcripts.read', jobMissing),
        ],
      },
      async (request, reply) => {
        if (!database) return unavailable(reply);
        const after = decodeCursor(request.query.cursor);
        if (after === undefined)
          return sendError(
            reply,
            400,
            'invalid_cursor',
            'The cursor is invalid.',
          );
        const read = await readTranscriptPage(
          database,
          request.params.jobId.toLowerCase(),
          after,
        );
        if (read.kind === 'not_ready')
          return sendError(
            reply,
            409,
            'transcript_not_ready',
            'The transcript is not ready yet.',
          );
        if (read.kind === 'invalid_cursor')
          return sendError(
            reply,
            400,
            'invalid_cursor',
            'The cursor is invalid for this job.',
          );
        return { items: read.items, nextCursor: read.nextCursor };
      },
    );

    routes.get<{
      Params: { jobId: string };
      Querystring: { language?: unknown };
    }>(
      '/api/v1/processing-jobs/:jobId/summary',
      {
        onRequest: [
          app.authenticate,
          scoped('jobId', 'summaries.read', jobMissing),
        ],
      },
      async (request, reply) => {
        if (!database || !request.identity) return unavailable(reply);
        const { language } = request.query;
        const requested = summaryLanguageTags.find((tag) => tag === language);
        if (language !== undefined && !requested)
          return sendError(
            reply,
            400,
            'invalid_input',
            'language must be ar or en.',
          );
        const read = await readSummary(
          database,
          request.params.jobId.toLowerCase(),
          request.identity.user.id,
          requested,
        );
        if (read.kind === 'not_ready')
          return sendError(
            reply,
            409,
            'summary_not_ready',
            'The summary is not ready yet.',
          );
        return withheldFromViewer(request, read.summary);
      },
    );
    done();
  });
}
