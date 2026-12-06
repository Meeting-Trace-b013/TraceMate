# ADR 018 · Consent-gated audio chunk intake

**Status** Accepted for Task 2.5. Permanent deletion of quarantined content remains open and requires approval before real-user deployment. [Features pp. 3–5](../requirements/TraceMate-Features-2026-11-30.pdf#page=3), [ADR 005](005-upload-coverage.md), [ADR 007](007-retention-deletion.md), [ADR 015](015-meetings-and-consent.md)

## Ownership and admission

A signed-in project member can open one recording session against their own attendance and its current grant while the meeting is live. The session persists the grant ID and timing estimate. Every upload and receipt replay checks the same current grant. An unknown session and another user's session return equivalent not-found responses. The server treats each recording session as a separate participant track.

The binary PUT has a 2 MiB body limit and an independent 30-second decoded-audio limit. FFmpeg decodes the complete native FLAC, checks frame integrity, and supplies decoded sample counts, sample rates and channel counts. The API checks the STREAMINFO digest when present, verifies SHA-256 over the submitted bytes, enforces 16 kHz mono, and requires the duration header to equal the decoded duration rounded up to a whole millisecond.

The admission window closes 24 hours after the authoritative meeting end. PostgreSQL supplies the current server time. Timing checks use the estimated UTC session start, clock uncertainty, monotonic chunk offset and actual decoded duration. The earliest estimated start must be at or after meeting start and the matching grant. The nominal end must fit by the server's current time and, when present, the actual meeting end. These consistency checks cannot verify when the client recorded the audio. No additional allowance extends the meeting or consent boundaries. The cutoff also applies to retries.

## Consent and quarantine

Upload commits and consent writes take a shared lock on the meeting row before an exclusive lock on the participant row. If withdrawal commits first, an incoming upload cannot publish a receipt. If an upload commits first, withdrawal quarantines the participant's recording sessions in the same transaction as the consent event. The server rejects delivery and receipt replays on those sessions after withdrawal, including after a restart.

Quarantined bytes stay private and unavailable for playback, transcription, AI processing, evidence retrieval and ordinary download. Task 2.5 exposes no audio read route. Future consumers must enforce the same quarantine and current-consent checks. Prior audio remains on disk until a separate permanent deletion and backup policy is approved. Re-grant after withdrawal, replacing a session bound to a superseded grant, manifest sealing and finalization remain separate work.

## Storage and crash recovery

A dedicated private POSIX volume serves one API deployment. PostgreSQL stores immutable receipts and a storage namespace. Under a shared PostgreSQL advisory transaction lock, the API writes a private temporary file, syncs it, atomically renames it on the same filesystem, syncs the directory where supported, and commits the receipt with synchronous commit before acknowledging. The session and zero-indexed sequence uniquely identify a chunk. Equal retries return the original receipt after verifying stored file length and digest. Conflicting bytes or timing return 409. A missing or damaged committed file returns 503, preserving the receipt for recovery.

On API startup an exclusive advisory transaction lock excludes active audio writers while the service removes staging files and final objects without receipts from its namespace. An upload that cannot confirm commit leaves its final object for reconciliation. A known failed receipt write can clean up immediately. Restarts retain every referenced object, including quarantined ones. The deployment should back up PostgreSQL and its audio volume together once the backup and deletion policy is approved.

[API contract](../api/CONTRACT_NOTES.md#recording-session-and-chunk-intake), [database design](../architecture/DATABASE_DESIGN.md), [test strategy](../TEST_STRATEGY.md#audio-intake-verification)
