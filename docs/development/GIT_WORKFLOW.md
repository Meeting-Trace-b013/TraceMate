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

Use lowercase, hyphen-separated names and include a task ID when available. Keep direct pushes to `main` and `dev` limited to the initial creation of confirmed missing branches during repository setup.

## Develop and open a pull request

1. Check `git status --short --branch` and run `git fetch --prune origin`. Preserve any teammate changes. If unrelated edits prevent a safe branch switch, use a separate Git worktree or coordinate with the owner of the changes.
2. Create the task branch from the latest integration branch, for example `git switch -c feature/tm-002-api-contracts origin/dev`. Resume an existing task branch when one already exists.
3. Implement the task and meet the [Definition of done](../../CONTRIBUTING.md#definition-of-done). Update the affected tests, CI, contracts and docs. Run the applicable checks and verify the acceptance criteria.
4. Review the diff and stage only task files. Check `git diff --cached --check` and `git diff --cached` for unrelated changes, generated files, and credentials before committing.
5. Use Conventional Commits, such as `feat(api): define meeting contracts (TM-002)` or `docs(architecture): describe participant capture (TM-003)`. Keep independently reviewable changes in separate commits.
6. Push with `git push -u origin <task-branch>`. Open or update the pull request targeting `dev`, using `gh pr create --base dev --head <task-branch>` for a new pull request. Include the task ID, changes, and exact verification results. Record the commit hash, pushed branch, and pull request URL.
7. Check GitHub Actions for the latest PR commit, for example with `gh pr checks --watch`. CI runs once per pull request commit and skips jobs the change does not need, so run the local checks before pushing. Run the manual **CI full cross-platform** workflow from the Actions tab for milestones, releases and platform-sensitive work. Inspect failed job steps and distinguish changes that need a fix from runner failures. Fix regressions on the same branch and validate the new commit. Rerun a transient failure on GitHub and confirm its result. Report local, CI and manual evidence separately.

If a check stays blocked, preserve work on the task branch and report the blocker and any unverified behavior. Report authentication, push, and pull request errors verbatim with any credentials redacted.

## Handle conflicts and reviews

From the task branch, fetch and merge the latest integration changes with `git fetch --prune origin` and `git merge origin/dev`. Resolve the conflicts in context. Stage the resolved files, run the checks again, and finish the merge with `git commit`. If the resolution is unclear, use `git merge --abort` and coordinate with the other contributor. Preserve published history and use a regular push.

Authorized maintainers merge pull requests manually. Resolve any open review conversations first and verify that **TraceMate CI** and any other required CI checks pass for the current changes. While hosted CI is unavailable, the [temporary local verification policy](#temporary-local-verification-while-hosted-ci-is-unavailable) replaces this check. Preserve the source branch and its history. Never force-push or merge changes with failing checks.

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
- Keep the Actions spending limit at $0. Do not add a payment method for Actions, use larger runners or start the **CI full cross-platform** workflow while the quota is exhausted.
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
| Every pull request                      | The baseline on one platform: `npm ci`, `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test` and `npm run build`                                                                                                                                                                                |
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
