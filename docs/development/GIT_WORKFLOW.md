# Git and GitHub workflow

## Branches

| Branch      | Purpose                                                                                         |
| ----------- | ----------------------------------------------------------------------------------------------- |
| `main`      | Stable milestone releases promoted from this repository's `dev` through a reviewed pull request |
| `dev`       | Integration branch for task pull requests that pass required CI                                 |
| `feature/*` | New functionality, for example `feature/tm-002-api-contracts`                                   |
| `fix/*`     | Bug fixes, for example `fix/recording-interruption`                                             |
| `docs/*`    | Documentation changes, for example `docs/meeting-consent`                                       |
| `chore/*`   | Tooling and repository maintenance, for example `chore/ci-cache`                                |

Use lowercase, hyphen-separated names and include a task ID when available. Keep direct pushes to `main` and `dev` limited to the initial creation of confirmed missing branches during repository setup. Keep the Actions spending limit at $0 in every mode.

## Agent workflow

Every task follows the same sequence. The modes below name its parts so a request can run all of them or only some.

| Step        | What it covers                                                                                                                               | Mode             |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Understand  | The task, its acceptance criteria, any PR handoff, and only the source, tests and document sections it touches                               | IMPLEMENT        |
| Plan        | Proportional to the task: a one-line scope check for a simple change; files, tests, affected docs and risks for a multi-area or risky change | IMPLEMENT        |
| Implement   | Code, targeted tests, scoped checks, essential contract updates, commit, push and a draft PR                                                 | IMPLEMENT        |
| Self-review | The diff against the acceptance criteria, then affected documentation, one sync with `dev` and the verification plan                         | REVIEW, FINALIZE |
| Verify      | The planned required checks, once, on the final candidate                                                                                    | VERIFY           |
| Deliver     | Results in the PR, ready for review when eligible, and a short report                                                                        | VERIFY           |

Under COMPLETE, work through the whole sequence without asking for confirmation. Stop only for a genuine blocker, a decision that belongs to the author or a maintainer, or a stop condition below.

### Sessions and handoffs

- One task per session. Do not take on other tasks, unrelated fixes, refactors or documentation rewrites. Note an unrelated problem in one line in the PR.
- When the context grows large or the work moves to another session, write a compact handoff in the PR: branch, head commit, PR link, completed steps, remaining steps, each check run with its commit and result, and open blockers. The next session starts from the handoff and the PR instead of investigating again.
- After delivering a task, recommend a fresh session for the next one.

### Execution modes

A PR moves through four modes in this order: **IMPLEMENT**, **REVIEW**, **FINALIZE** and **VERIFY**. **COMPLETE** runs all four. A task request that names no mode uses **COMPLETE**, for example `Task 3.7`. A request that names modes, for example `VERIFY PR #42`, runs only those, in this order, and stops at the last one's handoff. Never move on to a mode the request does not name. The modes share the [definition of done](#definition-of-done). No mode merges a pull request. Only an authorized maintainer merges, under [Handle conflicts and reviews](#handle-conflicts-and-reviews) and, while the temporary policy applies, after posting the [merge authorization](#merge).

| Mode      | Scope                                                                                                                    | Stops when                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| IMPLEMENT | Implementation, targeted regression tests, scoped static checks, essential contract updates, commit, push and a draft PR | The draft PR is opened or updated                                                  |
| REVIEW    | Inspect the PR diff and resolve task-related correctness issues                                                          | Findings and requested fixes are reported                                          |
| FINALIZE  | Complete affected documentation and synchronize with `dev` once                                                          | The final verification candidate is prepared                                       |
| VERIFY    | Run the required verification matrix on the final candidate commit                                                       | Results and blockers are recorded in the PR                                        |
| COMPLETE  | IMPLEMENT, REVIEW, FINALIZE and VERIFY in order, without confirmation between them                                       | VERIFY has recorded its results, or an unresolved failure or blocker stops the run |

### Scope and token use

- Scope work from the task, changed paths, the PR handoff and recorded evidence. Read only task-relevant files, and only the matching sections of large references, found by path, heading or identifier. Avoid whole-repository discovery, repository-wide audits, repeated investigation and unrelated skill loading.
- Write each command's full output to a log file outside the repository, for example `<command> > "$LOG" 2>&1; echo "exit $?"`. Read only the exit status, the test counts and, for a failure, the relevant lines (`tail`, `grep`). Do not load whole logs or reopen the logs of checks that passed.
- Expand scope only for a concrete dependency or correctness reason, and record it briefly in the PR.

### IMPLEMENT

