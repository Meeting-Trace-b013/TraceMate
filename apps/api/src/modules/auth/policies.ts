import { desc, eq, inArray } from 'drizzle-orm';
import type {
  AcceptAgreements,
  AgreementStatus,
  PolicyKind,
  PolicySet,
  PolicyVersions,
  RecordingConsentState,
} from '@tracemate/contracts';
import type { ApiDatabase } from '../../db/connection.js';
import type { Transaction } from '../idempotency.js';
import {
  accountConsents,
  consentNotices,
  policyAcceptances,
  policyDocuments,
  users,
} from '../../db/schema.js';

/**
 * The versions every account is asked to agree to (ADR 037, FEAT-01). A new
 * version needs a migration that inserts its text, then a change here. The old
 * rows stay, so every acceptance still names the exact words that were shown.
 */
export const currentPolicyVersions: PolicyVersions = {
  termsVersion: 'terms-v3',
  privacyVersion: 'privacy-v3',
  recordingVersion: 'recording-v4',
};

/** A database handle or a transaction. */
type Executor = Pick<ApiDatabase, 'select' | 'insert'>;

export type PolicyFailure = 'policy_version_stale';

export async function readCurrentPolicies(
  database: Executor,
): Promise<PolicySet | undefined> {
  const documents = await database
    .select({
      kind: policyDocuments.kind,
      version: policyDocuments.version,
      text: policyDocuments.text,
    })
    .from(policyDocuments)
    .where(
      inArray(policyDocuments.version, [
        currentPolicyVersions.termsVersion,
        currentPolicyVersions.privacyVersion,
      ]),
    );
  const [notice] = await database
    .select({ version: consentNotices.version, text: consentNotices.text })
    .from(consentNotices)
    .where(eq(consentNotices.version, currentPolicyVersions.recordingVersion));
  const terms = documents.find(
    (document) =>
      document.kind === 'terms' &&
      document.version === currentPolicyVersions.termsVersion,
  );
  const privacy = documents.find(
    (document) =>
      document.kind === 'privacy' &&
      document.version === currentPolicyVersions.privacyVersion,
  );
  if (!terms || !privacy || !notice) return undefined;
  return {
    terms: { version: terms.version, text: terms.text },
    privacy: { version: privacy.version, text: privacy.text },
    recording: { version: notice.version, text: notice.text },
  };
}

/** True when the versions are exactly the current ones. */
export function isCurrent(versions: PolicyVersions): boolean {
  return (
    versions.termsVersion === currentPolicyVersions.termsVersion &&
    versions.privacyVersion === currentPolicyVersions.privacyVersion &&
    versions.recordingVersion === currentPolicyVersions.recordingVersion
  );
}

/** The account's latest recording consent event, the current answer. */
export async function latestRecordingEvent(database: Executor, userId: string) {
  const [event] = await database
    .select({
      eventNumber: accountConsents.eventNumber,
      decision: accountConsents.decision,
      noticeVersion: accountConsents.noticeVersion,
      recordedAt: accountConsents.recordedAt,
    })
    .from(accountConsents)
    .where(eq(accountConsents.userId, userId))
    .orderBy(desc(accountConsents.eventNumber))
    .limit(1);
  return event;
}

export function recordingState(
  event: Awaited<ReturnType<typeof latestRecordingEvent>>,
): RecordingConsentState {
  if (!event) return 'never_asked';
  if (event.decision === 'declined') return 'declined';
  if (event.decision === 'withdrawn') return 'withdrawn';
  return event.noticeVersion === currentPolicyVersions.recordingVersion
    ? 'consented'
    : 'out_of_date';
}

