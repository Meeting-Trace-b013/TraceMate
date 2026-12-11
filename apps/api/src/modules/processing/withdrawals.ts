import { eq, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../../db/connection.js';
import { processingJobs } from '../../db/schema.js';
import type { Transaction } from '../idempotency.js';

export interface JobWithdrawal {
  participantId: string;
  /** When the participant's consent was last withdrawn (ISO 8601, UTC). */
  at: string;
}

/**
 * Who withdrew consent after a job's inputs were frozen (ADR 030, D5).
 *
 * A participant is listed when their current consent is withdrawn or when any
 * of their frozen sessions is quarantined. Freeze-time consent was granted for
 * everyone in the inputs, so anyone listed withdrew after the freeze.
 *
 * **Every route that publishes text, items or summaries derived by a job must
 * call this first.** D5 keeps text derived before the withdrawal and forbids
 * new output from the withdrawn audio, so a publishing route uses the list to
 * flag or hold what was derived from a listed participant after their time.
 * The list is internal. It reveals a participant's consent choice, so it never
 * goes into a public response, a log line or an error message.
 *
 * The read is a plain snapshot with no locks. A withdrawal that commits right
 * after it is the residual window that ADR 030 documents.
 */
export async function findWithdrawalsSinceFreeze(
  database: ApiDatabase | Transaction,
  jobId: string,
): Promise<JobWithdrawal[]> {
  const result = await database.execute<{
    participant_id: string;
    at: Date | string | null;
  }>(sql`
    SELECT p.id AS participant_id,
      COALESCE(
        (SELECT max(c.recorded_at) FROM consent_records c
          WHERE c.participant_id = p.id AND c.decision = 'withdrawn'),
        clock_timestamp()
      ) AS at
    FROM participants p
    WHERE p.id IN (SELECT participant_id FROM job_input_sessions WHERE job_id = ${jobId})
      AND (
        p.consent_state = 'withdrawn'
        OR EXISTS (
          SELECT 1 FROM job_input_sessions j
            JOIN recording_sessions s ON s.id = j.session_id
          WHERE j.job_id = ${jobId} AND j.participant_id = p.id AND s.status = 'quarantined'
        )
      )
    ORDER BY p.id
  `);
  return result.rows.map((row) => ({
    participantId: row.participant_id,
    at: new Date(row.at ?? Date.now()).toISOString(),
  }));
}

/** Stores the current list in the job's internal column. Safe to repeat. */
export async function recordJobWithdrawals(
  tx: Transaction,
  jobId: string,
): Promise<void> {
  const withdrawals = await findWithdrawalsSinceFreeze(tx, jobId);
  await tx
    .update(processingJobs)
    .set({ internalWithdrawals: withdrawals })
    .where(eq(processingJobs.id, jobId));
}
