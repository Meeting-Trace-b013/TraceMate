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

## Execution modes

Select a mode explicitly in the task request, for example `VERIFY PR #42`. Use **IMPLEMENT** by default when no mode is specified. Run multiple modes when the task explicitly requests their combined outcomes. Otherwise, stop at the selected mode's handoff. The modes divide work within the same PR and share the [definition of done](#definition-of-done).

Use the task, changed paths, existing PR handoff and recorded evidence to scope work. Search by path, heading or identifier and read matching sections of large references. Avoid whole-repository discovery, repeated investigation and unrelated skill loading. Keep command output to status and short summaries. Save detailed logs outside Git and inspect them when needed. Expand scope only for a concrete dependency or correctness reason and record it briefly.

### IMPLEMENT (default)

- Read the task-relevant contracts, source and tests. Implement the requested scope. Add or update targeted automated tests for changed behavior and regressions, run them, and run scoped static checks. For a documentation-only change, validate the changed Markdown and links.
- Follow the [branch and PR steps](#develop-and-open-a-pull-request) to commit, push and open or update a draft PR to `dev`. The draft can carry pending verification and documentation. List affected docs and traceability, outstanding checks and blockers, and the checks already run with the commit and results. Report the branch, commit and PR link, then stop.

### VERIFY

- Start from the latest PR commit and its handoff. Review the changes against the acceptance criteria through their normal entry points and run the [baseline](#baseline-checks) and applicable integration, regression and platform checks. Follow the [temporary local policy](#temporary-local-verification-while-hosted-ci-is-unavailable) while it applies.
- Reuse passing evidence only when it covers the exact current commit, required check, environment and scope under the applicable policy. Rerun missing, failed or stale checks. Fix task-related regressions on the task branch and verify the resulting commit.
- Record actual results, skipped checks and reasons, permitted deferrals, and blockers in the PR. For manual checks, include the environment, prerequisites, steps, expected result and observed result. Hand off any remaining items.

### FINALIZE

- Update directly affected documentation and traceability under the [documentation workflow](../DOCUMENTATION.md#maintaining-affected-documents). Update thesis content when academically relevant. Explain briefly in the PR when no affected product documentation needs updating.
- Complete outstanding mandatory checks and refresh any evidence invalidated by the final commit. Update the PR with the final results and links. Mark it ready for manual review when the [definition of done](#definition-of-done) is satisfied. Keep blockers visible while required work remains open.

## Definition of done

Before a PR is ready for review and merge, meet the acceptance criteria and complete applicable checks and directly affected documentation in that PR. Only the deferrals explicitly permitted by the current verification policy may remain. [Review and merge rules](#handle-conflicts-and-reviews)

- Add automated coverage for new behavior and regressions. Update tests when behavior changes. Revise or remove assertions only for intentionally retired behavior and record the reason. Maintain contract, integration and end-to-end coverage as applicable. Never weaken tests, disable checks to hide failures, or fabricate evidence. [Test strategy](../TEST_STRATEGY.md)
- Keep test discovery, commands, lockfiles and CI coverage aligned when dependencies, runtimes, services, tests or builds change. Use controlled fixtures and fakes for routine checks. Apply the [temporary zero-cost policy](#what-stays-the-same) while hosted CI is unavailable.
- Keep affected contracts, shared types, schemas, migrations and deployment instructions current. Keep requirement status and traceability tied to actual evidence. [Documentation workflow](../DOCUMENTATION.md)
- Use the [baseline](#baseline-checks) and applicable scope checks. When hosted CI is available, verify required checks for the latest PR commit. Run the manual **CI full cross-platform** workflow for milestones, releases and platform-sensitive work. Verify microphone capture, Smart Mute, native or OS integrations and packaging on both Windows and macOS, including relevant manual or hardware checks. Record the OS versions, devices and results. For visible desktop changes, include [Electron visual evidence](../design/VISUAL_VERIFICATION.md). During the quota outage, the [temporary local policy](#temporary-local-verification-while-hosted-ci-is-unavailable) governs check selection, evidence and permitted deferrals.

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
6. When verifying hosted CI, inspect checks for the latest PR commit, for example with `gh pr checks --watch`. Diagnose failures, rerun transient failures on GitHub and confirm the results.

If blocked, preserve work on the task branch and report the blocker and unverified scope. Report authentication, push and PR errors with credentials redacted.

## Handle conflicts and reviews

From the task branch, fetch and merge the latest integration changes with `git fetch --prune origin` and `git merge origin/dev`. Resolve the conflicts in context. Stage the resolved files, run the checks again, and finish the merge with `git commit`. If the resolution is unclear, use `git merge --abort` and coordinate with the other contributor. Preserve published history and use a regular push.

Authorized maintainers merge pull requests manually. Confirm the [definition of done](#definition-of-done), resolve any open review conversations and verify that **TraceMate CI** and any other required CI checks pass for the current changes. While hosted CI is unavailable, the [temporary local verification policy](#temporary-local-verification-while-hosted-ci-is-unavailable) replaces this check. Preserve the source branch and its history. Never force-push or merge changes with failing checks.

- **`dev`.** Teammate approval is encouraged and optional once required CI passes.
- **`main`.** Open a milestone promotion pull request from this repository's `dev`. Require at least one teammate with write access to approve the current changes and require successful CI. Use a merge commit to preserve release ancestry.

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

Run the checks on the **latest commit of the pull request**, in a clean checkout of that commit (a fresh clone or `git worktree add --detach <dir> <sha>`). A clean checkout keeps Git-ignored local tool files out of lint and formatting. The commit must already contain the current `origin/dev`. Check this with `git merge-base --is-ancestor origin/dev <sha>`. If `dev` has moved, merge it into the branch first, as in [Handle conflicts and reviews](#handle-conflicts-and-reviews). A new commit, including a merge from `dev`, makes earlier evidence stale.

Start from the classifier that CI uses, and record its output:

```sh
git diff --name-only origin/dev...<sha> | node scripts/ci/changed-areas.mjs
```

For desktop changes (`platforms=true`), classify the change into one of the three tiers below. Use the highest tier that any changed file or behavior reaches. If in doubt, choose the higher tier. The author proposes the tier in the evidence, and the maintainer confirms it when authorizing the merge.

| Desktop tier             | What it covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Platform-sensitive**   | **Main process and IPC:** `apps/desktop/src/main/`, `src/preload/`, `src/bridge.ts`, the IPC types in `src/*.ts` and `src/renderer/types/window.d.ts`. **Recording and Smart Mute:** `src/renderer/audio/`, the renderer hooks and components that drive the recorder, microphone, mute, upload or browser extension, and shared package code they use (audio, FLAC, chunk or manifest formats). **Behavior:** any change to when capture starts, pauses, resumes or stops, wherever the code lives, for example a navigation or sign-out path that unmounts the recorder. **Native and packaging:** `apps/desktop/native/`, `apps/desktop/package.json`, `electron.vite.config.mts`, `scripts/check-recording-package.mjs` and root dependency or toolchain changes. |
| **Renderer visual**      | Visible renderer changes that do not reach the tier above, such as pages, the shell, `ui/` primitives, styles and copy                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Renderer, not visual** | Other renderer code that neither changes what is shown nor reaches the tier above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### Required checks

| Scope                                   | Required before merging                                                                                                                                                                                                                                                                                            |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every pull request                      | The [baseline](#baseline-checks) on one platform                                                                                                                                                                                                                                                                   |
| `database=true`                         | `npm run test:db` against disposable PostgreSQL and Redis on macOS or Linux, using a separate Compose project and never your development database. On Windows, `recordings.integration.ts` cannot run (see [Recorder presence](../TEST_STRATEGY.md#recorder-presence-task-33)).                                    |
| `deployment=true`                       | The deployment and recovery checks, through the [acceptance runner](TWO_LAPTOP_ACCEPTANCE.md#local-automated-runs) or by following the `deployment` job in [`ci.yml`](../../.github/workflows/ci.yml)                                                                                                              |
| `worker=true`                           | In each changed worker under `services/`: `ruff check .`, `ruff format --check .`, `python -m pytest` and the scoring commands from `ci.yml`                                                                                                                                                                       |
| Desktop, platform-sensitive             | On **both macOS and Windows**: `npm test`, `npm run build`, `npm run test:package -w @tracemate/desktop`, the acceptance runner's Electron UI and synthetic capture check, and the manual or hardware checks that the [test strategy](../TEST_STRATEGY.md) names for the change. Neither platform can be deferred. |
| Desktop, renderer visual                | On one available supported platform (macOS or Windows): `npm run test:package -w @tracemate/desktop`, the acceptance runner's Electron UI check and the [Electron visual verification](../design/VISUAL_VERIFICATION.md) of every changed surface. The same checks on the other platform are **Deferred**.         |
| Desktop, renderer not visual            | On one available supported platform: `npm run test:package -w @tracemate/desktop` and the acceptance runner's Electron UI check. The other platform is **Deferred**.                                                                                                                                               |
| `full=true` or a pull request to `main` | The acceptance runner with `--local` (or `-Local`) on both macOS and Windows                                                                                                                                                                                                                                       |

The acceptance runner (`./scripts/acceptance/run-macos.sh` or `scripts\acceptance\run-windows.ps1`) covers the baseline, PostgreSQL, deployment, the Electron package and UI checks and both workers in one run, and writes `report.json` with the revision and each exit code. Use it where Docker is available.

### Record the results

Post the evidence as a pull request comment titled **Local verification** for the exact commit, and link it from the PR description. Give every check one of five results. Only **Passed** means the check ran and succeeded.

| Result       | Meaning                                                                                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Passed**   | Ran on this commit and exited 0. Give the counts, including skipped tests and why they skip.                                                                            |
| **Failed**   | Ran and did not succeed. Give the step, the cause and whether this change caused it.                                                                                    |
| **Skipped**  | Not required for this scope. A required check cannot be skipped.                                                                                                        |
| **Deferred** | Not run, and this section allows it to wait: hosted CI, the second platform for renderer-only desktop changes, and manual checks the task record already lists as open. |
| **Blocked**  | Required for this merge but could not run. Name the missing prerequisite, such as a Windows machine or Docker.                                                          |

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

Keep logs, `report.json`, screenshots that are not baselines, and Electron profiles outside Git. Remove passwords, tokens, signing keys and personal data from anything you paste.

### Merge

Every merge needs a maintainer's manual authorization. Before merging, the maintainer posts a comment that names the head commit, confirms the desktop tier and acknowledges every Deferred item:

```md
Merge authorized at <sha> under the temporary local verification policy.
Tier: <tier>. Deferred items acknowledged: <list or none>.
```

A maintainer authorizes the merge only when all of the following hold:

1. The **Local verification** comment is for the current head commit, which contains the current `origin/dev`.
2. Every required check **Passed**. A **Failed** or **Blocked** required check blocks the merge. A failure in a check that was not required is still reported, but does not block.
3. Every **Deferred** item is listed in the comment and in the task's verification record.
4. Approval follows the normal rules. For `dev`, teammate approval is encouraged and optional. For `main`, at least one teammate with write access must approve the current changes.
5. Review conversations are resolved, and GitHub reports the pull request as mergeable.

Never enable auto-merge, and keep the existing merge methods.

### Restore hosted CI

The free Actions quota resets at the start of each GitHub billing cycle. When it does, or when the organization gets free minutes another way:

1. A maintainer confirms that Actions can run without charges (spending limit still $0, no paid runners) and enables Actions for the repository if it was disabled.
2. Push or reopen an open pull request and confirm that **TraceMate CI** runs and passes. From then on, the normal rules apply. An open pull request needs **TraceMate CI** to pass on its head commit before it merges, and local evidence no longer replaces it.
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
