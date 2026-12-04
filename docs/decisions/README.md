# Design decisions

## TM-002 decision register

The accepted decision establishes the recording baseline. Proposed records need team review. The retention policy is deferred until the team agrees on data lifetimes and deletion authority.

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

## Proposed for future review

- Add API readiness probes when the API gains a required infrastructure dependency. Decide which dependencies gate availability at that point.
- Review the [preliminary relational model](../architecture/DATABASE_DESIGN.md) and select a migration tool in the database foundation task.
- Evaluate the proposed chunk storage, job retries and mute adapters against the [two-laptop test strategy](../TEST_STRATEGY.md).
