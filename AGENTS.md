# TraceMate contributor instructions

TraceMate helps student and project teams capture meetings and turn discussions into reviewable information. TM-001 establishes the API and desktop shell, local infrastructure, and the tooling needed for later work.

## Approved recording design

Each consenting participant's desktop captures its own microphone, tracks local recording state and interruptions, and uploads chunks to the central API. Asynchronous server processing aligns participant audio and builds a meeting timeline. A custom meeting bot is outside the approved architecture. Validate system-level and conferencing-platform mute detection independently before treating it as reliable.

## System design and contracts

Read the [demo story](docs/DEMO_STORY.md), [system architecture](docs/architecture/SYSTEM_ARCHITECTURE.md) and [decision register](docs/decisions/README.md) before changing capture, consent, processing or review. Follow accepted decisions and take proposed or deferred policies to the team before relying on them. The four project roles, six extraction types and their mappings still need definition.

Check the [OpenAPI proposal](docs/api/openapi.yaml), [exported contracts](packages/contracts/src/index.ts) and [relational design](docs/architecture/DATABASE_DESIGN.md) together when changing a boundary. Use the [test strategy](docs/TEST_STRATEGY.md) for coverage, hardware verification and multilingual evaluation. Mark an operation implemented after its handler and behavior are verified.

## Documentation impact on every task

Check the [SRS](docs/requirements/SRS.md), [traceability matrix](docs/requirements/TRACEABILITY.md), [thesis](docs/thesis/README.md), architecture and ADRs for impact at intake and before opening the PR. Update affected documents, evidence links and the changelog together, or explain briefly in the PR why no update is needed. Follow the [documentation workflow](docs/DOCUMENTATION.md) for requirement IDs, approval status, verification evidence and versions.

## Stack and layout

- `apps/desktop` uses Electron, React, strict TypeScript, Vite, and CSS. Keep main, preload, and renderer responsibilities separate.
- `apps/api` uses Fastify, strict TypeScript, and versioned REST endpoints. Keep domain logic in modules and transport concerns in route handlers.
- `packages/contracts` contains versioned wire contracts. `packages/shared` contains reusable, application-independent utilities. Workspace dependencies point from consumers to packages.
- `infra` contains Docker Compose configuration for PostgreSQL and Redis.
- `services` reserves isolated directories for future Python speech and extraction workers.
- `docs` holds architecture, API references, decision records, and development notes.

## Implementation expectations

- Work within the requested task and its acceptance criteria. Inspect current behavior and repository instructions before making changes.
- Use strict types at boundaries. Validate external data, handle failure paths, and keep modules focused. Prefer straightforward names and dependencies that serve the current scope.
- Use environment configuration for runtime settings. Keep credentials, microphone audio, transcripts, and other sensitive content out of Git and routine logs.
- Keep Electron context isolation and sandboxing enabled and renderer Node integration disabled. Route privileged operations through small, typed preload methods, validate IPC senders, and grant permissions only as required by an approved capability.
- Add or update focused Vitest coverage for implemented behavior. Run relevant commands and verify visible changes through their normal entry points. The baseline checks are `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test`, and `npm run build`. Distinguish local success from checks that were unverified.
- Record significant decisions and label unresolved options as proposed. Update documentation when commands or behavior change. Describe only implemented and verified capabilities as complete.

## Git and GitHub Workflow — Mandatory

Follow the [Git workflow](docs/development/GIT_WORKFLOW.md) for every implementation task.

1. Inspect the branch, Git status, and existing local work. Fetch from `origin` when available. Continue on the appropriate task branch or create one from the latest `origin/dev`. Preserve unrelated teammate changes.
2. Implement the requested scope, update relevant tests and documentation, and record significant decisions. Run the relevant validation commands. Report any failing or skipped checks and preserve work on the task branch if blocked.
3. Review the diff and check staged changes for credentials, local environment files, generated output, and unrelated edits. Stage only task files and create descriptive Conventional Commits with the task ID where applicable.
4. After validation passes, automatically push the task branch when authenticated and authorized, then create or update its pull request targeting `dev`. Maintainers may manually merge a PR to `dev` once all required CI checks pass. Teammate approval is encouraged and optional for `dev`. Merges to `main` still require successful CI and approval from at least one teammate with write access. Resolve open review conversations and treat an explicitly requested manual merge as a separate operation. Never enable auto-merge, force-push, rewrite teammates' commits, or push directly to `main` or `dev` during normal development.
5. Report the actual commit hashes, pushed branch, pull request URL, and check results. Include the actual reason for any failed or skipped Git or GitHub operation.
