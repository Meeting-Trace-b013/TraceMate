import { eq, inArray, and, isNull } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import {
  meetings,
  participants,
  processingJobs,
  projectMembers,
} from '../../db/schema.js';
import { isProjectRole } from '../projects/capabilities.js';
import type { EventHub, EventSignal, EventTopic } from './hub.js';

export interface ProjectAudience {
  meetingId?: string;
  /** Only the current active Host receives a meeting-sensitive signal. */
  hostOnly?: boolean;
  /**
   * Accounts that hear it whatever their role now is. A member who was just
   * added or whose role just changed needs to hear about their own change.
   */
  alsoUserIds?: readonly string[];
}

/**
 * What the routes call after a change is saved. Every method is fire and
 * forget: it never throws and never delays the response, and a failure only
 * means a client hears about the change at its next reconnect or read.
 */
export interface EventPublisher {
  project(
    projectId: string,
    topic: EventTopic,
    audience?: ProjectAudience,
  ): void;
  /** Tells specific accounts, for example the one that was just added. */
  users(
    userIds: readonly string[],
    topic: EventTopic,
    projectId?: string,
  ): void;
  /** The meeting and project are found from a participant row. */
  participant(participantId: string, topic: EventTopic): void;
  /**
   * Hosting moved to `hostUserId` (ADR 040). Merged Host-only copies still
   * waiting for anyone else are dropped, then the project hears `meetings`.
   */
  meetingHost(projectId: string, meetingId: string, hostUserId: string): void;
  /** The meeting and project are found from a processing job row. */
  job(jobId: string): void;
}

export const noEvents: EventPublisher = {
  project() {},
  users() {},
  participant() {},
  meetingHost() {},
  job() {},
};

/** Topics whose audience is the current Meeting Host alone (ADR 040). */
export const hostOnlyTopics = ['attendance', 'meeting-consent'] as const;

export function createEventPublisher(
  database: ApiDatabase,
  hub: EventHub,
  log: Pick<FastifyBaseLogger, 'warn'>,
): EventPublisher {
  async function recipients(
    projectId: string,
    audience: ProjectAudience,
  ): Promise<string[]> {
    const connected = hub.connectedUserIds();
    const heard = new Set<string>();
    for (const userId of audience.alsoUserIds ?? []) {
      if (connected.has(userId)) heard.add(userId);
    }
    if (audience.hostOnly) {
      if (!audience.meetingId || connected.size === 0) return [];
      const [host] = await database
        .select({ userId: meetings.hostUserId })
        .from(meetings)
        .innerJoin(
          projectMembers,
          and(
            eq(meetings.projectId, projectMembers.projectId),
            eq(meetings.hostUserId, projectMembers.userId),
          ),
        )
        .where(
          and(
            eq(meetings.id, audience.meetingId),
            eq(meetings.projectId, projectId),
            isNull(projectMembers.removedAt),
          ),
        );
      return host && connected.has(host.userId) ? [host.userId] : [];
    }
    if (connected.size > 0) {
      const rows = await database
        .select({
          userId: projectMembers.userId,
          roleKey: projectMembers.roleKey,
        })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            isNull(projectMembers.removedAt),
            inArray(projectMembers.userId, [...connected]),
          ),
        );
      for (const row of rows) {
        if (!isProjectRole(row.roleKey)) continue;
        heard.add(row.userId);
      }
    }
    return [...heard];
  }

  function guarded(work: () => Promise<void>) {
    // Nobody is listening on this instance, so there is nothing to look up.
    if (hub.size === 0) return;
    work().catch(() => {
      log.warn('Could not publish a realtime signal.');
    });
  }

  function projectSignal(
    projectId: string,
    topic: EventTopic,
    audience: ProjectAudience = {},
  ) {
    guarded(async () => {
      const ids = await recipients(projectId, audience);
      const signal: EventSignal = { topic, projectId };
      if (audience.meetingId) signal.meetingId = audience.meetingId;
      hub.publish(ids, signal);
    });
  }

  return {
    project: projectSignal,
    users(userIds, topic, projectId) {
      const signal: EventSignal = { topic };
      if (projectId) signal.projectId = projectId;
      hub.publish(userIds, signal);
    },
    participant(participantId, topic) {
      guarded(async () => {
        const [row] = await database
          .select({
            projectId: participants.projectId,
            meetingId: participants.meetingId,
          })
          .from(participants)
          .where(eq(participants.id, participantId));
        if (!row) return;
        const ids = await recipients(row.projectId, {
          meetingId: row.meetingId,
          hostOnly: (hostOnlyTopics as readonly EventTopic[]).includes(topic),
        });
        hub.publish(ids, {
          topic,
          projectId: row.projectId,
          meetingId: row.meetingId,
        });
      });
    },
    meetingHost(projectId, meetingId, hostUserId) {
      const keep = new Set([hostUserId]);
      for (const topic of hostOnlyTopics) {
        hub.discard({ topic, projectId, meetingId }, keep);
      }
      projectSignal(projectId, 'meetings', { meetingId });
    },
    job(jobId) {
      guarded(async () => {
        const [row] = await database
          .select({
            projectId: meetings.projectId,
            meetingId: processingJobs.meetingId,
          })
          .from(processingJobs)
          .innerJoin(meetings, eq(meetings.id, processingJobs.meetingId))
          .where(eq(processingJobs.id, jobId));
        if (!row) return;
        const ids = await recipients(row.projectId, {});
        hub.publish(ids, {
          topic: 'processing',
          projectId: row.projectId,
          meetingId: row.meetingId,
        });
      });
    },
  };
}
