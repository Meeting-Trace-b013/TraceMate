# Design decisions

## Approved recording direction

The project uses participant-side microphone capture with consent and asynchronous server processing. System-level and conferencing-platform mute detection remain subjects for feasibility testing.

## Implemented in TM-001

- The Electron main process owns the backend health request. The renderer gets a typed health method through the sandboxed preload bridge.
- The health endpoint reports Fastify liveness. Compose health checks provide separate signals for local PostgreSQL and Redis readiness.
- The API defaults to loopback. Its local CORS policy allows the configured Vite origin. Electron's health request runs outside browser CORS.

## Proposed for future review

- Add API readiness probes when the API gains a required infrastructure dependency. Decide which dependencies gate availability at that point.
- Select a migration tool and PostgreSQL data model with the database foundation task.
- Evaluate chunk storage, queue semantics, and mute-detection support before designing their integration.
