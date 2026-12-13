# TraceMate contributor instructions

TraceMate helps student and project teams capture meetings and turn discussions into reviewable information. TM-001 establishes the API and desktop shell, local infrastructure, and the tooling needed for later work.

## Canonical requirements and architecture

[TraceMate — Features, November 30, 2026](docs/requirements/TraceMate-Features-2026-11-30.pdf) is the functional source. Preserve the current Node.js/Fastify API and separate Python workers. Use the [SRS](docs/requirements/SRS.md), [traceability matrix](docs/requirements/TRACEABILITY.md), [system design](docs/architecture/SYSTEM_ARCHITECTURE.md) and [decision register](docs/decisions/README.md) to determine scope and evidence.

- Each consenting desktop records only its participant's local microphone as a separate track. There is no meeting recording bot.
- Smart Mute using OS, desktop-app and browser observations is required in both Default and Strict. Manual Pause, Resume and Stop supplement it. Consent and manual inhibit take precedence over automatic resume.
- Capture and upload 16 kHz mono FLAC. Journal sessions, chunks and pause/resume events in local SQLite. Preserve participant identity and timing through transcription.
- AI output is a suggestion until an owner, leader or reviewer approves it. Use the four roles, six extraction types and five task statuses in the SRS. Chat uses project-scoped evidence and approved extracted items.

The [OpenAPI draft](docs/api/openapi.yaml), [contract notes](docs/api/CONTRACT_NOTES.md), [shared types](packages/contracts/src/index.ts) and [database design](docs/architecture/DATABASE_DESIGN.md) describe target interfaces. Health, the four account routes, the project and membership routes, the meeting and consent routes, and the recording, Finalize & process (with named omissions for partial coverage), job and rerun routes are implemented. Use the [session decision](docs/decisions/012-account-sessions.md) and the reusable authentication hook for future protected routes. Use `requireProjectCapability` and the capability table from the [project authorization decision](docs/decisions/014-project-authorization.md) for routes inside a project, and add each new capability to that table. Use the [meeting and consent decision](docs/decisions/015-meetings-and-consent.md) for meeting lifecycle, attendance, and withdrawal. Use the [test strategy](docs/TEST_STRATEGY.md) to verify planned behavior and record actual results.

## Documentation impact on every task

Check the [SRS](docs/requirements/SRS.md), [traceability matrix](docs/requirements/TRACEABILITY.md), [thesis](docs/thesis/README.md), architecture and ADRs for impact at intake and before opening the PR. Update affected documents, evidence links and the changelog together, or explain briefly in the PR why no update is needed. Follow the [documentation workflow](docs/DOCUMENTATION.md) for requirement IDs, approval status, verification evidence and versions.

## Stack and layout

- `apps/desktop` uses Electron, React, strict TypeScript, Vite and plain CSS. Keep main, preload and renderer responsibilities separate.
- `apps/api` uses Node.js, Fastify, strict TypeScript and versioned REST endpoints. Keep domain logic in modules and transport concerns in route handlers.
- `packages/contracts` contains versioned wire contracts. `packages/shared` contains reusable, application-independent utilities. Workspace dependencies point from consumers to packages.
- `infra` contains Docker Compose configuration for PostgreSQL and Redis. The API uses Drizzle and node-postgres with versioned SQL migrations. The database also stores sessions, project memberships, meetings, attendance and consent. PostgreSQL also holds processing job state and is the only job queue; workers reach the API through a private worker API ([contract](docs/api/WORKER_API.md)), never the database, Redis or the audio volume ([ADR 030](docs/decisions/030-processing-jobs.md)). The Redis service is kept and carries no jobs.
- `services` reserves isolated directories for future Python speech and extraction workers. Keep the main API in Node.js. Select storage, migration and queue tooling only when the implementation demonstrates a requirement.
- `docs` holds architecture, API references, decision records, and development notes.

## Implementation expectations

- Work within the requested task and its acceptance criteria. Before editing, inspect the affected implementation, existing tests, and the CI jobs that run them.
- Use strict types at boundaries. Validate external data, handle failure paths, and keep modules focused. Prefer straightforward names and dependencies that serve the current scope.
- Use environment configuration for runtime settings. Keep credentials, microphone audio, transcripts, and other sensitive content out of Git and routine logs.
- Keep Electron context isolation and sandboxing enabled and renderer Node integration disabled. Route privileged operations through small, typed preload methods, validate IPC senders, and grant permissions only as required by an approved capability.
- Record significant decisions and label unresolved options as proposed. Update documentation when commands or behavior change. Describe only implemented and verified capabilities as complete.

## Frontend design workflow

