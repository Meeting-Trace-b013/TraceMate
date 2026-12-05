# Design decisions

## TM-002 decision register

**Accepted** records an approved decision and its evidence. **Proposed** records a recommendation awaiting approval. **Deferred** records a decision intentionally left open. **Superseded** records a retired decision and links to its replacement. Decision status is independent of delivery and test status. The existing accepted decision establishes the recording topology.

The tracked register contains ADRs 001–010. A separate Baseline and the D1–D12 decision set referenced in the reconciliation request were unavailable in the repository and reachable Git history. The request provides the intended stack and reports the 16 kHz mono lossless chunk requirement. Confirm the original records and approval history before mapping external IDs or settling a disputed decision.

| Decision                                                                  | Status   |
| ------------------------------------------------------------------------- | -------- |
| [001 · Participant-side recording](001-participant-recording.md)          | Accepted |
| [002 · Mute detection and privacy](002-mute-observations.md)              | Proposed |
| [003 · Unknown mute states](003-unknown-mute.md)                          | Proposed |
| [004 · Local audio storage and recovery](004-local-recovery.md)           | Proposed |
| [005 · Partial or missing uploads](005-upload-coverage.md)                | Proposed |
| [006 · Reviewer permissions](006-reviewer-permissions.md)                 | Proposed |
| [007 · Retention and deletion](007-retention-deletion.md)                 | Deferred |
| [008 · Client–server communication](008-client-server.md)                 | Proposed |
| [009 · Overlapping speech](009-speaker-overlap.md)                        | Proposed |
| [010 · Audio synchronization across participants](010-clock-alignment.md) | Proposed |

## Approved recording direction

The project uses participant-side microphone capture with consent and asynchronous server processing. System-level and conferencing-platform mute detection remain subjects for feasibility testing.

## Implemented in TM-001

- The Electron main process owns the backend health request. The renderer gets a typed health method through the sandboxed preload bridge.
- The health endpoint reports Fastify liveness. Compose health checks provide separate signals for local PostgreSQL and Redis readiness.
- The API defaults to loopback. Its local CORS policy allows the configured Vite origin. Electron's health request runs outside browser CORS.

## Open decisions and implementation follow-up

| Open decision                           | Recommendation and implications                                                                                                                                                                                                                                                                                                                                        | Follow-up work                                                                                                                                                                                                                  |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| External mute and independent recording | If the independent mode is approved, disclose that TraceMate's pause controls capture and show its state persistently. If a product requirement mandates following platform mute, enable capture only with a validated signal and suspend on uncertainty. The strict mode protects against unintended recording and may omit intended speech on unsupported platforms. | Validate adapters per platform and OS. Approve the notice and mode behavior before enabling recording. [ADR 002](002-mute-observations.md) and [ADR 003](003-unknown-mute.md)                                                   |
| End meeting and handle missing input    | End meeting, seal each manifest and assess input coverage as separate operations. Default to complete processing. Optional authorized partial processing yields earlier output at the cost of potentially missing evidence. Set the cutoff, offline stop behavior, eligibility, late chunk handling and publication rules.                                             | Test interrupted sessions, late chunks, consent races and replacement jobs. [ADR 005](005-upload-coverage.md) and [lifecycle](../architecture/SYSTEM_ARCHITECTURE.md#meeting-and-recording-lifecycle)                           |
| Reviewer permissions                    | Use explicit project-scoped capabilities and audit the actor. Decide the four role keys and their grants, self-review, separation of duties and the six extraction types. A fixed leader-only policy is simpler for a demo and less flexible.                                                                                                                          | Publish an approved capability matrix and test unauthorized and concurrent reviews before implementing approval. [ADR 006](006-reviewer-permissions.md)                                                                         |
| Audio representation                    | Propose validating WebM as one capture and upload candidate and producing normalized lossless 16 kHz mono samples in the speech worker. If the requirement covers capture or uploaded bytes, evaluate a lossless source path, which has different bandwidth and storage costs.                                                                                         | Confirm the stage of the Baseline requirement, then test supported codecs, decodability, timing, loss and worker adapter input on two laptops. [Audio formats](../architecture/SYSTEM_ARCHITECTURE.md#audio-formats-by-stage)   |
| Wire lifecycle states                   | Use the current draft meeting and task vocabulary for the first integration. Add cancellation, blocking or reopening only with approved transition and reporting semantics. More states affect clients, persisted records and dashboard aggregation.                                                                                                                   | Specify any API change separately and update OpenAPI, shared types, persistence and tests together. [Proposed enums and gaps](../requirements/SRS.md#proposed-lifecycle-vocabulary)                                             |
| Retention and deletion                  | Define purpose, data lifetimes and deletion authority before real meeting collection. Earlier deletion limits exposure and reduces opportunities for reprocessing. The policy remains deferred.                                                                                                                                                                        | Approve withdrawal, purge and backup behavior, then test the policy. [ADR 007](007-retention-deletion.md)                                                                                                                       |
| Persistence, coordination and readiness | Keep the relational domain model in PostgreSQL and delivery in Redis. Choose Node-side data access and migrations, private audio storage, job delivery and retries once the integration needs are demonstrated.                                                                                                                                                        | Implement the database and queue foundation with integration tests. Decide which services should gate a future API readiness probe. [Database proposal](../architecture/DATABASE_DESIGN.md) and [ADR 008](008-client-server.md) |
