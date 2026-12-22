import type {
  ConferenceApp,
  Meeting,
  MeetingCreate,
  MeetingParticipant,
  MeetingTransition,
  OwnAttendance,
  OwnParticipant,
} from '@tracemate/contracts';
import { and, asc, eq, gt, max, ne, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  consentRecords,
  meetings,
  meetingRecordingWindows,
  participants,
  recorderPresence,
  users,
} from '../../db/schema.js';
import { accountMayRecord, grantAttendance } from '../consent/store.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Outcome,
} from '../idempotency.js';
import { lockProjectForCapability } from '../projects/store.js';
import { pageSize } from '../projects/inputs.js';
import { derivePresence, readPresence } from './presence.js';
import {
  lockMeetingHost,
  meetingScope,
  readActiveMember,
} from './authorization.js';

export { meetingScope } from './authorization.js';

export const meetingMissing = {
  code: 'meeting_not_found',
  message: 'Meeting not found.',
};
export const participantMissing = {
  code: 'participant_not_found',
  message: 'Participant not found.',
};

function toMeeting(row: typeof meetings.$inferSelect): Meeting {
  return {
    ...row,
    recordingStartedAt: row.recordingStartedAt?.toISOString() ?? null,
    startsAt: row.startsAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
  };
}

function toParticipant(
  row: typeof participants.$inferSelect,
  displayName: string,
  presence: typeof recorderPresence.$inferSelect | null,
  nowMs: number,
): MeetingParticipant {
  return {
    id: row.id,
    meetingId: row.meetingId,
    userId: row.userId,
    displayName,
    joinedAt: row.joinedAt.toISOString(),
    conferenceApp: row.conferenceApp,
    consentState: row.consentState,
    recorderPresence: derivePresence(presence, nowMs),
  };
}

/**
 * The consent record of the grant that opened the attendance's current window,
 * which the person's desktop names when it opens a recording session (ADR 037).
 */
async function currentGrantId(
  database: Pick<ApiDatabase, 'select'>,
  row: typeof participants.$inferSelect,
): Promise<string | null> {
  if (row.consentState !== 'granted') return null;
  // The first grant after the latest decline or withdrawal opened the window.
  // A later grant inside an open window (a newer notice accepted in the
  // meeting before FEAT-03) opened none, and the recording names the opener.
  const [closed] = await database
    .select({ eventNumber: max(consentRecords.eventNumber) })
    .from(consentRecords)
    .where(
      and(
        eq(consentRecords.participantId, row.id),
        ne(consentRecords.decision, 'granted'),
      ),
    );
  const [grant] = await database
    .select({ id: consentRecords.id })
    .from(consentRecords)
    .where(
      and(
        eq(consentRecords.participantId, row.id),
        eq(consentRecords.decision, 'granted'),
        gt(consentRecords.eventNumber, closed?.eventNumber ?? 0),
      ),
    )
    .orderBy(asc(consentRecords.eventNumber))
    .limit(1);
  return grant?.id ?? null;
}

const missingMeeting = () =>
  failure(404, meetingMissing.code, meetingMissing.message);
const notLive = () =>
  failure(409, 'meeting_not_live', 'The meeting must be live for this action.');

export async function getMeeting(
  database: ApiDatabase,
  id: string,
  projectId: string,
) {
  const [row] = await database
    .select()
    .from(meetings)
    .where(meetingScope(id, projectId));
  return row ? toMeeting(row) : undefined;
}

export async function getOwnAttendance(
  database: ApiDatabase,
  id: string,
  projectId: string,
  userId: string,
  nowMs: number,
): Promise<OwnAttendance | undefined> {
  const [row] = await database
    .select({
      meetingStatus: meetings.status,
      recordingStartedAt: meetings.recordingStartedAt,
      meetingEndedAt: meetings.endedAt,
      participant: participants,
      displayName: users.displayName,
      presence: recorderPresence,
    })
    .from(meetings)
    .leftJoin(
      participants,
      and(
        eq(participants.meetingId, meetings.id),
        eq(participants.projectId, meetings.projectId),
        eq(participants.userId, userId),
      ),
    )
    .leftJoin(users, eq(users.id, participants.userId))
    .leftJoin(
      recorderPresence,
      eq(recorderPresence.participantId, participants.id),
    )
    .where(meetingScope(id, projectId));
  if (!row) return undefined;
  return {
    meetingStatus: row.meetingStatus,
    recordingStartedAt: row.recordingStartedAt?.toISOString() ?? null,
    meetingEndedAt: row.meetingEndedAt?.toISOString() ?? null,
    participant:
      row.participant && row.displayName !== null
        ? {
            ...toParticipant(
              row.participant,
              row.displayName,
              row.presence,
              nowMs,
            ),
            consentId: await currentGrantId(database, row.participant),
          }
        : null,
  };
}

