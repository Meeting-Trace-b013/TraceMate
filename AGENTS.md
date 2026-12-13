# TraceMate contributor instructions

Follow the [execution modes](docs/development/GIT_WORKFLOW.md#execution-modes). COMPLETE, the default for task requests, runs IMPLEMENT, REVIEW, FINALIZE and VERIFY in one request and stops on an unresolved failure or blocker. A request that names individual modes runs only those and stops at the last one's handoff. Never merge without a maintainer's authorization. The Git workflow owns mode selection, handoff, verification and merge requirements. Start there, then open only the linked sections that apply to the task.

## Canonical requirements and architecture

[TraceMate — Features, November 30, 2026](docs/requirements/TraceMate-Features-2026-11-30.pdf) is the functional source. Preserve the current Node.js/Fastify API and separate Python workers. Use the [SRS](docs/requirements/SRS.md), [traceability matrix](docs/requirements/TRACEABILITY.md), [system design](docs/architecture/SYSTEM_ARCHITECTURE.md) and [decision register](docs/decisions/README.md) to determine scope and evidence.

- Each consenting desktop records only its participant's local microphone as a separate track. There is no meeting recording bot.
- Smart Mute using OS, desktop-app and browser observations is required in both Default and Strict. Manual Pause, Resume and Stop supplement it. Consent and manual inhibit take precedence over automatic resume.
- Capture and upload 16 kHz mono FLAC. Journal sessions, chunks and pause/resume events in local SQLite. Preserve participant identity and timing through transcription.
- AI output is a suggestion until an owner, leader or reviewer approves it. Use the four roles, six extraction types and five task statuses in the SRS. Chat uses project-scoped evidence and approved extracted items.

The [OpenAPI draft](docs/api/openapi.yaml), [contract notes](docs/api/CONTRACT_NOTES.md), [shared types](packages/contracts/src/index.ts) and [database design](docs/architecture/DATABASE_DESIGN.md) describe target interfaces. Use the [session decision](docs/decisions/012-account-sessions.md) and the reusable authentication hook for future protected routes. Use `requireProjectCapability` and the capability table from the [project authorization decision](docs/decisions/014-project-authorization.md) for routes inside a project, and add each new capability to that table. Use the [meeting and consent decision](docs/decisions/015-meetings-and-consent.md) for meeting lifecycle, attendance, and withdrawal. Use the [test strategy](docs/TEST_STRATEGY.md) to verify planned behavior and record actual results.

## Stack and layout

- `apps/desktop` uses Electron, React, strict TypeScript, Vite and plain CSS. Keep main, preload and renderer responsibilities separate.
- `apps/api` uses Node.js, Fastify, strict TypeScript and versioned REST endpoints. Keep domain logic in modules and transport concerns in route handlers.
- `packages/contracts` contains versioned wire contracts. `packages/shared` contains reusable, application-independent utilities. Workspace dependencies point from consumers to packages.
- `infra` contains Docker Compose configuration for PostgreSQL and Redis. The API uses Drizzle and node-postgres with versioned SQL migrations. The database also stores sessions, project memberships, meetings, attendance and consent. PostgreSQL also holds processing job state and is the only job queue; workers reach the API through a private worker API ([contract](docs/api/WORKER_API.md)), never the database, Redis or the audio volume ([ADR 030](docs/decisions/030-processing-jobs.md)). The Redis service is kept and carries no jobs.
- `services` reserves isolated directories for future Python speech and extraction workers. Keep the main API in Node.js. Select storage, migration and queue tooling only when the implementation demonstrates a requirement.
- `docs` holds architecture, API references, decision records, and development notes.

## Implementation expectations

- Use strict types at boundaries. Validate external data, handle failure paths, and keep modules focused. Prefer straightforward names and dependencies that serve the current scope.
- Use environment configuration for runtime settings. Keep credentials, microphone audio, transcripts, and other sensitive content out of Git and routine logs.
- Keep Electron context isolation and sandboxing enabled and renderer Node integration disabled. Route privileged operations through small, typed preload methods, validate IPC senders, and grant permissions only as required by an approved capability.
- Follow the [documentation workflow](docs/DOCUMENTATION.md#maintaining-affected-documents) for approvals, traceability and updates to affected documents.

## Frontend design workflow

- Use [`tracemate-design`](.agents/skills/tracemate-design/SKILL.md) and the approved [desktop design system](docs/design/DESIGN_SYSTEM.md) for every renderer task. Use the [skill routing guide](docs/design/SKILLS.md#when-to-use-each-skill) to select any additional design, React or accessibility skills for the change.
- Aim for professional desktop UX. Draw on Linear's alignment, Notion's readable hierarchy and Raycast's keyboard ergonomics while keeping TraceMate's own identity. Avoid generic AI layouts, excessive gradients, oversized cards, unnecessary badges and excessive rounding. Preserve existing functionality, recording behavior, security boundaries, API contracts and Electron IPC.
- During applicable desktop verification, launch and visually inspect the actual Electron app. Use `playwright-interactive` for interaction checks where supported and `screenshot` when native window capture is needed. Follow the [Electron verification workflow](docs/design/VISUAL_VERIFICATION.md) for keyboard navigation, accessibility, resizing, long content, loading, empty and error states. Include before/after captures when applicable, run relevant regression tests and record outcomes and blockers in the PR.
