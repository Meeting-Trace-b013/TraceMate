/**
 * Stays in a live meeting (FEAT-09). Each join opens a stay and each leave
 * closes it, so attendance keeps every join and leave. A stay closes for one
 * of three reasons: the person chose Leave, no TraceMate of theirs reported
 * for `appStaleAfterMs` (disconnected), or the meeting ended. Only Leave is
 * the person's choice: a disconnected desktop that comes back joins again by
 * itself, and its recording goes on.
 */
import {
  appStaleAfterMs,
  attendanceIntervalLimit,
  type AttendanceInterval,
  type AttendanceLeaveReason,
} from '@tracemate/contracts';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  appPresence,
  attendanceIntervals,
  meetings,
  participants,
} from '../../db/schema.js';
import type { Transaction } from '../idempotency.js';

type Reader = Pick<ApiDatabase, 'select'>;
type Writer = Pick<ApiDatabase, 'insert' | 'update' | 'select' | 'execute'>;

/** A live meeting whose attendance changed, for the signal after commit. */
export interface AttendanceChange {
  projectId: string;
  meetingId: string;
}

/** Opens a stay unless one is open already. True when it opened one. */
export async function openStay(
  tx: Pick<Transaction, 'insert'>,
  participantId: string,
): Promise<boolean> {
  const rows = await tx
    .insert(attendanceIntervals)
    .values({ participantId, joinedAt: sql`clock_timestamp()` })
    // The one-open-stay index makes a second open stay a no-op.
    .onConflictDoNothing()
    .returning({ id: attendanceIntervals.id });
  return rows.length > 0;
}

/**
 * Closes the open stay, at `at` or now, never before it began. True when a
 * stay was open.
 */
export async function closeStay(
  tx: Pick<Transaction, 'update'>,
  participantId: string,
  reason: AttendanceLeaveReason,
  at?: Date,
): Promise<boolean> {
  const leftAt = at ?? sql`clock_timestamp()`;
  const rows = await tx
    .update(attendanceIntervals)
    .set({
      leftAt: sql`greatest(${leftAt}, ${attendanceIntervals.joinedAt})`,
      leaveReason: reason,
    })
    .where(
      and(
        eq(attendanceIntervals.participantId, participantId),
        isNull(attendanceIntervals.leftAt),
      ),
    )
    .returning({ id: attendanceIntervals.id });
  return rows.length > 0;
}

/** The meeting end closes every stay still open in it. */
export async function closeMeetingStays(
  tx: Pick<Transaction, 'update' | 'select'>,
  meetingId: string,
  endedAt: Date,
): Promise<void> {
  await tx
    .update(attendanceIntervals)
    .set({
      leftAt: sql`greatest(${endedAt}, ${attendanceIntervals.joinedAt})`,
      leaveReason: 'meeting_ended',
    })
    .where(
      and(
        isNull(attendanceIntervals.leftAt),
        inArray(
          attendanceIntervals.participantId,
          tx
            .select({ id: participants.id })
            .from(participants)
            .where(eq(participants.meetingId, meetingId)),
        ),
      ),
    );
}

/** The latest stays of each attendance, oldest first. */
export async function readStays(
  database: Reader,
  participantIds: readonly string[],
): Promise<Map<string, AttendanceInterval[]>> {
  const stays = new Map<string, AttendanceInterval[]>();
  if (participantIds.length === 0) return stays;
  const latest = database
    .select({
      participantId: attendanceIntervals.participantId,
      joinedAt: attendanceIntervals.joinedAt,
      leftAt: attendanceIntervals.leftAt,
      leaveReason: attendanceIntervals.leaveReason,
      id: attendanceIntervals.id,
      rank: sql<number>`row_number() over (
        partition by ${attendanceIntervals.participantId}
        order by ${attendanceIntervals.joinedAt} desc, ${attendanceIntervals.id} desc
      )`.as('rank'),
    })
    .from(attendanceIntervals)
    .where(inArray(attendanceIntervals.participantId, [...participantIds]))
    .as('latest');
  const rows = await database
    .select()
    .from(latest)
    .where(sql`${latest.rank} <= ${attendanceIntervalLimit}`)
    .orderBy(latest.participantId, latest.joinedAt, latest.id);
  for (const row of rows) {
    const list = stays.get(row.participantId) ?? [];
    list.push({
      joinedAt: row.joinedAt.toISOString(),
      leftAt: row.leftAt?.toISOString() ?? null,
      leaveReason: row.leaveReason,
    });
    stays.set(row.participantId, list);
  }
  return stays;
}