export async function listMeetings(
  database: ApiDatabase,
  projectId: string,
  after: string | null,
  encodeNext: (id: string) => string,
) {
  const rows = await database
    .select()
    .from(meetings)
    .where(
      and(
        eq(meetings.projectId, projectId),
        after ? gt(meetings.id, after) : undefined,
      ),
    )
    .orderBy(asc(meetings.id))
    .limit(pageSize + 1);
  const items = rows.slice(0, pageSize).map(toMeeting);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > pageSize && last ? encodeNext(last.id) : null,
  };
}

export function createMeeting(
  database: ApiDatabase,
  projectId: string,
  actorId: string,
  input: MeetingCreate,
  key: string,
) {
  return runIdempotent<Meeting>(
    database,
    {
      actorId,
      operation: 'createMeeting',
      resource: projectId,
      key,
      digest: digestRequest(input),
    },
    async (tx) => {
      const startsAt = new Date(input.startsAt);
      const [existing] = await tx
        .select()
        .from(meetings)
        .where(
          and(
            eq(meetings.projectId, projectId),
            eq(meetings.title, input.title),
            eq(meetings.startsAt, startsAt),
            ne(meetings.status, 'ended'),
          ),
        )
        .orderBy(asc(meetings.id))
        .limit(1);
      if (existing) {
        if (existing.hostUserId === actorId)
          return { kind: 'success', status: 200, body: toMeeting(existing) };
        return failure(
          409,
          'meeting_already_exists',
          'Another meeting already has this name and time.',
        );
      }
      const [row] = await tx
        .insert(meetings)
        .values({
          projectId,
          title: input.title,
          hostUserId: actorId,
          startsAt,
        })
        .returning();
      if (!row) throw new Error('Meeting insert returned no row.');
      return { kind: 'success', status: 201, body: toMeeting(row) };
    },
    async (tx) => {
      const denied = await lockProjectForCapability(
        tx,
        projectId,
        actorId,
        'meetings.create',
      );
      return denied;
    },
  );
}

export function transitionMeeting(
  database: ApiDatabase,
  id: string,
  projectId: string,
  userId: string,
  target: MeetingTransition['status'],
): Promise<Outcome<Meeting>> {
  return database.transaction(async (tx) => {
    const current = await lockMeetingHost(tx, id, projectId, userId);
    if ('kind' in current) return current;
    const predicate = meetingScope(id, projectId);
    if (current.status === target)
      return { kind: 'success', status: 200, body: toMeeting(current) };
    const previous = target === 'in_progress' ? 'scheduled' : 'in_progress';
    if (current.status !== previous)
      return failure(
        409,
        'invalid_meeting_transition',
        'The requested meeting transition is not allowed.',
      );

    const times =
      target === 'in_progress'
        ? { startedAt: sql`clock_timestamp()` }
        : {
            endedAt: sql`greatest(clock_timestamp(), ${meetings.startedAt}, ${meetings.recordingStartedAt})`,
            recordingStartedAt: null,
          };
    const [updated] = await tx
      .update(meetings)
      .set({ status: target, ...times })
      .where(predicate)
      .returning();
    if (!updated) throw new Error('Locked meeting was not updated.');
    if (updated.endedAt) {
      await tx
        .update(meetingRecordingWindows)
        .set({ stoppedAt: updated.endedAt })
        .where(
          and(
            eq(meetingRecordingWindows.meetingId, id),
            sql`${meetingRecordingWindows.stoppedAt} IS NULL`,
          ),
        );
    }
    return { kind: 'success', status: 200, body: toMeeting(updated) };
  });
}

/**
 * Joins a meeting, or returns the attendance that already exists. In a live
 * meeting an account that may record is granted from its own consent, as the
 * account, in the same transaction (ADR 037): joining never asks for consent.
 * Locks follow the ADR 037 order, the account row first, so a withdrawal or a
 * grant made at the same moment is ordered before or after the join, never
 * between its read of the account and its write.
 */
export function joinMeeting(
  database: ApiDatabase,
  meetingId: string,
  projectId: string,
  userId: string,
  conferenceApp: ConferenceApp,
  nowMs: number,
): Promise<Outcome<OwnParticipant>> {
  return database.transaction(async (tx) => {
    const [account] = await tx
      .select({ displayName: users.displayName })
      .from(users)
      .where(eq(users.id, userId))
      .for('share');
    // The authentication hook already found this account.
    const displayName = account?.displayName ?? '';
    const [meeting] = await tx
      .select({ status: meetings.status })
      .from(meetings)
      .where(meetingScope(meetingId, projectId))
      .for('share');
    if (!meeting || !(await readActiveMember(tx, projectId, userId)))
      return missingMeeting();

    const scope = and(
      eq(participants.meetingId, meetingId),
      eq(participants.userId, userId),
    );
    const live = meeting.status === 'in_progress';
    let row: typeof participants.$inferSelect | undefined;
    let status: 200 | 201 = 200;
    if (live) {
      [row] = await tx
        .insert(participants)
        .values({
          meetingId,
          projectId,
          userId,
          conferenceApp,
          joinedAt: sql`clock_timestamp()`,
        })
        .onConflictDoNothing({
          target: [participants.meetingId, participants.userId],
        })
        .returning();
      if (row) status = 201;
    }
    row ??= live
      ? (await tx.select().from(participants).where(scope).for('update'))[0]
      : (await tx.select().from(participants).where(scope))[0];
    if (!row) return notLive();
    if (live && (await accountMayRecord(tx, userId))) {
      if (await grantAttendance(tx, row)) {
        [row] = await tx
          .select()
          .from(participants)
          .where(eq(participants.id, row.id));
        if (!row) throw new Error('Granted attendance was not found.');
      }
    }
    const presence =
      status === 201 ? null : await readPresence(tx, row.id, nowMs);
    return {
      kind: 'success',
      status,
      body: {
        ...toParticipant(row, displayName, null, nowMs),
        recorderPresence: presence,
        consentId: await currentGrantId(tx, row),
      },
    };
  });
}

