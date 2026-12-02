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

Before a maintainer merges, a teammate must approve the current changes, CI must pass, and review conversations must be resolved. Promote a stable milestone through a separate reviewed pull request from the repository's `dev` to `main`. Merge both kinds of pull request manually.
