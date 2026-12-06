# ADR 018 · Consent-gated audio chunk intake

**Status** Accepted for Task 2.5. The audio decision was numbered ADR 017 in the original PR #21 head. Permanent deletion of quarantined content remains open and requires approval before real-user deployment. [Features pp. 3–5](../requirements/TraceMate-Features-2026-11-30.pdf#page=3), [ADR 005](005-upload-coverage.md), [ADR 007](007-retention-deletion.md), [ADR 015](015-meetings-and-consent.md)

## Ownership and admission

A signed-in project member can open one recording session against their own attendance and its current grant while the meeting is live. The session persists the grant ID and timing estimate. Every upload and receipt replay checks the same current grant. An unknown session and another user's session return equivalent not-found responses. The server treats each recording session as a separate participant track.

The binary PUT has a 2 MiB body limit and an independent 30-second decoded-audio limit. FFmpeg decodes the complete native FLAC, checks frame integrity, and supplies decoded sample counts, sample rates and channel counts. The API checks the STREAMINFO digest when present, verifies SHA-256 over the submitted bytes, enforces 16 kHz mono, and requires the duration header to equal the decoded duration rounded up to a whole millisecond.

The admission window closes 24 hours after the authoritative meeting end. PostgreSQL supplies the current server time. Timing checks use the estimated UTC session start, clock uncertainty, monotonic chunk offset and actual decoded duration. The earliest estimated start must be at or after meeting start and the matching grant. The nominal end must fit by the server's current time and, when present, the actual meeting end. These consistency checks cannot verify when the client recorded the audio. No additional allowance extends the meeting or consent boundaries. The cutoff also applies to retries.

By default the API holds eight upload slots, enough for one upload per team member plus one retry for a seven-person team. It reserves a slot after access checks and before buffering the body. Each admitted body has 20 seconds to arrive. An expired body returns 408 and closes that connection. Full admission or decoder capacity returns 429 with Retry-After. Disconnected requests release their slots when reception ends or their already-started server work finishes. The separate four-process FFmpeg limit and five-second decoder deadline remain in effect. FFmpeg receives only executable-resolution and platform settings and a fixed locale.

## Consent and quarantine

Upload commits and consent writes take a shared lock on the meeting row before an exclusive lock on the participant row. If withdrawal commits first, an incoming upload cannot publish a receipt. If an upload commits first, withdrawal quarantines the participant's recording sessions in the same transaction as the consent event. Withdrawal explicitly sets synchronous PostgreSQL commit inside that transaction, including when the database connection defaults to asynchronous commit. The server rejects delivery and receipt replays on those sessions after withdrawal, including after a restart.

Quarantined bytes stay private and unavailable for playback, transcription, AI processing, evidence retrieval and ordinary download. Task 2.5 exposes no audio read route. Future consumers must enforce the same quarantine and current-consent checks. Prior audio remains on disk until a separate permanent deletion and backup policy is approved. Re-grant after withdrawal, replacing a session bound to a superseded grant, manifest sealing and finalization remain separate work.

## Storage and crash recovery

One API instance owns a dedicated private POSIX volume. A dedicated PostgreSQL session holds an exclusive advisory ownership lock for that instance. PostgreSQL stores the volume ID alongside its storage namespace and receipts. A private marker on the volume records the corresponding IDs. A matching restart can reclaim the lease. Missing or different identity metadata and concurrent owner attempts prevent startup. An instance that loses ownership rejects uploads. Under a shared PostgreSQL advisory transaction lock, the API writes a private temporary file, syncs it, atomically renames it on the same filesystem, syncs the directory where supported, and commits the receipt with synchronous commit before acknowledging. The session and zero-indexed sequence uniquely identify a chunk. Equal retries return the original receipt after verifying stored file length and digest. Conflicting bytes or timing return 409. A missing or damaged committed file returns 503, preserving the receipt for recovery.

On API startup an exclusive advisory transaction lock excludes active audio writers while the service removes staging files and final objects without receipts from its namespace. An upload that cannot confirm commit leaves its final object for reconciliation. A known failed receipt write can clean up immediately. Restarts retain every referenced object, including quarantined ones. The deployment should back up PostgreSQL and its audio volume together once the backup and deletion policy is approved.

## Upgrade and Task 2.6 handoff

Migration 0005 adds the binding field and preserves the existing namespace and all receipts. On first startup with no database binding, the API can adopt a legacy volume only after it verifies every committed file against its receipt. On a fresh database it initializes the designated private volume. After binding, retain the marker, namespace and receipt files together. If the identity or original volume is unavailable, stop and recover the existing matching volume through an approved operational procedure. Do not regenerate the marker or clear the database binding.

Task 2.6 must use the existing database binding, volume namespace and receipt paths for any storage work. Keep intake ownership and reconciliation in the API instance. Changes to mount layout, copying or restoring audio, and any new audio consumer need to preserve the quarantine and single-owner guarantees. This task leaves permanent deletion and backup restoration open.

[API contract](../api/CONTRACT_NOTES.md#recording-session-and-chunk-intake), [database design](../architecture/DATABASE_DESIGN.md), [test strategy](../TEST_STRATEGY.md#audio-intake-verification)
