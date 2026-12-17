import type {
  RecordingConsentChange,
  RecordingConsentStatus,
} from '@tracemate/contracts';
import { and, asc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import {
  accountConsents,
  consentRecords,
  meetings,
  participants,
  users,
} from '../../db/schema.js';
import {
  digestRequest,
  failure,
  runIdempotent,
  type Failure,
  type Transaction,
} from '../idempotency.js';
import {
  currentPolicyVersions,
  hasAcceptedCurrentPolicies,
  latestRecordingEvent,
  recordingState,
} from '../auth/policies.js';

/**
 * Account recording consent (ADR 037). The account holds one append-only
 * history. The server copies each change into the meeting record of consent
 * (`participants.consent_state` and `consent_records`) of the meetings it
 * concerns, in the same transaction, with `source = 'account'`. Uploads,
 * coverage and processing keep reading the meeting record.
 */

export async function readRecordingConsent(
  database: Pick<ApiDatabase, 'select' | 'insert'>,
  userId: string,
): Promise<RecordingConsentStatus> {
  const event = await latestRecordingEvent(database, userId);
  return {
    noticeVersion: currentPolicyVersions.recordingVersion,
    state: recordingState(event),
    decidedAt: event ? event.recordedAt.toISOString() : null,
  };
}

/** What a change did, for the realtime signals sent after it commits. */
export interface ConsentChangeEffects {
  /** The account's own history gained an event. */
  accountChanged: boolean;
  /** Attendance rows whose meeting record of consent gained an event. */
  participantIds: string[];
}

/**
 * Locks, in the order ADR 037 sets: the account row (taken by the caller,
 * before the idempotency key), then every meeting concerned FOR SHARE in
 * ascending ID, then their attendance rows FOR UPDATE in ascending ID. Uploads
 * and meeting writes take a meeting before a participant and only ever a
 * key-share lock on the account row, which the caller's lock lets through, so
 * no cycle can form. The meeting predicate is applied again under the lock,
 * and the participant predicate is checked again by FOR UPDATE, so a meeting
 * that ended or a row that changed while this waited is left alone.
 */
async function lockAttendance(
  tx: Transaction,
  userId: string,
  meetingLive: SQL,
  participantState: SQL,
) {
  const candidates = await tx
    .selectDistinct({ meetingId: participants.meetingId })
    .from(participants)
    .innerJoin(meetings, eq(meetings.id, participants.meetingId))
    .where(and(eq(participants.userId, userId), participantState, meetingLive));
  if (candidates.length === 0) return [];
  const locked = await tx
    .select({ id: meetings.id })
    .from(meetings)
    .where(
      and(
        inArray(
          meetings.id,
          candidates.map(({ meetingId }) => meetingId),
        ),
        meetingLive,
      ),
    )
    .orderBy(asc(meetings.id))
    .for('share');
  if (locked.length === 0) return [];
  return tx
    .select()
    .from(participants)
    .where(
      and(
        eq(participants.userId, userId),
        inArray(
          participants.meetingId,
          locked.map(({ id }) => id),
        ),
        participantState,
      ),
    )
    .orderBy(asc(participants.id))
    .for('update');
}

async function appendMeetingRecord(
  tx: Transaction,
  participant: typeof participants.$inferSelect,
  decision: 'granted' | 'withdrawn',
  recordedAt?: SQL,
) {
  const eventNumber = participant.consentEventNumber + 1;
  await tx.insert(consentRecords).values({
    participantId: participant.id,
    eventNumber,
    decision,
    noticeVersion: currentPolicyVersions.recordingVersion,
    source: 'account',
    ...(recordedAt && { recordedAt }),
  });
  await tx
    .update(participants)
    .set({ consentState: decision, consentEventNumber: eventNumber })
    .where(eq(participants.id, participant.id));
}

/**
 * Copies the account's grant into every live meeting the person attends
 * without a current one, as the account. Each opens a new consent window. A
 * meeting that is not live is left alone. The caller holds the account row.
 * Returns the attendance rows that gained a grant.
 */
export async function grantLiveMeetings(
  tx: Transaction,
  userId: string,
): Promise<string[]> {
  const rows = await lockAttendance(
    tx,
    userId,
    sql`${meetings.status} = 'in_progress'`,
    ne(participants.consentState, 'granted'),
  );
  for (const row of rows) await appendMeetingRecord(tx, row, 'granted');
  return rows.map(({ id }) => id);
}

/**
 * Whether the account may be recorded now: it consented to the current
 * recording text and accepted the current Terms and Privacy Policy (ADR 037,
 * C9). Joining a live meeting grants from this.
 */
export async function accountMayRecord(
  tx: Transaction,
  userId: string,
): Promise<boolean> {
  return (
    recordingState(await latestRecordingEvent(tx, userId)) === 'consented' &&
    (await hasAcceptedCurrentPolicies(tx, userId))
  );
}

/**
 * Grants one attendance row as the account, when it has no current grant.
 * The caller holds the account row, the meeting and the attendance row, in
 * that order. Returns whether a record was added.
 */
export async function grantAttendance(
  tx: Transaction,
  participant: typeof participants.$inferSelect,
): Promise<boolean> {
  if (participant.consentState === 'granted') return false;
  await appendMeetingRecord(tx, participant, 'granted');
  return true;
}

async function grant(
  tx: Transaction,
  userId: string,
  noticeVersion: string,
  effects: ConsentChangeEffects,
): Promise<Failure | undefined> {
  // The Terms and Privacy Policy come first (FEAT-01), checked in one place.
  if (!(await hasAcceptedCurrentPolicies(tx, userId)))
    return failure(
      403,
      'policy_acceptance_required',
      'Accept the current Terms and Privacy Policy before agreeing to recording.',
    );
  if (noticeVersion !== currentPolicyVersions.recordingVersion)
    return failure(
      409,
      'policy_version_stale',
      'The recording consent changed. Read the current text again.',
    );
  const latest = await latestRecordingEvent(tx, userId);
  // Granting while already consented to this notice appends nothing, so a
  // second device or a double click cannot open a second window.
  if (
    latest?.decision !== 'granted' ||
    latest.noticeVersion !== currentPolicyVersions.recordingVersion
  ) {
    await tx.insert(accountConsents).values({
      userId,
      eventNumber: (latest?.eventNumber ?? 0) + 1,
      decision: 'granted',
      noticeVersion: currentPolicyVersions.recordingVersion,
    });
    effects.accountChanged = true;
  }
  // Every live meeting the person attends without a current grant gets one.
  effects.participantIds.push(...(await grantLiveMeetings(tx, userId)));
}

async function withdraw(
  tx: Transaction,
  userId: string,
  decidedAt: string | undefined,
  effects: ConsentChangeEffects,
) {
  // The decision time is the earlier of the person's own decision time and
  // this request's arrival, read as text so no precision is lost (ADR 037).
  const result = await tx.execute<{ at: string }>(
    sql`SELECT least(clock_timestamp(), ${decidedAt ?? null}::timestamptz)::text AS at`,
  );
  const at = sql`${result.rows[0]!.at}::timestamptz`;
  const latest = await latestRecordingEvent(tx, userId);
  if (latest?.decision !== 'withdrawn') {
    await tx.insert(accountConsents).values({
      userId,
      eventNumber: (latest?.eventNumber ?? 0) + 1,
      decision: 'withdrawn',
      noticeVersion: currentPolicyVersions.recordingVersion,
      // Never before the answer it replaces, so the history stays in order.
      recordedAt: sql`greatest(${at}, (SELECT max(${accountConsents.recordedAt}) FROM ${accountConsents}
        WHERE ${accountConsents.userId} = ${userId}))`,
    });
    effects.accountChanged = true;
  }
  // Every grant in a meeting that was live at the decision time is closed.
  // A meeting that ended before it is left alone: its capture ended first.
  const rows = await lockAttendance(
    tx,
    userId,
    sql`${meetings.startedAt} IS NOT NULL AND (${meetings.status} = 'in_progress' OR ${meetings.endedAt} > ${at})`,
    eq(participants.consentState, 'granted'),
  );
  for (const row of rows) {
    // The window never closes before it opened.
    await appendMeetingRecord(
      tx,
      row,
      'withdrawn',
      sql`greatest(${at}, (SELECT ${consentRecords.recordedAt} FROM ${consentRecords}
        WHERE ${consentRecords.participantId} = ${row.id}
          AND ${consentRecords.eventNumber} = ${row.consentEventNumber}))`,
    );
    effects.participantIds.push(row.id);
  }
}

/**
 * Grants or withdraws the account's recording consent (ADR 037). Idempotent:
 * the same key replays the stored answer and changes nothing. A withdrawal no
 * longer quarantines anything: audio captured before it is kept (C4), and the
 * upload window refuses audio captured after it.
 */
export async function changeRecordingConsent(
  database: ApiDatabase,
  userId: string,
  input: RecordingConsentChange,
  key: string,
) {
  const effects: ConsentChangeEffects = {
    accountChanged: false,
    participantIds: [],
  };
  const result = await runIdempotent<RecordingConsentStatus>(
    database,
    {
      actorId: userId,
      operation: 'changeRecordingConsent',
      resource: userId,
      key,
      digest: digestRequest(input),
    },
    async (tx) => {
      if (input.decision === 'withdrawn')
        await tx.execute(sql`SET LOCAL synchronous_commit = on`);
      if (input.decision === 'granted') {
        const refused = await grant(tx, userId, input.noticeVersion, effects);
        if (refused) return refused;
      } else {
        await withdraw(tx, userId, input.decidedAt, effects);
      }
      return {
        kind: 'success',
        status:
          effects.accountChanged || effects.participantIds.length > 0
            ? 201
            : 200,
        body: await readRecordingConsent(tx, userId),
      };
    },
    // The account row is locked first, before the idempotency key is written,
    // and as NO KEY UPDATE. Every key, and every other row that references the
    // account, takes a key-share lock on this row when it is written. With a
    // plain FOR UPDATE taken after the key, two changes that each wrote their
    // key first waited for each other (found by the concurrent withdrawal
    // test). And an upload route that holds a participant row and then writes
    // its key would wait for this lock while this change waits for that row.
    // NO KEY UPDATE still serializes two changes of one account, and the
    // sign-in prompt's FOR UPDATE, but lets key-share locks through.
    async (tx) => {
      await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, userId))
        .for('no key update');
      return undefined;
    },
  );
  return { result, effects };
}
