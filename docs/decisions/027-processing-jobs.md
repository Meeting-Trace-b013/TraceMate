# ADR 027 · Durable processing jobs

**Status** Proposed for review in Task 3.2. The implementation uses the existing v1 request and job shapes. The complete-input baseline remains governed by [ADR 005](005-upload-coverage.md).

## Admission and consent

An owner or leader requests processing after an ended meeting has sealed and uploaded every expected track. The API holds a meeting row lock that conflicts with upload, sealing and consent writes. It rechecks the caller's current project role and freezes the eligible chunk receipts with the job and the idempotency response in one transaction. One initial job is allowed per meeting, including after a failure. Current project members can read job metadata. Access to transcripts and published results has its own requirements.

A grant establishes an expected participant. A declined-only or pending participant creates no expected track. An expected participant needs usable audio and every session must be sealed with complete receipts and the current matching grant. A reported interruption keeps coverage incomplete. Deliberate pauses remain on the timeline. A withdrawn or superseded grant cannot silently convert an incomplete meeting into a complete one pending the Task 3.4 policy. Withdrawal during or after processing quarantines the relevant sessions, cancels a job that included them and removes its private checkpoints in the same database transaction. The frozen receipt references remain available for audit. Work already sent to a provider cannot be recalled through this transaction.

## Delivery and recovery

PostgreSQL holds jobs, leases, progress and checkpoints. A coordinator scans due queued jobs and expired leases in bounded batches and publishes their IDs in Redis sorted sets namespaced by database and stage. Redis delivery is replaceable. The scan reconstructs a lost queue and republishes a popped ID when its job remains due. Keeping PostgreSQL as the only durable authority avoids a distributed transaction and a separate outbox table for the same state.

A worker claims a row with a bounded lease, renews it while running, and uses the lease token and deadline for every write. Stale attempts cannot update progress, complete a stage or restore a withdrawn checkpoint. Stage completion advances to the next stage in one write. Failures retry the current stage with exponential backoff and a maximum of three attempts. An expired lease consumes its attempt. Completed stages and immutable checkpoint keys survive retries. Provider calls are at least once if a worker dies between an external call and its checkpoint commit. Synchronous provider calls may still be in flight when a lease is lost.

Task 3.2's preparation stage verifies original private FLAC against the admitted receipts. The optional Python adapter feeds one session's chunks and offsets to the existing speech stage with the frozen project language and vocabulary. It stores one private checkpoint per completed session. Engine and VAD choices come from worker configuration. The default server waits in the queue for the next configured handler. Synchronization, extraction, summarization, validation and published artifacts are pipeline work. User-requested rerun modes, provider policy, and partial-input admission remain separate.

An alternative was to use a Redis library as the authoritative state machine. It would still require reconciling authorization and input receipts with PostgreSQL. PostgreSQL-only delivery was also considered. Redis is already in the deployment baseline, and carrying IDs through Redis keeps its role small and testable.