- Use [`tracemate-design`](.agents/skills/tracemate-design/SKILL.md) and the approved [desktop design system](docs/design/DESIGN_SYSTEM.md) for every renderer task. Use `frontend-skill` and `frontend-design` when establishing visual direction, `vercel-react-best-practices` for React state and effects, and `web-design-guidelines` for interaction and accessibility review. Apply the [skill routing guide](docs/design/SKILLS.md#when-to-use-each-skill) to Electron, React and TypeScript.
- Aim for professional desktop UX. Draw on Linear's alignment, Notion's readable hierarchy and Raycast's keyboard ergonomics while keeping TraceMate's own identity. Avoid generic AI layouts, excessive gradients, oversized cards, unnecessary badges and excessive rounding. Preserve existing functionality, recording behavior, security boundaries, API contracts and Electron IPC.
- Launch and visually inspect the actual Electron app. Use `playwright-interactive` for interaction checks where supported and `screenshot` when native window capture is needed. Follow the [Electron verification workflow](docs/design/VISUAL_VERIFICATION.md) for keyboard navigation, accessibility, resizing, long content, loading, empty and error states. Include before/after captures when applicable, run relevant regression tests and record outcomes and blockers in the PR.

## Definition of done for every implementation task

Maintain the following in the same task as the functionality. These requirements apply to additions, modifications, fixes and removals without a separate request.

1. Finish the requested change and verify its acceptance criteria through its normal entry points. Add automated tests for all new behavior and a regression test for each bug fix. Update tests when behavior changes. Revise or remove only the assertions that cover intentionally retired behavior, and record the reason in the PR. Maintain relevant contract, integration and end-to-end coverage. Follow the [test strategy](docs/TEST_STRATEGY.md).
2. Wire tests into their runner and CI. Update the workflow and lockfiles as needed when a dependency, runtime, service, test command or build requirement changes. Use controlled fixtures and fakes for external platforms, devices and model services in routine PR checks.
3. Update affected docs, OpenAPI and shared types, database schema and migrations, and migration or deployment instructions. Keep the SRS, thesis and traceability matrix aligned with evidence. Label planned, implemented and verified behavior accurately. List affected artifacts and changes in the PR.
4. Before opening or updating a PR, run `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test` and `npm run build` locally and make them pass. CI selects its expensive jobs from the changed paths, so local checks are the first gate, not CI. Also run `npm run test:db` against disposable PostgreSQL when API, database, authentication, contract or shared package code changes, and run `ruff check .`, `ruff format --check .` and `python -m pytest` in `services/speech-worker` when worker code changes. Push once the local checks pass instead of using CI to find failures. Add any other applicable checks. For behavior that cannot be fully automated, record the limitation, prerequisites, reproducible manual steps and expected result. Report which steps were actually run and their outcomes. Keep blocked checks visible.
5. Platform-specific work needs platform evidence. When implementing or changing microphone capture, Smart Mute, native or OS integrations (permissions, system settings, device APIs, file modes) or packaging, verify on both Windows and macOS before reporting it complete. Run the manual **CI full cross-platform** workflow on the task branch and the relevant manual hardware check from the [test strategy](docs/TEST_STRATEGY.md), and record the OS versions, devices and results in the PR. Path-selected CI does not replace this.
6. Never fabricate a test result, delete a test merely to make CI pass, weaken an assertion to hide a regression, or disable a check to hide a failure. Fix the underlying failure and rerun the affected checks. A task is complete when its applicable checks and acceptance criteria have passing evidence, its CI supports the change, and its affected docs are current.

## Git and GitHub Workflow — Mandatory

Follow the [Git workflow](docs/development/GIT_WORKFLOW.md) for every implementation task.

1. Inspect the branch, Git status, and existing local work. Fetch from `origin` when available. Continue on the appropriate task branch or create one from the latest `origin/dev`. Preserve unrelated teammate changes.
2. Implement the requested scope, update relevant tests and documentation, and record significant decisions. Run the relevant validation commands. Report any failing or skipped checks and preserve work on the task branch if blocked.
3. Review the diff and check staged changes for credentials, local environment files, generated output, and unrelated edits. Stage only task files and create descriptive Conventional Commits with the task ID where applicable.
4. After validation passes, automatically push the task branch when authenticated and authorized, then create or update its pull request targeting `dev`. Maintainers may manually merge a PR to `dev` once all required CI checks pass. Teammate approval is encouraged and optional for `dev`. Merges to `main` still require successful CI and approval from at least one teammate with write access. Resolve open review conversations and treat an explicitly requested manual merge as a separate operation. Never enable auto-merge, force-push, rewrite teammates' commits, or push directly to `main` or `dev` during normal development.
5. Monitor GitHub Actions for the latest PR commit. Diagnose failures, push fixes to the task branch and verify the rerun. Report the actual commit hashes, pushed branch, pull request URL, and local, CI and manual check results. Include the actual reason for any failed or skipped check or GitHub operation.
6. While hosted CI is unavailable, follow the [temporary local verification policy](docs/development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable). In a clean checkout of the latest PR commit, run the baseline and the checks for the change's scope. Platform-sensitive desktop changes (main process, IPC, recording, Smart Mute, native code, packaging) need both Windows and macOS. Renderer-only desktop changes need Electron checks, including visual verification for visible changes, on one available platform, with the other platform deferred. Post a **Local verification** comment that marks each check as passed, failed, skipped, deferred or blocked, and lists the deferred items. Never report an unexecuted check or a missing GitHub Actions check as passed. Do not edit or disable workflows, and keep the Actions spending limit at $0. A maintainer authorizes every merge manually. Approval rules are unchanged.
