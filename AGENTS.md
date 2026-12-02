# TraceMate contributor instructions

TraceMate helps student and project teams capture meetings and turn discussions into reviewable information. TM-001 establishes the API and desktop shell, local infrastructure, and the tooling needed for later work.

## Approved recording design

Each consenting participant's desktop captures its own microphone, tracks local recording state and interruptions, and uploads chunks to the central API. Asynchronous server processing aligns participant audio and builds a meeting timeline. A custom meeting bot is outside the approved architecture. Validate system-level and conferencing-platform mute detection independently before treating it as reliable.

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
