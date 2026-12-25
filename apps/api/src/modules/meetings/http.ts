import { and, eq } from 'drizzle-orm';
import type {
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  onRequestHookHandler,
} from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { meetings, participants } from '../../db/schema.js';
import { noEvents, type EventPublisher } from '../events/publisher.js';
import {
  hostRequired,
  lockMeetingHost,
  lockMeetingPanel,
} from './authorization.js';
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
  fields,
  readMeetingCreate,
  readMeetingTransition,
  readParticipantJoin,
  readMicrophoneReport,
  readRecordingHeartbeat,
} from './inputs.js';
import { announceStays, registerAppPresence } from './app-presence.js';
import { closeDisconnectedStays } from './attendance.js';
import { createReportWatch, replaceGoneHosts } from './host-change.js';
import { deleteMeeting, sendMissing } from './purge.js';
import { reportPresence, systemClock, type Clock } from './presence.js';
import { listRoster, reportMicrophone } from './roster.js';
import {
  changeGroupRecording,
  createMeeting,
  transferMeetingHost,
  getMeeting,
  getOwnAttendance,
  joinMeeting,
  leaveMeeting,
  listMeetings,
  listParticipants,
  meetingMissing,
  participantMissing,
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

/** How often the API looks for people and Hosts who went quiet. */
const attendanceSweepMs = 5_000;

export function registerMeetings(
  app: FastifyInstance,
  database: ApiDatabase | null,
  signingKey: Buffer | undefined,
  clock: Clock = systemClock,
  events: EventPublisher = noEvents,
  { attendanceSweepIntervalMs = attendanceSweepMs } = {} as {
    attendanceSweepIntervalMs?: number | undefined;
  },
): void {
  // The last recorder state announced for each participant. A heartbeat that
  // only moves the chunk counters is not announced: the leader's poll reads
  // those, and one signal per beat per participant would flood the stream.
  const announcedPresence = new Map<string, string>();
  const cursors = signingKey ? createMeetingCursors(signingKey) : undefined;
  const reports = createReportWatch(clock());
  registerAppPresence(app, database, clock, events, reports.reported);
  if (database && attendanceSweepIntervalMs > 0) {
    // An account whose TraceMate stopped without signing out leaves its live
    // meetings once its last report is older than the stale limit (FEAT-09).
    // A Host who stays away longer is replaced (FR-049).
    const moveHosting = async () => {
      const nowMs = clock();
      if (!reports.steady(nowMs)) return;
      const changes = await replaceGoneHosts(database, nowMs, () =>
        app.log.warn('An automatic Host change failed.'),
      );
      for (const change of changes) {
        // The history of the change: IDs and times only, as for a takeover.
        app.log.info(
          {
            event: 'meeting_host_changed_automatically',
            meetingId: change.meetingId,
            previousHostUserId: change.previousHostUserId,
            newHostUserId: change.newHostUserId,
            previousSeenAt: change.goneSince.toISOString(),
          },
          'Meeting hosting moved from a Host who is gone.',
        );
        events.meetingHost(
          change.projectId,
          change.meetingId,
          change.newHostUserId,
        );
      }
    };
    let sweeping = false;
    const timer = setInterval(() => {
      if (sweeping) return;
      sweeping = true;
      closeDisconnectedStays(database, clock())
        .then((changes) => announceStays(events, changes))
        .then(moveHosting)
        .catch(() => app.log.warn('The attendance sweep failed.'))
        .finally(() => {
          sweeping = false;
        });
    }, attendanceSweepIntervalMs);
    timer.unref();
    app.addHook('onClose', async () => clearInterval(timer));
  }
  function authorizeResource(
    resource: 'meeting' | 'participant',
    capability: Capability,
    requireHost = false,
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
      let hostUserId: string | undefined;
      try {
        if (resource === 'meeting') {
          const [row] = await database
            .select({
              projectId: meetings.projectId,
              hostUserId: meetings.hostUserId,
            })
            .from(meetings)
            .where(eq(meetings.id, id));
          projectId = row?.projectId;
          hostUserId = row?.hostUserId;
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
      if (!projectId) return sendMissing(database, reply, id, userId, missing);
      await authorizeProject(
        database,
        request,
        reply,
        projectId,
        capability,
        missing,
      );
      if (!reply.sent && requireHost && hostUserId !== userId)
        return sendOutcome(reply, hostRequired());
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
    options(requireProjectCapability(database, 'meetings.create'), true),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const key = requireKey(request, reply);
      if (!key) return reply;
      const input = readMeetingCreate(request.body);
      if (!input) return badInput(reply);
      const result = await createMeeting(db, projectId, userId, input, key);
      if (result.kind === 'success') events.project(projectId, 'meetings');
      if (result.kind === 'replay') {
        const current = await getMeeting(db, result.body.id, projectId);
        if (!current)
          return sendError(
            reply,
            404,
            meetingMissing.code,
            meetingMissing.message,
          );
        return sendIdempotent(reply, { ...result, body: current });
      }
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

  // Only the Leader, and never while live (FR-048, ADR 043). Approved tasks
  // stay; everything recorded or suggested from the meeting goes.
  app.delete(
    '/api/v1/meetings/:meetingId',
    options(authorizeResource('meeting', 'meetings.delete')),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const result = await deleteMeeting(
        db,
        meetingId(request),
        projectId,
        userId,
      );
      if (result.kind !== 'success') return sendOutcome(reply, result);
      const id = meetingId(request);
      // The signal names the meeting, so a desktop that holds its recording
      // asks about that one meeting and discards its copy (ADR 043).
      events.project(projectId, 'meetings', { meetingId: id });
      events.project(projectId, 'reviews', { reviewers: true });
      if (result.body.tasksChanged) events.project(projectId, 'tasks');
      return reply.code(204).send();
    }),
  );

  app.patch(
    '/api/v1/meetings/:meetingId',
    options(authorizeResource('meeting', 'meetings.read', true), true),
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

  app.put(
    '/api/v1/meetings/:meetingId/host',
    // The store decides who may change the Host: the Host, or a Leader or
    // Co-Leader taking over from a Host who is offline (FEAT-08).
    options(authorizeResource('meeting', 'meetings.read'), true),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const target = fields(request.body, ['userId'])?.userId;
      if (!isUuid(target))
        return badInput(reply, 'Choose a participant to host.');
      const id = meetingId(request);
      const outcome = await transferMeetingHost(
        db,
        id,
        projectId,
        userId,
        target.toLowerCase(),
        clock(),
      );
      if (outcome.kind === 'success') {
        if (outcome.takeover)
          // The history of an emergency takeover: IDs and times only.
          request.log.info(
            {
              event: 'meeting_host_takeover',
              meetingId: id,
              previousHostUserId: outcome.takeover.previousHostUserId,
              newHostUserId: userId,
              previousSeenAt:
                outcome.takeover.previousSeenAt?.toISOString() ?? null,
            },
            'Meeting hosting taken over from an offline Host.',
          );
        events.meetingHost(projectId, id, outcome.body.hostUserId);
      }
      return sendOutcome(reply, outcome);
    }),
  );

  app.put(
    '/api/v1/meetings/:meetingId/recording',
    options(authorizeResource('meeting', 'meetings.read', true), true),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const recording = fields(request.body, ['recording'])?.recording;
      if (typeof recording !== 'boolean') return badInput(reply);
      const id = meetingId(request);
      const outcome = await changeGroupRecording(
        db,
        id,
        projectId,
        userId,
        recording,
      );
      if (outcome.kind === 'success')
        events.project(projectId, 'meetings', { meetingId: id });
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
          panel: true,
        });
      }
      return sendOutcome(reply, outcome);
    }),
  );

  app.delete(
    '/api/v1/meetings/:meetingId/participants/me',
    options(authorizeResource('meeting', 'meetings.join')),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const outcome = await leaveMeeting(
        db,
        meetingId(request),
        projectId,
        userId,
      );
      if (outcome.kind === 'failure') return sendOutcome(reply, outcome);
      if (outcome.body.changed) {
        events.project(projectId, 'attendance', {
          meetingId: meetingId(request),
          panel: true,
        });
      }
      return reply.code(204).send();
    }),
  );

  app.get(
    '/api/v1/meetings/:meetingId/participants',
    options(authorizeResource('meeting', 'meetings.read', true)),
    scoped(async (db, { projectId, userId }, request, reply) => {
      if (!cursors) return unavailable(reply);
      const id = meetingId(request);
      const { encode, decode } = cursors(['attendance', projectId, id]);
      const after = decode(cursor(request));
      if (after === undefined) return badInput(reply, 'Cursor is invalid.');
      const outcome = await db.transaction(async (tx) => {
        const meeting = await lockMeetingHost(
          tx,
          id,
          projectId,
          userId,
          'share',
        );
        if ('kind' in meeting) return meeting;
        const body = await listParticipants(
          tx,
          id,
          projectId,
          after,
          encode,
          clock(),
        );
        return { kind: 'success' as const, status: 200 as const, body };
      });
      return sendOutcome(reply, outcome);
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
            panel: true,
          });
        }
      }
      return sendOutcome(reply, outcome);
    }),
  );

  // The meeting panel (FR-039): every current project member with their
  // attendance, consent, microphone and recorder state. Host and Leader only.
  app.get(
    '/api/v1/meetings/:meetingId/roster',
    options(authorizeResource('meeting', 'meetings.read')),
    scoped(async (db, { projectId, userId }, request, reply) => {
      if (!cursors) return unavailable(reply);
      const id = meetingId(request);
      const { encode, decode } = cursors(['roster', projectId, id]);
      const after = decode(cursor(request));
      if (after === undefined) return badInput(reply, 'Cursor is invalid.');
      const outcome = await db.transaction(async (tx) => {
        const meeting = await lockMeetingPanel(tx, id, projectId, userId);
        if ('kind' in meeting) return meeting;
        const body = await listRoster(
          tx,
          meeting,
          projectId,
          after,
          encode,
          clock(),
        );
        return { kind: 'success' as const, status: 200 as const, body };
      });
      return sendOutcome(reply, outcome);
    }),
  );

  app.put(
    '/api/v1/meetings/:meetingId/participants/me/microphone',
    options(authorizeResource('meeting', 'presence.reportOwn'), true, [
      stampReceipt,
    ]),
    scoped(async (db, { projectId, userId }, request, reply) => {
      const microphone = readMicrophoneReport(request.body);
      if (!microphone) return badInput(reply);
      const id = meetingId(request);
      const outcome = await reportMicrophone(
        db,
        id,
        projectId,
        userId,
        microphone,
        receivedAt.get(request) ?? clock(),
      );
      if (outcome.kind === 'failure') return sendOutcome(reply, outcome);
      // Only a change the panel would show is announced. The repeat report
      // that keeps a state fresh is not.
      if (outcome.body.changed)
        events.project(projectId, 'attendance', {
          meetingId: id,
          panel: true,
        });
      return reply.code(200).send({ microphone: outcome.body.microphone });
    }),
  );
}