export async function listParticipants(
  database: Pick<ApiDatabase, 'select'>,
  meetingId: string,
  projectId: string,
  after: string | null,
  encodeNext: (id: string) => string,
  nowMs: number,
) {
  const rows = await database
    .select({
      participant: participants,
      displayName: users.displayName,
      presence: recorderPresence,
    })
    .from(participants)
    .innerJoin(users, eq(users.id, participants.userId))
    .leftJoin(
      recorderPresence,
      eq(recorderPresence.participantId, participants.id),
    )
    .where(
      and(
        eq(participants.meetingId, meetingId),
        eq(participants.projectId, projectId),
        after ? gt(participants.id, after) : undefined,
      ),
    )
    .orderBy(asc(participants.id))
    .limit(pageSize + 1);
  const items = rows
    .slice(0, pageSize)
    .map((row) =>
      toParticipant(row.participant, row.displayName, row.presence, nowMs),
    );
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > pageSize && last ? encodeNext(last.id) : null,
  };
}

/** Transfers to a current project member with attendance in this meeting. */
export function transferMeetingHost(
  database: ApiDatabase,
  id: string,
  projectId: string,
  userId: string,
  target: string,
): Promise<Outcome<Meeting>> {
  return database.transaction(async (tx) => {
    // Order with a removal, role change, or creation before taking the meeting lock.
    const denied = await lockProjectForCapability(
      tx,
      projectId,
      userId,
      'meetings.read',
    );
    if (denied) return denied;
    const current = await lockMeetingHost(tx, id, projectId, userId);
    if ('kind' in current) return current;
    const member = await readActiveMember(tx, projectId, target);
    const [attendance] = await tx
      .select({ id: participants.id })
      .from(participants)
      .where(
        and(eq(participants.meetingId, id), eq(participants.userId, target)),
      );
    if (target === userId || !member || !attendance)
      return failure(
        409,
        'host_target_ineligible',
        'Choose another current project member who joined this meeting.',
      );
    const [updated] = await tx
      .update(meetings)
      .set({ hostUserId: target })
      .where(meetingScope(id, projectId))
      .returning();
    if (!updated) throw new Error('Locked meeting was not updated.');
    return { kind: 'success', status: 200, body: toMeeting(updated) };
  });
}

/** Start requests capture on eligible devices. Stop closes that capture window. */
export function changeGroupRecording(
  database: ApiDatabase,
  id: string,
  projectId: string,
  userId: string,
  recording: boolean,
): Promise<Outcome<Meeting>> {
  return database.transaction(async (tx) => {
    const current = await lockMeetingHost(tx, id, projectId, userId);
    if ('kind' in current) return current;
    if (current.status !== 'in_progress') return notLive();
    if (recording === Boolean(current.recordingStartedAt))
      return { kind: 'success', status: 200, body: toMeeting(current) };
    let startedAt: Date | null = null;
    if (recording) {
      const [window] = await tx
        .insert(meetingRecordingWindows)
        .values({
          meetingId: id,
          startedAt: sql`greatest(
            date_trunc('milliseconds', clock_timestamp()),
            (select date_trunc('milliseconds', max(greatest(${meetingRecordingWindows.startedAt}, ${meetingRecordingWindows.stoppedAt}))) + interval '1 millisecond'
              from ${meetingRecordingWindows} where ${meetingRecordingWindows.meetingId} = ${id})
          )`,
        })
        .returning({ startedAt: meetingRecordingWindows.startedAt });
      if (!window) throw new Error('Recording window was not created.');
      startedAt = window.startedAt;
    } else {
      await tx
        .update(meetingRecordingWindows)
        .set({
          stoppedAt: sql`greatest(clock_timestamp(), ${meetingRecordingWindows.startedAt})`,
        })
        .where(
          and(
            eq(meetingRecordingWindows.meetingId, id),
            sql`${meetingRecordingWindows.stoppedAt} IS NULL`,
          ),
        );
    }
    const [updated] = await tx
      .update(meetings)
      .set({ recordingStartedAt: startedAt })
      .where(meetingScope(id, projectId))
      .returning();
    if (!updated) throw new Error('Locked meeting was not updated.');
    return { kind: 'success', status: 200, body: toMeeting(updated) };
  });
}
