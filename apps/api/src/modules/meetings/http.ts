import { and, eq } from 'drizzle-orm';
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  onRequestHookHandler,
} from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { meetings, participants } from '../../db/schema.js';
import {
  attendanceRoles,
  noEvents,
  type EventPublisher,
} from '../events/publisher.js';
import {
  authorizeProject,
  isUuid,
  requireProjectCapability,
  sendError,
  type ProjectAccess,
} from '../projects/authorization.js';
import type { Capability } from '../projects/capabilities.js';
import { requireKey, sendIdempotent, sendOutcome } from '../projects/http.js';
import { createMeetingCursors } from '../projects/inputs.js';
import {
  readConsentWrite,
  readMeetingCreate,
  readMeetingTransition,
  readParticipantJoin,
  readRecordingHeartbeat,
} from './inputs.js';
import { reportPresence, systemClock, type Clock } from './presence.js';
import {
  createMeeting,
  getConsentNotice,
  getMeeting,
  getOwnAttendance,
  joinMeeting,
  listMeetings,
  listParticipants,
  meetingMissing,
  participantMissing,
  recordConsent,
  transitionMeeting,
} from './store.js';

function unavailable(reply: FastifyReply) {
  return sendError(
    reply,
    503,
    'meetings_unavailable',
    'Meeting data is unavailable.',
  );
}

function badInput(
  reply: FastifyReply,
  message = 'The meeting request is invalid.',
) {
  return sendError(reply, 400, 'invalid_input', message);
}

async function requireJson(request: FastifyRequest, reply: FastifyReply) {
  const type = request.headers['content-type'];
  if (
    type &&
    type.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json'
  ) {
    return sendError(
      reply,
      415,
      'unsupported_media_type',
      'Use an application/json request body.',
    );
  }
}

type ScopedHandler = (
  database: ApiDatabase,
  access: ProjectAccess,
  request: FastifyRequest,
  reply: FastifyReply,
) => unknown;

