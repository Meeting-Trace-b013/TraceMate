# Local audio storage and recovery

**Status** Accepted for the functional baseline. Implementation details and results are tracked separately.

[Features, pp. 3–5](../requirements/TraceMate-Features-2026-11-30.pdf#page=3) specifies local SQLite persistence, short FLAC chunks, Interrupted recovery and offline upload retry.

## Problem

Network loss and crashes can sever the link between encoded files, local journal records and durable server receipts.

## Selected behavior

Journal sessions, chunk metadata, receipts and pause/resume events in per-account SQLite. Store FLAC bytes privately. A proposal uses temporary writes, atomic rename and reconciliation of files and rows. Seal the open chunk on orderly quit. A crashed session is Interrupted, retaining saved chunks for retries without silently restarting the mic. Revalidate identity and consent before retrying.

Task 2.10 implements session and chunk journaling, file publication and integrity reconciliation in [ADR 023](023-recording-persistence.md). The desktop keeps one profile database with explicit account and API-origin scope. Task 2.11 adds the pause/resume journal, marks unclosed rows Interrupted after reconciliation and exposes saved-session metadata to the signed-in account. [ADR 024](024-recording-lifecycle.md)

## Risks and open details

Validate durability order, disk quotas, SQLite recovery and encryption. Block queued sends immediately on withdrawal. Apply local cleanup three days after confirmed upload.

**Task 3.6 hand-off.** [ADR 027](027-upload-queue.md) implements the offline upload retry, recovery uploads and the immediate block of queued sends on withdrawal, and records each receipt time. Local cleanup three days after confirmed upload, encryption and quotas are not implemented and remain open.
