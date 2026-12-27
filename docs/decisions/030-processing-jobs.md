# ADR 030 · Processing jobs, Finalize & process and the PostgreSQL job queue

## Project leadership amendment

[ADR 040](040-meeting-host-authorization.md) gives recording coverage, Finalize & process, reruns, naming omissions and the per-participant omission details to the **current Meeting Host only**; the Leader and Co-Leaders have them only while they host. Other members see that coverage is partial. Processing still requires the existing eligible inputs and job locks, and a partial finalize runs when the omissions are named. Where the text below names owners or leaders, ADR 040 wins.

**Status** Parts 1, 2 and 3 of Task 3.2 are implemented on 2026-12-11 and 2026-12-12. Part 1: the job tables, manifest sealing, the coverage read, Finalize & process and job reads ([evidence](../TEST_STRATEGY.md#processing-jobs-and-finalize-task-32)). Part 2: the private worker API, leases, the state machine, checkpoints, the lease sweep, the withdrawal record and the three reruns (FIX-04 later added a fourth, [`include_late_audio`](#late-audio-only-through-a-rerun)), tested with a development fake worker ([evidence](../TEST_STRATEGY.md#private-worker-api-leases-and-reruns-task-32-part-2)). Part 3: the checked audio read for workers, tested over live HTTP with a real audio volume ([evidence](../TEST_STRATEGY.md#checked-audio-read-task-32-part-3)). Task 3.4 adds partial finalize on 2026-12-12 ([below](#partial-finalize-task-34), [evidence](../TEST_STRATEGY.md#partial-finalize-task-34)). FIX-04 adds processing the audio a participant has on 2026-12-15 ([below](#processing-the-audio-a-participant-has-fix-04)). FIX-08 limits who was left out, and whose audio has gaps, to owners and leaders on 2026-12-16 ([below](#who-can-see-the-omissions)). Nothing here is marked Verified: **no real worker has run against the API**, the desktop never seals a manifest, no two-laptop run exists and hosted CI has not run. The execution design for workers (D1 to D4) was decided by the team leader on 2026-12-11. **Decisions D6, the capture-gap rule, the lock numbers, the lease numbers, the progress weights, the rerun rules and the response shapes are proposed and need team approval.** [FR-011](../requirements/SRS.md#fr-011), [FR-012](../requirements/SRS.md#fr-012), [NFR-003](../requirements/SRS.md#nfr-003) and [NFR-005](../requirements/SRS.md#nfr-005) apply. It builds on [ADR 005](005-upload-coverage.md), [ADR 014](014-project-authorization.md), [ADR 015](015-meetings-and-consent.md) and [ADR 018](018-audio-chunk-intake.md).

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

> **Superseded in part (DOC-23, 2026-12-26).** [ADR 037](037-account-recording-consent.md) changed D4, D5 and D6 ([below](#amended-by-adr-037)): Finalize includes every participant who had consent at some time in the meeting, text from audio recorded before a withdrawal is kept, and the checked audio read refuses only a quarantined session, without asking for current consent. Sessions of one participant are linked across a new grant, so the open cases of [Accepting the notice again](#accepting-the-notice-again-task-322) no longer strand earlier recordings. Summary publishing is implemented. The [recording consent notice](../legal/recording-consent.md) names the providers since 2026-12-23 (D7), but `tm-speech work` still asks for `--allow-providers`. The text below records the decisions as delivered.

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                                                    | Status                                                                         |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| D1  | PostgreSQL holds all job state and is the only queue. A worker claims a job with a lease using `SELECT … FOR UPDATE SKIP LOCKED`. There is no Redis job queue, Celery or queue library. The Redis Compose service stays as it is, unused by jobs.                                                           | Decided by the leader                                                          |
| D2  | Python workers never touch PostgreSQL, Redis or the audio volume. They use only a worker API.                                                                                                                                                                                                               | Decided by the leader                                                          |
| D3  | The worker API is a separate private Fastify listener in the same Node process, because the audio volume has a single owner (ADR 018). It shares the database pool and the storage owner, binds to loopback in development, is never published or tunnelled, and no worker route exists on the public port. | Decided by the leader; implemented in part 2 ([below](#implemented-in-part-2)) |
| D4  | Audio reaches a worker only through the API, one chunk at a time, with the consent and quarantine checks on every read. The audio volume is never mounted into a worker.                                                                                                                                    | Decided by the leader; implemented in part 3 (see below)                       |
| D5  | Text and items derived before a withdrawal stay. The withdrawer's audio is quarantined at once and is never read again. A withdrawal never fails or blocks a running job. The affected participants and times go in an internal column, never in the public job.                                            | Decided by the leader; implemented in part 2 (the record and the function)     |
| D6  | A participant whose current consent is withdrawn when Finalize runs is excluded from the expected set and from the job inputs, exactly like a declined participant, and does not block.                                                                                                                     | **Accepted as implemented on 2026-12-23** (differed from the open PR #44 code) |
| D7  | No real participant's audio or transcript goes to a third-party AI provider unless the active consent notice version names that processing. Only team members and synthetic content are used with cloud providers until the notice is updated. See [Provider consent](#provider-consent-d7).                | Decided by the leader; no code in Task 3.2                                     |
| D8  | Partial finalize was left out of Task 3.2, which only wrote `complete` and an empty list. **Replaced by D9 on 2026-12-12.**                                                                                                                                                                                 | Replaced by D9                                                                 |
| D9  | Partial finalize is in (Task 3.4). The owner or leader names the participants to leave out, and nothing is ever dropped automatically. At least one complete recording remains, and the job records `partial` coverage and what was left out. See [Partial finalize](#partial-finalize-task-34).            | Decided by the leader on 2026-12-12; details proposed                          |

## Implemented in part 1

### Tables (migration 0007)

- `processing_jobs` holds status (queued, the six stages, succeeded, failed, cancelled), input coverage, omissions, progress, current stage, stage checkpoints (at most 1 MiB), attempt count, lease owner and expiry, a bounded error (stage, snake-case code, message of 1 to 500 characters) and the internal withdrawal record. A partial unique index allows one active job per meeting. A finished job leaves room for a rerun (part 2). Status and stage cannot disagree, and a lease has both an owner and an expiry or neither. A trigger keeps the meeting, the requester and the creation time of a job unchanged.
- `job_input_sessions` and `job_inputs` freeze what the job reads: for each session its participant, start time, clock uncertainty, expected count, capture gaps and clock samples, and for each chunk its sequence, offset, duration, size and SHA-256. Triggers reject any update or delete, and an insert is accepted only in the transaction that created the job. A deferred trigger requires at least one input. Later uploads, quarantine and manifest edits cannot change a frozen job.
- `recording_sessions` gains a `finalized` status, an expected chunk count, capture gaps and clock samples. The migration only adds columns and widens one check constraint (`recording_sessions_status_valid`). Nothing is dropped.

### Sealing a manifest

`PUT /api/v1/recording-sessions/:sessionId/finalization` seals the expected count, gaps and clock samples (ADR 005). Only the participant who owns the session may seal it, and only while their consent is the one the session was opened with. An identical replay returns 200. A different manifest, or a count below the chunks already received, returns 409 `recording_manifest_conflict`. A chunk at or beyond the sealed count returns 409 `outside_recording_manifest`. A chunk below the count may still arrive after sealing. `GET /api/v1/recording-sessions/:sessionId` reads the status. Sealing and reading do not need the audio volume.

### Coverage and Finalize

- `GET /api/v1/meetings/:meetingId/recording-coverage` (owner or leader) reads one snapshot. A session is **complete** when it is sealed, its grant still matches, the received chunks equal the expected count and there is at least one chunk. A participant is **missing** without a usable session and **incomplete** with an unsealed session, missing sequence ranges or no chunk.
- `POST /api/v1/meetings/:meetingId/processing-jobs` (owner or leader, `Idempotency-Key` required) locks the meeting row, rechecks the caller's role and the coverage under that lock, freezes the inputs and creates the queued job in one transaction. It answers 202 with the job. Replaying the key returns the stored response. Another key after a job exists returns 409 `processing_already_requested`. An unended meeting returns 409 `meeting_not_ended`. Missing or incomplete inputs return 409 `recordings_incomplete` with the coverage list.
- The meeting row lock excludes uploads, sealing, joins and consent writes for the length of the transaction, so the frozen set cannot change underneath it. Finalize sets a lock timeout of three seconds. A wait behind a slow upload, a deadlock or a serialization failure returns **503 `processing_busy` with `Retry-After: 2`** instead of hanging. The same `Idempotency-Key` can be retried.
- `GET /api/v1/processing-jobs/:jobId` and `GET /api/v1/meetings/:meetingId/processing-jobs/latest` (any member, capability `processing.read`) read a job. `latest` returns 404 `processing_job_not_found` when the meeting has none and follows a rerun to the newest job. The public job has no lease, checkpoint or internal withdrawal record. It carries a participant identifier only in the `omissions` and `partialInputs` of a partial job ([Task 3.4](#partial-finalize-task-34), [FIX-04](#processing-the-audio-a-participant-has-fix-04)), and since FIX-08 only an owner or leader receives those entries ([below](#who-can-see-the-omissions)).

### Withdrawal after sealing

A withdrawal quarantines the participant's sessions with status `open` or `finalized`. This and the new status are the only changes to Phase 2 behavior. A sealed session is quarantined like an open one, so its audio is never read again (ADR 018). A job that already froze that session keeps its job rows (D5). Tests show the quarantine, and that consent, attendance and the other participants' sessions are unchanged.

### Coverage rules proposed here

- **D6.** The expected set is the participants whose current consent is granted. A declined, pending or withdrawn participant is outside it and is not named in coverage or in a 409 body. The meeting read already shows the owner and leader each participant's consent state, so coverage reveals nothing more.
- **Capture gaps.** ADR 005 says each participant seals the expected chunk count and gaps and that a deliberate pause is recorded as a timeline gap. Neither it nor the OpenAPI `CaptureGap` kind (`paused` or `interrupted`) says that a gap makes a session incomplete, so gaps do **not** block completeness. They are stored in the frozen snapshot. A laptop that crashed mid-meeting and sealed an interrupted gap can therefore finalize. A reviewer who wants interrupted gaps to block must say so. Task 3.4 did not change this rule: a gap never makes a session incomplete, and no omission is written for one.
- **Numbers and shapes.** The three-second lock timeout, `Retry-After: 2`, the 1 MiB checkpoint limit, the 256 KiB sealing body limit, the error codes above and the `ProcessingBlocked` body are proposals.

## Implemented in part 2

### The private worker listener (D3)

`buildServer` builds a **second Fastify instance** when the settings allow it and exposes it as `app.workerApp` (and `app.workerApi`, which also holds the sweep). The listener shares the database pool, never opens a second audio-owner lock and starts and stops with the public one: `index.ts` listens on both, and the shutdown hook closes the worker listener and its sweep first, then the audio ownership lock, then the pool. The public `buildServer(config)` call is unchanged for every existing test. Part 3 hands the same single storage holder to the audio route.

- **Fail closed.** The worker listener exists only when `WORKER_API_TOKEN` has **at least 32 characters** and a database is configured. Otherwise there is no listener and no worker route, the public API starts normally, and the entry point logs why (never the value).
- **Token.** Every request needs `Authorization: Bearer <token>`, compared in constant time (both sides are hashed first, so the length leaks nothing). A user's access token is refused on the worker port (401) and the worker token is refused on the public port (401). The worker routes do not exist on the public port (404) and no public route exists on the worker port (404).
- **Network.** In development the host defaults to `127.0.0.1`. Inside the Compose api container it is `0.0.0.0`, because workers reach it from other containers and a container's loopback is not reachable from them. It stays private because the Compose file does not list port 3001 under `ports`, so Docker does not publish it, and the tunnel points at port 3000 only. Anything on the Compose network can reach it, and a request still needs the token. A reviewer must never add the port to `ports` or to a tunnel route.
- **Settings** (all in [WORKER_API.md](../api/WORKER_API.md#settings-api-side)): `WORKER_API_TOKEN`, `WORKER_API_HOST`, `WORKER_API_PORT` (3001), `WORKER_API_LEASE_SECONDS` (60), `WORKER_API_MAX_ATTEMPTS` (3) and, since part 3, `WORKER_API_READ_SLOTS` (4).
- **Token generation.** `npm run deploy:init` and `deploy:up` generate it into the ignored `infra/.env.server`, and `deploy:quick -- up` into `infra/.env.quick`, only when the value is missing or empty. They never regenerate or overwrite an existing token, the database password or a tunnel setting (a test runs the helper three times and compares the file byte for byte).

### Queue and lease (D1)

- **Claim.** A worker claims the oldest queued job inside one transaction: expired leases are handled first, then `SELECT … WHERE status = 'queued' AND lease_until IS NULL ORDER BY created_at, id … FOR UPDATE SKIP LOCKED`. The claim sets the lease owner and expiry, adds 1 to `attempt_count` and adds 1 to the new `lease_epoch`. A claimed job reads `queued` until its first stage starts. A worker ID that already holds a live lease gets the same claim back, so a lost response cannot orphan a job (NFR-005).
- **Fencing token.** `lease_epoch` rises on every claim. Each worker call must send the worker ID and the current epoch, and the lease must not have ended. The job row is locked and updated in one transaction (compare-and-set on the epoch), so a late or duplicate worker cannot write even when the same worker ID claims again. A write answers `409 lease_lost`. A trigger forbids lowering the epoch.
- **Expiry.** An expired lease puts the job back to `queued` **keeping its progress, finished stages and checkpoints**, or, when `attempt_count` has reached the maximum, fails it with the bounded code `max_attempts_exceeded` at the stage that was running. The next claim is attempt + 1. Expiry runs on every claim and in a **sweep every 15 seconds** (a named constant) in the API process. The sweep locks rows with `SKIP LOCKED`, so several API processes can run it together and each expired job is handled once. It runs one pass at a time, stops on server close (the close waits for a pass in flight), and takes its time from an injectable clock, which the tests move.
- **A worker-reported failure is terminal.** `POST …/fail` ends the job as `failed` at once, with the worker's stage, code and message, and **nothing retries it**. Only lease expiry requeues a job. A person decides what happens to a failed job through a rerun. This keeps a deterministic bug from burning attempts.
- **Every accepted write also extends the lease**, and a heartbeat route does it explicitly. The advice is one heartbeat per third of the lease (20 s by default).

### State machine and progress

One pure function, `transition(state, event)` in `state.ts`, holds every rule (events: claim, start stage, report progress, complete stage, complete job, fail, lease expired). The store reads the locked row, calls it and writes the result. The stage order is fixed: preparing, transcribing, synchronizing, extracting, summarizing, validating. A stage starts only when every earlier stage is complete, repeats are no-ops (NFR-005), and a finished job accepts nothing. `cancelled` is reserved: nothing sets it and there is no client route.

Progress weights (proposed): preparing 5, transcribing 45, synchronizing 10, extracting 25, summarizing 10, validating 5. Progress is the finished weight plus an optional measured fraction of the running stage, rounded down and capped at 99 until the job succeeds. It never decreases, whatever order calls arrive in, including across a requeue.

### Checkpoints

`stage_checkpoints` stores `{ stage: { completed, data } }`. The data is opaque JSON. One checkpoint is limited to 128 KiB of JSON text, and the column to 1 MiB in the database. Small numbers cost more as `jsonb` than as text, so six full checkpoints can exceed the column. The API then answers `413 checkpoint_too_large` and leaves the job unchanged. A checkpoint cannot change after its stage completes.

### Withdrawals during a job (D5)

`findWithdrawalsSinceFreeze(database, jobId)` in `processing/withdrawals.ts` returns who withdrew after the freeze, with times: a participant in the job's frozen sessions whose current consent is withdrawn, or any of whose frozen sessions is quarantined. Everyone in the inputs was consenting at the freeze (D6), so anyone listed withdrew since. The API stores the list in `internal_withdrawals` when a job **completes or fails**. The column and the list never appear in a public response, a log line or an error. A withdrawal never fails or blocks a job: the manifest stays readable, and the job finishes.

**Rule for later routes: every route that publishes text, items or a summary derived by a job must call `findWithdrawalsSinceFreeze` first.** D5 keeps what was derived before the withdrawal and forbids new output from the withdrawn audio, so the publishing route uses the list to flag or hold output derived from a listed participant after their withdrawal time. How each publishing route applies that is that route's decision. The read takes no lock. A withdrawal that commits right after it is the residual window, the same one the audio route in part 3 documents ([below](#the-residual-window)).

### Reruns

`POST /api/v1/processing-jobs/:jobId/reruns` (owner or leader, capability `processing.rerun`, `Idempotency-Key` required, body `{"mode": …}`) returns 202 with a **new job**. The rules below are proposed.

- The new row links to the old one (`previous_job_id`, `rerun_mode`). The old job **keeps its `failed` or `succeeded` state** and gets `superseded_at`. The new job copies the old job's frozen sessions and chunks inside the creating transaction, so a job's snapshot is its own and stays immutable. A unique index allows one rerun per job, and the one-active-job index still holds because the old job is finished.
- Only the **newest** job of a meeting can be rerun, and only once it has finished: a running job gives `409 processing_active`, a replaced job `409 job_superseded`, a cancelled job `409 rerun_not_available`. Finalize keeps its rule (another request after a job exists is `409 processing_already_requested`) and cannot start a rerun.
- `resume_from_checkpoint`: only from a `failed` job (`409 rerun_requires_failed_job`). The new job carries the completed stages and checkpoints before the failed stage and restarts at the failed stage.
- `from_start`: from `failed` or `succeeded`. No checkpoints. It is **refused with `409 rerun_blocked_by_withdrawal`** when a participant in the frozen inputs has withdrawn since the freeze, because starting over would drop text that was derived before the withdrawal and the withdrawn audio can never be read again. The answer does not say who. The caller can resume or rerun the analysis instead.
- `analysis_only`: from `failed` or `succeeded` with the transcript complete (preparing, transcribing and synchronizing). It carries those stages and reruns extracting, summarizing and validating. Otherwise `409 rerun_requires_transcript`.
- The rerun locks the meeting row first (the Finalize order), so a withdrawal cannot slip between the withdrawal check and the new job. A lock held longer than three seconds gives `503 processing_busy` with `Retry-After: 2`.
- **Published results.** Task 3.5 publishes qualifying approvals from persisted first-run items. A rerun never deletes or edits what an earlier job produced. Review returns `409 rerun_publication_pending` on approval of rerun items while the relationship to earlier approvals and tasks remains open, except for most items of a [resumed job](006-reviewer-permissions.md#items-of-a-resumed-job). [ADR 006](006-reviewer-permissions.md#task-35-implementation-and-follow-up)

The public job gains `previousJobId`, `rerunMode` and `supersededAt` (all nullable), so a client can tell a rerun from the first job.

### Migration 0008

Adds `lease_epoch`, `previous_job_id`, `rerun_mode` and `superseded_at` to `processing_jobs`, checks that tie the rerun columns together and allow `superseded_at` only on a finished job, a unique index on `previous_job_id`, and an extended identity trigger. Nothing is dropped, no status value is added and existing rows keep their values (an upgrade test from migration 0007 shows it).

### Sealing ownership (ADR 027, ADR 029)

[ADR 027](027-upload-queue.md) assigned manifest sealing to Task 3.9 and [ADR 029](029-leader-live-status.md) to Task 3.2 for the same step. The leader settled it on 2026-12-11: **the server side (the sealing route, coverage and Finalize) is Task 3.2. The desktop side, calling the sealing route, is a separate desktop task.** That task was added without a task number as desktop manifest sealing (unassigned) and is **implemented on the desktop since 2026-12-13**: the upload queue seals each API session once the meeting has ended, and it gives `409 outside_recording_manifest` (a chunk at or beyond the sealed count) its own non-retryable chunk outcome, so the audio stays on the laptop and the participant's other chunks are not held back. Task 3.2 itself changed no desktop code. The rules, the gap mapping and the parts still to approve are in [ADR 027](027-upload-queue.md#manifest-sealing-desktop-manifest-sealing-unassigned).

## Implemented in part 3

### The checked audio read (D4)

`GET /internal/v1/processing/jobs/{jobId}/audio/{sessionId}/{sequence}` exists only on the worker listener ([contract](../api/WORKER_API.md#reading-audio)). The public API still has **no** audio read route, and the public recording routes have no read of a chunk. The route returns one frozen chunk of the job's own inputs as `audio/flac` with `Content-Length`, `X-Chunk-Sha256`, `X-Chunk-Duration-Ms`, `X-Chunk-Start-Offset-Ms` and `Cache-Control: no-store`. It accepts no path, storage key, range or query value, has no listing and no `HEAD`, and never returns more than one chunk (at most 2 MiB).

Every read runs the same checks in the same order (`processing/audio-read.ts`):

1. The worker token, then the lease with the fencing token (the same rule as every worker call). A worker without the current lease gets `409 lease_lost`.
2. The job is not finished (`409 job_finished`) and `(sessionId, sequence)` is in this job's frozen `job_inputs`. An unknown session, another job's session and a sequence outside the job give one and the same `404 audio_chunk_not_found`.
3. The participant's **current** consent and the session's quarantine state, read under the existing lock order: the shared audio lock and volume ownership check, then the meeting `FOR SHARE`, then the participant `FOR SHARE` (uploads take the participant `FOR UPDATE`, withdrawal takes it `FOR UPDATE` too, so a withdrawal and a check serialize). A consent that is not `granted` or a quarantined session gives `409 consent_withdrawn`. No file is opened. The job is **not** failed. The API records the withdrawal list in `internal_withdrawals` in a separate short transaction that locks only the job row, so the lock order of Finalize and reruns (meeting, then job) is not inverted.
4. The stored file's length, private mode and SHA-256 are checked against the receipt that was frozen into the job, with `AudioStorage.readVerified` (new; `verify` and the upload path are unchanged). A missing, shortened or changed file gives `503 audio_chunk_unavailable`. The receipt and the file are never changed or deleted by a read (ADR 018). Unverified bytes are never sent.
5. The check in step 3 runs again immediately before the first byte is sent. The verified bytes sit in memory (a chunk is at most 2 MiB), so the second check costs one short transaction and no second file read.

The lease and frozen-input checks use plain reads and take no lock on the job row. Reading is not a heartbeat and does not extend the lease.

The authorization transaction sets `lock_timeout` to 5 s and `statement_timeout` to 10 s. When either is hit (for example a withdrawal that holds the participant row for more than 5 s), the read answers `503 processing_unavailable` with `Retry-After: 2`, like every other worker route, sends no bytes, leaves the job and its lease alone and frees its read slot. A statement timeout is mapped the same way as a lock timeout (`isStatementTimeout` next to `isRetryableLockError`). Every answer on the worker listener, refusals included, carries `Cache-Control: no-store` from the listener's `onRequest` hook.

**Cost.** Two short read transactions per chunk (the lease, membership, volume ownership and consent reads), one file read, one SHA-256 over at most 2 MiB. A two-hour meeting with two tracks is about 480 chunks of 30 s. The checks are not a throughput limit. The limit is the number of reads in flight.

**Concurrency.** `WORKER_API_READ_SLOTS` (default 4, 1 to 32, proposed) caps reads in flight. A slot is taken before the checks and held until the response is flushed or the client leaves, and a full house answers `429 audio_read_busy` with `Retry-After: 1`. The counter is separate from the eight upload slots, which a read never takes (the integration suite uploads while every read slot is held).

**Logging.** One line per read with the job ID, session ID, sequence and an outcome: `served`, `not_found`, `lease_lost`, `job_finished`, `blocked`, `unreadable`, `unavailable`, `busy` or `error`. `blocked` covers both a withdrawal and a quarantine, so a log line does not reveal which. The line never holds a participant, a worker name, a digest, a storage key, a path, a token or any audio.

### The residual window

The two checks narrow the time between a participant's consent and the first byte. They do not remove it. A chunk that was authorized at the second check can be sent if a withdrawal commits right after it: nothing recalls bytes that are already on their way, and the API does not hold the participant lock while it sends. The integration suite shows this on purpose (a withdrawal committed after the second check still gets that one chunk, and the next read is refused). No claim is made beyond this: the API does not promise that a withdrawal stops a chunk that is already authorized, only that **a read whose second check runs after the withdrawal has committed is refused**, because the check and the withdrawal take the same participant lock. The window is the time between the second check and the end of the response for one chunk. A worker that has such a chunk is told nothing, so everything a worker derives from a participant after their withdrawal time stays unpublishable, which is what `findWithdrawalsSinceFreeze` and the publishing routes enforce (D5).

Why not hold the lock until the bytes are sent? A slow or stalled worker connection would then hold a participant lock and block that participant's withdrawal, which is a user action that must not wait on a worker. Holding it for the verified-in-memory copy only would not close the window either, because the socket write still happens after the lock is released.

### Scratch files and quarantined audio

A worker keeps audio only in a **private scratch directory** (mode `0700`, owned by the worker, not a shared temporary folder) for as long as its job runs, and deletes it when the job ends, whether it succeeded, failed or lost its lease. It clears the directory at start-up. Audio is never put in a checkpoint, a log, an image, a backup or an error message. This is a rule for the worker: the API cannot enforce it and nothing here verifies it for a real worker yet ([WORKER_API.md](../api/WORKER_API.md#reading-audio), [deployment](../development/DEPLOYMENT.md#worker-boundary)).

Quarantined audio stays on the API's volume (ADR 018: no deletion policy yet) and is never readable by any job. A withdrawal quarantines the participant's sessions, and the read route refuses a quarantined session even if the participant's consent were somehow granted again.

## Partial finalize (Task 3.4)

The team leader decided on 2026-12-12 that the owner or leader can finalize a meeting while some recordings are missing (D9). This replaces the Task 3.2 position (D8). The API, the shared types and the OpenAPI draft implement it, and the [desktop screen](#desktop-finalize-screen-task-321) offers it since Task 3.21. Error codes, the order of the checks, the `participant_omitted` reason and the other details below that the leader did not state are **proposed and need team approval**.

### The request

`POST /api/v1/meetings/{meetingId}/processing-jobs` takes one optional field, `omitParticipantIds`: up to 50 participant IDs without duplicates. The permissions are unchanged (`processing.request`, owner or leader).

- No body, `{}` and an empty list mean complete coverage, with the same answers as before Task 3.4: the write still refuses with `409 recordings_incomplete` whenever `eligibleForFinalization` is false.
- Another field, a value that is not a list, an ID that is not a UUID, a duplicate (in any letter case) or more than 50 IDs is `400 invalid_input`. The body limit of this route rose from 1 KiB to 4 KiB so that 50 IDs fit.

Under the meeting lock, after the existing checks (a job already exists, the meeting has not ended), the write reads the coverage and applies these rules in order:

1. A named ID must be in the expected set **and** not complete (`missing` or `incomplete`). Anything else gives one answer, `409 invalid_omission`, with one message and no list: a complete participant, an unknown ID, a participant of another meeting, and a declined, pending or withdrawn participant. The answer says nothing about anyone's consent.
2. Every expected participant who is not complete and was not named still blocks with `409 recordings_incomplete` and the coverage list, as before. The leader has to name each one.
3. At least one expected participant must stay complete. Otherwise `409 no_recordings_to_process`, with no list.
4. Otherwise the job is created. With at least one omission it has `inputCoverage` `partial`; without one it is `complete` with an empty list.

One wrong name refuses the whole request. A refused request releases its `Idempotency-Key`.

### What is left out

**Every** session of a named participant is left out, a complete one too. No chunk of those sessions enters `job_inputs` and no row enters `job_input_sessions`, so a worker cannot read them: the [audio route](#the-checked-audio-read-d4) answers `404 audio_chunk_not_found`, as for any chunk outside the job. The worker API contract and the audio read did not change.

`omissions` holds one `{ participantId, sessionId, reason }` entry per session of each named participant, ordered by participant and session ID. A participant with no session has one entry with a null `sessionId`. A specific reason is used whenever it is true.

| Reason                | When                                                                                                                                                                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `no_audio`            | The participant has no recording session.                                                                                                                                                                                                                                                         |
| `unfinished_session`  | The session is not sealed.                                                                                                                                                                                                                                                                        |
| `missing_chunks`      | The session is sealed and chunks below its count are missing.                                                                                                                                                                                                                                     |
| `participant_omitted` | None of the above is true: a complete session beside an incomplete one, a sealed session with zero chunks, or a sealed session with every chunk that was opened under an earlier consent grant (a newer notice version, or a decline followed by an agreement, so coverage counts it incomplete). |

`participant_omitted` is new in the contract's list of reasons, accepted with this ADR on 2026-12-23. `interrupted_capture` stays in the list and is never written, because a capture gap does not make a session incomplete.

### Locks

Finalize keeps the locks it had before Task 3.4: the meeting row `FOR UPDATE`, then the caller's project membership row `FOR SHARE`. It takes no participant lock and no audio lock. The meeting lock is enough for the coverage because uploads, sealing, joins, consent changes and withdrawals all take the meeting row first and so wait on it until Finalize has committed or rolled back.

The named list is therefore judged against exactly the coverage that is frozen. When a named participant finished uploading after the leader read the coverage, the write answers `409 invalid_omission` and the leader reads the coverage again. Nobody is silently included or excluded. The integration suite holds a row lock to fix the order of a seal, a withdrawal and a second Finalize against the write.

### Idempotency

The key works through the existing mechanism. The request digest is taken over the sorted, lowercased list, so the same choice in another order replays the same job (proposed). A request without omissions has the digest it had before Task 3.4, so keys stored earlier still replay. The same key with another choice, including dropping the list, is `409 idempotency_key_conflict`. Another key after a job exists stays `409 processing_already_requested`.

### Withdrawal and reruns

- A participant who is withdrawn when Finalize runs is outside the expected set (D6). They are never in `omissions` and naming them is `invalid_omission`.
- A participant who was left out and withdraws **later** stays named in the stored `omissions`. The leader approved this on 2026-12-12 as a proposal, to be revisited with the deletion and retention decision ([ADR 007](007-retention-deletion.md)). The entry was already there before the withdrawal, so it discloses nothing new, and removing it would show that they withdrew and could make a partial job read as complete. Their audio is quarantined like any other. They are not in the job's inputs, so they are not in the internal withdrawal record and their withdrawal does not block `from_start`.
- A rerun in any mode copies `inputCoverage`, `omissions` and the frozen inputs, so it reads the same chunks.

### Who can see the omissions

`processing.read` is held by all four roles, so until FIX-08 a **reviewer or member could read a partial job** with the participant IDs, session IDs and reasons of those left out, and later the sessions processed with missing audio. Neither role can list a meeting's participants (`attendance.read` is owner and leader only), but the transcript names the speaker of each participant ID, so the lists told them who was missing and why. The leader accepted this on 2026-12-12 as an open privacy follow-up.

**FIX-08 (2026-12-16, decided by the maintainer).** Only an owner or leader sees who was left out. The job reads (`GET /api/v1/processing-jobs/:jobId`, `GET /api/v1/meetings/:meetingId/processing-jobs/latest`) and the summary read (`GET /api/v1/processing-jobs/:jobId/summary`) answer a role without `recordings.readCoverage` with empty `omissions` and, on the job, empty `partialInputs`. `inputCoverage` is unchanged, so a reviewer or member still learns that the results are partial. The shapes and capabilities are unchanged, so this needs no new route or migration. A request whose role was not resolved gets the empty lists too. The POST and rerun answers are for owners and leaders already and are not changed. The desktop Results page shows "Some audio is missing" without counts when coverage is partial and both lists are empty ([evidence](../TEST_STRATEGY.md#processing-details-for-owners-and-leaders-only-fix-08)).

### Known limits

- **Recordings of a left-out participant cannot be added after Finalize.** They can still finish uploading, and the server keeps the audio, but no job or rerun reads it. A follow-up could let an owner or leader create a new job over fresh coverage; that needs rules for results already reviewed and is not built. Chunks of a session processed with the audio it had can be added by the [`include_late_audio` rerun](#late-audio-only-through-a-rerun) (FIX-04).
- At most 50 participants can be left out of one meeting.

### Accepting the notice again (Task 3.22)

A recording session keeps the grant it was opened under (`recording_sessions.consent_id`). Before Task 3.22, `POST /api/v1/participants/{participantId}/consents` with `granted` added a `consent_records` row for every new `Idempotency-Key`, also for the notice already agreed to. The earlier sessions then took no more chunks and no seal, and coverage counted them incomplete for good. The leader recorded this on 2026-12-12 as an open issue.

Since 2026-12-13, accepting the **same notice version** while the current grant is `granted` for that version changes nothing: no row, no new event number, and the answer is `201` with the existing consent record. The route checks this after the stale-notice, live-meeting and withdrawal checks, so those refusals are unchanged, and under the same meeting then participant locks, so two first agreements that race also make one grant. The new `Idempotency-Key` stores that record, and a replay returns it without changing consent. The request and response shapes did not change. [Evidence](../TEST_STRATEGY.md#accepting-the-notice-again-task-322).

The desktop already sent no second grant on rejoin, restart or reconnect (it reads attendance first), so this closes the API path for another client, a repeated request with a new key and a race. It does not repair a session that a second grant stranded earlier.

Three cases are unchanged and **open for the team**. Each is covered by a test that records today's behavior:

- **A newer notice version** makes a new grant. Earlier sessions count incomplete, also when sealed with every chunk, and can only be left out. The API serves one version today, so this starts when the notice is replaced (see [D7](#provider-consent-d7)).
- **Decline, then accept** makes a new grant with the same result for earlier sessions. While declined, the participant is outside the expected set.
- **A decline stored offline** is cleared when a later agreement returns a new consent record ([ADR 027](027-upload-queue.md#consent-and-withdrawal-come-first)). When the server already shows the participant as granted, no record comes back and the stored decline is still delivered afterwards.

A withdrawal is final for the attendance record ([ADR 015](015-meetings-and-consent.md)): accepting afterwards is `409 consent_withdrawn`, and the quarantined sessions stay excluded.

### No migration

The schema already allowed a partial job. `processing_jobs_coverage_valid` accepts `complete` and `partial`, `omissions` is `jsonb` with no check, the identity trigger does not cover either column, and the job still has to hold at least one frozen chunk (`processing_jobs_require_input`), which rule 3 guarantees.

### Desktop Finalize screen (Task 3.21)

Owners and leaders open **Finalize & process** from an ended meeting. Electron main reads the coverage, the latest job and the participant list, and returns names for the expected participants only, so the screen names nobody the coverage does not. Nothing is left out by default. Since FIX-04 each missing or incomplete participant has three choices: **Wait for remaining uploads** (the default), **Process available audio** (offered only when usable audio reached the server) and **Leave out of processing**. The request stays unavailable until no outstanding participant is waiting and someone is processed. A dialog names the people left out and those processed with missing audio, with their received and missing chunk counts, and needs an acknowledgement. One idempotency key covers one choice: a network or `503 processing_busy` retry reuses it, and a changed choice gets a new one. Any coverage refusal re-reads the coverage, which is authoritative. After the request the screen reads `latest` every 3 s, backs off while offline, shows the six stages, the percent and the failure, and stops when the job finishes. Reruns are not on this screen. [Evidence](../TEST_STRATEGY.md#leader-finalize--process-screen-task-321)

## Processing the audio a participant has (FIX-04)

The first cross-network acceptance test lost chunks of a participant who had recorded most of a meeting. Task 3.4 could only leave that participant out. FIX-04, requested by the maintainer on 2026-12-15, adds a third choice beside waiting and leaving out. The rules below that the request did not state are **proposed and need team approval**.

### The request

Finalize also takes `processAvailableParticipantIds`, with the same limits as `omitParticipantIds` (up to 50 distinct IDs). The two lists may not share an ID (`400 invalid_input`). The body limit rose from 4 KiB to 8 KiB so that two full lists fit. Under the meeting lock, in order:

1. Every named ID must be expected and not complete, and each participant in the new list needs a **usable session**: not quarantined, opened under their current consent grant, with at least one verified chunk. Otherwise `409 invalid_omission`, the same single answer as before.
2. Every participant who is not complete and not named still blocks with `409 recordings_incomplete`.
3. Someone must be processed. A meeting where nobody is complete can be processed with available audio alone. When everyone is left out, the answer is `409 no_recordings_to_process`.

The idempotency digest covers both lists, sorted and lowercased. A request that only leaves people out keeps the Task 3.4 digest, so stored keys still replay.

### What the job freezes

A usable session is frozen with the chunks it has, at their own sequence numbers and offsets, through the same `job_inputs` rows as any chunk. **Nothing is renumbered, moved or joined.** Its `job_input_sessions` row adds `missing_sequence_ranges` and `missing_intervals` (migration 0013). A sealed session counts against its manifest. An unsealed session has a `null` expected count and can only show the holes before and between its chunks. A session of the same participant that cannot be used is added to `omissions` with its Task 3.4 reason. A session that turns out complete is frozen whole.

The job's `partial_inputs` lists each session frozen with missing audio. Every job read returns it as `partialInputs` (empty for a reviewer or member since [FIX-08](#who-can-see-the-omissions)), and the job has `inputCoverage` `partial`. A check requires `partial` whenever the list is not empty, and the identity trigger refuses any change to it, as it does for the rerun link.

A missing interval runs from the end of the chunk before it (or `0`) to the start of the chunk after it (or `null`, to the end). Workers get both lists in the manifest. The transcript route refuses, with `409 line_spans_missing_audio`, a line whose media range overlaps a missing interval by more than 20 ms, so no published line spans audio that was never received. The 20 ms tolerance absorbs rounding at the edge of a chunk.

The speech worker transcribes each run of consecutive chunks separately since FIX-04 and keeps a partial session's segment times inside their run. A complete session is transcribed as before. This changes `runner.py` from Task 3.11; the AI team should review it.

### Late audio only through a rerun

Chunks that arrive after Finalize are stored as usual and change no job. `include_late_audio` is a fourth rerun mode. It refreezes the sessions in `partialInputs` with every chunk they have now, recomputes the missing ranges, and copies all other inputs and the omissions. It starts at `preparing`, like `from_start`, and follows the same rules: newest finished job only, and `rerun_blocked_by_withdrawal` when any input participant withdrew after the freeze, or a partial session is no longer usable. It is `409 rerun_requires_partial_inputs` for a job without partial inputs and `409 no_late_audio` when no chunk arrived. The desktop does not offer this mode, so it is API-only for now.

### Migration 0013

0013 adds the three columns with empty defaults, so earlier jobs read as before. It lets `job_input_sessions.expected_chunk_count` be null, widens the rerun-mode check, adds the partial-inputs check, and replaces the 0008 identity trigger function with the same checks plus `partial_inputs`. Nothing is dropped.

## Participants with no recorded audio (2026-12-27)

**Status** Implemented, not Verified on two physical devices. Requested by the project's author on 2026-12-27. [Evidence](../TEST_STRATEGY.md#insights-silent-participants-and-moving-tasks-2026-12-27)

**Problem.** The desktop opens an API session with its first chunk. Someone who was muted for the whole meeting has none, so coverage called them **missing**, Finalize waited for them, and leaving them out made the results partial. The server cannot tell this from a recording that failed or never arrived.

**Decision.** Only the participant's own desktop knows, so it says so. `PUT /api/v1/participants/{participantId}/no-audio` has no body and the owner check of the upload routes. It stores `participants.no_audio_confirmed_at` (migration 0032), and a repeat returns the first time. It takes the locks of opening a session and of Finalize. It answers `409 meeting_not_ended` before the end, and `409 recording_exists` when a session is registered or the last recorder report counted a saved chunk.

- Coverage lists a confirmed participant without a session in `noAudioParticipantIds`. They are not in `expectedParticipants`, so they do not block Finalize, get no job input and are no omission.
- A session always wins. If one is registered later, the participant is expected again.
- Everyone else without a session stays missing, also with an older desktop. Attendance and the live roster do not read the confirmation.
- [ADR 027](027-upload-queue.md#nothing-was-recorded-2026-12-27) says when a desktop may confirm.

**Alternatives.** Deriving it on the server from the last recorder report was rejected: presence is not proof ([ADR 005](005-upload-coverage.md)) and a dead laptop looks the same. Opening an empty session was rejected: it would add a speaker track without audio.

**Limits.** A meeting where nobody recorded anything still cannot be processed. If the Host left the person out before the confirmation arrived, that job keeps its omission.

## Planned, not implemented

- The summary stage's publishing, now implemented. Task 3.11 runs the speech, synchronizing and extracting stages through the worker API ([ADR 036](036-worker-job-loop.md)), and summary publishing followed ([ADR 033](033-results-persistence.md#summary-publishing-unassigned)).
- Publishing the summary through the worker API. The storage and its database rules are in [ADR 033](033-results-persistence.md) (migrations 0010 and 0011). Since 0011 the database refused a line that is not a rerun copy once its participant had withdrawn or its session was quarantined; since migration 0015 only a quarantined session counts. The transcript route exists since Task 3.11, and the summary route is implemented.
- Adding the recordings of a left-out participant that arrive after Finalize to a job ([known limit](#known-limits)).
- A desktop screen for the other rerun modes, including `include_late_audio`. **Retry processing** covers `resume_from_checkpoint` ([ADR 033](033-results-persistence.md#rerun-carry-over-fr-012-unassigned)).

## Provider consent (D7)

[ADR 020](020-extraction-stage.md) and [NFR-003](../requirements/SRS.md#nfr-003) allow the speech and extraction stages to call a provider chain that can include a cloud provider. The seeded consent notice `recording-v1` says the track is uploaded "to the project server to produce a transcript and reviewable meeting information for authorized project users". It names no third-party provider. So no real participant's audio or transcript may go to a third-party provider until the active notice version names that processing. Until then use team members who know about it, and synthetic content, with cloud providers. Task 3.2 contains no provider call and **does not change the notice**.

**Follow-up ticket for Task 3.11 (text).** "Before the speech worker sends any real participant's audio to Groq or another third-party service, the consent notice must name that processing. Draft a new notice version that names each provider class that receives audio or text and what it does. Make the worker API refuse provider calls for a job whose consent notice version does not name them. Keep the team-members-and-synthetic-content rule until the version ships. Re-ask existing participants under ADR 015 when the version changes. Cross-check [ADR 020](020-extraction-stage.md) and [NFR-003](../requirements/SRS.md#nfr-003)."

## Amended by ADR 037

[ADR 037](037-account-recording-consent.md) (accepted for its decided points on 2026-12-16) changes three rules above. The [server part of FEAT-02 and FEAT-03](037-account-recording-consent.md#feat-02-and-feat-03-server-part-as-delivered-2026-12-16) delivered them on 2026-12-16, as described below; only a withdrawal made through the old participant route, which the desktop step retires, still quarantines and is still listed under D5. **D6** becomes "the participants who had consent at some time in the meeting". **D5** stops holding back text or items derived from audio recorded before a withdrawal, because that audio is kept and processed. The checked audio read then asks whether the chunk lies in a consent window, not whether consent is still granted. A later grant no longer strands an earlier session: sessions of one participant are linked, and the first is complete when its chunks arrived. Audio captured after a withdrawal is never accepted, so no job ever sees it. The checked audio read relies on that upload check and asks only whether the session is quarantined. **FEAT-03 (2026-12-17)** retires the old participant route, so no new withdrawal quarantines. By the [amendment](037-account-recording-consent.md#amendment-one-recording-across-consent-windows-2026-12-17) the desktop keeps one session across a withdrawal and a new grant, and the speech worker splits a run wherever capture breaks for more than 500 ms (commit `1eaaad4`), so no transcript line spans the time between two windows.

## Open for the team

> **Settled (DOC-15, 2026-12-23).** The maintainer accepted the implemented behavior below as built and postponed the rest beyond graduation ([open decisions](README.md#open-decisions-and-implementation-follow-up)). The list records what was open at the time.

- Approve D6, the gap rule and the numbers above, or name changes.
- Approve the part 2 numbers and rules: lease 60 s, 3 attempts, a 15 s sweep, the progress weights, the 128 KiB checkpoint limit, the three rerun rules (newest job only, `from_start` refused after a withdrawal, `analysis_only` needs the transcript) and the three new public job fields.
- Decide whether interrupted gaps should ever block Finalize.
- Approve the desktop sealing rules that are proposals: the gap kind mapping, sealing a session that only the upload window has closed, and blocking only the seal, while queued chunks keep uploading, on a refusal other than 403 or 404 ([ADR 027](027-upload-queue.md#sealing-rules-proposed-here)).
- Approve the Task 3.4 details: the `participant_omitted` reason (a contract change), the codes `invalid_omission` and `no_recordings_to_process`, the order of the checks and the order-independent idempotency digest.
- Revisit, with [ADR 007](007-retention-deletion.md), that a later-withdrawn participant stays named in `omissions` (approved by the leader as a proposal).
- Decide what earlier recordings should count after a newer notice version or a decline followed by an agreement, and whether a stored offline decline should outlive a later agreement ([accepting the notice again](#accepting-the-notice-again-task-322)).
- Decide whether late recordings need a follow-up that creates a new job.
- Approve the FIX-04 details: the usable-session rule, a meeting processed with no complete participant, the `partialInputs` shape, the 20 ms tolerance and `line_spans_missing_audio`, and the `include_late_audio` mode with its codes `rerun_requires_partial_inputs` and `no_late_audio`.
- Approve the notice follow-up for Task 3.11. Task 3.11 adds only a worker-side guard: `tm-speech work` refuses Groq or Cohere unless the operator passes `--allow-providers` ([ADR 036](036-worker-job-loop.md), W9). The notice version and the API-side refusal are not built.
- Decide whether a worker-reported failure should ever requeue (today it does not).
- Approve the part 3 numbers and rules: `WORKER_API_READ_SLOTS` 4, a second consent check before the first byte (and no lock held while sending), `consent_withdrawn` for any consent that is not currently granted, and one `blocked` log outcome for both a withdrawal and a quarantine.
- Decide how a worker that keeps getting `503 audio_chunk_unavailable` should end: today it reports its own failure, and nothing re-reads or repairs the volume.
- Confirm that the private scratch directory rule is enough for the speech worker, or name a check for it (Task 3.11).
