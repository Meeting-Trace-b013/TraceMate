import { compare, hash } from 'bcrypt';
import { and, eq, gt } from 'drizzle-orm';
import type {
  AccountUser,
  RegisterAccount,
  SignInRequest,
} from '@tracemate/contracts';
import type { ApiDatabase } from '../../db/connection.js';
import { authSessions, users } from '../../db/schema.js';
import { recordRegistrationAgreements } from './policies.js';

export const sessionDurationSeconds = 24 * 60 * 60;
const bcryptCost = 12;

// This public fixture equalizes bcrypt work when the account does not exist.
const dummyHash =
  '$2b$12$96fcYJygW02RA5yUwHF92O0/098XPD4o757fSa8/5gtIopB/iMTca';

const publicUser = {
  id: users.id,
  displayName: users.displayName,
  email: users.email,
};

export async function registerAccount(
  database: ApiDatabase,
  input: RegisterAccount,
) {
  const passwordHash = await hash(input.password, bcryptCost);
  // The account and its agreements are one change: no account exists without
  // the acceptances that were shown to the person who made it.
  return database.transaction(async (transaction) => {
    const [created] = await transaction
      .insert(users)
      .values({
        email: input.email,
        displayName: input.displayName,
        passwordHash,
      })
      .onConflictDoNothing({ target: users.email })
      .returning(publicUser);
    if (created) await recordRegistrationAgreements(transaction, created.id);
    return created;
  });
}

export async function createSession(
  database: ApiDatabase,
  input: SignInRequest,
) {
  const [candidate] = await database
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.email, input.email));
  const matches = await compare(
    input.password,
    candidate?.passwordHash ?? dummyHash,
  );
  if (!candidate || !matches) return;

  return database.transaction(async (transaction) => {
    // Lock the same user row as reset and recheck the credential used by bcrypt.
    const [user] = await transaction
      .select(publicUser)
      .from(users)
      .where(
        and(
          eq(users.id, candidate.id),
          eq(users.passwordHash, candidate.passwordHash),
        ),
      )
      .for('update');
    if (!user) return;

    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + sessionDurationSeconds;
    const expiresAt = new Date(exp * 1000);
    const [session] = await transaction
      .insert(authSessions)
      .values({ userId: user.id, expiresAt })
      .returning({ id: authSessions.id });
    if (!session) throw new Error('Session insert returned no identifier.');

    return { user, sessionId: session.id, iat, exp, expiresAt };
  });
}

export async function getActiveUser(
  database: ApiDatabase,
  userId: string,
  sessionId: string,
  expiresAt: Date,
): Promise<AccountUser | undefined> {
  const [user] = await database
    .select(publicUser)
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .where(
      and(
        eq(authSessions.id, sessionId),
        eq(authSessions.userId, userId),
        eq(authSessions.expiresAt, expiresAt),
        gt(authSessions.expiresAt, new Date()),
      ),
    );
  return user;
}

export async function revokeSession(
  database: ApiDatabase,
  userId: string,
  sessionId: string,
) {
  const [revoked] = await database
    .delete(authSessions)
    .where(and(eq(authSessions.userId, userId), eq(authSessions.id, sessionId)))
    .returning({ id: authSessions.id });
  return Boolean(revoked);
}

export async function resetPassword(
  database: ApiDatabase,
  email: string,
  password: string,
) {
  const passwordHash = await hash(password, bcryptCost);
  return database.transaction(async (transaction) => {
    const [updated] = await transaction
      .update(users)
      .set({ passwordHash })
      .where(eq(users.email, email))
      .returning({ id: users.id });
    if (!updated) return false;

    await transaction
      .delete(authSessions)
      .where(eq(authSessions.userId, updated.id));
    return true;
  });
}
