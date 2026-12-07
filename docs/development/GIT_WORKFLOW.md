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

Authorized maintainers merge pull requests manually. Resolve any open review conversations first and verify that **TraceMate CI** and any other required CI checks pass for the current changes. Preserve the source branch and its history. Never force-push or merge changes with failing checks.

- **`dev`.** Teammate approval is encouraged and optional once required CI passes.
- **`main`.** Open a milestone promotion pull request from this repository's `dev`. Require at least one teammate with write access to approve the current changes and require successful CI. Use a merge commit to preserve release ancestry.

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
