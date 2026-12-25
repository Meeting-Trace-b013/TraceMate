/**
 * App presence (FEAT-08). Each signed-in TraceMate reports that it is running
 * every `appPresenceIntervalMs`, under a random device ID it picks at launch,
 * and signing out removes that one report. The API keeps only the last report
 * time per device, stamped with its own clock, and never returns it. An
 * account is online while any of its devices reported within
 * `appStaleAfterMs`: the meeting panel shows that, and an emergency Host
 * takeover is allowed only for a Host who is not online.
 */
import { appStaleAfterMs } from '@tracemate/contracts';
import { and, eq, gte, inArray, lt, max } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import { appPresence } from '../../db/schema.js';
import { noEvents, type EventPublisher } from '../events/publisher.js';
import { isUuid, sendError } from '../projects/authorization.js';
import {
  closeDisconnectedStays,
  closeSignedOutStays,
  type AttendanceChange,
} from './attendance.js';

type Reader = Pick<ApiDatabase, 'select' | 'selectDistinct'>;

/** The oldest report that still counts at `nowMs`: one at the limit does. */
const onlineSince = (nowMs: number, withinMs = appStaleAfterMs) =>
  new Date(nowMs - withinMs);

/**
 * The accounts among `userIds` with a running TraceMate at `nowMs`: one that
 * reported within `withinMs`.
 */
export async function readOnline(
  database: Reader,
  userIds: readonly string[],
  nowMs: number,
  withinMs = appStaleAfterMs,
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await database
    .selectDistinct({ userId: appPresence.userId })
    .from(appPresence)
    .where(
      and(
        inArray(appPresence.userId, [...userIds]),
        gte(appPresence.seenAt, onlineSince(nowMs, withinMs)),
      ),
    );
  return new Set(rows.map((row) => row.userId));
}

/** The latest report of an account, online or not, for the history log. */
export async function readLastSeen(
  database: Reader,
  userId: string,
): Promise<Date | null> {
  const [row] = await database
    .select({ seenAt: max(appPresence.seenAt) })
    .from(appPresence)
    .where(eq(appPresence.userId, userId));
  return row?.seenAt ?? null;
}

const refused = 'Send no body, to the path of a device ID.';

/**
 * Tells the panel of each meeting whose attendance changed, and the account
 * itself, so its open meeting room sees that it is no longer present and
 * joins again (FEAT-09).
 */
export function announceStays(
  events: EventPublisher,
  changes: readonly AttendanceChange[],
  userId?: string,
): void {
  for (const { projectId, meetingId } of changes) {
    events.project(projectId, 'attendance', {
      meetingId,
      panel: true,
      ...(userId && { alsoUserIds: [userId] }),
    });
  }
}

export function registerAppPresence(
  app: FastifyInstance,
  database: ApiDatabase | null,
  clock: () => number,
  events: EventPublisher = noEvents,
  onReport: (nowMs: number) => void = () => undefined,
): void {
  const options = {
    // The report has no body. Anything sent is refused before it is read.
    bodyLimit: 64,
    onRequest: [
      async (_request: FastifyRequest, reply: FastifyReply) => {
        reply.header('cache-control', 'no-store');
      },
      app.authenticate,
    ],
    errorHandler: (
      error: Error & { statusCode?: number },
      request: FastifyRequest,
      reply: FastifyReply,
    ) => {
      if (error.statusCode === 400 || error.statusCode === 415)
        return sendError(reply, 400, 'invalid_input', refused);
      if (error.statusCode === 413)
        return sendError(reply, 413, 'body_too_large', refused);
      request.log.error('App presence request failed.');
      return sendError(
        reply,
        500,
        'unexpected_error',
        'An unexpected error occurred.',
      );
    },
  };

  /** The account and device of a valid report, or the refusal already sent. */
  function accept(request: FastifyRequest, reply: FastifyReply) {
    if (!database || !request.identity) {
      sendError(
        reply,
        503,
        'presence_unavailable',
        'App presence is unavailable.',
      );
      return undefined;
    }
    const { deviceId } = request.params as { deviceId?: unknown };
    if (
      !isUuid(deviceId) ||
      (request.body !== undefined && request.body !== null)
    ) {
      sendError(reply, 400, 'invalid_input', refused);
      return undefined;
    }
    return {
      database,
      userId: request.identity.user.id,
      deviceId: deviceId.toLowerCase(),
    };
  }

  const path = '/api/v1/users/me/presence/:deviceId';

  app.put(path, options, async (request, reply) => {
    const accepted = accept(request, reply);
    if (!accepted) return reply;
    const nowMs = clock();
    onReport(nowMs);
    const seenAt = new Date(nowMs);
    const changes = await accepted.database.transaction(async (tx) => {
      // Every run of this account had gone quiet, so it was disconnected
      // from its meetings since its last report. Close those stays there,
      // before the report below makes it online again (FEAT-09).
      const closed = await closeDisconnectedStays(tx, nowMs, accepted.userId);
      await tx
        .insert(appPresence)
        .values({
          userId: accepted.userId,
          deviceId: accepted.deviceId,
          seenAt,
        })
        .onConflictDoUpdate({
          target: [appPresence.userId, appPresence.deviceId],
          set: { seenAt },
        });
      // Runs that ended without signing out no longer count. Removing them
      // keeps an account to the runs it has now.
      await tx
        .delete(appPresence)
        .where(
          and(
            eq(appPresence.userId, accepted.userId),
            lt(appPresence.seenAt, onlineSince(nowMs)),
          ),
        );
      return closed;
    });
    announceStays(events, changes, accepted.userId);
    return reply.code(204).send();
  });

  app.delete(path, options, async (request, reply) => {
    const accepted = accept(request, reply);
    if (!accepted) return reply;
    const nowMs = clock();
    const changes = await accepted.database.transaction(async (tx) => {
      await tx
        .delete(appPresence)
        .where(
          and(
            eq(appPresence.userId, accepted.userId),
            eq(appPresence.deviceId, accepted.deviceId),
          ),
        );
      // Signing out of the last running TraceMate leaves its meetings now.
      return closeSignedOutStays(tx, accepted.userId, nowMs);
    });
    announceStays(events, changes, accepted.userId);
    return reply.code(204).send();
  });
}
