import type {
  ConferenceApp,
  ConsentRecord,
  ConsentWrite,
  Meeting,
  MeetingCreate,
  MeetingParticipant,
  MeetingTransition,
  OwnAttendance,
} from '@tracemate/contracts';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  consentNotices,
  consentRecords,
  meetings,
  participants,
  projectMembers,
  recorderPresence,
  recordingSessions,
  users,
} from '../../db/schema.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Outcome,
} from '../idempotency.js';
import { hasAcceptedCurrentPolicies } from '../auth/policies.js';
import { hasCapability, isProjectRole } from '../projects/capabilities.js';
import { pageSize } from '../projects/inputs.js';
import { derivePresence, readPresence } from './presence.js';

const noticeVersion = 'recording-v1';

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

function toConsent(row: typeof consentRecords.$inferSelect): ConsentRecord {
  return {
    id: row.id,
    participantId: row.participantId,
    decision: row.decision,
    noticeVersion: row.noticeVersion,
    recordedAt: row.recordedAt.toISOString(),
  };
}

export function meetingScope(id: string, projectId: string) {
  return and(eq(meetings.id, id), eq(meetings.projectId, projectId));
}

const missingMeeting = () =>
  failure(404, meetingMissing.code, meetingMissing.message);
const missingParticipant = () =>
  failure(404, participantMissing.code, participantMissing.message);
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
    meetingEndedAt: row.meetingEndedAt?.toISOString() ?? null,
    participant:
      row.participant && row.displayName !== null
        ? toParticipant(row.participant, row.displayName, row.presence, nowMs)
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
      const [row] = await tx
        .insert(meetings)
        .values({
          projectId,
          title: input.title,
          startsAt: new Date(input.startsAt),
        })
        .returning();
      if (!row) throw new Error('Meeting insert returned no row.');
      return { kind: 'success', status: 201, body: toMeeting(row) };
    },
  );
}

export const startForbidden = {
  code: 'forbidden',
  message: 'Only the project leader can start a meeting.',
};

export function transitionMeeting(
  database: ApiDatabase,
  id: string,
  projectId: string,
  userId: string,
  target: MeetingTransition['status'],
): Promise<Outcome<Meeting>> {
  return database.transaction(async (tx) => {
    const predicate = meetingScope(id, projectId);
    const [current] = await tx
      .select()
      .from(meetings)
      .where(predicate)
      .for('update');
    if (!current) return missingMeeting();
    if (target === 'in_progress') {
      // The route already allowed owners and leaders to manage meetings.
      // Starting is leader-only (FIX-05). The role is read again under the
      // meeting lock, and the share lock makes a concurrent role change wait,
      // so a role changed mid-request cannot start the meeting.
      const [membership] = await tx
        .select({ roleKey: projectMembers.roleKey })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, userId),
          ),
        )
        .for('share');
      if (!isProjectRole(membership?.roleKey)) return missingMeeting();
      if (!hasCapability(membership.roleKey, 'meetings.start'))
        return failure(403, startForbidden.code, startForbidden.message);
    }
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
        : { endedAt: sql`greatest(clock_timestamp(), ${meetings.startedAt})` };
    const [updated] = await tx
      .update(meetings)
      .set({ status: target, ...times })
      .where(predicate)
      .returning();
    if (!updated) throw new Error('Locked meeting was not updated.');
    return { kind: 'success', status: 200, body: toMeeting(updated) };
  });
}

export function joinMeeting(
  database: ApiDatabase,
  meetingId: string,
  projectId: string,
  userId: string,
  conferenceApp: ConferenceApp,
  nowMs: number,
): Promise<Outcome<MeetingParticipant>> {
  return database.transaction(async (tx) => {
    const [meeting] = await tx
      .select({ status: meetings.status })
      .from(meetings)
      .where(meetingScope(meetingId, projectId))
      .for('share');
    if (!meeting) return missingMeeting();
    const [account] = await tx
      .select({ displayName: users.displayName })
      .from(users)
      .where(eq(users.id, userId));
    // The authentication hook already found this account.
    const displayName = account?.displayName ?? '';

    const scope = and(
      eq(participants.meetingId, meetingId),
      eq(participants.userId, userId),
    );
    if (meeting.status === 'in_progress') {
      const [created] = await tx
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
      if (created)
        return {
          kind: 'success',
          status: 201,
          body: toParticipant(created, displayName, null, nowMs),
        };
    }
    const [existing] = await tx.select().from(participants).where(scope);
    if (existing) {
      const presence = await readPresence(tx, existing.id, nowMs);
      return {
        kind: 'success',
        status: 200,
        body: {
          ...toParticipant(existing, displayName, null, nowMs),
          recorderPresence: presence,
        },
      };
    }
    return notLive();
  });
}

