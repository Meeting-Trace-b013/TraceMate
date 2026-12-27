import { eq, inArray, and, isNull, notExists, or } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { ApiDatabase } from '../../db/connection.js';
import {
  meetings,
  participants,
  processingJobs,
  projectMembers,
} from '../../db/schema.js';
import { hasCapability, isProjectRole } from '../projects/capabilities.js';
import type { EventHub, EventSignal, EventTopic } from './hub.js';

export interface ProjectAudience {
  meetingId?: string;
  /**
   * Only the meeting panel's readers receive a meeting-sensitive signal: the
   * current active Host and the project's active Leader and Co-Leaders
   * (FR-039).
   */
  panel?: boolean;
  /**
   * Only the project's reviewers receive it: the Leader, every Co-Leader and
   * each Member with a review grant (FR-015). Pending and rejected AI
   * suggestions are not for anyone else.
   */
  reviewers?: boolean;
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
  /**
   * An account's recording consent changed. The panel of every live meeting
   * in the person's projects that they have not joined hears
   * `meeting-consent` (FR-039). A joined meeting hears it from its own
   * meeting record, through `participant`, so it is not sent twice.
   */
  accountConsent(userId: string): void;
  /**
   * The meeting and project are found from a processing job row. Reviewers
   * also hear `reviews`, as a job that moves on may have sealed suggestions.
   */
  job(jobId: string): void;
}

export const noEvents: EventPublisher = {
  project() {},
  users() {},
  participant() {},
  meetingHost() {},
  accountConsent() {},
  job() {},
};

/**
 * Topics whose audience is the meeting panel's readers: the current Meeting
 * Host and the project Leader and Co-Leaders (ADR 040, FR-039).
 */
export const panelTopics = ['attendance', 'meeting-consent'] as const;

export function createEventPublisher(
  database: ApiDatabase,
  hub: EventHub,
  log: Pick<FastifyBaseLogger, 'warn'>,
): EventPublisher {
  /** The active Host and the active Leader and Co-Leaders of one meeting's project. */
  async function panelReaders(
    projectId: string,
    meetingId: string,
  ): Promise<string[]> {
    const rows = await database
      .select({
        userId: projectMembers.userId,
        roleKey: projectMembers.roleKey,
        hostUserId: meetings.hostUserId,
      })
      .from(meetings)
      .innerJoin(
        projectMembers,
        eq(meetings.projectId, projectMembers.projectId),
      )
      .where(
        and(
          eq(meetings.id, meetingId),
          eq(meetings.projectId, projectId),
          isNull(projectMembers.removedAt),
          or(
            eq(projectMembers.userId, meetings.hostUserId),
            inArray(projectMembers.roleKey, ['leader', 'co_leader']),
          ),
        ),
      );
    return [...new Set(rows.map((row) => row.userId))];
  }

  async function recipients(
    projectId: string,
    audience: ProjectAudience,
  ): Promise<string[]> {
    const connected = hub.connectedUserIds();
    const heard = new Set<string>();
    for (const userId of audience.alsoUserIds ?? []) {
      if (connected.has(userId)) heard.add(userId);
    }
    if (audience.panel) {
      if (!audience.meetingId || connected.size === 0) return [];
      for (const userId of await panelReaders(projectId, audience.meetingId))
        if (connected.has(userId)) heard.add(userId);
      return [...heard];
    }
    if (connected.size > 0) {
      const rows = await database
        .select({
          userId: projectMembers.userId,
          roleKey: projectMembers.roleKey,
          canReview: projectMembers.canReview,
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
        if (
          audience.reviewers &&
          !hasCapability(row.roleKey, 'reviews.read', row.canReview)
        )
          continue;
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
          panel: (panelTopics as readonly EventTopic[]).includes(topic),
        });
        hub.publish(ids, {
          topic,
          projectId: row.projectId,
          meetingId: row.meetingId,
        });
      });
    },
    meetingHost(projectId, meetingId, hostUserId) {
      guarded(async () => {
        // The Leader and Co-Leaders keep the panel, so only the previous Host's merged
        // copies are dropped.
        const keep = new Set([
          hostUserId,
          ...(await panelReaders(projectId, meetingId)),
        ]);
        for (const topic of panelTopics) {
          hub.discard({ topic, projectId, meetingId }, keep);
        }
      });
      projectSignal(projectId, 'meetings', { meetingId });
    },
    accountConsent(userId) {
      guarded(async () => {
        const live = await database
          .select({ projectId: meetings.projectId, meetingId: meetings.id })
          .from(meetings)
          .innerJoin(
            projectMembers,
            eq(meetings.projectId, projectMembers.projectId),
          )
          .where(
            and(
              eq(projectMembers.userId, userId),
              isNull(projectMembers.removedAt),
              eq(meetings.status, 'in_progress'),
              notExists(
                database
                  .select({ id: participants.id })
                  .from(participants)
                  .where(
                    and(
                      eq(participants.meetingId, meetings.id),
                      eq(participants.userId, userId),
                    ),
                  ),
              ),
            ),
          );
        for (const { projectId, meetingId } of live) {
          const ids = await recipients(projectId, { meetingId, panel: true });
          hub.publish(ids, { topic: 'meeting-consent', projectId, meetingId });
        }
      });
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
        // A job that moves on may have sealed new suggestions for review.
        const reviewers = await recipients(row.projectId, { reviewers: true });
        hub.publish(reviewers, { topic: 'reviews', projectId: row.projectId });
      });
    },
  };
}
