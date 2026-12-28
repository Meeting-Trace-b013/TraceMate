# ADR 017 · Desktop session storage

**Status** Proposed for Task 2.7 on 2026-12-06. The Task 2.7 brief requires the JWT to stay out of the renderer and asks for this decision because the requirements do not say whether a session survives a restart. Team acceptance follows review of the Task 2.7 PR. [FR-003](../requirements/SRS.md#fr-003), [NFR-001](../requirements/SRS.md#nfr-001), [NFR-003](../requirements/SRS.md#nfr-003) and [ADR 012](012-account-sessions.md) apply.

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Problem

The account API issues a 24-hour bearer JWT ([ADR 012](012-account-sessions.md)). The desktop must attach it to API requests. A renderer that holds the token could leak it to a compromised page, an extension or a log. Asking members to sign in on every launch is safe but tedious during a long meeting week.

## Selected behavior

- **Main holds the token.** Only the Electron main process sends API requests and adds the `Authorization` header. The preload exposes one narrow, typed method per operation. Main validates each sender's frame with the existing IPC sender check and validates every argument before calling the API. Results carry the account identity and expiry time, never the token. The renderer content security policy still blocks network access (`connect-src 'none'`).
- **Remembered across restarts with OS encryption.** After sign-in, main encrypts the session with Electron `safeStorage` and writes it to `session.bin` in the app's user-data folder with owner-only file mode. The key is protected by Keychain on macOS, DPAPI on Windows and a secret service or KWallet on Linux.
- **No plain-text fallback.** If `safeStorage` is unavailable, or Linux reports the `basic_text` or an unknown backend, main keeps the session in memory for that launch only. The member signs in again after a restart.
- **Restore rechecks the server.** On launch main loads the stored session. It discards an expired session without sending it. Otherwise it calls `GET /api/v1/users/me` once. A `401` removes the session, so a reset or revocation takes effect. When the server cannot be reached, the session is kept and the next request decides.
- **Ending a session.** Any authenticated request that returns `401`, and any expiry noticed before a request, clears the session in main and in the vault. The renderer returns to sign-in with a notice. The renderer also schedules a timer for the expiry time. Sign-out calls `DELETE /api/v1/auth/sessions/current` and then clears local state even when the server is unreachable. The server session then expires at its normal time. Signing in while a remembered session exists revokes the older session first.
- **Unreadable vaults.** A stored file that cannot be decrypted, parsed or validated is deleted and the member signs in again.
- **Renderer workspace lifetime (FE-01.1).** A successful sign-in or restore mounts a fresh workspace. Session loss or the start of sign-out removes its navigation, cached views and subscriptions. Account responses and expiry callbacks belong to the session generation that started them. Older results cannot restore the workspace or end a newer session. [Regression evidence](../design/FE-01-AUDIT.md#fe-011--fix-verification)

## Alternatives

- **Memory only.** Simplest and leaves nothing on disk, but every restart requires sign-in. Kept as the fallback.
- **Renderer storage.** `localStorage` or cookies would expose the token to renderer code. Rejected by the Task 2.7 brief and NFR-001.
- **A native keychain module.** Libraries such as keytar add a native build to each platform. `safeStorage` ships with Electron and uses the same OS stores.
- **Refresh tokens.** The account API issues one 24-hour JWT and no refresh token ([ADR 012](012-account-sessions.md)). A longer-lived login would need a contract change.

## Risks and open details

- Anyone who can run code as the signed-in OS user can ask the OS key store to decrypt the file. This matches other desktop apps and is limited by the 24-hour lifetime and server-side revocation.
- On macOS, Keychain may ask the user to allow access the first time. Packaged signing (FR-036) affects that prompt: the [internal beta](045-internal-beta.md#signing) asks again after each update.
- Sign-out while offline leaves the server session valid until expiry. Server-side cleanup of expired sessions is follow-up work in ADR 012.
- A per-account local spool (ADR 004) and shared-computer account switching are not covered here.
- Real-OS verification of `safeStorage` on Windows, macOS and Linux is pending. Unit tests use fakes.

[Desktop account service](../../apps/desktop/src/main/account-service.ts), [session vault](../../apps/desktop/src/main/session-vault.ts) and [tests](../../apps/desktop/tests/account-service.test.ts)