export async function listParticipants(
  database: ApiDatabase,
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

export async function getConsentNotice(database: ApiDatabase) {
  const [notice] = await database
    .select()
    .from(consentNotices)
    .where(eq(consentNotices.version, noticeVersion));
  return notice;
}

export function recordConsent(
  database: ApiDatabase,
  participantId: string,
  projectId: string,
  actorId: string,
  input: ConsentWrite,
  key: string,
) {
  return runIdempotent<ConsentRecord>(
    database,
    {
      actorId,
      operation: 'recordConsent',
      resource: participantId,
      key,
      digest: digestRequest(input),
    },
    async (tx) => {
      if (input.decision === 'withdrawn') {
        await tx.execute(sql`SET LOCAL synchronous_commit = on`);
      }
      const participantScope = and(
        eq(participants.id, participantId),
        eq(participants.projectId, projectId),
        eq(participants.userId, actorId),
      );
      const [attendance] = await tx
        .select({ meetingId: participants.meetingId })
        .from(participants)
        .where(participantScope);
      if (!attendance) return missingParticipant();

      // Match join's lock order and exclude a concurrent end while recording a decision.
      const [meeting] = await tx
        .select({ status: meetings.status })
        .from(meetings)
        .where(meetingScope(attendance.meetingId, projectId))
        .for('share');
      if (!meeting) return missingMeeting();
      const [participant] = await tx
        .select()
        .from(participants)
        .where(participantScope)
        .for('update');
      if (!participant) return missingParticipant();

      // The account must have accepted the current Terms and Privacy Policy
      // before it can agree to recording (ADR 037, FEAT-01).
      if (
        input.decision === 'granted' &&
        !(await hasAcceptedCurrentPolicies(tx, actorId))
      ) {
        return failure(
          403,
          'policy_acceptance_required',
          'Accept the current Terms and Privacy Policy before agreeing to recording.',
        );
      }

      if (input.noticeVersion !== noticeVersion) {
        return failure(
          409,
          'stale_consent_notice',
          'Read the current recording notice before recording a decision.',
        );
      }
      if (meeting.status !== 'in_progress' && input.decision !== 'withdrawn')
        return notLive();
      if (
        participant.consentState === 'withdrawn' &&
        input.decision !== 'withdrawn'
      ) {
        return failure(
          409,
          'consent_withdrawn',
          'Recording consent has been withdrawn for this attendance record.',
        );
      }

      // Accepting the same notice again keeps the current grant (Task 3.22,
      // ADR 030). Recording sessions stay bound to the grant that opened them,
      // so a second grant would strand the earlier recordings. The participant
      // lock above makes a racing first accept see the grant that won.
      if (
        input.decision === 'granted' &&
        participant.consentState === 'granted'
      ) {
        const [current] = await tx
          .select()
          .from(consentRecords)
          .where(
            and(
              eq(consentRecords.participantId, participantId),
              eq(consentRecords.eventNumber, participant.consentEventNumber),
            ),
          );
        if (current?.noticeVersion === input.noticeVersion)
          return { kind: 'success', status: 201, body: toConsent(current) };
      }

      const eventNumber = participant.consentEventNumber + 1;
      const [event] = await tx
        .insert(consentRecords)
        .values({ participantId, eventNumber, ...input })
        .returning();
      if (!event) throw new Error('Consent insert returned no row.');
      await tx
        .update(participants)
        .set({ consentState: event.decision, consentEventNumber: eventNumber })
        .where(participantScope);
      if (event.decision === 'withdrawn') {
        await tx
          .update(recordingSessions)
          .set({ status: 'quarantined' })
          .where(
            and(
              eq(recordingSessions.participantId, participantId),
              // A sealed session is quarantined too (Task 3.2, ADR 030).
              inArray(recordingSessions.status, ['open', 'finalized']),
            ),
          );
      }
      return { kind: 'success', status: 201, body: toConsent(event) };
    },
  );
}
