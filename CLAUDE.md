# TraceMate

Desktop app that records each meeting participant's own microphone, transcribes it, and turns the discussion into reviewable items (decisions, tasks, etc.). Graduation project.

## Layout

- `apps/desktop`: Electron + React + strict TS + Vite + plain CSS. Keep main / preload / renderer separate.
- `apps/api`: Node.js + Fastify + strict TS, versioned REST. Features live in `src/modules/<name>/`; keep domain logic out of the HTTP handlers. Drizzle + PostgreSQL, SQL migrations.
- `apps/browser-extension`: Smart Mute browser observations.
- `packages/contracts`: wire types shared by API and desktop. `packages/shared`: generic utilities.
- `services/*-worker`: Python workers. They talk to the API only through the worker API (`docs/api/WORKER_API.md`), never to the DB, Redis or audio volume directly.
- `infra`: Docker Compose for PostgreSQL + Redis. PostgreSQL is the only job queue.

## Commands

Node 24, npm 11.

- Run app: `npm run infra:up` then `npm run dev`
- One test file: `npx vitest run <path>`
- DB tests (need Docker): `npm run test:db`
- Lint / format / types for changed files: `npx eslint <files>`, `npx prettier --check <files>`, `npm run typecheck -w @tracemate/<workspace>`
- Full check before a PR: `npm run lint && npm run format:check && npm run typecheck && npm test && npm run build`
- Python worker changes: in `services/speech-worker` run `ruff check .`, `ruff format --check .`, `python -m pytest`

## Rules that matter

- AI output is only a suggestion until an owner, leader or reviewer approves it.
- Each desktop records only its own participant's mic as a separate 16 kHz mono FLAC track. No meeting bot.
- Consent and manual pause always win over Smart Mute auto-resume.
- Electron: keep context isolation and sandbox on, no Node in the renderer. Privileged work goes through small typed preload methods; validate IPC senders.
- Routes inside a project use `requireProjectCapability`; add new capabilities to the table in `docs/decisions/014-project-authorization.md`.
- Never commit secrets, `.env`, audio or transcripts. Never log them.
- Never fake a test result, delete or weaken a test to make it pass, or disable a check.

## Where to look (open only when the task needs it)

- Requirements: `docs/requirements/SRS.md`, `docs/requirements/TRACEABILITY.md`
- API: `docs/api/openapi.yaml`, `docs/api/CONTRACT_NOTES.md`
- Architecture / DB: `docs/architecture/`; decisions: `docs/decisions/`
- UI work: use the `tracemate-design` skill and `docs/design/DESIGN_SYSTEM.md`
- Git, PR and verification rules: `docs/development/GIT_WORKFLOW.md`
- Test plan: `docs/TEST_STRATEGY.md` (large: search it, don't read it all)

## Git

- Branch from `origin/dev`, open PRs to `dev`. Conventional Commits with the task ID.
- Never push to `main` or `dev`, force-push, or merge. A maintainer merges.
- When behavior changes, update the affected docs (SRS, traceability, OpenAPI, contracts) in the same PR, or say in the PR why not.
