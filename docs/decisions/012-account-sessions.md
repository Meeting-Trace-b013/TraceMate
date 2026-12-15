# ADR 012 · Account sessions and administrator password reset

**Status** Accepted for Task 2.2 on 2026-12-05. [ADR 034](034-leader-orchestrated-recording.md) amends it on 2026-12-15 ([below](#amended-by-adr-034)). Task 2.2 authorizes a server-side reset and secure revocable sessions. The [Features specification, pp. 2 and 9](../requirements/TraceMate-Features-2026-11-30.pdf#page=2) requires bcrypt, a 24-hour JWT and a securely persisted fallback signing secret. [FR-003](../requirements/SRS.md#fr-003) and [FR-038](../requirements/SRS.md#fr-038)

## Credentials and identity

Trim and lowercase emails before lookup or registration, with the PostgreSQL unique constraint deciding concurrent registrations. Store bcrypt hashes at cost 12. New passwords require 12 or more Unicode characters and at most 72 UTF-8 bytes. Reject line breaks and NUL. Enforcing the byte limit prevents bcrypt from silently truncating a password. Return one error for an unknown email or an incorrect password. Return account identity as ID, display name and email.

## Sessions and revocation

Issue an HS256 bearer JWT with a user ID, unique session ID, issuance and expiry times, issuer and audience. Each authenticated request verifies the signature and claims, then looks up the matching unexpired PostgreSQL session. A Fastify authentication hook exposes the account identity to downstream handlers. Future project routes must enforce their own project permissions.

Ordinary sign-out removes the presented session. The server administrator can replace a password through a command authenticated by host and database access. The administrator supplies the new password through standard input. Password reset locks the account row and deletes all of its session rows in the same transaction. Sign-in rechecks the password hash under a lock on that row before creating a session. This prevents a sign-in verified against the old hash from creating a session after reset. Requests authenticated before revocation may already be in flight.

## Signing key and operations

Supply at least 32 cryptographically random bytes encoded as base64url through the server environment, or let the server generate a key once and persist it in a private file. Share the same secret securely across API instances that must accept the same sessions. Keep the key outside the repository. A key replacement invalidates all earlier token signatures and requires sign-in again. Use HTTPS for credentials and bearer tokens outside loopback development.

PostgreSQL availability is required for account operations. Expiry is enforced on each request. Scheduled cleanup of expired session rows and public endpoint rate limiting are follow-up work. Desktop sign-in, project permissions and managed account recovery remain outside Task 2.2.

## Amended by ADR 034

Registration will also require explicit acceptance of the current versioned recording and AI processing policy. Existing accounts accept it at their next sign-in, and the server refuses a recording-consent grant until they do. Acceptance history is append-only and is kept apart from the credential and session rules above, which do not change. It never replaces meeting consent ([ADR 034](034-leader-orchestrated-recording.md#policy-acceptance), delivery steps 2 and 3).

[Database design](../architecture/DATABASE_DESIGN.md), [API contract](../api/CONTRACT_NOTES.md#accounts-and-sessions), [administrator runbook](../development/README.md#administrator-password-reset)
