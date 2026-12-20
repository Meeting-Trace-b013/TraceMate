# TraceMate agent instructions

Shared by Codex and Claude Code (`CLAUDE.md` imports this file). Desktop app that records each meeting participant's own microphone, transcribes it and turns the discussion into reviewable items. Graduation project.

## Workflow

Follow `docs/development/GIT_WORKFLOW.md#agent-workflow`: Understand → Plan → Implement → Self-review → Verify → Deliver, one task per session. A task request runs COMPLETE end to end and stops only for a genuine blocker, a decision that belongs to the author or a maintainer, or an unresolved failure. A request that names modes runs only those. Never merge.

Read only what the task needs. Search large docs (`docs/TEST_STRATEGY.md`, `GIT_WORKFLOW.md`, the SRS) by heading or ID instead of reading them whole.

## Layout

- `apps/desktop`: Electron, React, strict TS, Vite, plain CSS. Keep main, preload and renderer separate.
- `apps/api`: Node.js, Fastify, strict TS, versioned REST. Features in `src/modules/<name>/`, domain logic out of route handlers. Drizzle, PostgreSQL, SQL migrations.
- `apps/browser-extension`: Smart Mute browser observations.
- `packages/contracts`: wire types shared by API and desktop. `packages/shared`: generic utilities.
- `services/*-worker`: Python workers. They reach the API only through `docs/api/WORKER_API.md`, never the database, Redis or the audio volume (ADR 030).
- `infra`: Compose for PostgreSQL and Redis. PostgreSQL is the only job queue.

## Commands

Node 24, npm 11. Run: `npm run infra:up`, then `npm run dev`.

- Scoped, while working: `npx vitest run <files>`, `npx eslint <files>`, `npx prettier --check <files>`, `npm run typecheck -w @tracemate/<workspace>`. Changed worker: `ruff check .`, `ruff format --check .`, `python -m pytest` in its directory.
- Full suites (`npm test`, `npm run test:db`, the baseline, the acceptance runner) run once, in VERIFY, on the final candidate.

## Mandatory rules

- Sources of truth: `docs/requirements/TraceMate-Features-2026-11-30.pdf`, `SRS.md`, `TRACEABILITY.md`, `docs/architecture/`, `docs/decisions/`. Keep the Node.js API and separate Python workers.
- Each consenting desktop records only its own participant's mic as a separate 16 kHz mono FLAC track. No meeting bot. Journal sessions, chunks and pause/resume events in local SQLite. Preserve participant identity and timing through transcription.
- Recording is leader-orchestrated (ADR 034, delivered in steps; until a step lands, the code and the ADRs it amends describe what exists). Starting a meeting requests recording. Capture starts automatically only after server-confirmed acceptance and stops when the meeting ends. There are no manual Start, Pause, Resume or Stop controls. Never record before acceptance, never open the mic in the background, and keep consent, attendance and recording status separate.
- Smart Mute uses OS, desktop-app and browser observations. Detected or unknown mute pauses in Strict (the default) and Compatibility. Only Compatibility allows the participant's ADR 025 override. Consent, withdrawal and the privacy-stop hold always win over automatic start, resume and the override.
- AI output is a suggestion until a Leader, Co-Leader or Member with an existing project review grant approves it. Use the SRS's three roles, six extraction types and five task statuses. Chat uses only project-scoped evidence and approved items.
- Protected routes use the ADR 012 auth hook. Project routes use `requireProjectCapability`; add new capabilities to the ADR 014 table. Meetings, attendance and consent follow ADR 015 and ADR 034. Account policy acceptance never replaces meeting consent, **until ADR 037 is approved and its steps land**: ADR 037 (proposed) moves recording consent to the account, so build none of it before its task (FEAT-01 to FEAT-04, the leader panel, Start Recording) and then follow ADR 037 over ADR 015 and ADR 034 where they differ.
- Electron: context isolation and sandbox on, no Node in the renderer. Privileged work goes through small typed preload methods. Validate IPC senders; grant only approved permissions.
- Strict types at boundaries, validate external data, handle failure paths. Runtime settings come from the environment.
- Never commit or log secrets, `.env` files, audio or transcripts.
- Never fabricate a result, delete or weaken a test to make it pass, or disable a check. Report every failure.

## Open only when needed

- API: `docs/api/openapi.yaml`, `docs/api/CONTRACT_NOTES.md`, `docs/architecture/DATABASE_DESIGN.md`.
- Renderer: the `tracemate-design` skill, `docs/design/DESIGN_SYSTEM.md`, `docs/design/SKILLS.md`, `docs/design/VISUAL_VERIFICATION.md`.
- Docs to update: `docs/DOCUMENTATION.md#maintaining-affected-documents`.
- Git: branch from `origin/dev`, PR to `dev`, Conventional Commits with the task ID. Never push to `main` or `dev`, force-push or enable auto-merge. Details in `GIT_WORKFLOW.md`.
