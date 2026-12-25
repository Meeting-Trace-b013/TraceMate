import {
  connectionLostAfterMs,
  microphoneStaleAfterMs,
  type MeetingRosterEntry,
  type MeetingRosterPage,
  type MicrophoneReadiness,
  type RosterConsent,
} from '@tracemate/contracts';
import { and, asc, eq, gt, isNull, lte, or } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import { readOnline } from './app-presence.js';
import {
  meetings,
  participants,
  projectMembers,
  recorderPresence,
  users,
} from '../../db/schema.js';
import {
  hasAcceptedCurrentPolicies,
  latestRecordingEvent,
  recordingState,
} from '../auth/policies.js';
import { failure, type Outcome, type Transaction } from '../idempotency.js';
import { isProjectRole } from '../projects/capabilities.js';
import { pageSize } from '../projects/inputs.js';
import { readActiveMember } from './authorization.js';
import { derivePresence } from './presence.js';
import { isPresent, readStays } from './attendance.js';

type ParticipantRow = typeof participants.$inferSelect;

/**
 * The meeting record's consent as one roster word (ADR 037, "States the
 * leader sees"). `pending` and the retired `declined` both read No consent.
 */
export function meetingConsentWord(
  state: ParticipantRow['consentState'],
): RosterConsent {
  if (state === 'granted') return 'consented';
  if (state === 'withdrawn') return 'withdrawn';
  return 'no_consent';
}

/**
 * The account's consent as one roster word, for a member who has not joined.
 * Consented needs the current recording text and the current Terms and
 * Privacy Policy, as joining does (ADR 037, C9).
 */
export async function accountConsentWord(
  tx: Transaction,
  userId: string,
): Promise<RosterConsent> {
  const state = recordingState(await latestRecordingEvent(tx, userId));
  if (state === 'withdrawn') return 'withdrawn';
  if (state === 'consented' && (await hasAcceptedCurrentPolicies(tx, userId)))
    return 'consented';
  return 'no_consent';
}

/** A report older than the stale limit, or none, reads as unknown. */
export function deriveMicrophone(
  row: Pick<ParticipantRow, 'microphoneState' | 'microphoneReportedAt'> | null,
  nowMs: number,
): MeetingRosterEntry['microphone'] {
  if (!row?.microphoneState || !row.microphoneReportedAt) return 'unknown';
  if (nowMs - row.microphoneReportedAt.getTime() > microphoneStaleAfterMs)
    return 'unknown';
  return row.microphoneState;
}

/**
 * Every current project member with their attendance in this meeting, if
 * any (FR-039). The caller holds `lockMeetingPanel`. Ordered by user ID so a
 * cursor stays stable while people join.
 */
export async function listRoster(
  tx: Transaction,
  meeting: Pick<typeof meetings.$inferSelect, 'id' | 'hostUserId'>,
  projectId: string,
  after: string | null,
  encodeNext: (userId: string) => string,
  nowMs: number,
): Promise<MeetingRosterPage> {
  const rows = await tx
    .select({
      userId: projectMembers.userId,
      roleKey: projectMembers.roleKey,
      displayName: users.displayName,
      participant: participants,
      presence: recorderPresence,
    })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .leftJoin(
      participants,
      and(
        eq(participants.meetingId, meeting.id),
        eq(participants.userId, projectMembers.userId),
      ),
    )
    .leftJoin(
      recorderPresence,
      eq(recorderPresence.participantId, participants.id),
    )
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        isNull(projectMembers.removedAt),
        after ? gt(projectMembers.userId, after) : undefined,
      ),
    )
    .orderBy(asc(projectMembers.userId))
    .limit(pageSize + 1);

  const page = rows.slice(0, pageSize);
  const userIds = page.map((row) => row.userId);
  const online = await readOnline(tx, userIds, nowMs);
  const reachable = await readOnline(tx, userIds, nowMs, connectionLostAfterMs);
  const stays = await readStays(
    tx,
    page.flatMap((row) => (row.participant ? [row.participant.id] : [])),
  );
  const items: MeetingRosterEntry[] = [];
  for (const row of page) {
    if (!isProjectRole(row.roleKey)) continue;
    const attendance = row.participant;
    items.push({
      userId: row.userId,
      displayName: row.displayName,
      projectRole: row.roleKey,
      isHost: row.userId === meeting.hostUserId,
      participantId: attendance?.id ?? null,
      joinedAt: attendance?.joinedAt.toISOString() ?? null,
      conferenceApp: attendance?.conferenceApp ?? null,
      consent: attendance
        ? meetingConsentWord(attendance.consentState)
        : await accountConsentWord(tx, row.userId),
      microphone: deriveMicrophone(attendance, nowMs),
      recorderPresence: attendance ? derivePresence(row.presence, nowMs) : null,
      online: online.has(row.userId),
      connectionLost: online.has(row.userId) && !reachable.has(row.userId),
      present: isPresent(attendance ? stays.get(attendance.id) : undefined),
      intervals: (attendance && stays.get(attendance.id)) ?? [],
    });
  }
  const last = page.at(-1);
  return {
    items,
    nextCursor: rows.length > pageSize && last ? encodeNext(last.userId) : null,
  };
}

/** What a microphone report changed, for the signal sent after it commits. */
export interface MicrophoneReportResult {
  microphone: MicrophoneReadiness;
  /** The panel would now read differently than before this report. */
  changed: boolean;
}

/**
 * Stores the caller's own microphone readiness for a live meeting they joined
 * (FR-039). It needs no consent: it says nothing about recording and opens no
 * microphone. Stamped with the server's receive time, and an older report
 * that arrives late changes nothing.
 */
export function reportMicrophone(
  database: ApiDatabase,
  meetingId: string,
  projectId: string,
  userId: string,
  microphone: MicrophoneReadiness,
  receivedAtMs: number,
): Promise<Outcome<MicrophoneReportResult>> {
  return database.transaction(async (tx) => {
    const [meeting] = await tx
      .select({ status: meetings.status })
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.projectId, projectId)))
      .for('share');
    if (!meeting || !(await readActiveMember(tx, projectId, userId)))
      return failure(404, 'meeting_not_found', 'Meeting not found.');
    const [participant] = await tx
      .select()
      .from(participants)
      .where(
        and(
          eq(participants.meetingId, meetingId),
          eq(participants.projectId, projectId),
          eq(participants.userId, userId),
        ),
      )
      .for('update');
    if (!participant)
      return failure(404, 'participant_not_found', 'Participant not found.');
    if (meeting.status !== 'in_progress')
      return failure(
        409,
        'meeting_not_live',
        'The meeting must be live for this action.',
      );
    const reportedAt = new Date(receivedAtMs);
    const before = deriveMicrophone(participant, receivedAtMs);
    const [stored] = await tx
      .update(participants)
      .set({ microphoneState: microphone, microphoneReportedAt: reportedAt })
      .where(
        and(
          eq(participants.id, participant.id),
          or(
            isNull(participants.microphoneReportedAt),
            lte(participants.microphoneReportedAt, reportedAt),
          ),
        ),
      )
      .returning({ microphoneState: participants.microphoneState });
    const current = stored?.microphoneState ?? participant.microphoneState;
    return {
      kind: 'success',
      status: 200,
      body: {
        microphone: current ?? microphone,
        changed: Boolean(stored) && before !== microphone,
      },
    };
  });
}
