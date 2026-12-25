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

- Sources of truth: `docs/requirements/TraceMate-Features-2026-11-30.pdf`, `SRS.md`, `TRACEABILITY.md`, `docs/architecture/`, `docs/decisions/`. Text marked "Superseded" or "Retired" records the past; follow the rule its note names. Keep the Node.js API and separate Python workers.
- Each consenting desktop records only its own participant's mic as a separate 16 kHz mono FLAC track. No meeting bot. Journal sessions, chunks and pause/resume events in local SQLite. Preserve participant identity and timing through transcription.
- The current Meeting Host starts the group recording window separately from the meeting (ADR 040). Capture requires server-confirmed current account consent and a current group recording window. Only a recording that is already open may go on without the server, for at most 10 minutes, or 2 minutes while the computer has no network at all (ADR 024). The Host's start alone starts every joined, consented device while its meeting room is open (FR-040); the participant presses nothing. Keep the privacy stop and its hold, which only the participant's Record again lifts, never open the mic in the background, and keep consent, attendance and recording status separate.
- Smart Mute uses OS, desktop-app and browser observations and has one mode (ADR 042). A detected mute pauses and resumes automatically. An unknown check keeps recording and tells the participant, except that a mute read from Zoom stands until Zoom shows a change (M9). There is no mode choice and no override. Consent, withdrawal and the privacy-stop hold always win over automatic start and resume.
- AI output is a suggestion until a Leader, Co-Leader or Member with an existing project review grant approves it. Use the SRS's three roles, six extraction types and five task statuses. Chat uses only project-scoped evidence and approved items.
- Protected routes use the ADR 012 auth hook. Project routes use `requireProjectCapability`. ADRs 039 and 040 define project capabilities and the separate current Meeting Host gate. Use ADR 037 for account consent and consent windows. Host authority does not grant project management or change any participant’s consent.
- Electron: context isolation and sandbox on, no Node in the renderer. Privileged work goes through small typed preload methods. Validate IPC senders; grant only approved permissions.
- Strict types at boundaries, validate external data, handle failure paths. Runtime settings come from the environment.
- Never commit or log secrets, `.env` files, audio or transcripts.
- Never fabricate a result, delete or weaken a test to make it pass, or disable a check. Report every failure.

## Open only when needed

- API: `docs/api/openapi.yaml`, `docs/api/CONTRACT_NOTES.md`, `docs/architecture/DATABASE_DESIGN.md`.
- Renderer: the `tracemate-design` skill, `docs/design/DESIGN_SYSTEM.md`, `docs/design/SKILLS.md`, `docs/design/VISUAL_VERIFICATION.md`.
- Docs to update: `docs/DOCUMENTATION.md#maintaining-affected-documents`.
- Git: branch from `origin/dev`, PR to `dev`, Conventional Commits with the task ID. Never push to `main` or `dev`, force-push or enable auto-merge. Details in `GIT_WORKFLOW.md`.
