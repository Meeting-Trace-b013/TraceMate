import { createHash } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { ApiDatabase } from '../db/connection.js';
import { idempotencyKeys } from '../db/schema.js';

export type Transaction = Parameters<
  Parameters<ApiDatabase['transaction']>[0]
>[0];
type RetryRow = typeof idempotencyKeys.$inferSelect;

/** A rejected outcome. The service maps `code` to an HTTP error. */
export interface Failure {
  kind: 'failure';
  status: 403 | 404 | 409 | 422 | 503;
  code: string;
  message: string;
  /** Extra response fields, for example the coverage that blocked a request. */
  extra?: Record<string, unknown>;
}
type SuccessStatus = 200 | 201 | 202;

interface Success<T> {
  kind: 'success';
  status: SuccessStatus;
  body: T;
}
export type Outcome<T> = Success<T> | Failure;

export function failure(
  status: Failure['status'],
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): Failure {
  return extra
    ? { kind: 'failure', status, code, message, extra }
    : { kind: 'failure', status, code, message };
}

export function digestRequest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

class Rollback extends Error {
  constructor(readonly outcome: Failure) {
    super(outcome.code);
  }
}

export interface IdempotencyScope {
  actorId: string;
  operation: string;
  resource: string;
  key: string;
  digest: string;
  caseInsensitiveResource?: boolean;
}

export type IdempotentResult<T> =
  | Outcome<T>
  | { kind: 'replay'; status: SuccessStatus; body: T }
  | { kind: 'key_conflict' };

function replayRetry<T>(
  record: RetryRow | undefined,
  digest: string,
): IdempotentResult<T> {
  if (
    !record ||
    record.requestDigest !== digest ||
    record.responseStatus === null
  ) {
    return { kind: 'key_conflict' };
  }
  return {
    kind: 'replay',
    status: record.responseStatus as SuccessStatus,
    body: record.responseBody as T,
  };
}

/**
 * Runs `work` once per (actor, operation, resource, key). The key row is
 * committed with the write, so concurrent retries produce a single result.
 * A failed attempt rolls the key back so the client can retry after fixing it.
 */
export async function runIdempotent<T>(
  database: ApiDatabase,
  scope: IdempotencyScope,
  work: (transaction: Transaction) => Promise<Outcome<T>>,
  authorize?: (transaction: Transaction) => Promise<Failure | undefined>,
): Promise<IdempotentResult<T>> {
  try {
    return await database.transaction(async (transaction) => {
      const denied = await authorize?.(transaction);
      if (denied) return denied;
      const keyScope = and(
        eq(idempotencyKeys.actorId, scope.actorId),
        eq(idempotencyKeys.operation, scope.operation),
        eq(idempotencyKeys.key, scope.key),
      );
      const canonicalScope = and(
        keyScope,
        eq(idempotencyKeys.resource, scope.resource),
      );

      if (scope.caseInsensitiveResource) {
        // Earlier releases used the URL spelling as a text key. Keep those
        // results readable without rewriting them. An existing canonical row
        // takes precedence, followed by the oldest stored alias.
        const [existing] = await transaction
          .select()
          .from(idempotencyKeys)
          .where(
            and(
              keyScope,
              sql`lower(${idempotencyKeys.resource}) = ${scope.resource}`,
            ),
          )
          .orderBy(
            sql`${idempotencyKeys.resource} <> ${scope.resource}`,
            asc(idempotencyKeys.createdAt),
            asc(idempotencyKeys.resource),
          )
          .limit(1);
        if (existing) return replayRetry<T>(existing, scope.digest);
      }

      const claimed = await transaction
        .insert(idempotencyKeys)
        .values({
          actorId: scope.actorId,
          operation: scope.operation,
          resource: scope.resource,
          key: scope.key,
          requestDigest: scope.digest,
        })
        .onConflictDoNothing()
        .returning({ key: idempotencyKeys.key });

      if (claimed.length === 0) {
        const [existing] = await transaction
          .select()
          .from(idempotencyKeys)
          .where(canonicalScope);
        return replayRetry<T>(existing, scope.digest);
      }

      const outcome = await work(transaction);
      if (outcome.kind === 'failure') throw new Rollback(outcome);
      await transaction
        .update(idempotencyKeys)
        .set({ responseStatus: outcome.status, responseBody: outcome.body })
        .where(canonicalScope);
      return outcome;
    });
  } catch (error) {
    if (error instanceof Rollback) return error.outcome;
    throw error;
  }
}