export async function readAgreementStatus(
  database: Executor,
  userId: string,
): Promise<AgreementStatus> {
  const accepted = await database
    .select({
      kind: policyAcceptances.kind,
      version: policyAcceptances.version,
    })
    .from(policyAcceptances)
    .where(eq(policyAcceptances.userId, userId));
  const has = (kind: 'terms' | 'privacy', version: string) =>
    accepted.some((row) => row.kind === kind && row.version === version);
  const termsAccepted = has('terms', currentPolicyVersions.termsVersion);
  const privacyAccepted = has('privacy', currentPolicyVersions.privacyVersion);
  const event = await latestRecordingEvent(database, userId);
  const pending: PolicyKind[] = [];
  if (!termsAccepted) pending.push('terms');
  if (!privacyAccepted) pending.push('privacy');
  // A recording answer is asked again only when the notice changes.
  if (event?.noticeVersion !== currentPolicyVersions.recordingVersion)
    pending.push('recording');
  return {
    terms: {
      version: currentPolicyVersions.termsVersion,
      accepted: termsAccepted,
    },
    privacy: {
      version: currentPolicyVersions.privacyVersion,
      accepted: privacyAccepted,
    },
    recording: {
      version: currentPolicyVersions.recordingVersion,
      state: recordingState(event),
    },
    pending,
  };
}

/** True when the account has accepted the current Terms and Privacy Policy. */
export async function hasAcceptedCurrentPolicies(
  database: Executor,
  userId: string,
): Promise<boolean> {
  const status = await readAgreementStatus(database, userId);
  return status.terms.accepted && status.privacy.accepted;
}

/**
 * Records the acceptances and the first recording event for a new account.
 * Runs inside the registration transaction. Registration grants consent, as
 * all three ticks are required (ADR 037, C8).
 */
export async function recordRegistrationAgreements(
  transaction: Pick<ApiDatabase, 'insert'>,
  userId: string,
): Promise<void> {
  await transaction.insert(policyAcceptances).values([
    {
      userId,
      kind: 'terms',
      version: currentPolicyVersions.termsVersion,
    },
    {
      userId,
      kind: 'privacy',
      version: currentPolicyVersions.privacyVersion,
    },
  ]);
  await transaction.insert(accountConsents).values({
    userId,
    eventNumber: 1,
    decision: 'granted',
    noticeVersion: currentPolicyVersions.recordingVersion,
  });
}

/**
 * Applies the answer to the prompt for an existing account. Returns
 * `policy_version_stale` when the client read an older text. Accepting a
 * version already accepted changes nothing, and a recording answer already
 * given for the current version is never overwritten here (Settings changes it).
 */
export async function acceptAgreements(
  database: ApiDatabase,
  userId: string,
  input: AcceptAgreements,
  /**
   * Runs in the same transaction, with the account row locked, after a new
   * grant is recorded, so the grant reaches the live meetings the person
   * already attends (ADR 037).
   */
  onGranted?: (transaction: Transaction) => Promise<void>,
): Promise<AgreementStatus | PolicyFailure> {
  if (
    input.termsVersion !== currentPolicyVersions.termsVersion ||
    input.privacyVersion !== currentPolicyVersions.privacyVersion ||
    input.recording.version !== currentPolicyVersions.recordingVersion
  )
    return 'policy_version_stale';

  return database.transaction(async (transaction) => {
    // The user row serializes this account's event numbers.
    await transaction
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    await transaction
      .insert(policyAcceptances)
      .values([
        { userId, kind: 'terms', version: input.termsVersion },
        { userId, kind: 'privacy', version: input.privacyVersion },
      ])
      .onConflictDoNothing({
        target: [
          policyAcceptances.userId,
          policyAcceptances.kind,
          policyAcceptances.version,
        ],
      });
    const latest = await latestRecordingEvent(transaction, userId);
    if (latest?.noticeVersion !== input.recording.version) {
      await transaction.insert(accountConsents).values({
        userId,
        eventNumber: (latest?.eventNumber ?? 0) + 1,
        decision: input.recording.decision,
        noticeVersion: input.recording.version,
      });
      if (input.recording.decision === 'granted')
        await onGranted?.(transaction);
    }
    return readAgreementStatus(transaction, userId);
  });
}