/** The latest stay of one attendance, or undefined before any join. */
export async function latestStay(database: Reader, participantId: string) {
  const [row] = await database
    .select({
      leftAt: attendanceIntervals.leftAt,
      leaveReason: attendanceIntervals.leaveReason,
    })
    .from(attendanceIntervals)
    .where(eq(attendanceIntervals.participantId, participantId))
    .orderBy(desc(attendanceIntervals.joinedAt), desc(attendanceIntervals.id))
    .limit(1);
  return row;
}

/** Present means the latest stay is open. */
export function isPresent(stays: readonly AttendanceInterval[] | undefined) {
  const latest = stays?.at(-1);
  return latest !== undefined && latest.leftAt === null;
}

/**
 * Closes the open stays in live meetings of accounts whose TraceMate runs
 * have all gone quiet: each has reported before, and none within
 * `appStaleAfterMs` of `nowMs`. A stay closes at the last report, so the
 * timeline shows when the app was last seen. An account that never reported
 * is left as it is, since nothing says its app stopped. `userId` limits the
 * sweep to one account, for the report that brings it back. Returns the
 * meetings whose attendance changed.
 */
export async function closeDisconnectedStays(
  tx: Writer,
  nowMs: number,
  userId?: string,
): Promise<AttendanceChange[]> {
  const onlineSince = new Date(nowMs - appStaleAfterMs);
  const result = await tx.execute<{ project_id: string; meeting_id: string }>(
    sql`
    with quiet as (
      select ${appPresence.userId} as user_id, max(${appPresence.seenAt}) as seen_at
      from ${appPresence}
      ${userId ? sql`where ${appPresence.userId} = ${userId}` : sql``}
      group by ${appPresence.userId}
      having max(${appPresence.seenAt}) < ${onlineSince}
    ),
    closed as (
      update ${attendanceIntervals} as stay
      set left_at = greatest(quiet.seen_at, stay.joined_at),
          leave_reason = 'disconnected'
      from ${participants} as p
      join ${meetings} as m on m.id = p.meeting_id
      join quiet on quiet.user_id = p.user_id
      where stay.participant_id = p.id
        and stay.left_at is null
        and m.status = 'in_progress'
      returning p.project_id, p.meeting_id
    )
    select distinct project_id, meeting_id from closed`,
  );
  return result.rows.map((row) => ({
    projectId: row.project_id,
    meetingId: row.meeting_id,
  }));
}

/**
 * The account signed out on its last running TraceMate, so its stays in
 * live meetings close at once instead of after the stale limit.
 */
export async function closeSignedOutStays(
  tx: Writer,
  userId: string,
  nowMs: number,
): Promise<AttendanceChange[]> {
  const onlineSince = new Date(nowMs - appStaleAfterMs);
  const result = await tx.execute<{ project_id: string; meeting_id: string }>(
    sql`
    with closed as (
      update ${attendanceIntervals} as stay
      set left_at = greatest(clock_timestamp(), stay.joined_at),
          leave_reason = 'disconnected'
      from ${participants} as p
      join ${meetings} as m on m.id = p.meeting_id
      where stay.participant_id = p.id
        and p.user_id = ${userId}
        and stay.left_at is null
        and m.status = 'in_progress'
        and not exists (
          select 1 from ${appPresence}
          where ${appPresence.userId} = ${userId}
            and ${appPresence.seenAt} >= ${onlineSince}
        )
      returning p.project_id, p.meeting_id
    )
    select distinct project_id, meeting_id from closed`,
  );
  return result.rows.map((row) => ({
    projectId: row.project_id,
    meetingId: row.meeting_id,
  }));
}