- Read the task-relevant contracts, source and tests. Implement the requested scope. Update contracts, shared types, schemas and migrations where the change needs them to build or behave correctly. Leave other affected documentation to FINALIZE.
- Add or update targeted tests for changed behavior and regressions and run only those files, for example `npx vitest run <files>`. Run a changed database integration file on its own against disposable PostgreSQL. Run scoped static checks on the changed files and workspaces: `npx eslint <files>`, `npx prettier --check <files>` and `npm run typecheck -w <workspace>`. For a documentation-only change, check the formatting, links and anchors of the changed Markdown.
- Do not run full repository suites: the root `npm test`, the whole `npm run test:db`, the full [baseline](#baseline-checks) or the acceptance runner.
- Follow the [branch and PR steps](#develop-and-open-a-pull-request) to commit, push and open or update a draft PR to `dev`. In the PR, list the checks run with the commit and results, the affected documentation and traceability for FINALIZE, and outstanding checks and blockers. Report the branch, commit and PR link. Stop after opening or updating the draft PR.

### REVIEW

- Inspect the PR diff against the acceptance criteria and the IMPLEMENT handoff. Read surrounding code only where the diff depends on it. Look for task-related correctness issues: wrong behavior, missing failure paths, security and privacy boundaries, contract mismatches and missing regression tests.
- Resolve confirmed task-related issues on the task branch with targeted tests and scoped checks as in IMPLEMENT, then commit and push. When a fix needs a decision from the author or a maintainer, request it instead.
- Report each finding with its location and outcome: fixed in a named commit, or requested with the fix it needs. Stop after the report.

### FINALIZE

- Update the directly affected documentation and traceability under the [documentation workflow](../DOCUMENTATION.md#maintaining-affected-documents), and thesis content when academically relevant. Explain briefly in the PR when no product documentation is affected.
- Write these records so they do not depend on results VERIFY has yet to produce. Link the PR for verification evidence. Copy every **Deferred** item the policy permits into the task's verification record now: hosted CI while it is unavailable, the second platform that the desktop tier allows to wait, eligible Windows and paired hardware checks under the [development policy](#development-platform-verification), and manual checks the record already lists as open. Mark a requirement **Verified** only with evidence that already exists.
- Synchronize with `dev` once: run `git fetch --prune origin` and, if `origin/dev` has moved, merge it as in [Handle conflicts and reviews](#handle-conflicts-and-reviews). Rerun targeted tests and scoped checks only for the areas the conflict resolution touched.
- Push, then prepare the final verification candidate. Confirm that it contains the current `origin/dev` with `git merge-base --is-ancestor origin/dev <sha>`, record the [classifier](#decide-the-scope) output and propose the desktop tier. Plan the verification as [Running checks](#running-checks) describes. Record the full candidate SHA, the selection, the tier, the plan and the Deferred items in the PR. Stop when the candidate is prepared.

### VERIFY

- Start from the candidate that FINALIZE recorded. If the PR head has changed or no longer contains the current `origin/dev`, stop and report that a new FINALIZE is needed.
- In a clean checkout of the candidate, run the planned commands once each, following [Running checks](#running-checks) and the [temporary local policy](#temporary-local-verification-while-hosted-ci-is-unavailable) while it applies. The plan covers the [baseline](#baseline-checks) and the applicable integration, regression and platform checks. If the plan is missing or no longer matches the selection, stop and report that a new FINALIZE is needed. Check the acceptance criteria through their normal entry points, including the manual and visual checks the policy requires.
- Do not commit in VERIFY. Record a failure with its cause and whether the change caused it. Fixing it takes a new IMPLEMENT or REVIEW request, followed by FINALIZE for a new candidate.
- Record actual results, skipped checks and reasons, permitted deferrals and blockers in the PR. For manual checks, include the environment, prerequisites, steps, expected result and observed result. When every required check passed and only permitted deferrals remain, mark the PR ready for review. Stop after recording the results and blockers.

### COMPLETE (default for task requests)

- Run IMPLEMENT, REVIEW, FINALIZE and VERIFY in order without asking for confirmation between them. Each mode's stop point becomes a handoff: record it in the PR and continue with the next mode.
- Stop the run and report when a REVIEW issue needs a decision from the author or a maintainer, a required check fails after the permitted [retry](#running-checks) or because of the change, a required check is **Blocked**, or VERIFY finds the candidate stale. COMPLETE does not fix VERIFY failures in the same run. A fix takes a new request.
- When VERIFY finds the PR eligible, mark it ready for review, report the result as in [Sessions and handoffs](#sessions-and-handoffs) and stop. A maintainer merges it manually.

### Running checks

These rules apply in every mode.

- Test progressively. Before FINALIZE, run only targeted tests and scoped checks. After a fix, rerun the check that failed and the checks for the areas the fix touched, not everything.
- Run each required check once on the commit it covers. Run it again only after a relevant failure is fixed, or when a new commit, environment or scope makes the evidence stale. Reuse a passing result only when it covers the exact candidate commit, check, environment and scope. The [documentation-only reuse proposal](#proposed-documentation-only-evidence-reuse) is not in effect until a maintainer approves it.
- Plan the commands before running any of them. For each required check, list the command and platform, or the planned run that covers it. Use the acceptance runner only when the selection needs a check that only the runner provides, such as the Electron UI and synthetic capture check, the `full=true` run or a pull request to `main`. On a platform where the runner is planned, take every check it covers from its `report.json`, including the baseline, PostgreSQL, deployment, the package check and the workers, and do not also run them on their own. Otherwise, plan the individual commands for the selected scope.
- Do not start a check that is known not to work in the current environment, such as a Windows check on macOS, `recordings.integration.ts` on Windows or a Docker check without Docker. Record a required check that cannot run as **Blocked** with the missing prerequisite, or as **Deferred** where this document permits it to wait.
- Never retry a deterministic failure: lint, formatting, type checking, a build, or an assertion in code the change touches. Treat a failure as transient only when its cause lies outside the change, such as a timeout, a port or Docker conflict, a download error or a start-up race. Keep the original failure's log and result, then rerun only that check, once, in isolation, on the same commit. Record both runs. A required check counts as **Passed** only when the retry passed and the evidence names the original failure and its cause. If the retry fails or the cause is unclear, record **Failed** and stop. Never rerun a check until it passes.

## Definition of done

Before a PR is ready for review and merge, meet the acceptance criteria and complete applicable checks and directly affected documentation in that PR. Only the deferrals explicitly permitted by the current verification policy may remain. [Review and merge rules](#handle-conflicts-and-reviews)

- Add automated coverage for new behavior and regressions. Update tests when behavior changes. Revise or remove assertions only for intentionally retired behavior and record the reason. Maintain contract, integration and end-to-end coverage as applicable. Never weaken tests, disable checks to hide failures, or fabricate evidence. [Test strategy](../TEST_STRATEGY.md)
- Keep test discovery, commands, lockfiles and CI coverage aligned when dependencies, runtimes, services, tests or builds change. Use controlled fixtures and fakes for routine checks. Apply the [temporary zero-cost policy](#what-stays-the-same) while hosted CI is unavailable.
- Keep affected contracts, shared types, schemas, migrations and deployment instructions current. Keep requirement status and traceability tied to actual evidence. [Documentation workflow](../DOCUMENTATION.md)
- Use the [baseline](#baseline-checks) and applicable scope checks. When hosted CI is available, verify required checks for the latest PR commit. Run the manual **CI full cross-platform** workflow for milestones, releases and platform-sensitive work. Verify microphone capture, Smart Mute, native or OS integrations and packaging on both Windows and macOS, including relevant manual or hardware checks, subject to the development device deferral below. Record the OS versions, devices and results. For visible desktop changes, include [Electron visual evidence](../design/VISUAL_VERIFICATION.md). Apply the [development platform verification policy](#development-platform-verification) to eligible checks. During the quota outage, the [temporary local policy](#temporary-local-verification-while-hosted-ci-is-unavailable) governs hosted CI replacement and local check selection.

### Baseline checks

Run these from the repository root. Complete the baseline and applicable local checks before opening a PR for review or moving a draft to ready. A draft may be pushed after scoped implementation checks pass.

```sh
npm ci
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

Run `npm run test:db` against disposable PostgreSQL for API, authentication, database, contract or shared package changes. For worker changes, run `ruff check .`, `ruff format --check .` and `python -m pytest` in each affected worker. Use the [test strategy's job selection](../TEST_STRATEGY.md#continuous-verification) and task-specific sections to identify additional checks.

## Develop and open a pull request

1. Check `git status --short --branch` and run `git fetch --prune origin`. Preserve teammate changes. Use a separate worktree if unrelated edits prevent a safe branch switch.
2. Start the task branch from the latest `origin/dev`, for example `git switch -c feature/tm-002-api-contracts origin/dev`. Resume the existing task branch if there is one.
3. Review the diff and stage only task files. Check `git diff --cached --check` and the staged diff for unrelated changes, generated files, local environment files and credentials.
4. Use Conventional Commits, such as `feat(api): define meeting contracts (TM-002)`. Keep independently reviewable changes in separate commits.
5. Push with `git push -u origin <task-branch>`. Open or update the PR against `dev` using the [PR template](../../.github/PULL_REQUEST_TEMPLATE.md). For IMPLEMENT, use `gh pr create --draft --base dev --head <task-branch>` for a new PR.
6. When verifying hosted CI, inspect checks for the latest PR commit, for example with `gh pr checks --watch`. Diagnose failures. Rerun a transient failure on GitHub once, as in [Running checks](#running-checks), and confirm the result.

If blocked, preserve work on the task branch and report the blocker and unverified scope. Report authentication, push and PR errors with credentials redacted.

## Handle conflicts and reviews

From the task branch, fetch and merge the latest integration changes with `git fetch --prune origin` and `git merge origin/dev`. Resolve the conflicts in context. Stage the resolved files, run the targeted tests and scoped checks for the areas the resolution touched, and finish the merge with `git commit`. In the [execution modes](#execution-modes), this synchronization happens once, in FINALIZE. If the resolution is unclear, use `git merge --abort` and coordinate with the other contributor. Preserve published history and use a regular push.

Authorized maintainers merge pull requests manually. Confirm the [definition of done](#definition-of-done), resolve any open review conversations and verify that **TraceMate CI** and any other required CI checks pass for the current changes. While hosted CI is unavailable, the [temporary local verification policy](#temporary-local-verification-while-hosted-ci-is-unavailable) replaces this check. Preserve the source branch and its history. Never force-push or merge changes with failing checks.

- **`dev`.** Teammate approval is encouraged and optional once required CI passes.
- **`main`.** Open a milestone promotion pull request from this repository's `dev`. Require at least one teammate with write access to approve the current changes and require successful CI. Use a merge commit to preserve release ancestry.

## Development platform verification

For a PR targeting `dev` that is platform-sensitive or classified `full=true`, run the applicable Windows and paired physical hardware checks whenever the required devices are available. A check that has not run may be **Deferred** only when the required Windows host or paired physical setup is unavailable. All applicable macOS, automated, database, security, privacy, consent and regression checks must pass. Required hosted CI gates, applicable deployment, worker, visual and other manual checks, and all existing test integrity rules still apply. A known failure is **Failed** and follows [Running checks](#running-checks). A missing prerequisite outside an allowed deferral is **Blocked**.

Use the [exact-commit evidence rules](#running-checks) and the [Local verification format](#record-the-results), including when hosted CI is available. For each device deferral, name the specific check, platform or devices, unavailable prerequisite, PR and full candidate SHA, and link its entry in the [cross-platform verification tracker](CROSS_PLATFORM_VERIFICATION.md). Give the condition for running it and the release deadline. Before manually merging, a maintainer must acknowledge each deferral in the PR against that exact head and confirm the tracker entry. A missing acknowledgment or tracker entry blocks the merge. Deferrals carry no passing evidence.

Before merging into `main` or publishing a release, the maintainer must review outstanding tracker entries covered by the candidate. Windows and applicable physical hardware verification must pass on the exact promotion or release candidate before proceeding, including checks deferred during development. Record the candidate SHA, environment, devices, results and evidence in the promotion PR or release checklist. Link that record from the tracker when closing the obligations. If the release candidate changes, apply the exact-commit rules again. Restoration of hosted CI does not close a physical hardware obligation.

### Adopt this amendment

1. Open a separate Markdown-only PR to `dev`. Keep its local verification scoped to the policy documents. Confirm that it changes no runtime, build, test or CI inputs, and check the diff, formatting, links and anchors on the exact candidate. Record the results in the PR. The amendment PR does not use the new device deferral.
2. An authorized maintainer explicitly approves the amendment at the reviewed SHA in the PR and merges it manually. The amendment takes effect when that approved PR is merged into `dev`. Use the approving review or comment and the PR's merge date as the adoption record referenced by the [documentation changelog](../DOCUMENTATION_CHANGELOG.md#development-platform-verification-amendment).
3. Reassess still-open applicable PRs, including drafts, against the adopted policy. Validate their head and base, classifier, tier, results and any proposed deferral. A changed head or one that no longer contains current `origin/dev` needs FINALIZE. Reuse passing evidence only as [Running checks](#running-checks) permits. Keep the original results and record a new exact-head assessment. Add eligible items to the tracker before FINALIZE, then link the exact-head evidence and maintainer acknowledgment through the PR.
4. Preserve the history of PRs already merged. Track any known outstanding checks for promotion or release and reassess their recorded evidence without granting retroactive authorization. In particular, check the status of [PR #106](https://github.com/Meeting-Trace-b013/TraceMate/pull/106) after adoption and follow its [tracker entries](CROSS_PLATFORM_VERIFICATION.md#outstanding-checks).

## Temporary local verification while hosted CI is unavailable

The organization's free GitHub Actions minutes are used up, so **TraceMate CI** cannot run. Until the quota resets, this section replaces the hosted CI requirement for pull requests to `dev` and `main`. Every other rule in this document still applies.

### Adoption and scope

- **Effective date.** The policy takes effect when the pull request that adds it is merged into `dev`. That pull request is the first one merged under these rules: it carries its own local evidence and a maintainer's merge authorization, which name the adopting maintainer. The changelog records the date.
- **Open pull requests.** Pull requests open on the effective date, and any opened later, follow this section. Evidence collected before that date counts if it is for the current head commit and records every check that this section requires.
- **Earlier merges.** The pull requests merged into `dev` between the last hosted run (8 December 2026) and the effective date are not reopened. Their own records state what was checked. When hosted CI returns, the checks under [Restore hosted CI](#restore-hosted-ci) cover them along with the deferred items.
- **End.** The policy ends as described in [Restore hosted CI](#restore-hosted-ci). It never applies while **TraceMate CI** can run.

### What stays the same

- Keep `.github/workflows/` and `scripts/ci/` as they are. Do not delete, disable, rename or weaken a workflow, job or step to work around the quota. A change to a CI definition should wait for hosted CI unless it is urgent.
- Do not add a payment method for Actions, use larger runners or start the **CI full cross-platform** workflow while the quota is exhausted.
- A missing, queued, cancelled or billing-failed GitHub Actions check never counts as passed.

### Decide the scope

Run the checks on the **latest commit of the pull request**, in a clean checkout of that commit (a fresh clone or `git worktree add --detach <dir> <sha>`). A clean checkout keeps Git-ignored local tool files out of lint and formatting. The commit must already contain the current `origin/dev`. Check this with `git merge-base --is-ancestor origin/dev <sha>`. If `dev` has moved, stop: FINALIZE merges it into the branch first, as in [Handle conflicts and reviews](#handle-conflicts-and-reviews). A new commit, including a merge from `dev`, makes earlier evidence stale.

Start from the classifier that CI uses, and record its output:

```sh
git diff --name-only origin/dev...<sha> | node scripts/ci/changed-areas.mjs
```

For desktop changes (`platforms=true`), classify the change into one of the three tiers below. Use the highest tier that any changed file or behavior reaches. If in doubt, choose the higher tier. The author proposes the tier in the evidence, and the maintainer confirms it when authorizing the merge.

| Desktop tier             | What it covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Platform-sensitive**   | **Main process and IPC:** `apps/desktop/src/main/`, `src/preload/`, `src/bridge.ts`, the IPC types in `src/*.ts` and `src/renderer/types/window.d.ts`. **Recording and Smart Mute:** `src/renderer/audio/`, the renderer hooks and components that drive the recorder, microphone, mute, upload or browser extension, and shared package code they use (audio, FLAC, chunk or manifest formats). **Behavior:** any change to when capture starts, pauses, resumes or stops, wherever the code lives, for example a navigation or sign-out path that unmounts the recorder. **Native and packaging:** `apps/desktop/native/`, `apps/desktop/package.json`, `apps/desktop/electron.vite.config.mts`, `apps/desktop/scripts/check-recording-package.mjs` and root dependency or toolchain changes. |
| **Renderer visual**      | Visible renderer changes that do not reach the tier above, such as pages, the shell, `ui/` primitives, styles and copy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Renderer, not visual** | Other renderer code that neither changes what is shown nor reaches the tier above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### Required checks

| Scope                                   | Required before merging                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every pull request                      | The [baseline](#baseline-checks) on one platform                                                                                                                                                                                                                                                                                                                             |
| `database=true`                         | `npm run test:db` against disposable PostgreSQL and Redis on macOS or Linux, using a separate Compose project and never your development database. On Windows, `recordings.integration.ts` cannot run (see [Recorder presence](../TEST_STRATEGY.md#recorder-presence-task-33)).                                                                                              |
| `deployment=true`                       | The deployment and recovery checks, through the [acceptance runner](TWO_LAPTOP_ACCEPTANCE.md#local-automated-runs) or by following the `deployment` job in [`ci.yml`](../../.github/workflows/ci.yml)                                                                                                                                                                        |
| `worker=true`                           | In each changed worker under `services/`: `ruff check .`, `ruff format --check .`, `python -m pytest` and the scoring commands from `ci.yml`                                                                                                                                                                                                                                 |
| Desktop, platform-sensitive             | On **both macOS and Windows**: `npm test`, `npm run build`, `npm run test:package -w @tracemate/desktop`, the acceptance runner's Electron UI and synthetic capture check, and the manual or hardware checks that the [test strategy](../TEST_STRATEGY.md) names for the change. Apply the [development device deferral](#development-platform-verification) where eligible. |
| Desktop, renderer visual                | On one available supported platform (macOS or Windows): `npm run test:package -w @tracemate/desktop`, the acceptance runner's Electron UI check and the [Electron visual verification](../design/VISUAL_VERIFICATION.md) of every changed surface. The same checks on the other platform are **Deferred**.                                                                   |
| Desktop, renderer not visual            | On one available supported platform: `npm run test:package -w @tracemate/desktop` and the acceptance runner's Electron UI check. The other platform is **Deferred**.                                                                                                                                                                                                         |
| `full=true` or a pull request to `main` | The acceptance runner with `--local` (or `-Local`) on both macOS and Windows. Apply the [development device deferral](#development-platform-verification) only for eligible PRs to `dev`.                                                                                                                                                                                    |

The acceptance runner (`./scripts/acceptance/run-macos.sh` or `scripts\acceptance\run-windows.ps1`) covers the baseline, PostgreSQL, deployment, the Electron package and UI checks and both workers in one run, and writes `report.json` with the revision and each exit code. It needs Docker. Use it only as [Running checks](#running-checks) describes, and take the checks it covers from its report instead of running them again.

### Record the results

Post the evidence as a pull request comment titled **Local verification** for the exact commit, and link it from the PR description. Give every check one of five results. Only **Passed** means the check ran and succeeded.

| Result       | Meaning                                                                                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Passed**   | Ran on this commit and exited 0. Give the counts, including skipped tests and why they skip.                                                                                                                                                      |
| **Failed**   | Ran and did not succeed. Give the step, the cause and whether this change caused it.                                                                                                                                                              |
| **Skipped**  | Not required for this scope. A required check cannot be skipped.                                                                                                                                                                                  |
| **Deferred** | Not run, and this section allows it to wait: hosted CI, the second platform for renderer-only desktop changes, eligible [development device checks](#development-platform-verification), and manual checks the task record already lists as open. |
| **Blocked**  | Required for this merge but could not run. Name the missing prerequisite, such as a Windows machine or Docker.                                                                                                                                    |

List every **Deferred** item under **Deferred verification** in the comment, with what has to run, on which platform and when, for example "when a Windows machine is available" or "when hosted CI returns". Copy the list into the task's verification record (its test strategy or design record) before the merge, so it stays visible after the pull request closes. A deferred check is not passed. The traceability matrix and the thesis must not report as **Verified** any scope that depends on it.

```md
### Local verification

Commit: <full sha> · contains origin/dev <sha>: yes · clean checkout: yes
Selection: database=… deployment=… platforms=… worker=… full=… · desktop tier: …
Environment: <OS and version, Node, npm, Docker, Python> · run by <name> on <date>

| Check                    | Platform | Result   | Evidence                       |
| ------------------------ | -------- | -------- | ------------------------------ |
| Hosted CI (TraceMate CI) | GitHub   | Deferred | Actions quota exhausted        |
| Baseline                 | macOS    | Passed   | 1,657 passed, 10 skipped (Win) |
| …                        |          |          |                                |

#### Deferred verification

- <check>, <platform>, <when it will run>
```

For a development device deferral, include the unavailable prerequisite and the tracker link on each entry. Use the tracker’s PR link to locate the maintainer’s acknowledgment for the candidate.

Keep logs, `report.json`, screenshots that are not baselines, and Electron profiles outside Git. Remove passwords, tokens, signing keys and personal data from anything you paste.

### Merge

Every merge needs a maintainer's manual authorization. Before merging, the maintainer posts a comment that names the head commit, confirms the desktop tier and acknowledges every Deferred item:

```md
Merge authorized at <sha> under the temporary local verification policy.
Tier: <tier>. Deferred items acknowledged: <list or none>.
```

A maintainer authorizes the merge only when all of the following hold:

1. The **Local verification** comment is for the current head commit, which contains the current `origin/dev`.
2. Every required check **Passed**, apart from explicitly permitted and acknowledged **Deferred** items. A **Failed** or **Blocked** required check blocks the merge. A failure in a check that was not required is still reported, but does not block.
3. Every **Deferred** item is listed in the comment and in the task's verification record. For development device checks, confirm the [tracker and release requirements](#development-platform-verification).
4. Approval follows the normal rules. For `dev`, teammate approval is encouraged and optional. For `main`, at least one teammate with write access must approve the current changes.
5. Review conversations are resolved, and GitHub reports the pull request as mergeable.

Never enable auto-merge, and keep the existing merge methods.

### Proposed: documentation-only evidence reuse

**Status: Proposed, not in effect.** Until a maintainer approves this section, the exact-commit rules above apply unchanged, and any new commit makes earlier evidence stale, including a documentation-only commit. Merging the pull request that adds this proposal does not approve it. To approve it, a maintainer posts a pull request comment approving this section and changes this status line to **Approved**, with the date, the maintainer's name and a link to that comment.

The proposal covers one case: Markdown edits after verification, for example to record results, on a pull request to `dev`. No test, build, lint rule or package reads the Markdown files listed below. Only Prettier checks them. Once approved, the head commit H may reuse the **Local verification** evidence of an earlier commit V when all of the following hold:

1. V is the commit on which the reused checks actually ran. It has a complete **Local verification** comment in which every required check **Passed** or is a permitted **Deferred** item. V can never be a commit whose own evidence was reused.
2. V is an ancestor of H and contains the current `origin/dev`, and `git rev-list --merges V..H` prints nothing.
3. Classify the V..H diff itself, not the pull request diff: `git diff --name-only V H | node scripts/ci/changed-areas.mjs` must report `docs_only=true` with every other area false.
4. Every path in `git diff --name-only V H` is a Markdown file under `docs/`, a Markdown file at the repository root or `.github/PULL_REQUEST_TEMPLATE.md`. Any other file needs fresh evidence, including `docs/api/openapi.yaml`, which the API tests read, and design baseline images.
5. No changed file is a runtime, build or test input. For each changed path, `git grep -n -F -e <path> -e <file name> -- ':!*.md'` at H finds no code, test, build, package, Docker or CI file that reads it. Record any match and why it does not read the file, for example a classifier test that uses the path as sample input.
6. The edits do not change the pull request's acceptance criteria, desktop tier, verification plan or required checks.
7. In a clean checkout of H, `npm run format:check` passes, `git diff --check V H` reports nothing, and the links and anchors in the changed files resolve.

Post a **Local verification** comment for H. Name the full SHA of V as the evidence commit, link its comment and leave that comment unchanged. List the changed files with the classifier and `git grep` results, give the checks rerun at H, and mark every other check as "Passed at <full SHA of V> (reused)". A later documentation-only commit reuses the same V, never the comment for H. The maintainer's merge authorization names both commits and acknowledges the documentation-only reuse. Pull requests to `main`, `full=true` runs and any change that fails a condition above need fresh evidence on the head commit. The proposal ends with the temporary policy.

### Restore hosted CI

The free Actions quota resets at the start of each GitHub billing cycle. When it does, or when the organization gets free minutes another way:

1. A maintainer confirms that Actions can run without charges (spending limit still $0, no paid runners) and enables Actions for the repository if it was disabled.
2. Push or reopen an open pull request and confirm that **TraceMate CI** runs and passes. From then on, the normal hosted CI rules and the [development platform verification policy](#development-platform-verification) apply. An open pull request needs **TraceMate CI** to pass on its head commit before it merges, and local evidence no longer replaces it.
3. Run the deferred items. If the remaining free minutes allow it, run **CI full cross-platform** on `dev` once. Windows minutes count double and macOS minutes ten times on private repositories, so check the remaining quota first. Otherwise, run the deferred platform checks locally. Record the results in each task's verification record.
4. Open a documentation pull request that marks this section as ended (with the date) and adds a changelog entry.

## First-time GitHub setup

1. Authenticate with `gh auth login --hostname github.com --git-protocol https --web`, then verify with `gh auth status --hostname github.com`.
2. Confirm the owner and look up the project with `gh repo view OWNER/TraceMate --json nameWithOwner,url,visibility,defaultBranchRef`. Prefer the existing TraceMate organization when accessible. If the owner is unclear or access is denied, confirm the intended repository with the project lead.
3. Reuse the existing private repository. After confirming the owner and that the repository is absent, create it with the command below. Keep any existing repository's visibility and history intact. If its description needs updating, use `gh repo edit OWNER/TraceMate --description "Desktop meeting capture and review for student project teams"`.

   ```sh
   gh repo create OWNER/TraceMate --private --description "Desktop meeting capture and review for student project teams"
   ```

4. For HTTPS Git authentication, run `gh auth setup-git --hostname github.com`. If `origin` is absent, add the verified repository URL with `git remote add origin https://github.com/OWNER/TraceMate.git`. Check `git remote -v` and `git ls-remote origin` before pushing.
5. For a confirmed empty remote, publish the local bootstrap branches with `git push --atomic -u origin main dev` and verify that `main` is the default branch. For a remote with existing history, fetch and compare its refs first. If GitHub has `main` and is missing `dev`, create `dev` at the verified `origin/main` commit. Base the task branch on the remote integration history and preserve any existing local and remote commits.
6. Push the actual task branch and open the real pull request to `dev`. For the initial review, `feature/tm-001-foundation` holds the TM-001 foundation and TM-001B workflow commits. Verify the push with `git ls-remote --heads origin`, the pull request with `gh pr view`, and the CI run with `gh pr checks`.

## Configure branch protection

When setting up protection, use a separate rule for each branch under **Settings → Branches → Add branch protection rule**. Review existing protections and leave them in force.

1. Turn on **Require a pull request before merging** for both branches. For a new `main` rule, turn on **Require approvals** and select **1** approval. The documented `dev` policy requires passing checks and treats teammate approval as optional.
2. Turn on **Require conversation resolution before merging**.
3. Turn on **Do not allow bypassing the above settings** to include administrators and roles with bypass permissions where supported. Keep **Allow force pushes**, **Allow deletions**, and pull request bypass lists disabled or empty.
4. Verify that **TraceMate CI** has passed on a real pull request. Then turn on **Require status checks to pass before merging**, add **TraceMate CI**, and select **GitHub Actions** as the expected source when offered. The check aggregates every CI job and fails when any selected job fails, is cancelled or is skipped unexpectedly. Require only **TraceMate CI**. The Windows, macOS, PostgreSQL and speech worker jobs are skipped when a change does not need them, and a skipped job listed as required would block the merge. Branch protection on a private repository needs GitHub Pro, Team or Enterprise. Without it, maintainers confirm **TraceMate CI** manually before merging. For pull requests targeting `main`, it also requires the head to be this repository's `dev`.
5. Save the rules. Reopen both rules to confirm the options, or verify them with these commands from the repository.

   ```sh
   gh api repos/OWNER/TraceMate/branches/main/protection
   gh api repos/OWNER/TraceMate/branches/dev/protection
   ```

If the private repository plan or your permissions block protections, follow the review policy manually while an authorized owner resolves access. Add `.github/CODEOWNERS` once the project lead supplies verified users or teams with write access. [GitHub private-repository plan requirements and settings](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/managing-a-branch-protection-rule)

## Sync the shared task checklist

Put one checklist number in the title of the PR that finishes the task, for example `Task 2.2: Add account authentication`. For a PR that covers only part of a task, put the task number in the description. After a PR merges into `dev`, the [checklist workflow](../../.github/workflows/checklist-sync.yml) finds the PR for that commit and marks its row in the shared Google Sheet. PRs without a numbered task title, PRs closed without merging, and merges to other branches do not update the sheet.

### One-time setup

1. From a Google account with edit permission on the checklist, create a standalone [Apps Script project](https://script.google.com/home). Paste [the receiver](../../scripts/checklist/Code.js) into `Code.gs`.
2. Generate a 64-character lowercase hex signing key with `openssl rand -hex 32`. In Apps Script **Project Settings → Script properties**, set `CHECKLIST_SIGNING_KEY` to that key and `CHECKLIST_SPREADSHEET_ID` to the ID from the shared Sheet URL.
3. Deploy a **Web app** that executes as the deploying account and is accessible to **Anyone** so GitHub Actions can reach it. The receiver requires a fresh HMAC signature and sends only a result status and task number. It writes to the selected spreadsheet's phase tab and checks its headers and the **Done** dropdown before writing.
4. On GitHub, in **Settings → Secrets and variables → Actions**, set `CHECKLIST_SIGNING_KEY` to the same key and `CHECKLIST_WEB_APP_URL` to the deployment URL ending in `/exec`. Keep the signing key out of Git and logs. When updating the receiver, edit the existing deployment and select a new version to retain its URL.

### Verify and recover

After setup, merge a reviewed PR that completes a task whose **Done** cell is blank. Open the **TraceMate checklist sync** run for the new `dev` commit and confirm it reports `updated`. Open the corresponding phase tab and confirm that the task's **Done** cell now contains ✔. Rerun the job to verify it reports `already_done`.

If a sync fails, check its run log. A title with multiple different task numbers needs manual reconciliation. Missing or duplicate rows and changed headers or validation need to be corrected in the sheet before rerunning the same job. The workflow processes new merges and does not backfill earlier PRs.
