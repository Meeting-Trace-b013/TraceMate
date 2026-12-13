# Contributing to TraceMate

Start with the [development setup](README.md#install-and-run) and the [Git workflow](docs/development/GIT_WORKFLOW.md). Use the GitHub issue forms for bug reports and feature requests. Include the TraceMate task ID when one exists.

## Before opening a pull request

Start your task branch from the current `origin/dev`. Use `feature/`, `fix/`, `docs/`, or `chore/` and give each commit a Conventional Commit message. Include tests for changed behavior and update the relevant documentation.

## Definition of done

This applies to all contributors, including coding agents. The author owns implementation, tests, CI and documentation in the same PR.

- Verify the requested behavior against its acceptance criteria. Add tests for new behavior and regressions, update tests for changed behavior, and revise obsolete tests only when the corresponding behavior is intentionally removed. Keep existing coverage for supported behavior. Cover integration and end-to-end paths where applicable. [Test strategy](docs/TEST_STRATEGY.md)
- Update affected API contracts, schemas, migrations and documentation. Link requirements and evidence in the traceability matrix and keep the SRS and thesis accurate. Report separately what is planned, implemented and verified. [Documentation workflow](docs/DOCUMENTATION.md)
- Keep CI in step with new test commands, dependencies, services and build steps. Keep routine checks deterministic and runnable without live meeting accounts, physical microphones or paid model access.
- Record how each acceptance criterion was checked. If full automation is impractical, include prerequisites, reproducible manual steps, expected results and the observed outcome if executed. Report actual results, including skipped, failed and blocked checks. Fix failures at the source.

Run the baseline checks from the repository root before opening a pull request, then any additional checks relevant to the change. CI runs Linux verification on every pull request but selects the PostgreSQL, Windows, macOS and speech worker jobs from the changed paths. Run `npm run test:db` for API, database, contract or shared package changes and the speech worker checks for worker changes. For microphone capture, Smart Mute, native integrations or packaging, also run the manual **CI full cross-platform** workflow and the relevant hardware check on Windows and macOS. [Continuous verification](docs/TEST_STRATEGY.md#continuous-verification)

```sh
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

Review the diff and keep credentials, local environment files, build output, and unrelated changes out of the commit.

## Reviewing and merging

Open task pull requests against `dev` using the [PR template](.github/PULL_REQUEST_TEMPLATE.md). Monitor GitHub Actions on the latest commit, fix failures on the task branch, and report the rerun. For desktop changes, include a screenshot or a short description of what you verified in the app.

- **Pull requests to `dev`.** Maintainers may merge when all required CI checks pass. Teammate approval is encouraged and optional.
- **Pull requests to `main`.** Promote stable milestones from this repository's `dev` through a separate pull request. A maintainer can merge after at least one teammate with write access approves the current changes and all required CI checks pass.

Resolve any open review conversations before merging. Merge through GitHub manually, preserve task branches, and keep the existing branch strategy. Never force-push or merge changes with failing checks.

**While hosted CI is unavailable.** The free GitHub Actions minutes are used up, so the [temporary local verification policy](docs/development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable) replaces the hosted CI requirement above. Run the baseline and the checks for your change's scope locally on the latest PR commit, including both Windows and macOS for platform-sensitive desktop changes. Post the results as passed, failed, skipped, deferred or blocked, and list what is deferred. A missing GitHub Actions check never counts as passed. Approval stays as above, and a maintainer authorizes every merge manually.