export function registerMeetings(
  app: FastifyInstance,
  database: ApiDatabase | null,
  signingKey: Buffer | undefined,
  clock: Clock = systemClock,
  events: EventPublisher = noEvents,
): void {
  // The last recorder state announced for each participant. A heartbeat that
  // only moves the chunk counters is not announced: the leader's poll reads
  // those, and one signal per beat per participant would flood the stream.
  const announcedPresence = new Map<string, string>();
  const cursors = signingKey ? createMeetingCursors(signingKey) : undefined;
  function authorizeResource(
    resource: 'meeting' | 'participant',
    capability: Capability,
  ) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      if (!database || !request.identity) return unavailable(reply);
      const param = resource === 'meeting' ? 'meetingId' : 'participantId';
      const missing =
        resource === 'meeting' ? meetingMissing : participantMissing;
      const id = (request.params as Record<string, unknown>)[param];
      if (!isUuid(id)) return badInput(reply, 'The resource ID is invalid.');
      const userId = request.identity.user.id;

      let projectId: string | undefined;
      try {
        if (resource === 'meeting') {
          const [row] = await database
            .select({ projectId: meetings.projectId })
            .from(meetings)
            .where(eq(meetings.id, id));
          projectId = row?.projectId;
        } else {
          const [row] = await database
            .select({ projectId: participants.projectId })
            .from(participants)
            .where(
              and(eq(participants.id, id), eq(participants.userId, userId)),
            );
          projectId = row?.projectId;
        }
      } catch {
        request.log.error('Could not resolve a meeting resource.');
        return unavailable(reply);
      }
      if (!projectId)
        return sendError(reply, 404, missing.code, missing.message);
      return authorizeProject(
        database,
        request,
        reply,
        projectId,
        capability,
        missing,
      );
    };
  }

  function options(
    guard: onRequestHookHandler,
    write = false,
    first: onRequestHookHandler[] = [],
  ) {
    return {
      bodyLimit: 4_096,
      onRequest: [
        ...first,
        app.authenticate,
        guard,
        ...(write ? [requireJson] : []),
      ],
      errorHandler(
        error: Error & { statusCode?: number },
        request: FastifyRequest,
        reply: FastifyReply,
      ) {
        if (error.statusCode === 400) return badInput(reply);
        if (error.statusCode === 413)
          return sendError(
            reply,
            413,
            'body_too_large',
            'Meeting request exceeds the size limit.',
          );
        if (error.statusCode === 415)
          return sendError(
            reply,
            415,
            'unsupported_media_type',
            'Use an application/json request body.',
          );
        request.log.error('Meeting request failed.');
        return sendError(
          reply,
          500,
          'unexpected_error',
          'An unexpected error occurred.',
        );
      },
    };
  }

  // The time a presence report reached the server, taken before the request
  // waits on authorization or the body. It orders reports, not the client.
  const receivedAt = new WeakMap<FastifyRequest, number>();
  const stampReceipt: onRequestHookHandler = async (request) => {
    receivedAt.set(request, clock());
  };

  function scoped(handler: ScopedHandler) {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      if (!database || !request.projectAccess) return unavailable(reply);
      return handler(database, request.projectAccess, request, reply);
    };
  }

  const cursor = (request: FastifyRequest) =>
    (request.query as { cursor?: unknown }).cursor;
  const meetingId = (request: FastifyRequest) =>
    (request.params as { meetingId: string }).meetingId.toLowerCase();

  app.get(
    '/api/v1/projects/:projectId/meetings',
    options(requireProjectCapability(database, 'meetings.read')),
    scoped(async (db, { projectId }, request, reply) => {
      if (!cursors) return unavailable(reply);
      const { encode, decode } = cursors(['meetings', projectId]);
      const after = decode(cursor(request));
      if (after === undefined) return badInput(reply, 'Cursor is invalid.');
      return reply.send(await listMeetings(db, projectId, after, encode));
    }),
  );

  app.post(
    '/api/v1/projects/:projectId/meetings',
    options(requireProjectCapability(database, 'meetings.manage'), true),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const key = requireKey(request, reply);
      if (!key) return reply;
      const input = readMeetingCreate(request.body);
      if (!input) return badInput(reply);
      const result = await createMeeting(db, projectId, userId, input, key);
      if (result.kind === 'success') events.project(projectId, 'meetings');
      return sendIdempotent(reply, result);
    }),
  );

  app.get(
    '/api/v1/meetings/:meetingId',
    options(authorizeResource('meeting', 'meetings.read')),
    scoped(async (db, { projectId }, request, reply) => {
      const meeting = await getMeeting(db, meetingId(request), projectId);
      if (!meeting)
        return sendError(
          reply,
          404,
          meetingMissing.code,
          meetingMissing.message,
        );
      return reply.send(meeting);
    }),
  );

  app.patch(
    '/api/v1/meetings/:meetingId',
    options(authorizeResource('meeting', 'meetings.manage'), true),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const input = readMeetingTransition(request.body);
      if (!input) return badInput(reply);
      const outcome = await transitionMeeting(
        db,
        meetingId(request),
        projectId,
        userId,
        input.status,
      );
      if (outcome.kind === 'success') {
        events.project(projectId, 'meetings', {
          meetingId: meetingId(request),
        });
      }
      return sendOutcome(reply, outcome);
    }),
  );

  app.get(
    '/api/v1/meetings/:meetingId/participants/me',
    options(authorizeResource('meeting', 'meetings.join')),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const attendance = await getOwnAttendance(
        db,
        meetingId(request),
        projectId,
        userId,
        clock(),
      );
      if (!attendance)
        return sendError(
          reply,
          404,
          meetingMissing.code,
          meetingMissing.message,
        );
      return reply.send(attendance);
    }),
  );

  app.put(
    '/api/v1/meetings/:meetingId/participants/me',
    options(authorizeResource('meeting', 'meetings.join'), true),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const input = readParticipantJoin(request.body);
      if (!input) return badInput(reply);
      const outcome = await joinMeeting(
        db,
        meetingId(request),
        projectId,
        userId,
        input.conferenceApp,
        clock(),
      );
      if (outcome.kind === 'success') {
        events.project(projectId, 'attendance', {
          meetingId: meetingId(request),
          roles: attendanceRoles,
        });
      }
      return sendOutcome(reply, outcome);
    }),
  );

  app.get(
    '/api/v1/meetings/:meetingId/participants',
    options(authorizeResource('meeting', 'attendance.read')),
    scoped(async (db, { projectId }, request, reply) => {
      if (!cursors) return unavailable(reply);
      const id = meetingId(request);
      const { encode, decode } = cursors(['attendance', projectId, id]);
      const after = decode(cursor(request));
      if (after === undefined) return badInput(reply, 'Cursor is invalid.');
      return reply.send(
        await listParticipants(db, id, projectId, after, encode, clock()),
      );
    }),
  );

  app.put(
    '/api/v1/meetings/:meetingId/participants/me/recording-presence',
    options(authorizeResource('meeting', 'presence.reportOwn'), true, [
      stampReceipt,
    ]),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const report = readRecordingHeartbeat(request.body);
      if (!report) return badInput(reply);
      const outcome = await reportPresence(
        db,
        meetingId(request),
        projectId,
        userId,
        report,
        receivedAt.get(request) ?? clock(),
        clock(),
      );
      if (outcome.kind === 'success') {
        const who = `${meetingId(request)}:${userId}`;
        const state = `${outcome.body.status}|${outcome.body.pauseReason ?? ''}|${outcome.body.muteMode}`;
        if (announcedPresence.get(who) !== state) {
          if (announcedPresence.size >= 5_000) announcedPresence.clear();
          announcedPresence.set(who, state);
          events.project(projectId, 'attendance', {
            meetingId: meetingId(request),
            roles: attendanceRoles,
          });
        }
      }
      return sendOutcome(reply, outcome);
    }),
  );

  app.get(
    '/api/v1/meetings/:meetingId/consent-notice',
    options(authorizeResource('meeting', 'meetings.join')),
    scoped(async (db, _access, _request, reply) => {
      const notice = await getConsentNotice(db);
      if (!notice) return unavailable(reply);
      return reply.send(notice);
    }),
  );

  app.post(
    '/api/v1/participants/:participantId/consents',
    options(authorizeResource('participant', 'meetings.join'), true),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const key = requireKey(request, reply);
      if (!key) return reply;
      const input = readConsentWrite(request.body);
      if (!input) return badInput(reply);
      const id = (
        request.params as { participantId: string }
      ).participantId.toLowerCase();
      const result = await recordConsent(db, id, projectId, userId, input, key);
      if (result.kind === 'success') events.participant(id, 'attendance');
      return sendIdempotent(reply, result);
    }),
  );
}
