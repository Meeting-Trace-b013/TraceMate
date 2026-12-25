/**
 * Automatic Host change (FR-048). When no TraceMate of a live meeting's Host
 * has reported for `hostGoneAfterMs`, hosting moves to someone who is in the
 * meeting and connected: the Leader first, then a Co-Leader, then a Member,
 * and within a role whoever joined first. As with a takeover (FR-045) only
 * the Host field changes, so recording, attendance and consent go on as they
 * were. With nobody to move to, the Host stays and the next check asks again.
 */
import { appStaleAfterMs, hostGoneAfterMs } from '@tracemate/contracts';
import { eq, sql, type SQL } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  appPresence,
  attendanceIntervals,
  meetings,
  participants,
  projectMembers,
  projects,
} from '../../db/schema.js';
import { meetingScope } from './authorization.js';

/** With no report from anyone for this long, the server may be cut off. */
const nobodyReportsMs = 30_000;

/** A Host change that committed, for the signal and the history log. */
export interface HostChange {
  projectId: string;
  meetingId: string;
  previousHostUserId: string;
  newHostUserId: string;
  /** The Host's last report, or when they signed out of their last device. */
  goneSince: Date;
}

/**
 * Live meetings whose Host is gone at `nowMs`, each with the person hosting
 * moves to. A Host with neither a report nor a disconnected stay, such as
 * one on an older desktop, is unknown rather than gone.
 */
async function dueChanges(
  database: Pick<ApiDatabase, 'execute'>,
  nowMs: number,
  only: SQL = sql`true`,
): Promise<HostChange[]> {
  const result = await database.execute<{
    project_id: string;
    meeting_id: string;
    host_user_id: string;
    next_user_id: string;
    gone_since: number;
  }>(sql`
    select m.project_id, m.id as meeting_id, m.host_user_id,
      next.user_id as next_user_id,
      extract(epoch from gone.since)::double precision * 1000 as gone_since
    from ${meetings} as m
    cross join lateral (
      select greatest(
        (select max(seen.seen_at) from ${appPresence} as seen
          where seen.user_id = m.host_user_id),
        (select max(stay.left_at) from ${attendanceIntervals} as stay
          join ${participants} as p on p.id = stay.participant_id
          where p.meeting_id = m.id and p.user_id = m.host_user_id
            and stay.leave_reason = 'disconnected')
      ) as since
    ) as gone
    cross join lateral (
      select p.user_id
      from ${participants} as p
      join ${projectMembers} as member on member.project_id = m.project_id
        and member.user_id = p.user_id and member.removed_at is null
      join ${attendanceIntervals} as stay on stay.participant_id = p.id
        and stay.left_at is null
      where p.meeting_id = m.id and p.user_id <> m.host_user_id
        and exists (
          select 1 from ${appPresence} as seen
          where seen.user_id = p.user_id
            and seen.seen_at >= ${new Date(nowMs - appStaleAfterMs)}
        )
      order by case member.role_key
          when 'leader' then 0 when 'co_leader' then 1 else 2 end,
        stay.joined_at, p.user_id
      limit 1
    ) as next
    where m.status = 'in_progress'
      and gone.since <= ${new Date(nowMs - hostGoneAfterMs)}
      and ${only}
    order by m.id`);
  return result.rows.map((row) => ({
    projectId: row.project_id,
    meetingId: row.meeting_id,
    previousHostUserId: row.host_user_id,
    newHostUserId: row.next_user_id,
    goneSince: new Date(row.gone_since),
  }));
}

/** Moves hosting in every live meeting whose Host is gone at `nowMs`. */
export async function replaceGoneHosts(
  database: ApiDatabase,
  nowMs: number,
  onFailure: () => void = () => undefined,
): Promise<HostChange[]> {
  const changes: HostChange[] = [];
  for (const due of await dueChanges(database, nowMs)) {
    try {
      const change = await database.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
        // The project first, then the meeting, as a transfer, a role change
        // and a removal lock them. A busy project is left for the next check.
        const [project] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.id, due.projectId))
          .for('update', { skipLocked: true });
        if (!project) return undefined;
        const scope = meetingScope(due.meetingId, due.projectId);
        await tx
          .select({ id: meetings.id })
          .from(meetings)
          .where(scope)
          .for('update');
        // Decided again under the locks: the Host may be back, the meeting
        // over, or the next person gone.
        const [current] = await dueChanges(
          tx,
          nowMs,
          sql`m.id = ${due.meetingId}`,
        );
        if (!current) return undefined;
        await tx
          .update(meetings)
          .set({ hostUserId: current.newHostUserId })
          .where(scope);
        return current;
      });
      if (change) changes.push(change);
    } catch {
      // One meeting never holds up the others. The next check tries again.
      onFailure();
    }
  }
  return changes;
}

/**
 * Whether silence can be trusted. After the API starts, or after a stretch in
 * which no TraceMate at all reached it, everyone looks gone although only the
 * server or its connection was. Hosts then get `hostGoneAfterMs` to report.
 */
export function createReportWatch(startedMs: number) {
  let lastReportMs = startedMs;
  let steadySinceMs = startedMs;
  return {
    reported(nowMs: number) {
      if (nowMs - lastReportMs > nobodyReportsMs) steadySinceMs = nowMs;
      lastReportMs = nowMs;
    },
    steady: (nowMs: number) =>
      nowMs - steadySinceMs >= hostGoneAfterMs &&
      // Nobody is reporting right now, so the server may be the one cut off.
      nowMs - lastReportMs <= nobodyReportsMs,
  };
}
