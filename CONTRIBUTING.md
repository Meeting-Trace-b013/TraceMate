# Contributing to TraceMate

Start with the [development setup](README.md#install-and-run) and the [Git workflow](docs/development/GIT_WORKFLOW.md). Use the GitHub issue forms for bug reports and feature requests. Include the TraceMate task ID when one exists.

## Before opening a pull request

Start your task branch from the current `origin/dev`. Use `feature/`, `fix/`, `docs/`, or `chore/` and give each commit a Conventional Commit message. Include tests for changed behavior and update the relevant documentation.

Run these checks from the repository root.

```sh
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

Review the diff and keep credentials, local environment files, build output, and unrelated changes out of the commit.

## Reviewing and merging

Open task pull requests against `dev`. Describe the behavior change, provide verification results, and disclose blocked or skipped checks. For desktop changes, include a screenshot or a short description of what you verified in the app.

- **Pull requests to `dev`.** Maintainers may merge when all required CI checks pass. Teammate approval is encouraged and optional.
- **Pull requests to `main`.** Promote stable milestones from this repository's `dev` through a separate pull request. A maintainer can merge after at least one teammate with write access approves the current changes and all required CI checks pass.

Resolve any open review conversations before merging. Merge through GitHub manually, preserve task branches, and keep the existing branch strategy. Never force-push or merge changes with failing checks.
