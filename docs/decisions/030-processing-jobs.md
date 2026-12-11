# ADR 030 · Processing jobs, Finalize & process and the PostgreSQL job queue

**Status** Part 1 of Task 3.2 is implemented on 2026-12-11: the job tables, manifest sealing, the coverage read, Finalize & process and job reads. Automated checks pass ([evidence](../TEST_STRATEGY.md#processing-jobs-and-finalize-task-32)). Nothing here is marked Verified: no worker runs, the desktop never seals a manifest and no two-laptop run exists. The execution design for workers (D1 to D4) was decided by the team leader on 2026-12-11. **Decisions D6, the capture-gap rule, the lock numbers and the response shapes are proposed and need team approval.** [FR-011](../requirements/SRS.md#fr-011), [FR-012](../requirements/SRS.md#fr-012), [NFR-003](../requirements/SRS.md#nfr-003) and [NFR-005](../requirements/SRS.md#nfr-005) apply. It builds on [ADR 005](005-upload-coverage.md), [ADR 014](014-project-authorization.md), [ADR 015](015-meetings-and-consent.md) and [ADR 018](018-audio-chunk-intake.md).

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                                                    | Status                                                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| D1  | PostgreSQL holds all job state and is the only queue. A worker claims a job with a lease using `SELECT … FOR UPDATE SKIP LOCKED`. There is no Redis job queue, Celery or queue library. The Redis Compose service stays as it is, unused by jobs.                                                           | Decided by the leader                                                 |
| D2  | Python workers never touch PostgreSQL, Redis or the audio volume. They use only a worker API.                                                                                                                                                                                                               | Decided by the leader                                                 |
| D3  | The worker API is a separate private Fastify listener in the same Node process, because the audio volume has a single owner (ADR 018). It shares the database pool and the storage owner, binds to loopback in development, is never published or tunnelled, and no worker route exists on the public port. | Decided by the leader; implemented in part 2                          |
| D4  | Audio reaches a worker only through the API, one chunk at a time, with the consent and quarantine checks on every read. The audio volume is never mounted into a worker.                                                                                                                                    | Decided by the leader; implemented in part 3                          |
| D5  | Text and items derived before a withdrawal stay. The withdrawer's audio is quarantined at once and is never read again. A withdrawal never fails or blocks a running job. The affected participants and times go in an internal column, never in the public job.                                            | Decided by the leader; the column exists, the writer is part 2        |
| D6  | A participant whose current consent is withdrawn when Finalize runs is excluded from the expected set and from the job inputs, exactly like a declined participant, and does not block.                                                                                                                     | **Proposed, needs team approval** (differs from the open PR #44 code) |
| D7  | No real participant's audio or transcript goes to a third-party AI provider unless the active consent notice version names that processing. Only team members and synthetic content are used with cloud providers until the notice is updated. See [Provider consent](#provider-consent-d7).                | Decided by the leader; no code in Task 3.2                            |
| D8  | Partial finalize is out of scope (Task 3.4). The `inputCoverage` and `omissions` fields stay, and Task 3.2 only writes `complete` and an empty list.                                                                                                                                                        | Decided by the leader                                                 |

## Implemented in part 1

### Tables (migration 0007)

- `processing_jobs` holds status (queued, the six stages, succeeded, failed, cancelled), input coverage, omissions, progress, current stage, stage checkpoints (at most 1 MiB), attempt count, lease owner and expiry, a bounded error (stage, snake-case code, message of 1 to 500 characters) and the internal withdrawal record. A partial unique index allows one active job per meeting. A finished job leaves room for a rerun, which is planned for part 2. Status and stage cannot disagree, and a lease has both an owner and an expiry or neither. A trigger keeps the meeting, the requester and the creation time of a job unchanged.
- `job_input_sessions` and `job_inputs` freeze what the job reads: for each session its participant, start time, clock uncertainty, expected count, capture gaps and clock samples, and for each chunk its sequence, offset, duration, size and SHA-256. Triggers reject any update or delete, and an insert is accepted only in the transaction that created the job. A deferred trigger requires at least one input. Later uploads, quarantine and manifest edits cannot change a frozen job.
- `recording_sessions` gains a `finalized` status, an expected chunk count, capture gaps and clock samples. The migration only adds columns and widens one check constraint (`recording_sessions_status_valid`). Nothing is dropped.

### Sealing a manifest

`PUT /api/v1/recording-sessions/:sessionId/finalization` seals the expected count, gaps and clock samples (ADR 005). Only the participant who owns the session may seal it, and only while their consent is the one the session was opened with. An identical replay returns 200. A different manifest, or a count below the chunks already received, returns 409 `recording_manifest_conflict`. A chunk at or beyond the sealed count returns 409 `outside_recording_manifest`. A chunk below the count may still arrive after sealing. `GET /api/v1/recording-sessions/:sessionId` reads the status. Sealing and reading do not need the audio volume.

### Coverage and Finalize

- `GET /api/v1/meetings/:meetingId/recording-coverage` (owner or leader) reads one snapshot. A session is **complete** when it is sealed, its grant still matches, the received chunks equal the expected count and there is at least one chunk. A participant is **missing** without a usable session and **incomplete** with an unsealed session, missing sequence ranges or no chunk.
- `POST /api/v1/meetings/:meetingId/processing-jobs` (owner or leader, `Idempotency-Key` required) locks the meeting row, rechecks the caller's role and the coverage under that lock, freezes the inputs and creates the queued job in one transaction. It answers 202 with the job. Replaying the key returns the stored response. Another key after a job exists returns 409 `processing_already_requested`. An unended meeting returns 409 `meeting_not_ended`. Missing or incomplete inputs return 409 `recordings_incomplete` with the coverage list.
- The meeting row lock excludes uploads, sealing, joins and consent writes for the length of the transaction, so the frozen set cannot change underneath it. Finalize sets a lock timeout of three seconds. A wait behind a slow upload, a deadlock or a serialization failure returns **503 `processing_busy` with `Retry-After: 2`** instead of hanging. The same `Idempotency-Key` can be retried.
- `GET /api/v1/processing-jobs/:jobId` and `GET /api/v1/meetings/:meetingId/processing-jobs/latest` (any member, capability `processing.read`) read a job. `latest` returns 404 `processing_job_not_found` when the meeting has none and follows a rerun to the newest job. The public job has no participant identifier, lease, checkpoint or internal withdrawal record.

### Withdrawal after sealing

A withdrawal quarantines the participant's sessions with status `open` or `finalized`. This and the new status are the only changes to Phase 2 behavior. A sealed session is quarantined like an open one, so its audio is never read again (ADR 018). A job that already froze that session keeps its job rows (D5). Tests show the quarantine, and that consent, attendance and the other participants' sessions are unchanged.

### Coverage rules proposed here

- **D6.** The expected set is the participants whose current consent is granted. A declined, pending or withdrawn participant is outside it and is not named in coverage or in a 409 body. The meeting read already shows the owner and leader each participant's consent state, so coverage reveals nothing more.
- **Capture gaps.** ADR 005 says each participant seals the expected chunk count and gaps and that a deliberate pause is recorded as a timeline gap. Neither it nor the OpenAPI `CaptureGap` kind (`paused` or `interrupted`) says that a gap makes a session incomplete, so gaps do **not** block completeness. They are stored in the frozen snapshot. A laptop that crashed mid-meeting and sealed an interrupted gap can therefore finalize. A reviewer who wants interrupted gaps to block must say so, and Task 3.4 may add a partial-input path.
- **Numbers and shapes.** The three-second lock timeout, `Retry-After: 2`, the 1 MiB checkpoint limit, the 256 KiB sealing body limit, the error codes above and the `ProcessingBlocked` body are proposals.

## Planned, not implemented

- Part 2 adds the private worker API (D3), leases, stage checkpoints, a periodic sweep of expired leases, the single server function that publishing routes call after a withdrawal (D5) and the three rerun modes. It also adds `docs/api/WORKER_API.md` and a dev fake worker.
- Part 3 adds the per-chunk audio read for workers (D4) with the consent and quarantine check on each read.
- The desktop does not call the sealing route yet. [ADR 027](027-upload-queue.md) assigns manifest sealing to Task 3.9 and [ADR 029](029-leader-live-status.md) to Task 3.2. Until a desktop task seals manifests, Finalize cannot become eligible for recordings made on real laptops. The team should settle which task owns it.

## Provider consent (D7)

[ADR 020](020-extraction-stage.md) and [NFR-003](../requirements/SRS.md#nfr-003) allow the speech and extraction stages to call a provider chain that can include a cloud provider. The seeded consent notice `recording-v1` says the track is uploaded "to the project server to produce a transcript and reviewable meeting information for authorized project users". It names no third-party provider. So no real participant's audio or transcript may go to a third-party provider until the active notice version names that processing. Until then use team members who know about it, and synthetic content, with cloud providers. Task 3.2 contains no provider call and **does not change the notice**.

**Follow-up ticket for Task 3.11 (text).** "Before the speech worker sends any real participant's audio to Groq or another third-party service, the consent notice must name that processing. Draft a new notice version that names each provider class that receives audio or text and what it does. Make the worker API refuse provider calls for a job whose consent notice version does not name them. Keep the team-members-and-synthetic-content rule until the version ships. Re-ask existing participants under ADR 015 when the version changes. Cross-check [ADR 020](020-extraction-stage.md) and [NFR-003](../requirements/SRS.md#nfr-003)."

## Open for the team

- Approve D6, the gap rule and the numbers above, or name changes.
- Decide whether interrupted gaps should ever block Finalize.
- Settle which task adds the desktop sealing call.
- Approve the notice follow-up for Task 3.11.
