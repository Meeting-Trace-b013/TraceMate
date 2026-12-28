# Test strategy

> **Smart Mute has one mode ([ADR 042](decisions/042-default-mute-only.md), 2026-12-23).** `TRACEMATE_RECORDER_MUTE_MODE` no longer exists, and Strict, Compatibility and the unknown-state override are removed. Steps below that set the variable, compare Default with Strict or use the override record earlier runs. In a new run, leave the variable out, skip the steps marked Retired and expect an unknown check to keep recording with the notice.

> **Roles and powers (DOC-02, 2026-12-23).** Run logs below name owners, reviewers, the leader's Live status page or per-meeting consent as they were at the time. Today a project has a Leader, Co-Leaders and Members ([ADR 039](decisions/039-project-leadership.md)). The current Meeting Host starts and ends a meeting, starts its group recording and alone runs Finalize & process ([ADR 040](decisions/040-meeting-host-authorization.md)). The Host, the Leader and every Co-Leader see the meeting panel, and consent is the account's ([ADR 037](decisions/037-account-recording-consent.md)). Write new steps to these rules.

> **Recording controls ([FR-040](requirements/SRS.md#fr-040), 2026-12-22).** Run logs below that press **Enable**, **Start**, **Pause**, **Resume**, **Stop** or **Keep paused** on a participant's recorder record the recorder before FR-040. Today the current Host's **Start recording** starts every joined laptop with consent, and the participant's recorder offers only **Privacy stop**, **Record again** and **Try again**. Write new steps to these rules.

> **Consent and processing (DOC-23, 2026-12-26).** Run logs below that decline in a meeting, treat a withdrawal as final, stop uploads on a withdrawal or expect the worker audio read or the publishing routes to refuse a participant who withdrew record the rules before FEAT-03. Today a withdrawal in Settings closes a consent window: audio captured before it still uploads and is processed, a new grant records into the same session, and only a quarantined session is refused or withheld ([ADR 037](decisions/037-account-recording-consent.md), C4). Finalize expects every participant who had consent at some time in the meeting. Write new steps to these rules.

The current automated suites cover the desktop health client, the desktop microphone picker, level meter, timer and permission policy, the desktop recorder core, the Fastify API and the design contracts. CI also starts the Compose PostgreSQL and Redis services, queries PostgreSQL, and runs the connection and migration integration tests on disposable databases. The recording and job-state tests exist. The speech and extraction workers and review have their own automated suites; the two-laptop and real-meeting scenarios below are still to run.

The account integration cases run against disposable PostgreSQL in the existing Linux job. They cover migration upgrades, registration under concurrency, credential and token rejection, restart persistence, sign-out and administrator reset. The normal OS matrix runs API and contract tests plus JWT signing-key tests. The project integration cases use the same disposable PostgreSQL. They cover each role against every project route, outsider 404s, escalation attempts, concurrent additions and role changes, settings validation, database ownership rules and the upgrade from the Task 2.2 schema. Unit tests cover the capability table and input validation. Later routes need their own authorization coverage. [PostgreSQL suite](../apps/api/tests/database.integration.ts), [projects suite](../apps/api/tests/projects.integration.ts), [projects unit tests](../apps/api/tests/projects.test.ts) and [key tests](../apps/api/tests/signing-key.test.ts)

The project integration suite also starts Fastify on a disposable loopback port and sends real HTTP requests. These cases cover UUID spelling and legacy retry records, concurrent retries, malformed Unicode and multilingual round trips, and authorization before parsing malformed or oversized bodies. They run in the same PostgreSQL CI job. [Live HTTP cases](../apps/api/tests/projects.integration.ts)

The [meeting HTTP suite](../apps/api/tests/meetings.integration.ts) opens Fastify on a loopback port against disposable PostgreSQL. It covers the role matrix, idempotent scheduling, concurrent state changes and joins, consent isolation and ordering, session rejection, API restart, and upgrade from Task 2.3. The existing PostgreSQL CI job runs the suite. Desktop enforcement requires the later two-laptop tests.

## Continuous verification

GitHub Actions runs once for each pull request commit to `dev` or `main` and once after each push to `dev` or `main`. Task branch pushes no longer start a separate run. A post-merge push re-tests a tree its pull request already tested, so it runs only the Linux jobs. A newer commit on the same pull request cancels the superseded run. A **Select jobs** step classifies the changed paths with [`scripts/ci/changed-areas.mjs`](../scripts/ci/changed-areas.mjs):

| Job                                                                          | When it runs                                                                                                                               |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Verify on Linux: `npm ci`, lint, formatting, type checking, tests and builds | Every run, including documentation-only changes                                                                                            |
| PostgreSQL and Redis integration (`npm run test:db`)                         | API, database, infrastructure, contracts, shared packages, the root toolchain or CI changes                                                |
| Server deployment (Docker) smoke test                                        | API runtime, migrations, shared packages, server infrastructure, Docker build inputs, deployment scripts, the root toolchain or CI changes |
| Verify on Windows and macOS: tests, builds and Electron ASAR smoke           | Pull requests that change the desktop, shared packages, the root toolchain, the platform-specific signing-key code or CI                   |
| Speech worker on Linux (default, pure Python and Silero VAD)                 | Changes under `services/` or CI changes                                                                                                    |
| Speech worker on Windows and macOS                                           | Pull requests to `main` and manual full runs                                                                                               |

Pull requests to `main`, CI changes, any path the classifier does not recognise and any failure to compute the diff run every job. The manual [**CI full cross-platform**](../.github/workflows/ci-full.yml) workflow runs every job on every platform for milestones, releases and platform-sensitive work. The **TraceMate CI** aggregate fails unless Linux verification and job selection succeed and every selected job succeeds. A job may be skipped only when it was not selected. The aggregate also checks that release pull requests to `main` come from this repository's `dev`, and the small [Release source](../.github/workflows/release-source.yml) workflow repeats that check when a pull request is retargeted. Jobs have timeouts, and npm and pip downloads are cached. [Workflow](../.github/workflows/ci.yml)

**Device availability.** Apply the [development platform verification policy](development/GIT_WORKFLOW.md#development-platform-verification) to eligible Windows and paired hardware checks on PRs to `dev`. Record each outstanding check in the [tracker](development/CROSS_PLATFORM_VERIFICATION.md). Windows and applicable hardware checks must pass on the promotion or release candidate. The CI job selection above still applies.

**Temporary policy.** Use the [local verification requirements](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable) while hosted CI is unavailable.

The classifier, the aggregate rules and the workflow structure have Vitest coverage in [`scripts/ci`](../scripts/ci/). To preview the selection locally, run `git diff --name-only origin/dev...HEAD | node scripts/ci/changed-areas.mjs`.

Keep deterministic JavaScript and TypeScript tests in their workspace with names such as `*.test.ts`, `*.spec.ts` or `*.test.tsx`. The root `npm test` uses Vitest's workspace-wide default discovery. Confirm discovery with a scoped Vitest run for the changed test files. Follow the [execution modes](development/GIT_WORKFLOW.md#execution-modes) for when to run the full suite. If a new component needs a different runner or a service-dependent suite, introduce a reproducible test command and wire it into an appropriate GitHub Actions job in the same PR. [Vitest discovery defaults](https://vitest.dev/config/include)

[`vitest.config.ts`](../vitest.config.ts) keeps that discovery and adds one [setup file](../apps/desktop/tests/setup/journal-flushes.ts): in tests, the recording journal does not wait for the disk on each commit. On a hosted Windows runner that wait took 16 to 28 ms a commit, so tests with dozens of commits passed the 5 s limit on a slow run. The app still waits, and [recording-database.test.ts](../apps/desktop/tests/recording-database.test.ts) checks that it asks SQLite to. No automated test covers a power cut.

CI validates the commands and assertions registered in the workflow. Task authors and active coding agents maintain coverage, documentation, acceptance evidence and CI setup. Reviewers can check that a diff and its evidence cover the intended behavior. The [Definition of done](development/GIT_WORKFLOW.md#definition-of-done) covers those responsibilities.

The [checklist sync tests](../scripts/checklist/sync.test.mjs) exercise merged PR matching, signed delivery and protected cell updates with fakes in the root Vitest suite. Follow the [live verification steps](development/GIT_WORKFLOW.md#verify-and-recover) after configuring both services.

### Deferred verification for the agent workflow updates

Run hosted **TraceMate CI** on GitHub for [PR #66](https://github.com/Meeting-Trace-b013/TraceMate/pull/66), [PR #71](https://github.com/Meeting-Trace-b013/TraceMate/pull/71) and [PR #74](https://github.com/Meeting-Trace-b013/TraceMate/pull/74) when free Actions minutes are available again. Follow [Restore hosted CI](development/GIT_WORKFLOW.md#restore-hosted-ci) to record the result. All three changes are documentation only, with no desktop tier, so nothing else is deferred.

## Extending verification as components land

Use small committed synthetic fixtures and deterministic fakes for time, devices, credentials, external meeting APIs and model responses. Prefer assertions on observable outputs and failures. Keep live meetings, physical microphones, provider credentials and GPU inference for dedicated manual or integration runs outside the routine PR suite.

| Area                              | Routine PR coverage                                                                                                                                                                                                                                                                                              | Additional verification when applicable                                                                                           |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Electron and React                | Exercise main/preload boundaries and renderer state with injected IPC, media and network fakes. Build the main, preload and renderer on Linux for every change, and on Windows and macOS when desktop or shared code changes.                                                                                    | Use a synthetic device for a real Electron end-to-end run. Record platform-specific UI and device checks when hardware is needed. |
| Node.js API and wire contracts    | Use Fastify injection and contract assertions for the request, response, errors and access boundaries.                                                                                                                                                                                                           | Start the API and controlled dependencies for end-to-end workflows.                                                               |
| PostgreSQL and Redis              | Run the Linux Compose job and `npm run test:db` for PostgreSQL migrations, constraints, concurrent runs and rollback on disposable databases. Job queue assertions run against PostgreSQL (leases, `SKIP LOCKED` claims) because PostgreSQL is the only job queue ([ADR 030](decisions/030-processing-jobs.md)). | Exercise migration from supported previous schemas and document recovery or rollback where applicable.                            |
| Meeting and participant recording | Use simulated meeting state, consent, mute signals and microphone frames. The accepted capture architecture records on participant desktops.                                                                                                                                                                     | Follow the two-laptop protocol. Verify each supported conferencing platform and OS independently.                                 |
| Audio and speech processing       | Test chunk ordering, decoding, timing and failure behavior using tiny synthetic audio. Test speech-to-text and diarization or source attribution with fixed segments and a deterministic worker adapter.                                                                                                         | Evaluate real speech quality, timing and overlap against consented, labeled fixtures.                                             |
| AI extraction and project chat    | Use fixed model responses for six extraction types, evidence checks, review, authorized retrieval and abstention.                                                                                                                                                                                                | Run model evaluation with a declared dataset, model version and matching rules.                                                   |

Add a separate integration or manually dispatched workflow when a component has real service, hardware or model requirements beyond the baseline. Document the trigger, dependencies, test data and expected outputs. If full automation is impractical, record the setup, steps, expected result, tested revision, actual result and unverified cases in the PR or a linked run sheet.

## Automated coverage

| Level                         | Setup                                                                                                                                                                                                                           | Observable pass condition                                                                                                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit                          | Fake media source, monotonic clock and mute adapter. Drive pending → grant → pause → resume → withdraw, stale observations and device loss.                                                                                     | Frames enter the spool only while eligible. Pause/withdraw discards the boundary buffer. Reopening after a crash requires deliberate action. Measured offsets preserve gaps across pauses.                  |
| API contracts                 | Validate OpenAPI locally and resolve all references. Exercise the live health contract. As routes land, validate real requests/responses, status codes, revision conflicts and repeat requests against the specification.       | Public routes are explicit. Private resource reads and writes require actor and project scope. A participant cannot consent or upload for somebody else. Pending/rejected items cannot appear on the board. |
| Integration                   | Disposable PostgreSQL and a private test audio store (Redis only where a readiness check needs it, because no job uses it). Simulate an interrupted binary write, database commit failure, worker crash and duplicate delivery. | Acknowledgments correspond to durable bytes and metadata. Job state survives an API restart, a stale worker cannot publish, and identical retries create one row/result. Clean up orphaned objects.         |
| Desktop end-to-end            | Start the actual Electron shell and Fastify. Use a synthetic input device, two test accounts and bounded worker fixtures for deterministic assertions.                                                                          | Join without consent, then grant, record, end, upload, process, review and open the board and dashboard. Compare task counts and evidence links before and after edit, approval and rejection.              |
| Hardware and model evaluation | Run the two-laptop protocol below with actual microphones, workers and the proposed demo deployment. Keep expected transcript and extraction labels hidden from inference.                                                      | Both speakers’ tracks are accounted for. Measure alignment, attribution and model quality by language and overlap. Record failures and cleanup results.                                                     |

## Failure and privacy cases

| Scenario                                   | Action                                                                                                                                                                                | Inspect                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lost network or lost acknowledgment        | Disconnect laptop B after capture starts. Separately drop a successful receipt and reconnect.                                                                                         | UI distinguishes buffered and acknowledged chunks. Compare receipts and digests after retry. No extra sequence, collapsed pause or repeated text.                                                                                                                                                                                      |
| Duplicate or conflicting chunks            | Submit identical bytes, digest, duration and sequence twice, then reuse that sequence with a different valid payload. Submit a bad digest separately.                                 | One durable chunk and a replayed receipt, 409 for conflict, 422 for invalid digest. Original bytes remain available to their authorized job.                                                                                                                                                                                           |
| Crash or full spool                        | Terminate the client between file rename and journal commit, then after server commit before acknowledgment. Exhaust the local quota in a separate run.                               | Local recovery reconciles or discards incomplete entries, pauses on quota, rechecks identity/consent before upload and never resumes the microphone silently.                                                                                                                                                                          |
| Microphone unplugged or permission revoked | Disconnect the active device mid-sentence. Reconnect it or select another device.                                                                                                     | Capture stops visibly. Timer offsets reflect the interruption. A new session starts by itself once a microphone and a valid grant are available, unless the participant's privacy hold is set ([FR-040](requirements/SRS.md#fr-040)).                                                                                                  |
| Unknown platform mute                      | For each OS/client combination, test TraceMate pause, conference mute, OS permission, sleep and stale/absent adapter observations separately.                                         | Log OS, client version, observed state and ages. Known mute pauses. Capture continues while conferencing detection is unavailable if the other checks pass, and the recorder discloses that risk (ADR 042). A known unmute resumes if eligible. Manually paused or stopped capture stays inactive. Check markers against saved chunks. |
| Missing or unfinished upload               | Omit a middle sequence, finalize with a higher count, and leave a second session unfinalized. Try an empty recording and an out-of-range sequence.                                    | The owner or leader sees missing participants, unsealed sessions and missing sequence ranges. A declined participant is outside the expected set. Finalization stays ineligible until the ended meeting has complete uploads and eligible audio. The processing write rechecks readiness.                                              |
| Consent, withdrawal and access             | Decline at first join. Later grant on a versioned notice. Withdraw with unacknowledged bytes, online and offline. Attempt access as another participant and from a different project. | No capture before grant. Withdrawal stops capture locally, blocks queued sends and quarantines server input when delivered. Rejected requests expose no raw audio. Test withdrawal racing a worker publish or a retry. Restrict existing output according to the approved policy.                                                      |
| Review and audit                           | Race two reviewers with the same revision. Replay an approval after losing the response. Inspect task board, summary and ordinary logs.                                               | One accepted action and at most one task for the item. A conflicting review gets 409. Pending/rejected items cannot appear as official. Logs contain IDs and outcomes without audio, text or tokens.                                                                                                                                   |
| Task management                            | Move a manual or approved task through all five states, change its assignee with an owner or leader account, and attempt an unrelated write as a member.                              | Own status updates succeed. Other member writes fail. History shows actor, time and note. The board filters completed and cancelled work correctly.                                                                                                                                                                                    |
| Project chat                               | Ask a supported bilingual question, a follow-up, an unsupported question and a question about another project. Disable embedding retrieval and retry the supported question.          | Evidence opens with project authorization, pending items do not appear, unsupported facts prompt abstention, and keyword search still works. Two accounts cannot read or clear each other's histories.                                                                                                                                 |
| Retention                                  | Advance a fake clock across local cleanup, server archive and full audio deletion. Repeat the server run with pending review.                                                         | Unconfirmed local files survive. Pending review prevents both server transitions. Eligible archives use speech-only Opus, and cited clips remain playable after full audio deletion.                                                                                                                                                   |

## Desktop visual review

For visible renderer changes, compare before and after screenshots from the running Electron app and record the viewport, state and keyboard results in the PR. Use the [visual verification workflow](design/VISUAL_VERIFICATION.md) and the [desktop audit baseline](design/AUDIT.md). Visual evidence supplements behavior and platform checks.

### FE-01.1 regression checks

The root Vitest suite mounts the real desktop app with fake IPC and exercises revocation followed by sign-in to a second account, explicit sign-out with the meeting panel open (live status before FEAT-07), and late replies from a closed session. Component tests check that both consent choices use equivalent, keyboard-operable controls. The [Electron acceptance smoke](../scripts/acceptance/electron-smoke.mjs) asserts that the long project name fits emulated 360 px and 180 px content viewports. For native Electron verification, compare the two decisions at the default window and follow the keyboard order through app choice, **Join meeting**, notice and the decisions (FE-06 split joining from the decision). Open a project from a list containing a valid 97-character unbroken name at the 360 × 440 window minimum and repeat at 200% zoom. The document must fit the viewport width. [Results and scope](design/FE-01-AUDIT.md#fe-011--fix-verification)

### FE-02 design foundations

The root suite checks button activation and loading semantics, form labels and field errors, accessible status messages, modal focus return, tooltip dismissal, showcase interactions and semantic token contrast. Review the development showcase in the native Electron window at minimum, default and large sizes. Repeat at 200% zoom and with reduced motion. Check named controls, focus order, dialogs and pressing Escape, and edit a title that mixes Arabic and English. [Commands and recorded results](design/FE-02-VERIFICATION.md)

### FE-03 application shell

[Shell regressions](../apps/desktop/tests/workspace-shell.test.tsx) mount the real app with fake IPC and a stand-in recorder phase. They cover sidebar and breadcrumb navigation, `aria-current`, focus on the page title, the meeting panel for the Host and the shell width while it shows (role-based Live status before FEAT-07), long Arabic and English names, the connection status and Check again, compact navigation and Escape, the navigation guard while recording or paused, confirmed sign-out during capture, and the direction of truncated Arabic-first breadcrumbs. Disabling the guard makes the two capture tests fail. Run the Electron steps in the [shell record](design/FE-03-SHELL.md#reproduce-in-electron) at 360 × 440, 900 × 640 and 1280 × 820, at 200% zoom and with reduced motion, then run the Electron recording smoke. On 13 December 2026, macOS 26.7.3 passed the steps in a scripted Electron session (22 of 22 checks) and in the acceptance runner's Electron capture check. The macOS pass was repeated on the merged revision (29 of 29). Windows has not run and is [outstanding](design/FE-03-SHELL.md#merged-revision-9cfb5ca), and screen-reader passes remain open. [Recorded results](design/FE-03-SHELL.md#fourth-session-electron-verification)

### FE-04 authentication

[Sign-in regressions](../apps/desktop/tests/sign-in-page.test.tsx) mount the real app with a fake bridge. They cover labels and autocomplete, the reachability footer and **Check again**, first-error focus, clearing an edited error, the password toggle and its reset on submit, the Caps Lock hint, a busy submit that keeps focus and sends one request, invalid credentials (email kept, password cleared and focused), an unreachable server, a throwing bridge, an existing email in registration, and session restore to the workspace or the form. Run the Electron steps in the [authentication record](design/FE-04-AUTHENTICATION.md#reproduce-in-electron) at 900 × 640 and 360 × 440, at 200% zoom and with reduced motion. On 13 December 2026, macOS 26.7.3 passed a scripted Electron session with 13 of 13 checks, compared against the same script on the previous build. The tier is renderer visual: Windows is [deferred](design/FE-04-AUTHENTICATION.md#deferred-verification), and screen-reader passes remain open.

### FE-08 one-line sign-in

[Line tests](../apps/desktop/tests/auth-line.test.tsx) cover the line's path, span and loudness, that it is hidden from assistive technology and sits between the brand and the form, that reduced motion draws it once and still quietens it for a focused password, that the animation stops when the workspace opens, that it shows during restore and that it never calls `getUserMedia`. A [policy test](../apps/desktop/tests/renderer-csp.test.ts) keeps `font-src 'self'` with `default-src 'none'` and `connect-src 'none'`. The [sign-in regressions](../apps/desktop/tests/sign-in-page.test.tsx) also check that the form error follows the submit button. Run the steps in the [sign-in record](design/FE-08-SIGN-IN.md#reproduce-in-electron) in the default window, at 360 × 440, at 200% zoom and with reduced motion. On 24 December 2026, Windows 11 passed a scripted Electron session with 32 of 32 checks and 15 of 15 with reduced motion. The tier is renderer visual: macOS is [deferred](design/FE-08-SIGN-IN.md#deferred-verification), and screen-reader passes remain open.

### FE-09 light workspace

The [shell regressions](../apps/desktop/tests/workspace-shell.test.tsx) also check that the sliding tab's copy of the navigation is hidden from assistive technology, adds no control or second `aria-current` and lists the same rows. They check that closing the sidebar keeps every name, that the strip offers the open page's actions, and that its way back goes through the recording guard. [Line tests](../apps/desktop/tests/wave-line.test.tsx) check that the page line ripples once and stops requesting frames, that the recording line is flat in silence and follows the level, and that both stay still under reduced motion. The [contrast test](../apps/desktop/tests/design-contrast.test.ts) covers the light mapping, the notice tints and the sidebar. Run the steps in the [workspace record](design/FE-09-WORKSPACE.md#reproduce-in-electron) in Electron. They have not run on Windows or macOS. Earlier run logs in this document that mention the dark theme predate FE-09.

### FE-10 the companion

The [model tests](../apps/desktop/tests/companion-model.test.ts) cover BLIP's state machine, its places and paths, every pose with real numbers, the stored settings and the one-way link. The [layer tests](../apps/desktop/tests/companion.test.tsx) mount BLIP over a page and check clicking, dragging, the arrow keys, the mini-game, the settings, a resize, a hidden or unfocused window and reduced motion. They also check that BLIP leaves a covered control, lets clicks through, presses nothing, removes only itself when it fails and leaves nothing running when it is off. The [event tests](../apps/desktop/tests/companion-events.test.tsx) mount the real `App` with fake IPC and check what each page reports.

By hand, follow the scenarios in the [companion record](design/FE-10-COMPANION.md#verification), and add Windows and a live recorded meeting.

### FE-05 projects and members

The [workspace tests](../apps/desktop/tests/project-workspace.test.tsx) cover project creation, Owner, Leader, Reviewer and Member permissions, account lookup and duplicate membership errors, role changes, vocabulary validation, pagination retry, refresh recovery, project switching and session revocation. The [shell tests](../apps/desktop/tests/workspace-shell.test.tsx) cover the recording guard for Members and Settings. The [IPC tests](../apps/desktop/tests/account-ipc.test.ts) check preload forwarding and input validation. The [main-process tests](../apps/desktop/tests/account-service.test.ts) cover request scoping, bearer-token handling, wrong-project responses and stale sessions.

Run the built Electron app with an isolated profile against a disposable Fastify and PostgreSQL stack. Seed a project with one owner and each assignable role, a live meeting, long Arabic and unbroken English project names, and a second private project. Use at least 51 projects and 51 memberships to exercise real cursors.

1. At 900 × 640 and 360 × 440, open Projects and use Tab and Enter to create a project. Submit an empty name first. Verify focus returns to the trigger on Escape, and successful creation opens the new project's Meetings view.
2. In the original project, open Members as each role. Verify the actual role and join date for each membership, and that only the owner can add an account and change roles. As owner, try an unregistered email and then an existing member, then add a registered account and change its role. Compare the result with the project member endpoint.
3. As owner, open Settings, try duplicate vocabulary, then save mixed speech, English summary and Arabic and English terms. Reopen Settings and verify the saved values. Owners and leaders can still open Live status, and members can still Join.
4. Fail a refresh and a next-page request while rows are displayed, then retry. Check that rows remain available, the retry uses the same cursor, and successful pagination adds each row once. Switch projects while the roster is loading. Revoke the current session and refresh Members, then sign in as another account. Check for the correct account and project data.
5. During a synthetic recording in Electron, choose Members and Settings from the project navigation. Both open the existing recording guard and leave the meeting room mounted. After stopping, switch destinations.
6. Repeat keyboard navigation at 200% Electron zoom. Open the compact navigation, reach Settings and use Shift+Tab and Escape in the member dialog. Check focus, named controls, wrapping and vertical scroll reach for the longest names. Run a screen-reader pass for the roster and forms when available.

Record the baseline, package, Electron synthetic capture and visual evidence for each applicable platform under the [temporary local verification policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable). [FE-05 record](design/FE-05-PROJECTS-MEMBERS.md)

### FE-06 meetings and consent

The [meeting-room tests](../apps/desktop/tests/meeting-room.test.tsx) mount the real app over a stateful fake API whose meeting state only moves forward, as ADR 015 requires. They cover:

- list ordering and long Arabic titles;
- **New meeting**, Start, End and Live status for Owner, Leader, Reviewer and Member, with role-aware empty and scheduled copy;
- schedule validation, one request per submission, and key reuse on retry or a new key for a changed meeting;
- Start and End confirmation with initial focus, a single send, a retry after failure and focus return;
- a conflict after someone else moved the meeting;
- join before consent for all four roles, then decline, review, agree and withdraw, with focus after each step;
- a failed withdrawal that keeps the recorder hidden and retries with the same key;
- a changed notice, and a decision made during an older read;
- a recorder that stays mounted through refresh and its failure;
- a meeting that ends while the member chooses an app, and an authorization-lost event;
- first-load retry, the unavailable state, and the ended-meeting copy regression from FE-03 PR #57.

The [consent component tests](https://github.com/Meeting-Trace-b013/TraceMate/blob/1eaaad49299d972293aaa843692c9fb6d0333924/apps/desktop/tests/consent-choice.test.tsx) check the notice region, the equal decisions and the state-aware summaries. The [field tests](../apps/desktop/tests/meeting-fields.test.ts) cover title rules, local-to-UTC conversion, impossible dates and the forward-only merge. The [IPC tests](../apps/desktop/tests/account-ipc.test.ts) and [main-process tests](../apps/desktop/tests/account-service.test.ts) cover argument validation, the PATCH and Idempotency-Key requests, response validation, the transition conflict message and attendance that belongs to another account.

Run the built Electron app with an isolated profile against a disposable Fastify and PostgreSQL stack. Seed a project with each role, an ended, two live and two scheduled meetings, one long Arabic-first title and one unbroken English title.

1. As owner at 900 × 640, check the order (live, then scheduled soonest, then ended) and the state line of each row. Select **New meeting**, submit an empty title, then schedule a mixed Arabic and English title. One `POST` carries an Idempotency-Key, and the row appears with **Meeting scheduled.**
2. Open a scheduled meeting. Select **Start meeting** and confirm focus on the dialog's **Start meeting**. Press Escape. Inject a failure on `PATCH /meetings/{id}`, confirm, and see the error with the dialog still open. Remove the failure and confirm again. Focus returns to the title and the Join step appears.
3. Open a live meeting. No recording decision is offered before joining. Submit **Join meeting** without an app. Focus moves to the first app, and arrow keys change the app. Join with an app. Focus moves to **Recording consent**, and the notice region scrolls with the keyboard. At 360 × 440 and at 200% zoom, scroll to the decisions and check that both are inside the window.
4. Decline, use **Review recording consent**, then agree. **Local recording** appears with **Enable microphone**. Enable the fake microphone, then select **End meeting**. The dialog focuses **Keep meeting live**. Confirm. The recorder unmounts and the page says the microphone is off, with no instruction to enable it.
5. Open the ended meeting you never joined, then fail a meeting read (503 and 404). Check **Try again** and **This meeting is unavailable** with **Back to meetings**.
6. Sign in as member, leader and reviewer. Only the leader sees **New meeting** and **End meeting**. The member sees the waiting copy on a scheduled meeting. Repeat a join at 360 × 440 on the long Arabic title.
7. Run a screen-reader pass of the steps, notice region and dialogs when available.

FE-06 changes Electron main, preload and the bridge, so it is platform-sensitive. Record the baseline, package, acceptance runner and visual evidence for macOS and Windows under the [temporary local verification policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable). Eligibility for a development device deferral follows the [Git workflow](development/GIT_WORKFLOW.md#development-platform-verification). [FE-06 record](design/FE-06-MEETINGS-CONSENT.md)

### FE-07 live recording

The leader's live status page in this record was retired by FEAT-07. See [Meeting panel (FEAT-07)](#meeting-panel-feat-07).

The renderer tests use fakes for the recorder, the microphone picker, Smart Mute and the bridge, and none opens a microphone. They cover:

- **Recorder model.** The [copy tests](../apps/desktop/tests/recorder-copy.test.ts) (23) cover microphone setup, the panel state for every recorder status, the pause reason for each cause with the checks that found the mute, the next step for each interruption, and the Smart Mute mode and status.
- **Console.** The [control tests](../apps/desktop/tests/recorder-controls.test.tsx) (27) cover:
  - the single status region and its tone;
  - one main button whose focus survives Enable, **Checking consent…**, Start and Stop;
  - Pause, Resume and **Keep paused** with its explanation;
  - the unavailable state and a failed consent check;
  - the next step after device, capture, storage and authorization failures;
  - the measured level, peak, silence and loud states.
- **Clocks.** The [clock tests](../apps/desktop/tests/recorder-clocks.test.tsx) (8) use fake timers. Elapsed time keeps counting through a pause from main's last report, re-anchors on each report, never runs backwards in a session and stops with the recorder. Captured audio is never estimated.
- **Panel.** The [panel tests](../apps/desktop/tests/recording-panel.test.tsx) (12) cover:
  - Enable to Start focus;
  - consent failure;
  - access needed, blocked, no device and error;
  - **Disable microphone**;
  - an authorization loss shown in the console and cleared by Enable;
  - the sticky console only while capture is open, with the navigation phase and device lock;
  - the released microphone while paused;
  - the Smart Mute mode and checks.
- **Level meter.** The [level meter tests](../apps/desktop/tests/level-meter.test.ts) (10) cover the measurement time and No signal only after 1.5 s of exact zeros.
- **Leader view.** The [model tests](../apps/desktop/tests/live-status-model.test.ts) (55) cover the row tone for every presence and consent combination, with consent first, the attendance line and the paused breakdown. The [panel tests](https://github.com/Meeting-Trace-b013/TraceMate/blob/0cc82f6687f168040b45a1694fa2f020346c5aa1/apps/desktop/tests/live-status-panel.test.tsx) (40) cover:
  - the five columns and their second lines;
  - the count strip, whose counts size to their labels so a label does not wrap at the default window;
  - row tones, **Last known** and **Not recorded**;
  - the legend;
  - logical CSS;
  - privacy: the leader's markup contains no level, meter, decibel value, audio element or transcript.
- **Meeting room.** The [meeting-room tests](../apps/desktop/tests/meeting-room.test.tsx) (32) check that an authorization loss with the recorder open is announced once, in the recorder.

Changed assertions, all for intentional behavior:

- The `summaryCountsText` tests became count strip and `pausedReasonsText` tests, because the sentence became a strip.
- **(last known)** became the **Last known** second line.
- The Mute checks heading is now h4 inside the Smart Mute section.
- **Start recording** is no longer rendered before the microphone is enabled, because the main button is **Enable microphone**.
- An unavailable main button is `aria-disabled` rather than `disabled`, so it keeps focus.
- Attribute-order regular expressions became DOM queries with the same expectations.

No assertion was weakened.

Run the built Electron app with isolated profiles against a disposable stack (`node scripts/acceptance/server.mjs start <private-directory>`), behind a loopback proxy that can reset connections. Seed a live meeting with a granted participant and synthetic heartbeats for nine participants, including long Arabic and English names. Start the participant with Chromium's fake audio input (`--use-fake-device-for-media-stream`). After each recording, pass its profile and scope to `checkRecording` from the [acceptance checker](../scripts/acceptance/check-recording.mjs) to confirm journal integrity, FLAC chunks, pause events and timeline gaps.

1. At 900 × 640, Tab from **Withdraw recording consent** to **Enable microphone** and press Enter. Focus stays on the same button through **Checking consent…**, **Start recording** and **Stop recording**.
2. Start recording, then scroll to the end. The console sticks and collapses. Tab and Shift+Tab through the controls below it, and none is covered.
3. Press Space on **Pause**. Elapsed counts each second while Captured audio holds. Resume, then Stop. Focus returns to **Enable microphone**, and the journal shows the manual pause with a matching gap.
4. Repeat recording at 360 × 440 and at 200% zoom with the long titles. Stop is visible without scrolling, and the document does not scroll sideways.
5. **Retired ([ADR 042](decisions/042-default-mute-only.md)).** Restart with `TRACEMATE_RECORDER_MUTE_MODE=strict`. Recording pauses with the mute status not confirmed. Reach the notice by keyboard with the console stuck, select **I’m unmuted, record anyway**, then **End override**.
6. Select **System default** and mute the input with the [macOS control](../apps/desktop/tests/native/macos-input-mute.swift) or the [Windows control](../apps/desktop/tests/native/windows-input-mute.cs), as in [Run on macOS and Windows](#run-on-macos-and-windows). Recording pauses and names the check, then resumes after unmute. Restore the input and confirm it.
7. Reset the proxy's connections for 30 seconds. The console shows **Recording offline**, then **Recording**, and focus stays on the main button.
8. Withdraw consent while recording, then start again and reset the participant's password with the API's reset command. Capture stops each time, and the app returns to sign-in after the reset.
9. As the leader, open **Live status** at 900 × 640, 1280 × 820, 360 × 440 and 200% zoom. Rows match their state, and the table fits 900 × 640. Stop the proxy. The page goes stale and keeps the rows. At 360 × 440, focus the table and scroll it with the arrow keys. The name column stays in view.
10. Run a screen-reader pass of the console, the sticky collapse and the table when available.

FE-07 changes renderer code that drives recording, the microphone, Smart Mute and upload, so the [temporary local verification policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable) treats it as platform-sensitive. Record the baseline, package, acceptance runner and visual evidence for macOS and Windows. [FE-07 record](design/FE-07-LIVE-RECORDING.md)

## Desktop sign-in and join manual check

Routine CI exercises the desktop account service, IPC checks and screens with a scripted API. Run this check against a real local API before reporting the Electron flow as verified. Record the OS version, TraceMate revision and date. Prerequisites: `npm run infra:up`, `npm run db:migrate` and a graphical desktop session.

1. Run `npm run dev`. The sign-in screen appears and its footer shows **Server reachable**.
2. Select **Create an account**. Submit an empty form, then a password shorter than 12 characters, then mismatched passwords. Each field explains the problem and nothing is sent. Register with valid details. The project list appears with your name in the header.
3. The project list is empty and says so. Create a project. It appears with the **Owner** role.
4. Select **Sign out**, then sign in with a wrong password. The form reads **The email or password is incorrect.** Sign in with the right password.
5. With a second account, create a project, add the first account as a member and schedule three meetings through the API. Start one, and start and end another. Select the project in the desktop. The list shows one **Scheduled**, one **Live** and one **Ended** meeting, and only the live meeting has **Join**.
6. Select **Join**. The meeting room lists three steps: **Join**, **Recording consent** and **Local recording**. Join lists the five meeting apps with none selected. No consent choice and no microphone controls are shown yet. **Join meeting** without an app asks you to choose one. Choose an app and select **Join meeting**. Join shows the time and app, and Recording consent shows the notice text and version with **Agree to recording** and **Decline recording**. Select **Decline recording**. The step confirms that TraceMate will not use your microphone. The attendance list read by the leader shows the decision and app.
7. Open the meeting again. The screen shows the existing decision and does not ask again.
8. With a third account that is not a member, confirm the project is absent from its list.
9. Close and reopen the app. On Windows and macOS you stay signed in. On Linux without a secret service, you sign in again.
10. Reset the first account's password with `npm run auth:reset-password`. The next action in the desktop returns to sign-in with **Your session has ended. Sign in again.**
11. Stop the API and select **Refresh** on the project list. The page explains that TraceMate cannot reach the server. Restart the API without `DATABASE_URL` and sign in. The form says the server is unavailable.

Expected result: no step opens the microphone or shows a camera or screen prompt, and the renderer developer tools show no request to the API. Record any step that differs as a failure with the observed text.

## Microphone picker manual check

Join a live meeting with **Join meeting**, choose **Agree to recording**, and select **Enable microphone** before step 1.

Routine CI exercises the microphone picker with fake devices, Web Audio and permission requests. Run this check on a real laptop for each OS before reporting hardware behavior as verified. Record the OS version, TraceMate revision, devices and date. Prerequisites: a built-in microphone and a removable USB or Bluetooth headset. On macOS, reset the consent first with `tccutil reset Microphone com.github.Electron` for development runs.

1. Run `npm run dev:desktop`. On macOS, the Microphone panel shows **Microphone access needed**. Select **Allow Microphone** and accept the system prompt. The status changes to **Microphone ready**.
2. Open **Input device**. Every connected input appears with a readable name, and **System default** comes first.
3. Speak at a normal level. The bar moves with speech and falls back between words. The white peak marker holds briefly, then falls. Silence leaves the bar low but not stuck.
4. Choose the headset, close the app and start it again. The headset is selected.
5. Unplug the headset. The list drops it within a few seconds and the panel names the disconnected device and switches to the system default. Plug it back in. The panel returns to the headset.
6. Mute the input in OS sound settings or with a hardware switch. The hint reads **No signal. The input is digitally silent.** when the device delivers exact zeros for 1.5 s (FE-07). Some devices deliver low noise instead. Record which.
7. Block access. On macOS, turn TraceMate (or Electron in development) off under **Privacy & Security → Microphone** and restart. On Windows, turn off **Settings → Privacy & security → Microphone → Microphone access**. The panel shows **Microphone blocked**. **Open Settings** opens that settings page. Restore access and select **Check Again**.
8. Disconnect every microphone, or disable them in the OS. The panel shows **No microphone**. Reconnect one and confirm it opens.

Expected result: no camera or screen-capture prompt appears at any step, and the OS microphone indicator turns off after the app window closes. Record any step that differs as a failure with the observed text.

## Recorder automated checks

Task 2.9 covers the recorder core with fakes in `npm test`. No test opens a real microphone.

- **Encoder.** [Encoder tests](../packages/shared/tests/flac.test.ts) decode every output with a strict independent [reader](../packages/shared/tests/flac-reader.ts) that checks sync codes, CRC-8, CRC-16, frame order and padding. They cover tones, silence, square waves, full-scale extremes and white noise, every length from 1 to 8,193 samples and 200 small frames. They also check the STREAMINFO fields and MD5, the subframe choice, split streams that decode independently, a 30-second noise chunk under 2 MiB, invalid options and the CRC check values. When FFmpeg is on the PATH, [FFmpeg tests](../packages/shared/tests/flac-ffmpeg.test.ts) decode the output with the API's `-err_detect crccheck+explode` flags and read it with ffprobe. Otherwise they are skipped.
- **Signal path.** [DSP tests](../apps/desktop/tests/recorder-dsp.test.ts) check resampler output counts for common device rates, unit gain and phase, aliasing below −60 dB, identical output for any batch split, downmixing, 16-bit conversion and the worklet batching core.
- **Chunks and files.** [Chunker tests](../apps/desktop/tests/recorder-chunker.test.ts) check contiguity, `ceil(samples / 16)` durations and the sealed final chunk. [Chunk file tests](../apps/desktop/tests/recorder-chunk-store.test.ts) cover atomic publication, hashes, exclusive temporary writes and POSIX file modes. The [Task 2.10 tests](#recording-persistence-automated-checks) cover interrupted writes and reconciliation.
- **Service and consent.** [Service tests](../apps/desktop/tests/recorder-service.test.ts) check that nothing starts before consent, after a decline or for another account, that Stop seals the last chunk, that chunk sizes and durations stay within the API limits, the first-sample estimate, storage failure and each stop reason. When FFmpeg is installed they also decode the saved chunks.
- **IPC and renderer.** [IPC tests](../apps/desktop/tests/recorder-ipc.test.ts) refuse untrusted senders and malformed payloads and strip file paths from events. [Capture tests](../apps/desktop/tests/recorder-capture.test.ts) check the capture constraints, device loss, worklet errors, release on failure and the controller's ordering with main. [Control tests](../apps/desktop/tests/recorder-controls.test.tsx) check the status text, button states and alerts.
- **Upload.** A `npm run test:db` case uploads three encoder chunks, including a partial final chunk, through the real intake route and compares receipts and stored bytes. [Audio intake suite](../apps/api/tests/recordings.integration.ts)

## Recorder manual hardware check

Run this on a real laptop for each OS before reporting capture as verified. Record the OS version, TraceMate revision, devices and date. Prerequisites: a local API with a live meeting, as in the [sign-in and join check](#desktop-sign-in-and-join-manual-check), a built-in microphone, a removable USB or Bluetooth headset, and FFmpeg for inspection. Use the `relative_path` in the SQLite journal to find the chunks. The [storage layout](architecture/DATABASE_DESIGN.md#local-sqlite-journal) describes the paths. The default development profile is `%APPDATA%\@tracemate\desktop` on Windows and `~/Library/Application Support/@tracemate/desktop` on macOS.

1. Open the join screen of a live meeting. Before a decision, no picker or recorder is shown and the OS microphone indicator stays off.
2. With a second account, choose an app, select **Join meeting**, then **Decline recording**. No picker or recorder appears and no session folder is created.
3. With the first account, choose an app, select **Join meeting**, then **Agree to recording**. Local recording appears with **Enable microphone**. Select it and confirm the picker appears before Start is enabled.
4. Select **Start recording**. The status reads **Recording**, the OS microphone indicator turns on, the device list is locked and the timer counts. After about 10 seconds the panel reads **1 chunk saved on this computer.**
5. Speak for about 30 seconds and include a distinctive marker word. Select **Stop recording**. The status reads **Recording stopped** and the count includes the shorter final chunk. The OS indicator turns off.
6. Open the session folder. It holds `000000.flac`, `000001.flac` and so on, and no `.partial` file. For each file, `ffprobe -v error -show_entries stream=codec_name,sample_rate,channels -of csv=p=0 <file>` prints `flac,16000,1` and `ffmpeg -v error -err_detect crccheck+explode -i <file> -f null -` prints nothing. Join the chunks and listen. The marker is present and the boundaries have no gap or click.
7. Start again and unplug the headset mid-sentence. The status reads **Recording interrupted** with **The microphone was disconnected, so recording stopped. Audio saved before then is kept.** The chunks saved before the unplug remain and the last one is sealed.
8. Start again and close the window while recording. Reopen the app. The session folder ends with a sealed chunk and holds no `.partial` file. Repeat with **Sign out**.

Expected result: no audio is captured or saved before the participant agrees, no camera or screen prompt appears, and the OS microphone indicator turns off after each stop. Record any step that differs as a failure with the observed text.

## Recording persistence automated checks

The [migration tests](../apps/desktop/tests/recording-database.test.ts) exercise a real SQLite schema, transaction rollback and unsupported versions. The [store tests](../apps/desktop/tests/recording-store.test.ts) use a disposable on-disk journal and synthetic FLAC. They verify reopen, account and origin isolation, identical and conflicting retries, interrupted writes, missing and damaged bytes, orphan retention and a failed database publish. The [recorder service tests](../apps/desktop/tests/recorder-service.test.ts) exercise the normal start, batch delivery and stop paths with fake inputs, including revocation during startup and visible storage failures.

After `npm run build`, run `npm run test:package -w @tracemate/desktop` on macOS or Windows. The CI jobs for both platforms include this command. The smoke packages the built app in the standard Electron ASAR layout, starts it with a temporary profile and reads the migrated journal schema. It exercises Electron's built-in SQLite binding and uses no input device. On 2026-12-08 it passed locally on macOS 26.7.3 (25G342), arm64, Electron 45.6.0. The macOS Electron run exercised recording, orderly quit, restart and the storage error with synthetic input. [Synthetic Electron evidence](design/recording-persistence/README.md) and [physical-device results](#task-210-manual-acceptance-results)

## Recording persistence manual check

Use a disposable API environment with two accounts and a live test meeting, two separate API origins for the environment test, SQLite's read-only CLI or a read-only GUI, and FFmpeg. On each OS, use the [separate Electron profile commands](development/DEPLOYMENT.md) with a fresh profile. Record the OS build, Electron version, commit, microphone model and results. Use synthetic or explicitly authorized input.

1. Confirm `recordings/v1/journal.sqlite` appears once the app launches. Read it with `sqlite3 -readonly <journal>` and check `PRAGMA user_version;` returns `1` and `PRAGMA integrity_check;` returns `ok`. Check that the session and chunk tables are empty.
2. Decline in the first test account and verify that no session row or FLAC appears. In a second account or meeting, grant consent, enable the microphone, start, then record for at least 12 seconds with the default interval and stop. Verify two contiguous sequences, with one full and one short chunk, and a closed session. Check the recorded account, meeting and participant against the API.
3. Run `SELECT sequence, start_offset_ms, duration_ms, byte_length, sha256, relative_path, file_state, upload_state FROM recording_chunks ORDER BY session_id, sequence;`. Each row should be `available` and `pending`. Resolve its relative path from `recordings/v1/audio/`. Use `shasum -a 256 <file>` on macOS or `Get-FileHash -Algorithm SHA256 <file>` on Windows. Compare the digest, then run the [FLAC checks](#recorder-manual-hardware-check).
4. Quit while recording and reopen the same profile. Check that the last chunk was sealed, existing rows and digests still match and the microphone is idle. Repeat once while recording by terminating the test process after a full chunk has been saved. On relaunch the saved chunk remains available, and the unclosed session keeps a null end time.
5. With the app closed and only in the disposable profile, rename one final file to its matching `.flac.partial` name, move another final file outside the managed directory, and modify a third file's bytes. Reopen. The exact staged copy should be published again, the moved file's row should be `missing`, and the third should stay on disk with state `corrupt`. Copy an unrelated synthetic FLAC to an unused sequence name under a test session and relaunch. Verify it remains on disk with an entry in `recording_orphans` and without a chunk row.
6. Sign out and record with another consenting account. Restart with the second API origin and record again if consent is granted there. Verify that each new session has the expected origin, account, meeting and participant and that previous rows and files retain their origin and account namespace.
7. With the app closed, temporarily move the test journal aside and put a directory in its place. After relaunch with valid consent, Start reports a local storage error and creates no new recording. Quit and restore the disposable journal. Use the injected `ENOSPC` test to reproduce a full disk without filling a real drive.

### Task 2.10 manual acceptance results

Tester-reported macOS hardware results, recorded on 2026-12-09. The report did not specify the macOS build, Electron version, microphone model or exact application revision.

- The desktop built and connected to the backend. The SQLite journal reported schema version 1 and passed its integrity check.
- A physical microphone produced FLAC chunks that persisted across application restarts. The SHA-256 values for the initial three files matched the journal.
- The tester sent `SIGKILL` during an active recording. The interrupted session retained two completed 10-second chunks, with `ended_at` and `stop_reason` both null.
- After relaunch, all 12 chunks in the test journal were available, SQLite integrity was OK and the microphone was idle.

The tester also observed an `authorization-lost` safety stop. Its cause was undetermined.

Manual checks still unverified include Windows runtime, consent rejection, account and API-origin isolation, corrupted, missing and orphaned files, orderly quit during an active physical-microphone recording, and subjective playback quality. GitHub Actions remains unverified for this PR. [PR #35](https://github.com/Meeting-Trace-b013/TraceMate/pull/35)

## Desktop recording corrective checks

Use the [desktop sign-in and join setup](#desktop-sign-in-and-join-manual-check). Run the updated API and desktop together. Use a fresh member and live meeting for each first-time choice. On macOS, use the Electron window and watch the system microphone indicator. Run with a built-in input and then a removable headset. Repeat on Windows where applicable. Only use synthetic or explicitly authorized audio.

1. Before selecting a decision, verify no microphone indicator, prompt, level meter or Start control. Decline and verify they stay absent and no new audio file appears. Back out and reopen. The same declined outcome appears without needing to decide again.
2. Grant in a different meeting. The status shows the grant and the microphone stays closed until **Enable microphone**. On macOS, verify permission denial prevents Start. Restore access through System Settings, enable the microphone and confirm the meter reacts to speech.
3. Start and record about 25 seconds with the default 10-second chunks. Confirm the Captured clock follows recorded audio and Elapsed tracks the session. Stop and verify the indicator goes out on the same screen. Confirm two full chunks and a shorter final chunk, then follow the [FLAC inspection steps](#recorder-manual-hardware-check). Re-enable explicitly before another session.
4. Open a preview and leave the meeting. Repeat and sign out. For each, the meter disappears and the OS indicator goes out. During a recording, disconnect the selected headset and confirm the interruption with previously saved chunks intact.
5. While recording on a disposable meeting, have its owner end it through the API. In another run, withdraw recording consent, then reopen the meeting. In a third run, stop the local review API during recording and bring it back. Capture and metering stop with a message, incomplete authorization cannot restart them, and the withdrawn meeting cannot regain consent. Retain the valid files already saved.
6. Stretch the window down to the supported minimum and use Tab and Enter to reach consent, microphone and Stop. Confirm that status and errors remain readable.

The unit and HTTP suites exercise rejected, failed and stalled delivery, sample-clock gaps, authorization expiry and backend changes, terminal withdrawal, project isolation and the existing FLAC intake rules. OS indicators, physical input, actual speech continuity and unplug timing require hardware verification.

## Recording lifecycle manual check

Use the [desktop sign-in and join setup](#desktop-sign-in-and-join-manual-check) and a disposable profile and account on a local API. Use a built-in microphone and a removable headset on Windows and macOS. Record the app commit, Electron, OS build, device, mode, window size and UTC run time. Use only synthetic or expressly authorized content.

1. In Default mode, grant consent and enable the microphone. Start recording and say “before pause.” Pause between chunk boundaries and wait for the meter and OS microphone indicator to turn off. Say “paused marker,” wait at least three seconds and confirm Captured stays fixed and Elapsed keeps ticking. Resume, wait for **Recording**, say “after resume,” then Stop. Verify the indicator turns off and only an explicit new Start can create a new session.
2. Use **Open folder**. Decode every FLAC separately with `ffmpeg -v error -xerror -err_detect crccheck+explode -i <file.flac> -f null -`. Listen for the before and after markers and verify the paused marker is absent. Inspect `recording_chunks` for one session ID, consecutive sequences, a sealed partial chunk at Pause and a greater next `start_offset_ms` after Resume. Compare SHA-256 and sample counts. Inspect `recording_events` for one Pause and one Resume with nondecreasing elapsed time and the same captured sample count across the pause. See the [FLAC and timing checks](#recorder-manual-hardware-check).
3. Repeat with the headset. Unplug during capture, verify that saved chunks remain and recording stops with a reason. In a separate run unplug while paused, then Resume. The missing selected device must interrupt capture. Quit normally while paused and verify the row is closed, the accepted partial chunk remains and the next launch starts idle.
4. Force-kill the Electron main process once while recording and once after pausing and saving the short chunk. Use `kill -KILL <main-pid>` on macOS or `Stop-Process -Id <main-pid> -Force` in PowerShell. Reopen the same profile and meeting. Expected: microphone stays off, the row reads `interrupted`, valid completed chunks remain, capture and elapsed checkpoints are shown when available, and a second launch leaves the same interruption timestamp and files. Sign in as another account, then test the original account with a different API origin. Neither scope can read the original recovery metadata or open its folder.
5. Withdraw consent locally in one paused session, remotely in another, and try Resume in both cases. Capture must remain off. Repeat with a disconnected API, restore connectivity and verify that a lost authorization stops the session and requires an explicit microphone enable and new Start. Save the user-visible cause and response or lease timing if another unexpected authorization stop occurs.
6. **Retired ([ADR 042](decisions/042-default-mute-only.md)).** Start with `TRACEMATE_RECORDER_MUTE_MODE=strict` and the current production detector set. Capture must stay paused because conferencing detection is unavailable, including after manual Resume. The scripted policy checks cover a known mute in both modes, delayed automatic resume after clearing, and manual Pause, terminal Stop and withdrawal precedence. Use the [adapter protocol](#smart-mute-platform-verification) for supported conferencing observations once adapters are available.
7. Verify Pause, Resume, Stop and Open folder by keyboard at the default and minimum window sizes. Check focus, status announcements, 200% zoom and reduced motion. Capture before and after from Electron, with synthetic meeting labels only.

The [recorder tests](../apps/desktop/tests/recorder-service.test.ts) use different synthetic audio markers and decode FLAC independently with FFmpeg when installed. The [recovery tests](../apps/desktop/tests/recording-recovery.test.ts) kill a subprocess while active, paused and between file flush and rename. The [SQLite tests](../apps/desktop/tests/recording-store.test.ts) check an in-place upgrade from a Task 2.10 journal. These checks establish software behavior with controlled signals. Use the physical procedure above for spoken-marker, OS microphone indicator and hardware results.

### Task 2.11 local acceptance results

- **Synthetic Electron, 2026-12-09.** On macOS 26.7.3 (25G342), arm64, with Electron 45.6.0, Chromium's fake input and a disposable local API, Enter activated Start, Pause, Resume and Stop. Capture and preview tracks closed on Pause, Captured held while Elapsed advanced, and Resume reused the session ID with a new generation. Main rejected old-generation PCM before and after Resume. Local and remote consent withdrawals during Pause stopped capture and refused Resume. Suspending the local API caused the reachability message and a terminal stop. An Electron main-process SIGKILL while paused produced an Interrupted entry after relaunch with the microphone idle. The scoped Open folder call succeeded. Strict held at unavailable detection after manual Resume.
- **Physical input, 2026-12-09.** On the same macOS and Electron versions, the built-in MacBook Pro microphone received 553 Hz, 971 Hz and 1511 Hz tones from the built-in speakers before, during and after Pause. Six saved FLACs decoded independently. Frequency matching found the before and after tones clearly above the noise level with no comparable paused tone. The pause and resume checkpoints both held 48,000 captured samples. The next chunk started at 6,320 ms after the previous chunk ended at 3,000 ms. Final captured time was 6,000 ms and final elapsed time was 9,540 ms.
- **Visual evidence.** The dark Electron renderer used a 900 × 640 outer window and 900 × 608 content viewport, captured at 2× device scale. The 360 × 440 capture uses viewport emulation at 1× and shows the actions wrapping without horizontal scrolling. The fixtures use synthetic labels. [Before](design/recording-lifecycle/before.png), [recording](design/recording-lifecycle/recording.png), [paused](design/recording-lifecycle/paused.png), [compact pause](design/recording-lifecycle/paused-compact.png) and [recovery](design/recording-lifecycle/interrupted.png)
- **Pending physical checks.** Windows physical input, headset removal, OS indicator observation, human spoken-marker listening, VoiceOver/NVDA, 200% zoom and reduced motion checks await a workstation or tester with those capabilities. Scripted detectors cover policy transitions. Live platform detector checks remain with the adapter tasks.

The [macOS physical microphone acceptance at `2724e0e`](#macos-physical-microphone-acceptance) extends the local results to the Quick Tunnel, remote API Pause/Resume and controlled socket failures.

### Quick Tunnel authorization retest

The macOS tester reported that the v1-to-v2 upgrade preserved all 12 existing chunks. Manual Pause and Resume, exclusion of paused audio, timing gaps, persistent events, Open folder and crash recovery passed with the local API. Strict held capture paused with unavailable detection after manual Resume. Withdrawal removed the controls and kept the microphone off. The same tester reported unexpected `authorization-lost` stops through the Quick Tunnel in Tasks 2.10 and 2.11. The reported HTTP 200 health samples were 3.086 ms on loopback and 435.020 ms through the tunnel. The cause of those stops remains undetermined.

**Controlled and live verification on 2026-12-09.** On macOS 26.7.3 (25G342), Electron 45.6.0, the disposable Quick Tunnel stack returned 90 valid authenticated attendance responses per route with no HTTP failures. Loopback median/p95/max were 7/9/9 ms. Tunnel median/p95/max were 136/276/787 ms. The baseline desktop recorded about 65 seconds through the tunnel. The corrected desktop paused, resumed in the same session and recorded about 90 seconds of synthetic input before manual Stop. Its fresh Resume check took 127 ms. Neither live desktop run reproduced the reported failure.

In a separate controlled run, two successful attendance responses delayed by 1,005 ms and 1,475 ms and a 130 ms event-loop stall reproduced a missed renewal deadline on the baseline. The old code's next request started about 3,112 ms into the test and returned at 4,589 ms, after the approximately 4,508 ms deadline. With the correction the same request started at about 2,008 ms and returned at 3,483 ms, within the lease. A loopback fault proxy in Electron independently injected a 1,750 ms stalled response, HTTP 502 and a dropped socket. The timeout produced `lease_expired` with attendance outcome `network_timeout`. The other runs produced `http_error` with status 502 and `transport_failure`. All three stopped capture and required explicit re-enablement after connectivity recovered. [Authorization regression tests](../apps/desktop/tests/recording-authorization.test.ts)

**Reported retest at `6cb4510`, 2026-12-09.** The Quick Tunnel recording stopped after about 85 seconds and saved nine chunks. A poll failed in 57 ms with 1,633 ms available at its start, 1,576 ms left at failure, zero poll overdue or timer delay and no HTTP status recorded. Previous polls were HTTP 200 in about 124–156 ms. The failure occurred within both the lease and the request timeout. That build discarded the Fetch exception, including its cause code, and could also lose the status of a response whose body was interrupted. The report therefore leaves the transport cause open.

**Connector and origin evidence.** The exact failure is the last line in the recovered desktop log file, whose modification time was 01:02:12.659 UTC. Fastify logged successful own-attendance requests at 01:02:11.665 and 01:02:12.875 UTC on the same origin connection, which served all 91 requests in that burst. The later HTTP 200 is consistent with the Join page's automatic attendance refresh after authorization loss. There is no request identifier tying that response to the failed poll. The disposable deployment used cloudflared 2026.5.0 with HTTP/2 between cloudflared and the edge. Its logged edge connection closure and disconnected control stream came at 01:02:17 UTC, about four seconds after the desktop stopped, and it re-registered at 01:02:23 UTC. Neither container restarted. The macOS log showed an Electron TCP path event after the failure and a TCP reset reported by a different process around 01:02:19 UTC. Neither event links a socket error, DNS failure or TLS failure to the desktop request. The transport hop and exact cause remain unresolved. [Cloudflare Tunnel troubleshooting](https://developers.cloudflare.com/tunnel/troubleshooting/)

**Connection reuse control.** A separate synthetic meeting was probed from macOS 26.7.3 using Electron 45.6.0's Node 24.23.0 and Undici 7.30.2. Each lane sent one authenticated own-attendance request per second with a 1,500 ms timeout. The process used independent pools and observed TCP socket identity in memory through Undici's send-headers diagnostic. The fresh lane used `Connection: close`. The Quick Tunnel resolved IPv4 in this sample and both tunnel lanes completed TLS with HTTP/1.1 on the desktop side. All 540 responses verified live granted attendance.

| Route and connection policy | New sockets | Reused sockets | Median / p95 / max |
| --------------------------- | ----------: | -------------: | ------------------ |
| Loopback, pooled            |           1 |            179 | 6 / 7 / 10 ms      |
| Quick Tunnel, pooled        |           1 |            179 | 125 / 204 / 336 ms |
| Quick Tunnel, fresh         |         180 |              0 | 256 / 334 / 494 ms |

Both tunnel lanes succeeded, leaving connection reuse and the historical DNS or TLS causes unconfirmed. Pooling avoided a new connection per poll. Controlled resets on reused loopback sockets exercise the before-headers and interrupted-body cases. The desktop now logs UTC time, response stage, available HTTP status and allowlisted error names and codes. Empty or incomplete codes mean the transport cause could not be classified confidently. Undici diagnoses the desktop socket. Connector logs describe a different hop. [Undici diagnostics](https://github.com/nodejs/undici/blob/main/docs/docs/api/DiagnosticsChannel.md), [Quick Tunnel limits](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) and [TCP reset tests](../apps/desktop/tests/api-client.test.ts)

1. Build the current PR revision with `npm run build`. Use the disposable Quick Tunnel deployment and create a fresh live meeting with a synthetic account. For the loopback comparison, use a second fresh live meeting on the same API and its directly exposed port. The Quick Tunnel development stack defaults to port 3227 on loopback.
2. On macOS launch the desktop from a terminal for each origin. Substitute the loopback origin for the comparison. Use a new log file per run.

   ```sh
   TRACEMATE_API_URL="$(npm run --silent deploy:quick -- url)" \
     TRACEMATE_RECORDING_DIAGNOSTICS=1 npm run start:desktop 2>&1 \
     | tee "$(mktemp /tmp/tracemate-authorization.XXXXXX)"
   ```

3. Sign in, grant consent and choose **Enable microphone**, then **Start recording**. Record for at least three minutes. Pause for five seconds, Resume and record for another minute before stopping. Expect the same session after Resume, a successful `resume` authorization check before capture restarts, and steady `poll` checks while paused and active.
4. In separate fresh meetings exercise the controlled cases below. For the terminal network control, keep the API unreachable for at least three seconds after the failure begins, then reconnect. Expect recording to stay stopped and require explicit **Enable microphone** and **Start recording**. A participant with withdrawn attendance needs a new meeting for further tests.
5. If **Reconnecting** or an unexpected stop occurs, keep only the lines prefixed `[recording-authorization]` from Enable through the outcome and any `late_response`. Record the route type, revision, OS build, Electron version and whether the recorder was paused. Compare the UTC timestamp to cloudflared registration, edge disconnect and origin error events in the same time window. On the API host compare counts, response statuses and completion times for authenticated own-attendance requests. Retain only timestamps, status, protocol and fixed error categories. Keep raw connector logs, API URLs, addresses, credentials, tokens, request paths and participant identifiers out of the report. The public health route is a separate control.

### Transient recovery acceptance

> **Superseded on 2026-12-25.** A lost connection no longer pauses or ends an open recording. Use the [offline recording checks](#offline-recording-fr-040). The cases and results below record the earlier rule.

Use a disposable account and fresh live meeting for each case. Use synthetic audio or distinctive approved test tones before, during and after the fault. For controlled desktop checks, direct Electron to a loopback HTTP fault proxy forwarding to the disposable API. Alter only `GET /api/v1/meetings/{meetingId}/participants/me` after the first PCM has been accepted. Leave meeting and authentication writes on the real disposable API. Run the automated cases with `npx vitest run apps/desktop/tests/{api-client,recording-authorization,recorder-service,recording-database,recorder-controls}.test.*`.

| Case                                       | Injection and expected result                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Isolated socket reset                      | Reset the next attendance socket and return a valid HTTP 200 on the first retry. To inspect the UI, hold that response roughly 0.8–1 second while staying inside the logged deadline. Expect **Reconnecting**, a frozen captured timer and advancing elapsed time. Expect one session, a new capture generation and the before/after tones only. Check contiguous chunk sequences, a gap in offsets and ordered Pause/Resume edges in `recording_events`. |
| Repeated failures                          | Reset the initial check and both retries. Expect no third retry, an immediate terminal result on the last failure, and no automatic restart when connectivity returns. HTTP 502 and certificate or permanent DNS errors instead stop on the first failure.                                                                                                                                                                                                |
| Lease expiry                               | Reset the first socket and hold the retry response until after the remaining lease. The session must stop at the original deadline without accepting more audio. A later HTTP 200 cannot reopen it.                                                                                                                                                                                                                                                       |
| Withdrawal, auth rejection and meeting end | During reconnecting, withdraw locally or through a second signed-in client for the same test attendance, reject auth with 401, or end the meeting from the leader view. Verify capture remains off and a successful response held from before local withdrawal cannot reopen it.                                                                                                                                                                          |
| Manual Pause and Stop                      | While the retry is held, choose **Keep paused**. After verification expect a manual pause and a fresh check after explicit **Resume**. In a separate run choose **Stop recording** during reconnecting and release the held response. Expect the original session to stay closed.                                                                                                                                                                         |
| Smart Mute                                 | **Retired ([ADR 042](decisions/042-default-mute-only.md)).** Repeat in Strict without a detector. The verified response leaves the recorder paused. The scripted detector regression also checks that Smart Mute becoming eligible during a retry requires a request begun after that decision.                                                                                                                                                           |

Use the [desktop visual verification workflow](design/VISUAL_VERIFICATION.md) for keyboard, compact-window and announcement checks. Check the microphone indicator and gap on both Windows and macOS with the [manual hardware procedure](#recording-lifecycle-manual-check). Record each platform and device separately.

**Synthetic Electron verification on 2026-12-09.** On macOS 26.7.3 (25G342), Electron 45.6.0, a synthetic microphone recorded for 185 seconds through the Quick Tunnel and saved 19 chunks on manual Stop. All 189 logged authorization checks returned valid HTTP 200. Local fault-proxy runs used the same Electron build and a disposable API. The isolated reset before response headers surfaced `TypeError`, `Error` and `ECONNRESET`. In the default viewport the retry verified HTTP 200 in 1,059 ms with 434 ms left on the original lease. The same session saved two chunks, with a 1,192 ms gap between the first chunk's end and the second chunk's start. SQLite saved one authorization Pause and one Resume at the same captured sample count. Stale generation IPC was rejected. Separate runs passed repeated resets, exact-lease loss, local withdrawal, manual Pause pending a fresh Resume, and Stop during a pending retry. The automated coverage exercises remote withdrawal, rejected authentication, meeting end, and late successful replies.

| Surface                                                                 | Screenshot                                                                   | Interaction                                                                                                                                                                          |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Original terminal interruption at `6cb4510`, 900 × 608 content viewport | [Before](design/recording-lifecycle/authorization-interrupted.png)           | The injected reset stopped the session and offered microphone re-enablement.                                                                                                         |
| Reconnecting, 900 × 608 content viewport                                | [After](design/recording-lifecycle/authorization-reconnecting.png)           | Captured time froze, stale PCM was rejected, and keyboard Stop ended the same session after recovery. Keyboard Keep paused, Resume and Stop during recovery passed in separate runs. |
| Reconnecting, 360 × 440 emulated viewport with reduced motion           | [Compact](design/recording-lifecycle/authorization-reconnecting-compact.png) | Status and actions fit without horizontal scroll. Keyboard Stop worked after recovery. The status live region has atomic text.                                                       |

### macOS physical microphone acceptance

The manual macOS results below were reported on 2026-12-09 for [`2724e0e`](https://github.com/Meeting-Trace-b013/TraceMate/commit/2724e0e8d87f1175507aa63839651d9c281cb297) in PR #37. All runs used a physical microphone and reused the **Authorization Retest** meeting with isolated local profiles. The supplied results omit the exact OS build, Electron version and microphone model.

| Scenario                                       | Verified manual result                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare Quick Tunnel stability              | 305 seconds captured, 306 seconds elapsed and 31 chunks saved. All 322 authorization checks succeeded, with zero failures.                                                                                                                                                                                                                                                                                  |
| Manual Pause and Resume against the remote API | 120 seconds captured, 130 seconds elapsed and 13 chunks saved. SQLite recorded a 9.877-second manual pause. Both boundaries had the same captured sample count of 969,600.                                                                                                                                                                                                                                  |
| Controlled single socket reset                 | The diagnostic reported `UND_ERR_SOCKET`. The first recovery request succeeded in 7 ms. Authorization recovered within 20 ms, with 1,475 ms remaining on the original lease.                                                                                                                                                                                                                                |
| Recovery journal                               | One session contained `authorization_unavailable` Pause and Resume events at 47,142 ms and 47,163 ms, both at 752,000 captured samples. The user stopped the session normally and SQLite integrity was OK.                                                                                                                                                                                                  |
| Controlled repeated socket resets              | Three consecutive resets caused exactly two recovery attempts. The session stopped 223 ms after the reconnecting event, with 1,273 ms remaining on the lease. SQLite recorded status `closed`, `stop_reason` `authorization-lost`, one authorization Pause, zero Resume events and four available chunks. SQLite integrity was OK. Backend connectivity recovered and the terminated session stayed closed. |

These runs confirm recovery behavior for the controlled resets. The exact cause of the [original Cloudflare transport failure](#quick-tunnel-authorization-retest) remains unresolved.

**Pending acceptance.** Windows physical microphone and native layout, headset removal, OS microphone indicator observation, spoken-marker listening, VoiceOver/NVDA, native 200% zoom and reduced-motion checks remain open. Physical-microphone cases for lease expiry, consent withdrawal, authentication rejection, meeting end, manual Pause or Stop during a retry, and Strict also remain open for this revision. GitHub Actions is disabled for the repository. The manual full cross-platform workflow returned HTTP 404 because `ci-full.yml` is absent from the default branch.

## Two-laptop protocol

Task 2.23 provides the [cumulative Phase 2 matrix, platform runners and observed two-laptop procedure](development/TWO_LAPTOP_ACCEPTANCE.md). The broader protocol below also lists downstream integration and model evaluation that require later work.

These scenarios are planned and unverified. Record each OS, device and conferencing app/version. For each relevant adapter, test known self-mute, Mute All, unavailable detection, Arabic and English labels, permission loss, and transition timing. Include an explicit consent disclosure and measure what was saved while unknown. Prove that a known mute pauses and that an unknown check keeps recording and is disclosed ([ADR 042](decisions/042-default-mute-only.md)). Report each pair independently. [Mute decisions](decisions/003-unknown-mute.md)

1. Use two consenting testers and disposable accounts in one project on a shared test server. Record the app revision, OS, conferencing client/version if present, device/headset, codec, model versions and clock-sample uncertainty. Use an isolated meeting with synthetic content. Keep the reference script outside the worker input.
2. Prepare a timestamped script with separate A/B lines in English, Egyptian Arabic and mixed speech. Include an assigned task and deadline, a decision, an agreement, a problem, a question, a progress update and an ambiguous owner. Mark expected overlaps, echo pickup, pauses and evidence spans in advance. Have a bilingual reviewer independently check the reference and resolve disagreements.
3. Before the meeting, B withdraws recording consent in **Settings → Privacy & recording**; A keeps the consent given at registration ([ADR 037](decisions/037-account-recording-consent.md)). A creates the meeting and so hosts it. Both testers join from their own desktop and A selects **Start recording** ([FR-040](requirements/SRS.md#fr-040)). With A out of earshot, B speaks a distinctive marker. Verify B has no capture or uploads, then have B agree again in Settings and confirm B's desktop starts recording with no press. Check each laptop’s persistent recording indicator and selected microphone.
4. With both microphones in the same room, emit a brief shared cue at the start and end of the exercise that both devices can hear. Place testers apart and use headsets for scripted speech to limit bleed. Alternate turns, deliver the marked simultaneous sentence and have A select **Privacy stop** while A speaks a second unique marker. Select **Record again**. Record cue positions and observations without putting meeting text in routine logs.
5. End the meeting, finalize both manifests, and compare local receipt counts and hashes with server records. Verify that the Host sees both tracks as complete and eligible for finalization, and B's track covers only its consent window. As the Host, request processing. Measure cue-to-cue alignment on both tracks, inspect both overlap intervals, and confirm each transcript label identifies its source participant. Verify neither B's marker from before the new grant nor A's marker during the privacy stop appears on that source track. Check for cross-microphone pickup separately.
6. Review suggestions against the reference. Verify supporting segments, edit an ambiguous proposal, approve one task and reject an unsupported suggestion if present. Replay the approval and inspect the board, summary and dashboard. If the model produced no rejectable suggestion, exercise rejection with a labeled fixture in the deterministic end-to-end suite.
7. Ask a supported question and follow-up, open the sources, and check abstention on an unsupported question. Repeat capture in separate runs with a network interruption, a client crash, a missing sequence, device loss and withdrawal. Run the [platform cases](#smart-mute-platform-verification). Record each independently as passed, failed or untested. A working platform adapter on one pair establishes evidence only for that pair.
8. Save a run sheet with IDs, coverage, count of duplicate/conflicting receipts, gap ranges, cue skew/drift, score breakdown, reviewer corrections and deletion results. Restrict raw recordings and references to the evaluation group. Purge local bytes, server objects and derived test results after evaluation and verify cleanup. Any retained evidence requires an agreed purpose and access policy.

## Smart Mute policy automated checks

Task 2.12 covers the detector interface and the policy with fakes in `npm test`. [Policy table tests](../apps/desktop/tests/mute-policy.test.ts) replay every muted, unmuted and unknown combination of three checks, the full consent, Stop and check matrix, a missing meeting-app check and each detector failure becoming unknown, which keeps recording and is disclosed (ADR 042). [Timing tests](../apps/desktop/tests/mute-policy-controller.test.ts) use fake timers to check that a pause applies at once, that an automatic resume waits 250 ms, that a control toggling every 50 ms keeps recording paused and that consent applies at once, and they cover the start-up grace before an unknown check is disclosed. The [conformance suite](../apps/desktop/tests/mute/detector-conformance.ts) runs against the scripted detector of each kind. Every platform detector must also pass it. The [IPC tests](../apps/desktop/tests/mute-policy-ipc.test.ts) refuse untrusted senders, check that the only channel reads the snapshot (no override, no manual Pause) and that the preload forwards only the snapshot. These tests exercise code paths only. They are not platform evidence for any cell below.

## macOS system mute (Task 2.13.1)

### Native property feasibility

On 2026-12-09, an independent Core Audio probe ran on an arm64 MacBook Pro (Mac17,9) with macOS 26.7.3 (25G342). It enumerated inputs and queried property existence, read status and writability on the input scope at the main element and channel 1. Separate write and readback checks ran with the built-in input idle. Both writes and both restores returned success. No audio was captured.

| Input in this probe     | Main mute                                                | Input gain                                                                                                                                                          |
| ----------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MacBook Pro Microphone  | Readable and writable. Toggled from 0 to 1 and restored. | Main scalar and virtual main gain readable and writable. Setting the main scalar to zero left mute at 0. Toggling mute left gain at 0.7647. Restored original gain. |
| iPhone Continuity input | Main and channel 1 properties absent                     | Main scalar, virtual main and channel 1 properties absent                                                                                                           |
| Microsoft Teams Audio   | Readable and writable, reported 0                        | Main scalar and virtual main readable and writable, reported 1.0                                                                                                    |

The built-in input and Microsoft Teams Audio lacked a channel 1 mute property. Microsoft Teams Audio is a virtual Core Audio device. Its test covered the device property only. The sample did not exercise a Teams call or app mute control. Chromium's [default-device path](https://chromium.googlesource.com/chromium/src/%2B/HEAD/media/audio/mac/audio_manager_mac.cc) resolves the Core Audio default input. Its [renderer device IDs](https://chromium.googlesource.com/chromium/chromium/%2B/HEAD/content/public/browser/media_device_id.h) are origin-scoped. Device labels and order can be ambiguous. [Adapter decision](decisions/002-mute-observations.md#macos-core-audio-detector)

The built helper reported `unmuted → muted → unmuted` while the separate acceptance tool toggled the built-in input. The gain stayed at 0.7647059 and the original mute state was restored. A Core Audio request to make the virtual Teams input the system default returned success, but the readback still showed the built-in input. That attempt leaves physical route switching unverified. The automated tests simulate a switch and a disconnect.

### Simulated, build and package checks

Run `npx vitest run apps/desktop/tests/{macos-system-mute,mute-detector,mute-policy,mute-policy-controller,recorder-service,recording-authorization}.test.ts`. The [macOS adapter tests](../apps/desktop/tests/macos-system-mute.test.ts) use a controlled helper and cover valid and partial replies, unsupported input, explicit selection, permission, route changes, malformed output, silent or stale replies, process failure and cleanup. The [recorder tests](../apps/desktop/tests/recorder-service.test.ts) assert that a mute present at Start emits no capture grant, that both modes drop PCM at a mute edge, and that independent detector states, manual Pause, Stop and withdrawal constrain resume. They verify fresh authorization after mute clears, a mute arriving during a transient authorization retry, and the SQLite boundaries, FLAC bytes and gap offsets.

Run `npm run build` and `npm run test:package -w @tracemate/desktop`. On macOS the smoke builds an Electron ASAR with `out/main/tracemate-macos-mute` unpacked and runs two real property requests against that executable. It accepts a well-formed unavailable state on runners without a compatible input. On both platforms the packaged Electron runtime opens the SQLite journal. The local smoke passed on macOS 26.7.3, arm64, with Electron 45.6.0. Use the manual **CI full cross-platform** workflow for the PR revision. These automated checks do not exercise a physical microphone recording session.

### Physical recording acceptance

Use a disposable account and live meeting, a Mac with a supported input, and optionally an external input with a mute control and an input without one. Use brief test words or tones. Record the PR revision, macOS build, Electron version, device choice, observed response times and pass/fail for each step. Keep microphone audio, participant identifiers and the local journal out of Git.

1. Build the branch. In **System Settings → Sound → Input** choose the built-in microphone. Compile the test-only control and record its initial mute and gain, then unmute for the first run. Keep the same default device until the device-switch step.

   ```sh
   mute_check="$(mktemp -d)/macos-input-mute"
   xcrun swiftc apps/desktop/tests/native/macos-input-mute.swift -o "$mute_check"
   "$mute_check"
   "$mute_check" unmute
   TRACEMATE_RECORDING_DIAGNOSTICS=1 npm run start:desktop
   ```

   Run the control from a second terminal or run Electron in the background. Use the same compiled path. For a supported external device, its physical mute button or driver control can replace the test utility if the utility's readback confirms the corresponding Core Audio state.

2. Grant consent, click **Enable microphone**, choose **System default**, and click **Start recording**. Record a short before marker. Run `"$mute_check" mute`. Expect **Recording paused** with the Smart Mute explanation. Confirm captured time freezes while elapsed time advances. Wait at least three seconds and speak a distinctive paused marker. Run `"$mute_check" unmute`. Expect automatic resume after a fresh attendance check. Record an after marker and Stop. Compare the transition with the approximately half-second detection target and record observed latency separately from authorization time.
3. Open the saved recording folder and listen to or decode each FLAC. Expect only the before and after markers and valid 16 kHz mono files. In the same profile's `recordings/v1/journal.sqlite`, confirm `PRAGMA integrity_check;` returns `ok`, the `recording_events` Pause and Resume rows both have reason `mute_detected` and the same captured-sample checkpoint, and `recording_chunks` have contiguous sequence numbers with a gap in `start_offset_ms` across the pause.
4. In another recording repeat mute, click TraceMate **Pause**, then unmute. Capture must stay paused until **Resume** and fresh verification. Repeat once with **Stop** while muted, and once while withdrawing consent. Unmute after each terminal action and verify capture stays idle. Start another session with the input already muted and verify captured time stays zero until it clears and authorization is rechecked.
5. While unmuted in Default, lower the input gain to zero using macOS Sound settings and check the Core Audio readback. For the Task 2.13.1 revision, gain alone did not trigger a mute pause. On current builds, use the zero-volume expectations in the [cross-platform procedure](#cross-platform-system-mute-acceptance-task-2133). Restore the initial input volume. Next start with an unsupported input set as System default, or select a named input in the TraceMate picker. Default should follow its existing unknown policy. While recording from System default, switch the macOS default and then try unplugging the current microphone in a separate run. The check must stop reporting a known mute for the old binding. If the recording stream ends, the recorder must stop and preserve saved chunks. A new Start establishes the new default route.
6. **Retired ([ADR 042](decisions/042-default-mute-only.md)).** Relaunch with `TRACEMATE_RECORDER_MUTE_MODE=strict`. With the input already muted, Start should show a detected mute. Unmute and expect capture to stay paused while conferencing detection is unavailable. The fake meeting-app test covers Strict resuming when every check passes. Restore the original microphone choice, gain, mute and permissions when done.
7. To check recovery on real input, use the [controlled attendance socket reset](#transient-recovery-acceptance). While the first retry is held, mute the device. A successful retry may clear **Reconnecting** but must leave recording paused. Unmute and verify a later fresh Resume check before capture continues. Repeat with withdrawal during the pending retry and verify the session stops.

## Windows system mute (Task 2.13.2)

### Native property feasibility and detector latency

On 2026-12-09, the property probe ran on a Lenovo IdeaPad Gaming 3 15IAH7 (82S9, Intel Core i7-12650H) with Windows 11 Home Single Language 25H2, build 26200.9974, and .NET Framework 4.8.1 (release 533509). The only capture endpoint was **Microphone Array (Realtek(R) Audio)**, which was the default for both the console and communications roles. The [test-only control tool](../apps/desktop/tests/native/windows-input-mute.cs) set the endpoint mute flag and master volume through `IAudioEndpointVolume`, and the built helper read them back. No audio stream was opened and no audio was captured. The original state was restored after each run: mute 0, volume 0.9416.

| Change                     | Helper reading | Other control                      |
| -------------------------- | -------------- | ---------------------------------- |
| Mute 0 → 1                 | `muted`        | Volume stayed at 0.9416            |
| Mute 1 → 0                 | `unmuted`      | Volume stayed at 0.9416            |
| Volume → 0, mute 0         | `volume-zero`  | Mute stayed 0                      |
| Volume 0, mute 1           | `muted`        | Mute takes precedence in the reply |
| Volume → 0.01, mute 0      | `unmuted`      | Only exactly 0 counts as volume 0  |
| Same probe, communications | `unmuted`      | Same endpoint for both roles here  |

With the built helper under the real detector, 16 toggles (5 mute/unmute pairs and 3 volume-0/restore pairs) each produced the expected detector event 60–219 ms after the control tool process was launched. That time includes the tool's own process start. The detector's first reading arrived 142 ms after Start. A cold first launch of a newly compiled helper took 2.8 s while Microsoft Defender scanned it, and later launches took about 90 ms. That measurement sets the 5-second startup deadline. These runs measure detection only. Recorder pause and resume on this hardware are in the physical procedure below. [Adapter decision](decisions/002-mute-observations.md#windows-core-audio-detector)

### Simulated, build and package checks

Run `npx vitest run apps/desktop/tests/{windows-system-mute,windows-system-mute-helper,macos-system-mute,recorder-service}.test.ts` after `npm run build:packages`.

- **Adapter tests.** The [Windows adapter tests](../apps/desktop/tests/windows-system-mute.test.ts) use a controlled helper. They cover muted, unmuted and volume 0; the fixed role argument for `default` and `communications`; and unmappable named IDs. They also cover the slow first start and the 300 ms later deadline, a late reply, malformed, oversized and unrequested output, `unsupported` and `read-failed`, and device change or removal with a rebind on the next Start. Permission loss before launch, during a poll and with a reply in flight is covered, as are process error, exit, a broken pipe, a missing executable, a launch exception, stop during startup, and stop and restart. The shared conformance suite runs against the detector.
- **Recorder tests.** The [recorder tests](../apps/desktop/tests/recorder-service.test.ts) start sessions with volume 0 and check that no capture generation is issued until the check clears. They then check that a default-device change keeps recording while the check is unknown.
- **Real helper on Windows.** On Windows only, the [helper tests](../apps/desktop/tests/windows-system-mute-helper.test.ts) compile the real helper into a folder whose name has a space and `&`. They check the protocol for both roles, a clean EOF exit, refused arguments, a stop at an unexpected byte, a missing executable, and a real detector run with only allowlisted reasons. They assert no mute state and need no microphone. A runner without a capture endpoint replies `device-unavailable`.

Run `npm run build` and `npm run test:package -w @tracemate/desktop`. On Windows the build compiles `out/main/tracemate-windows-mute.exe` with the in-box `csc.exe`. The package smoke builds an Electron ASAR with that file unpacked and runs two requests per role against it. On 2026-12-09 this passed locally on the laptop above with Electron 45.6.0, win32 x64. CI runs the same steps on `windows-latest`.

### Windows physical recording acceptance

Use a disposable account, a live meeting and the Windows laptop. Optionally add a USB or headset microphone with its own mute button. Use brief test words. Record the PR revision, Windows build, hardware, device names, the watch log times and the journal times, and pass or fail for each step. Keep audio, participant identifiers and the journal out of Git. Run from PowerShell at the repository root.

1. Build the branch with `npm ci` and `npm run build`. Compile the control tool, record the initial state and start the watch log in a second terminal:

   ```powershell
   $tool = Join-Path $env:TEMP 'windows-input-mute.exe'
   & "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" -nologo "-out:$tool" apps\desktop\tests\native\windows-input-mute.cs
   & $tool           # note the initial mute and volume
   & $tool unmute
   # second terminal:
   & $tool watch | Tee-Object -FilePath (Join-Path $env:TEMP 'mute-watch.txt')
   ```

   Launch with `npm run start:desktop`.

2. Grant consent, click **Enable microphone**, choose **System default** and click **Start recording**. Say a before marker. Mute the input in each of these ways, one per cycle. Unmute each time and say a resumed marker.
   - **Sound settings.** Open **Control Panel → Sound → Recording → (device) → Properties → Levels** and use the microphone mute button. On Windows 11 the **Settings → System → Sound → (input) → Input volume** page can replace it. **Don't allow** disables the device, so use it only in step 5.
   - **Keyboard key.** Use the keyboard microphone-mute key, if present (Fn+F4 on many Lenovo laptops).
   - **Device mute.** Use the USB or headset microphone's own mute button with that device set as the default.

   After each mute, expect **Recording paused** with the Windows reason within about half a second. Expect the captured time to freeze while elapsed time advances. Say a paused marker. After unmuting, expect automatic resume after a fresh attendance check. If the watch log shows no change for a key or button, Core Audio does not expose it. Record that as **not visible to this check**, not as a failure of the policy.

3. Measure latency. Find each pause and resume time:

   ```powershell
   node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});console.table(db.prepare('SELECT sequence,event,reason,occurred_at FROM recording_events ORDER BY session_id,sequence').all())" "$env:APPDATA\@tracemate\desktop\recordings\v1\journal.sqlite"
   ```

   Subtract the matching watch-log time. Pause should be about 0.5 s or less. Resume adds the 250 ms settle and the attendance check, so record it separately. Stop the session, decode the FLAC files and confirm that only before and resumed markers are present. Confirm `PRAGMA integrity_check` is `ok`, pause and resume rows have reason `mute_detected`, and chunk offsets show the gap.

4. **Volume 0.** In a new session, set the input volume to 0 in Sound settings or with `& $tool volume 0`. Expect a pause with **The Windows input volume is 0.** Restore the volume and expect a resume. Set it to the lowest non-zero step and confirm that recording continues.

5. **Device changes.** While recording from **System default**, change the default recording device in Sound settings. Expect the check to become unknown for the rest of the session and recording to continue with the notice. A mute on either device must not resume or pause through this check. Stop, then Start again and confirm that the check reads the new default. In a separate session, unplug the USB or headset microphone that is the default. Expect the check to become unknown. If the capture stream ends, the recorder stops and keeps saved chunks. Repeat once with **Don't allow** on the default input.

6. **Named device.** Select a named microphone in the TraceMate picker. The check should report **Select System default to check Windows input mute.** and Default should keep recording.

7. **Retired ([ADR 042](decisions/042-default-mute-only.md)).** **Strict.** Relaunch with `$env:TRACEMATE_RECORDER_MUTE_MODE = 'strict'`. With the input muted, Start must show a detected mute. Unmute, and capture should stay paused because no conferencing detector is available. Repeat the Pause, Stop and consent-withdrawal precedence checks from step 4 of the [macOS procedure](#physical-recording-acceptance). Restore the initial mute, volume and default device when done.

| Step                       | Result            | Notes |
| -------------------------- | ----------------- | ----- |
| 2 Sound settings mute      | Pending           |       |
| 2 Keyboard mic-mute key    | Pending           |       |
| 2 Device mute button       | Pending           |       |
| 3 Pause and resume latency | Pending           |       |
| 4 Volume 0                 | Pending           |       |
| 5 Default device change    | Pending           |       |
| 5 Unplug and Don't allow   | Pending           |       |
| 6 Named device             | Pending           |       |
| 7 Strict and precedence    | Retired (ADR 042) |       |

## Cross-platform system mute acceptance (Task 2.13.3)

### Evidence recorded on 2026-12-09

- **macOS native properties.** On a MacBook Pro (Mac17,9), arm64, macOS 26.7.3 (25G342), the built helper stayed bound to the built-in microphone while the independent Swift control changed main-element properties. With mute clear, changing gain from 0.7647059 to 0 returned `volume-zero`. At gain 0, setting mute returned `muted` and clearing it returned `volume-zero` again. A requested gain of 0.01 read back as 0.00999999 and returned `unmuted`. The original gain and clear mute flag were restored and read back. The probe opened no audio stream.
- **Windows native properties.** The [Task 2.13.2 property probe](#native-property-feasibility-and-detector-latency) established the same boundary on one Windows 11 25H2 Realtek capture endpoint. The revised Windows helper awaits a current-revision hardware run.
- **Automated recorder.** The [selection tests](../apps/desktop/tests/system-mute.test.ts) cover choosing one platform binary and the correct development or ASAR path. Both native adapters run through the [same recorder regressions](../apps/desktop/tests/recorder-service.test.ts) for initial mute, zero volume, automatic resume, manual inhibit and Stop, consent invalidation during startup and recovery, route invalidation, helper exit, new-session rebinding and stale audio rejection. Strict uses a scripted conferencing check to exercise resume when all observations clear. The tests assert FLAC payloads and hashes, decode both sides of the pause with FFmpeg when installed, and inspect SQLite integrity, ordered edge reasons, captured-sample checkpoints and gap offsets. The [macOS suite](../apps/desktop/tests/macos-system-mute.test.ts) also compiles the production property reader against simulated HAL responses, including unavailable and malformed controls.
- **Packaging.** After `npm run build`, run `npm run test:package -w @tracemate/desktop`. The smoke verifies the helper is unpacked, runs it from a path containing spaces and an ampersand, and checks valid replies, clean EOF and refusal of an unexpected byte. It covers both roles on Windows. Packaged Electron also initializes and checks an empty SQLite journal. The macOS arm64 smoke passed with Electron 45.6.0 on the Mac above.
- **Physical recording acceptance.** Pending on both platforms. Record these results against the exact tested commit before checking Done.

### Setup on each machine

1. Use an isolated disposable API, profiles, accounts and live meetings. Follow the [local account and meeting setup](#desktop-sign-in-and-join-manual-check). Prepare one meeting for each withdrawal run. Use a built-in input and a removable input. To test rebinding with a known result, use a second input that exposes the required main properties. Use only approved test words or tones.
2. Run `npm ci`, `npm run build`, and the package smoke above. Record `git rev-parse HEAD`, the OS build, Electron version (`node -p "require('electron/package.json').version"`), microphone model, and whether the control is a Sound setting, built-in key or device button. Record the initial default device, mute and volume for restoration.
3. Compile the platform control and launch Default against the disposable local API. Keep the Electron terminal open. Run control commands from a second terminal, using the same path. The API URL below assumes the normal local port. Use the disposable API's actual loopback port if different.

   **macOS**

   ```sh
   control="$(mktemp -d)/macos-input-mute"
   xcrun swiftc apps/desktop/tests/native/macos-input-mute.swift -o "$control"
   printf '%s\n' "$control"
   "$control"
   "$control" unmute
   profile="$(mktemp -d)"
   printf '%s\n' "$profile"
   env -u ELECTRON_RUN_AS_NODE TRACEMATE_API_URL=http://127.0.0.1:3000 \
     TRACEMATE_RECORDING_DIAGNOSTICS=1 \
     ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
     ./apps/desktop "--user-data-dir=$profile" &
   desktop_pid=$!
   printf 'TraceMate main PID: %s\n' "$desktop_pid"
   ```

   **Windows PowerShell**

   ```powershell
   $control = Join-Path $env:TEMP 'windows-input-mute.exe'
   & "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" -nologo "-out:$control" apps\desktop\tests\native\windows-input-mute.cs
   & $control console
   & $control console unmute
   $profile = Join-Path $env:TEMP ("TraceMate-Mute-" + [guid]::NewGuid())
   $profile
   $env:TRACEMATE_API_URL = 'http://127.0.0.1:3000'
   $env:TRACEMATE_RECORDING_DIAGNOSTICS = '1'
   Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
   $desktop = Start-Process .\node_modules\electron\dist\electron.exe -PassThru -NoNewWindow `
     -ArgumentList '.\apps\desktop', ('"--user-data-dir={0}"' -f $profile)
   $desktop.Id
   ```

4. Open **View → Toggle Developer Tools** and use the Console to inspect the read-only policy bridge while a recording session is active. The recorder shows a generic Smart Mute pause. Use the bridge to see the specific detector state and reason for zero volume, route changes, named inputs and helper failures. Run the following and keep only the state, reason and timestamp in the test report. Run `stopMuteInspection()` after the test and close Developer Tools.

   ```js
   function inspectMute({ checks }) {
     const input = checks.find((check) => check.kind === 'system-microphone');
     if (!input) return;
     const { observedAt, state, reason } = input.observation;
     console.log(new Date(observedAt).toISOString(), state, reason);
   }
   const stopMuteInspection =
     window.traceMate.onRecordingPolicyChanged(inspectMute);
   const policy = await window.traceMate.getRecordingPolicy();
   if (policy) inspectMute(policy);
   ```

### Run on macOS and Windows

1. **Initial mute and automatic resume.** In the control terminal run `"$control" mute` on macOS or `& $control console mute` on Windows. Sign in, agree to capture in the live meeting, select **Enable microphone → System default → Start recording**. Expect a detected mute, zero captured time, and no accepted PCM. Clear mute with `unmute`, leaving volume above zero. Expect the check to clear, a fresh attendance check, and automatic capture. Speak a unique before marker. Mute, verify captured time freezes while elapsed time advances, wait at least three seconds, and speak a unique paused marker. Unmute and speak a unique after marker after capture resumes. Stop. Record the time from the control readback to Pause and separately from unmute to Resume. Compare Pause to the approximate 0.5 s detection target. Resume adds the settle delay and attendance verification.
2. **Input volume.** With mute flag 0, Start another Default recording. Run `"$control" volume 0` on macOS or `& $control console volume 0` on Windows. Verify the OS readback shows zero, the recorder pauses, and the policy observation says **The macOS input volume is 0.** or **The Windows input volume is 0.** Then set `volume 0.01` or the lowest reliably nonzero step. Verify a positive readback and automatic resume. Restore the original positive gain after the test. Repeat mute using the platform's physical mic key and an external mic's button, when available. Record whether the control changes either native property. If both stay unchanged, record that the control is invisible to this adapter.
3. **Manual inhibit, Stop and consent.** While muted, select **Keep paused**. Clear the OS mute. Expect capture to stay paused until explicit **Resume** and fresh attendance verification. In a new run, Stop while muted, then unmute. Expect the same session to remain ended. In a fresh meeting, select **Withdraw recording consent** while muted, then unmute. Expect capture to stay off and Start to be unavailable for the withdrawn attendance.
4. **Route change and rebinding.** While recording from System default, change the default input in macOS **System Settings → Sound → Input** or Windows **Control Panel → Sound → Recording**, then switch it back. Expect the check to remain unknown for this session even after returning to the original input. If the stream continues, expect Default to keep recording. If it ends, expect a terminal device error and saved chunks to remain available. Select the second input as default, Stop if needed and explicitly Start again. Confirm the new helper observes the second input's properties. Repeat with an unplug of the bound removable input. Start on an explicitly named input and confirm the system check stays unknown. On Windows, if Chromium offers **Communications**, configure a separate default communications endpoint in the Recording control panel. Select it, mute the console default and confirm it does not trigger a pause. Mute the communications input and expect a pause.
5. **Helper failure.** In a dedicated Default test session with an unmuted input, terminate only the native helper process. In the launch terminal on macOS, identify the child with `pgrep -P "$desktop_pid" -f 'tracemate-macos-mute$'` and send that PID `kill -TERM <helper-pid>`. On Windows, run `Get-CimInstance Win32_Process -Filter "Name = 'tracemate-windows-mute.exe'" | Where-Object ParentProcessId -eq $desktop.Id` and pass the matching ProcessId to `Stop-Process -Id <helper-pid>`. If you use a second terminal, substitute the printed main PID for `$desktop_pid` or `$desktop.Id`. Expect the check to become unknown without restarting the helper in that session. Stop and Start again. Expect a new helper and a fresh observation.
6. **Retired ([ADR 042](decisions/042-default-mute-only.md)).** **Strict and permissions.** Quit and launch with `TRACEMATE_RECORDER_MUTE_MODE=strict` using the same platform command. Start on System default with a known mute, then clear it. Expect a detected mute followed by an unavailable pause with zero captured samples because the production app has no conferencing observation. Repeat with zero gain and with the helper terminated from the paused session. The recorder must remain paused. In a separate session deny microphone access in macOS **Privacy & Security → Microphone** or Windows **Privacy & security → Microphone** (desktop apps). Expect no new microphone capture. If the platform ends the stream, expect saved chunks to remain available. Restore OS permissions after the check.
7. **Authorization recovery.** Relaunch Default against the controlled loopback proxy described below. Speak a before marker and type `reset` in the proxy terminal. At its reset message, mute the input while the first retry is pending. Expect **Reconnecting**, a frozen captured timer and advancing elapsed time. After the verified retry, expect the recorder to stay paused while mute is present. Unmute, expect a later successful `resume` verification and speak an after marker. Stop and verify one session with the gap and no paused marker. Repeat in a fresh meeting, replacing unmute with withdrawal during reconnecting. Focus the app before the fault and use a second operator if needed. Expect a terminal stop even if an outstanding response arrives afterward.
8. **Inspect the actual files.** Follow the journal and FLAC verification below on each laptop. Restore the starting default input, mute, gain and permission settings. Keep identifiers, paths, recordings and journals in the disposable environment. Record the tested revision, mode, device, control type, expected versus observed behavior and timing alongside each case.

### Controlled attendance reset

Save this as `attendance-reset.mjs` in a temporary folder. Start it with `node attendance-reset.mjs 3000` while the disposable loopback API is running (use its actual port). Relaunch Electron with `TRACEMATE_API_URL=http://127.0.0.1:4313`. Type `reset` and press Enter only after recording has started. The proxy binds loopback, forwards requests to the local API, and never logs request headers or contents.

```js
import http from 'node:http';
import { createInterface } from 'node:readline';

const port = Number(process.argv[2] ?? '3000');
let fault = 'idle';
createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() === 'reset' && fault === 'idle') {
    fault = 'armed';
    console.log('Next attendance request will reset.');
  }
});

http
  .createServer((request, response) => {
    const attendance =
      request.method === 'GET' &&
      /^\/api\/v1\/meetings\/[^/]+\/participants\/me$/.test(request.url);
    if (attendance && fault === 'armed') {
      fault = 'retry';
      request.socket.destroy();
      console.log('Attendance socket reset.');
      return;
    }

    const forward = () => {
      const upstream = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: request.url,
          method: request.method,
          headers: request.headers,
        },
        (reply) => {
          response.writeHead(reply.statusCode, reply.headers);
          reply.pipe(response);
        },
      );
      upstream.on('error', () => response.destroy());
      response.on('close', () => upstream.destroy());
      request.pipe(upstream);
    };

    if (attendance && fault === 'retry') {
      fault = 'idle';
      setTimeout(forward, 900);
    } else {
      forward();
    }
  })
  .listen(4313, '127.0.0.1');
```

### Verify the journal and FLAC

1. Stop recording. Select **Open recording folder**. In the disposable profile open `recordings/v1/journal.sqlite` read-only. Run the queries below. Use the latest session for the uninterrupted mute-cycle run in step 1, or filter by the test session locally if you did several runs. Each expected pause and resume pair must have the same captured-sample count. This run starts muted, so its first pair has zero captured samples. The mid-recording pair must have a positive checkpoint. Pause precedes Resume in elapsed time. The chunk sequence starts at 0 and has no missing numbers. The offset of the first post-resume chunk exceeds the previous chunk's offset plus duration. The first pair may precede all chunks.

   ```sql
   PRAGMA integrity_check;
   SELECT sequence, event, reason, elapsed_ms, captured_samples, occurred_at
   FROM recording_events
   WHERE session_id = (SELECT id FROM recording_sessions ORDER BY opened_at DESC LIMIT 1)
   ORDER BY sequence;
   SELECT sequence, start_offset_ms, duration_ms, sample_count, relative_path, sha256, file_state
   FROM recording_chunks
   WHERE session_id = (SELECT id FROM recording_sessions ORDER BY opened_at DESC LIMIT 1)
   ORDER BY sequence;
   ```

   Expect `integrity_check = ok`, both pairs with reason `mute_detected`, and each saved chunk marked `available`. For the controlled reset, the recorded pause can be `authorization_unavailable` if that was the first reason at the boundary.

2. For each saved FLAC, use the path under the opened session folder or the journal's relative path under `recordings/v1`. Run `ffprobe -v error -select_streams a:0 -show_entries stream=codec_name,sample_rate,channels -of default=nw=1 <file.flac>`. Expect FLAC, 16000 Hz and one channel. Decode independently with `ffmpeg -v error -xerror -err_detect crccheck+explode -i <file.flac> -f s16le <scratch.pcm>`. Expect exit 0 and PCM byte length equal to twice the journal's sample count. Compare SHA-256 using `shasum -a 256 <file.flac>` on macOS or `Get-FileHash -Algorithm SHA256 <file.flac>` on Windows. Play the chunks in sequence and verify the before and after markers and the absence of the paused marker.

## Unknown mute notice and override (Task 2.14)

> **Superseded ([ADR 042](decisions/042-default-mute-only.md)).** The override and its tests (`mute-override-*.test.ts`, `recorder-override.test.ts`) are removed. The [notice tests](../apps/desktop/tests/unknown-mute-notice.test.tsx) now check that an unknown check keeps recording with a polite status that names it, offers no button and shows nothing while a mute, missing consent or Stop holds. Steps 1 to 6 below are retired; step 7, without the variable, is the current behaviour. This section records Task 2.14.

**ADR 042 verification, 2026-12-23 (Windows 11, uncommitted DOC-02 working tree on `a6d6d17`).**

- `npm test`: 127 files, 2,200 passed, 4 skipped.
- `npm run test:db` on a disposable PostgreSQL: 15 files, 337 passed. The four audio-volume files skip on Windows. In a `node:24-bookworm` container with FFmpeg and FLAC they passed 126 of 126, including the legacy `strict` session test. An earlier container run without FFmpeg failed the same 23 tests on this tree and on `a6d6d17`.
- The built app ran against a disposable acceptance stack with Chromium's synthetic microphone:
  - The [Electron smoke](../scripts/acceptance/electron-smoke.mjs) passed. It produced two sealed sessions, and the journal had no override rows.
  - With **Microsoft Teams** selected, recording continued after the start-up grace. The polite status notice named the missing meeting app check and had no button. The page had no Strict, Default mode, Compatibility or record anyway text, and `requestUnknownOverride` was undefined. At 360 px the notice fit the width. After **Privacy stop** the recorder stayed idle with no notice until **Record again**. The Host panel row showed no mode.
- Not run: a physical OS mute in this build, macOS and the dev Zoom checks.

**Automated checks** run in `npm test` with fakes and fake timers. They are code-path evidence for the policy and not platform evidence. [Evaluator matrix](https://github.com/Meeting-Trace-b013/TraceMate/blob/a6d6d17/apps/desktop/tests/mute-override-policy.test.ts): every mode, consent, manual control and mute state with and without an override. The override never removes a muted, consent, manual Pause or Stop blocker, and Default ignores it. [Controller lifecycle](https://github.com/Meeting-Trace-b013/TraceMate/blob/a6d6d17/apps/desktop/tests/mute-override-controller.test.ts): scope, every end condition, a new unknown check, a mode switch in both directions, no restore after a mute or consent change, and the 3,000 ms "still checking" window at startup. [IPC and preload](https://github.com/Meeting-Trace-b013/TraceMate/blob/a6d6d17/apps/desktop/tests/mute-override-ipc.test.ts): untrusted frames and subframes, malformed, wrong-session, finished-session and replayed requests, and the refusals above. [Recorder](https://github.com/Meeting-Trace-b013/TraceMate/blob/a6d6d17/apps/desktop/tests/recorder-override.test.ts): with scripted detectors and tone markers, Strict pauses on unknown and refuses audio, the override resumes only after a fresh `resume` authorization with generation 2, old-generation audio is refused, a mute pauses again at once and the journal holds the override and pause edges and no control text. [Journal](../apps/desktop/tests/recording-database.test.ts): the v3 upgrade keeps every row, and the override table constrains events and end reasons. [Notice](../apps/desktop/tests/unknown-mute-notice.test.tsx): content for Strict unknown, checking, override active and Default, roles, buttons and the absence of control text. The shared [conformance suite](../apps/desktop/tests/mute/detector-conformance.ts) and the Task 2.7 to 2.13.3 tests run unchanged.

**Local verification instead of CI.** Hosted GitHub Actions minutes were exhausted for this task, so a run that fails to start is an external limit and not a code failure, and it is never reported as passed. The same commands as `.github/workflows/ci.yml` ran locally on Windows: `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test` and `npm run build`. The PR description records each exit code, test count and the final commit. `npm run test:db` is not needed because no API, database, contract or shared package changed. The workflow has no desktop packaging or Electron smoke job.

**Retired ([ADR 042](decisions/042-default-mute-only.md)).** **Manual Windows acceptance** (Strict, real microphone, no conferencing detector, so the missing conferencing check is the unknown):

1. In PowerShell run `$env:TRACEMATE_RECORDER_MUTE_MODE = "strict"; npm run dev:desktop`. Sign in, join a meeting, grant consent, enable the microphone and select **Start recording**.
2. Expected: a short **Checking whether your microphone is muted** line may appear for under 3 seconds with no warning. Then a notice says **Recording is paused: TraceMate cannot tell if you are muted**, lists the meeting app check as not available, and offers **I'm unmuted, record anyway** and **Stay paused**. The status reads **Recording paused**. No chunks are saved while paused.
3. Select **I'm unmuted, record anyway**. Expected: the status returns to **Recording** after the fresh consent check, the notice becomes **Override on** with **End override**, focus lands on **End override**, and chunks start saving again.
4. Mute the microphone in Windows Sound settings. Expected: recording pauses at once with **Smart Mute found your microphone muted** (**Smart Mute detected a muted microphone** before FE-07), the override ends and no override button appears while muted. Unmute: recording stays paused and the notice returns, because the override ended.
5. Repeat step 3, then select **End override**, then use **Pause**, **Resume**, **Stop recording** and a restart of the app. Expected: each ends the override, Strict pauses again and a restarted app starts with no override.
6. Stop the recording, close the app and inspect the journal with `node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true});console.log(db.prepare('SELECT event,mode,checks,end_reason FROM recording_overrides ORDER BY session_id,sequence').all())" "$env:APPDATA\TraceMate\recordings\v1\journal.sqlite"` (adjust the user data path). Expected: a start and an end row per override, with detector IDs, bases and end reasons and no control text.
7. Start with `$env:TRACEMATE_RECORDER_MUTE_MODE = "default"`. Expected: recording continues and the notice **Recording continues while some checks are unavailable** names the unknown checks. No override button appears.

Record the Windows version, microphone, app revision and result for each step. **Not verified in this task:** macOS hardware, a screen reader, real Zoom, Teams or Discord apps, Arabic copy and right-to-left layout (the app has no localization), and hosted CI.

## Browser extension (Task 2.15)

**Automated checks** run in `npm test` with fixtures and fakes. They need no browser, no Google account and no network beyond loopback.

| Area                | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Labels              | [labels.test.ts](../apps/browser-extension/tests/labels.test.ts): every English and Arabic phrase in the table in both directions, "mute" never matching inside "unmute", generic phrases needing the microphone shortcut, the Ctrl + D hint in an unlisted language, Arabic presentation forms, diacritics, tatweel and bidi marks, and hint splitting.                                                                                                                                                           |
| Meet page reading   | [detect.test.ts](../apps/browser-extension/tests/detect.test.ts) on the [synthetic fixtures](../apps/browser-extension/tests/fixtures/README.md) with happy-dom: muted and unmuted in both languages with the exact button text, Mute all, participant and host controls ignored, the camera toggle ignored, pre-join and unrelated pages not in a call, hidden copies skipped, agreeing duplicates accepted, conflicting and attribute-disagreeing pages ambiguous, the 200-character cap and no other page text. |
| Watcher             | [watcher.test.ts](../apps/browser-extension/tests/watcher.test.ts) with fake timers: debounce, send on change, heartbeat, poll fallback and stop.                                                                                                                                                                                                                                                                                                                                                                  |
| Service worker      | [forwarder.test.ts](../apps/browser-extension/tests/forwarder.test.ts): sender checks for content scripts and popup, pairing code parsing, request shape and status mapping, tab close.                                                                                                                                                                                                                                                                                                                            |
| Manifest and build  | [manifest.test.ts](../apps/browser-extension/tests/manifest.test.ts): minimal permissions, Meet-only content script, no remote code or external messaging, and the manifest key matching the development ID.                                                                                                                                                                                                                                                                                                       |
| Local link          | [extension-link.test.ts](../apps/desktop/tests/extension-link.test.ts) over real HTTP: every refusal in [ADR 026](decisions/026-browser-extension-link.md#link-checks), loopback-only binding, configuration parsing, and log events that never contain the token, control text or body. [extension-token.test.ts](../apps/desktop/tests/extension-token.test.ts): creation, reuse, corrupt files, file mode.                                                                                                      |
| Detector and policy | [browser-extension-detector.test.ts](../apps/desktop/tests/browser-extension-detector.test.ts): the shared conformance suite, every tracker state, tab and presence timeouts, a silent tab, several tabs, link failure, and the policy with the browser check: a Meet mute pauses, an unknown or disconnected tab keeps recording and is disclosed.                                                                                                                                                                |
| Journal and IPC     | [recorder-browser-extension.test.ts](../apps/desktop/tests/recorder-browser-extension.test.ts): pause and resume reasons in SQLite and no control text in any table. [browser-extension-ipc.test.ts](../apps/desktop/tests/browser-extension-ipc.test.ts): sender validation, the clipboard copy and clear, and the preload methods. [recording-authorization.test.ts](../apps/desktop/tests/recording-authorization.test.ts): the participant's conferencing app.                                                 |
| End to end in Node  | [browser-extension-e2e.test.ts](../apps/desktop/tests/browser-extension-e2e.test.ts): the real link, token file and extension forwarder pair, report unmuted and muted, pause within 500 ms, refuse a forged and a replayed request, become unknown on tab close and keep the token across restarts.                                                                                                                                                                                                               |
| Renderer            | [browser-extension-panel.test.tsx](../apps/desktop/tests/browser-extension-panel.test.tsx) with happy-dom: status text, copy through main, the confirmation expiry, errors, Meet-only display and the status hook. [mute-checks.test.tsx](../apps/desktop/tests/mute-checks.test.tsx): states, reasons, isolated button text and the shortcut hint.                                                                                                                                                                |

The repository has no Playwright or browser runner, so the optional browser test is replaced by the live run below and listed in the [Task 3.10 hand-off](decisions/026-browser-extension-link.md#task-310-hand-off). Changes under `apps/browser-extension/` run only Linux verification in CI.

**Local verification instead of CI.** Hosted GitHub Actions currently fails before any step runs, so the same commands as `.github/workflows/ci.yml` ran locally on Windows: `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test` and `npm run build`. The PR records each result. `npm run test:db` is not needed because no API, database, contract or shared package changed.

### Live browser run on Windows (2026-12-10)

| Item      | Value                                                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OS        | Windows 10 Pro 22H2, build 19045.6466, 125% display scale                                                                                                           |
| Browsers  | Chrome 158.0.8127.108 and Edge 158.0.4370.61, each in a new throwaway profile                                                                                       |
| Extension | 0.1.0 unpacked from `apps/browser-extension/dist`, ID `afjhkjapjeflbcfoeenlphbccleeloph`                                                                            |
| Desktop   | The Task 2.15 branch on Electron 45.6.0, isolated user data folder, Chromium's fake audio input (no real microphone audio), Windows system microphone check unmuted |
| Server    | Local API and PostgreSQL 17.12 in Docker, a synthetic account, project and live meeting                                                                             |
| Meet page | A local HTTPS page with the fixture structure, served as `meet.google.com` inside the test profile only. A live Google Meet call was not available.                 |

A script loaded the extension through the browser's DevTools pipe, mapped `meet.google.com` to the local page with a pinned test certificate, and toggled the microphone button's `aria-label` and `data-is-muted` the way Meet does. Pairing used the real **Copy pairing code** button and the toolbar popup. The desktop app was driven and captured through an isolated DevTools port. The token stayed in memory and was never printed or written.

| Step                                                             | Chrome 158                                                                                                                | Edge 158                    |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Load unpacked, ID matches the development ID                     | Yes                                                                                                                       | Yes                         |
| Copy pairing code, paste in the popup                            | Popup: **Connected to TraceMate on this computer.** Code field cleared. App: **Extension connected**                      | Same                        |
| Join the call, Strict, unmuted                                   | Recording. Check **Unmuted**, button text `Turn off microphone (ctrl + d)`                                                | Same                        |
| Toggle mute, English (Strict), pause delay                       | 26, 120, 120, 124, 118 ms. Button text `Turn on microphone (ctrl + d)`, status **Smart Mute detected a muted microphone** | 121, 121, 121 ms            |
| Toggle mute, Arabic (Strict), pause delay                        | 42, 123, 127, 126, 119 ms. Button text `إيقاف الميكروفون (ctrl + d)` when unmuted                                         | 118, 128, 122 ms            |
| Toggle mute, English (Default), pause delay                      | 136, 125, 133 ms                                                                                                          | 135, 123, 136 ms            |
| Resume after unmute, all runs                                    | 454–504 ms (includes the 250 ms settle)                                                                                   | 443–501 ms                  |
| Close the Meet tab, Strict                                       | Paused in 15 ms, check **Unknown**: no Google Meet tab is reporting, Strict notice with the override                      | Paused in 34 ms             |
| Close the Meet tab, Default                                      | Kept recording, **Recording continues while some checks are unavailable** names the browser check                         | Same                        |
| Remove the extension during a call, Strict                       | Paused in 5.28 s: **Google Meet stopped reporting**, panel **Extension not connected**                                    | Paused in 5.09 s, same text |
| Forged JSON fetch from the Meet page and from another HTTPS page | Blocked by the browser: the link refused the preflight with 403                                                           | Same                        |
| Forged `no-cors` fetch from another HTTPS page                   | Opaque response. The link refused it with 403 `origin`                                                                    | Same                        |

Direct requests with forged headers, as a local process could send them: web origin with the right token 403, extension origin without a token 401, wrong token 401, unknown extension ID 403, malformed body 400, 5,000-byte body 413, stale `sentAt` 409, a valid hello 204 and its replay 409. With diagnostics on, the app log held only reason codes. A search of every app log and of the recordings folder (`journal.sqlite` with 255 pause and resume events tagged `mute_detected` or `mute_unavailable`, and the FLAC chunks) found no token and no control text.

**Visual checks.** Before and after screenshots of the Meet recording panel at the default 900 × 640 window (887 × 578 content) and the 360 × 440 minimum (347 × 378 content), and the new sections at 200% CSS zoom with no horizontal overflow. Keyboard: Tab reaches **Copy pairing code** with a visible focus ring, and Enter copies and shows the confirmation. Arabic button text is isolated and its `(ctrl + d)` hint stays on one line at the minimum width. A screen reader pass was not run. The screenshots and observations are in [Google Meet browser check evidence](design/browser-extension/README.md).

### Manual acceptance with a live Google Meet call

Run on Windows and macOS, in Chrome and Edge, with a Google account that can host a meeting and a second participant.

1. Build with `npm run build -w @tracemate/browser-extension`. Open `chrome://extensions` or `edge://extensions`, turn on developer mode, choose **Load unpacked** and select `apps/browser-extension/dist`. Expected: the ID is `afjhkjapjeflbcfoeenlphbccleeloph`.
2. Start TraceMate with `TRACEMATE_EXTENSION_DIAGNOSTICS=1`. Join a live TraceMate meeting, choose **Google Meet**, agree to recording and select **Copy pairing code**. Paste it into the extension popup within one minute. Expected: the popup says **Connected to TraceMate on this computer.** and the app says **Extension connected**.
3. Join the Meet call in that browser, enable the microphone in TraceMate and start recording. Expected: **Mute checks** shows **Google Meet in the browser** as **Unmuted** with Meet's button text.
4. Mute and unmute in Meet with the button and with Ctrl+D. Expected: recording pauses within about half a second with **Smart Mute found your microphone muted (Google Meet in the browser)** (**Smart Mute detected a muted microphone** before FE-07) and resumes after unmute. The button text changes with the state.
5. As the host, use **Mute everyone** or mute the other participant. Expected: the check does not change.
6. Close the Meet tab, then reopen it and disable the extension in the extensions page. Expected: each time the check becomes **Unknown**, recording continues and the notice names the Google Meet check (ADR 042).
7. On any other HTTPS page, run `fetch('http://127.0.0.1:47615/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })` in the developer console. Expected: the request fails, the app log shows `rejected` with `preflight`, and recording state does not change.
8. Switch Meet to Arabic in the Google account language settings and repeat steps 3 and 4. Expected: the same behavior with the Arabic button text shown in the check.
9. **Retired ([ADR 042](decisions/042-default-mute-only.md)).** The comparison with Default is gone: steps 4 and 6 already show the only behaviour.

Record the OS, browser, extension and TraceMate commit and the result of each step, then update the [ADR 002 cells](decisions/002-mute-observations.md#required-platform-coverage). **Not run in this task:** a live Google Meet call (steps 3–9 with real Meet and the host step), macOS, a screen reader and hosted CI.

## Upload queue (Task 3.6)

[ADR 027](decisions/027-upload-queue.md) records the design. Status: **implemented, verified locally on Windows. Not verified** on macOS hardware, in the two-laptop run (Task 3.18), through a stable tunnel, with a screen reader or in hosted CI.

### Automated checks

All run in `npm test` with fake timers, real file I/O and a real SQLite journal. A fake API follows the intake rules of [ADR 018](decisions/018-audio-chunk-intake.md). Nothing uses the microphone, a model or the network.

| File                                                                               | Tests | Covers                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [upload-retry-policy.test.ts](../apps/desktop/tests/upload-retry-policy.test.ts)   | 39    | Backoff range, cap and jitter, `Retry-After` seconds and dates, stall threshold, and the class of every status and error code.                                                                                                                                                                                                                                                 |
| [upload-journal.test.ts](../apps/desktop/tests/upload-journal.test.ts)             | 13    | Schema v5 upgrade from v4 and from the Task 2.10 v1 fixture with every row kept, table constraints, queue order across sessions, verified reads, one receipt, and consent holds.                                                                                                                                                                                               |
| [upload-manager.test.ts](../apps/desktop/tests/upload-manager.test.ts)             | 70    | Session opening and its persisted key, raw bytes and headers, every response class, bounded timing retries, ordering and one in flight, missing and corrupt files, consent gates and holds, offline withdrawal and its retry after a 429 or an exception, sign-out and account switch, origin scope, restart, crash after commit, second session mapping, stall and Retry now. |
| [upload-transport.test.ts](../apps/desktop/tests/upload-transport.test.ts)         | 8     | The exact bytes and headers over a real local HTTP server, extra headers that cannot replace the token, `Retry-After`, the API error code and a refused redirect.                                                                                                                                                                                                              |
| [upload-recorder.test.ts](../apps/desktop/tests/upload-recorder.test.ts)           | 3     | The real recorder and queue together: capture continues through an outage, uploads happen during the meeting, and an Interrupted session uploads after a restart without capture starting.                                                                                                                                                                                     |
| [upload-ipc.test.ts](../apps/desktop/tests/upload-ipc.test.ts)                     | 6     | Trusted senders, exact fields, and counts and reason codes only (no path, token, header or audio) through the preload bridge.                                                                                                                                                                                                                                                  |
| [upload-status-panel.test.tsx](../apps/desktop/tests/upload-status-panel.test.tsx) | 31    | Counts, every reason with its next step, accessible names, live regions, logical CSS and right-to-left rendering.                                                                                                                                                                                                                                                              |

The tests that changed with the schema (`recording-database`, `recording-store`, `account-ipc`) lost only their v4-only assertions (`user_version: 4`, the channel list and the session columns). The reason is the intentional move to schema v5.

### Local verification instead of CI

Hosted GitHub Actions minutes were exhausted, so a run that fails to start is an external limit and is never reported as passed. The same commands as `.github/workflows/ci.yml` ran locally on Windows 11 with Node 24. The PR description records the exit code and counts for the final commit. `npm run test:db` is not needed because no API, database, contract or shared package changed. Baseline for comparison: `dev` runs 1,098 tests with 3 skipped. This task adds 170 (1,268 passed, 3 skipped, 73 files).

The unrelated browser-extension test `stops observing, polling and sending when stopped` failed in 2 of the first 4 full runs on this branch. Watchers from earlier tests kept observing `document.body` and reported into the next test's array when happy-dom delivered their mutations late. The test teardown now stops every watcher it started, and the full suite then passed 7 times in a row.

### Real API on Windows (2026-12-10)

The real `UploadManager`, journal and HTTP transport ran against the real intake route and PostgreSQL 17 (Docker, host port 5433) with synthetic FLAC chunks and a real consent grant. The API ran in its production Linux image built from the same tree, because its audio storage checks `process.getuid()` and file modes and cannot run natively on Windows. **15 of 15 checks passed:**

- Three chunks stored once each, in order, with the server's SHA-256 equal to the local file's, and one open session for the participant.
- A replay of a stored chunk returned 200 and added no row. Different bytes for a stored sequence returned 409.
- With the API stopped, two chunks waited (status `offline`, none lost). After it returned, they arrived in order with no duplicate. The server's receive order was 0 to 4.
- A new manager on the same journal after a restart showed five uploaded, none waiting, and sent nothing again.
- After a real withdrawal, the server refused a chunk with 403. The manager sent one request for a new chunk, got that 403, blocked the session without retry and stored no audio. The log held no token or `Bearer` value.

The script was a one-off local run and is not part of the repository. The manual steps below reproduce the same behavior through the app.

### Desktop package smoke

`npm run test:package -w @tracemate/desktop` runs the packaged ASAR on Windows x64 and asserts schema v5 with empty upload tables. It passed after the expected version changed from 4 to 5.

### Manual Windows acceptance

**Prerequisites.** Windows 10 or 11, a microphone, Docker Desktop running, FFmpeg not required locally, `npm ci` done. Use a disposable account and synthetic speech. The API runs in Docker because its audio storage cannot run natively on Windows. Run every command in PowerShell from the repository root.

1. Start the API in the disposable development stack, then start the desktop app against it. Use a 5-second chunk so uploads show quickly.

   ```powershell
   npm run deploy:quick -- up
   $env:TRACEMATE_API_URL = "http://127.0.0.1:3227"
   $env:TRACEMATE_RECORDER_CHUNK_MS = "5000"
   npm run dev -w @tracemate/desktop
   ```

   Port 3227 is the default. Use the `API_PORT` in `infra/.env.quick` if you changed it.

2. In the app, follow steps 1 to 6 of the [sign-in and join check](#desktop-sign-in-and-join-manual-check) until you have joined a live meeting and granted consent. Press **Start** and speak for about 30 seconds.
   **Expect:** the saved count rises every 5 seconds and the uploaded count follows within a second or two. Waiting stays near zero.

3. Simulate network loss while recording. In a second PowerShell window:

   ```powershell
   docker stop tracemate-quick-dev-api-1
   ```

   Keep speaking for 15 to 20 seconds.
   **Expect:** recording continues and the timer keeps running. Saved rises, uploaded stays, **waiting grows**, and the panel says uploads are waiting for the connection.

4. Restore the API.

   ```powershell
   docker start tracemate-quick-dev-api-1
   ```

   **Expect:** within about a minute (or at once after **Retry now**) waiting falls to zero and uploaded equals saved.

5. Check the stored chunks, in order, with no duplicates:

   ```powershell
   docker exec tracemate-quick-dev-postgres-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT sequence, duration_ms, byte_length, received_at FROM audio_chunks ORDER BY received_at, sequence"'
   ```

   **Expect:** one row per sequence, sequences 0, 1, 2 and so on with no gap, and `received_at` increasing with the sequence.

6. Force-kill the app while uploads are waiting. Stop the API again, speak for about 10 seconds, then in the second window:

   ```powershell
   docker stop tracemate-quick-dev-api-1
   Stop-Process -Name electron -Force
   docker start tracemate-quick-dev-api-1
   ```

   Relaunch with the same `npm run dev -w @tracemate/desktop` command and sign in if asked.
   **Expect:** the session shows as Interrupted and **the microphone does not start** (the level meter stays idle and the timer is stopped). The waiting chunks upload in order. Run the step 5 query again: no gaps and no repeated sequence.

7. Withdraw consent while offline. Join and start again, stop the API (`docker stop tracemate-quick-dev-api-1`), speak for 5 seconds, then withdraw consent in the app.
   **Expect:** recording stops at once, the panel shows a consent change waiting to reach the server, and nothing is sent. Start the API. The withdrawal reaches the server first, and no later chunk is stored. Check:

   ```powershell
   docker exec tracemate-quick-dev-postgres-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT decision, recorded_at FROM consent_records ORDER BY recorded_at DESC LIMIT 3"'
   docker exec tracemate-quick-dev-postgres-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT max(received_at) FROM audio_chunks"'
   ```

   **Expect:** the newest decision is `withdrawn` and the newest `received_at` is earlier than its `recorded_at`.

8. Stop the stack: `npm run deploy:quick -- down`.

Record the Windows version, microphone, app commit and each result. **Not run in this task:** the [Electron visual verification](design/VISUAL_VERIFICATION.md) of the upload status block (before and after screenshots at 900 × 640 and 360 × 440, a keyboard-only pass and 200% zoom), because it needs an interactive signed-in session with a live meeting, consent and a running microphone that could not be driven from the command line here. The block is covered by 31 component tests (labels, live regions, logical CSS and right-to-left rendering) and is still to be reviewed on screen. Also not run: steps 2 to 8 through the packaged app on a physical microphone (the same behavior is covered by the real-API run above and the automated checks), macOS, a screen reader and hosted CI. These steps are the Windows part of the [two-laptop protocol](development/TWO_LAPTOP_ACCEPTANCE.md) for Task 3.18.

## Recorder presence (Task 3.3)

[ADR 028](decisions/028-recorder-presence.md) records the design. Status: **implemented. Verified by automated tests, by PowerShell steps against a real API and by the desktop table in step 6, all on one Windows laptop. Not verified** with a real recorder in the leader panel (Task 3.8 ran it only against synthetic heartbeats), the connection-loss check, two laptops, macOS or hosted CI.

### Automated checks

| File                                                                                     | Tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [presence.integration.ts](../apps/api/tests/presence.integration.ts) (`npm run test:db`) | 13    | Live HTTP on disposable PostgreSQL: the report is stored and the owner and leader see it, idle and each of the five pause reasons, 19 malformed bodies (including a paused report without a reason, extra fields such as button text and a client time, wrong types), 415 and 413, replay and eight parallel reports, an older report ignored, No signal at 20 s with a fake clock (19.999 s and exactly 20 s live, 20.001 s silent, recovery on the next report), 401, outsider 404, not joined 404, pending, declined and withdrawn 403, meeting ended or never started, a member and a reviewer cannot list, a member reads only their own, no change to consent, session and chunk rows, the table checks, and a restart. |
| [presence-reporter.test.ts](../apps/desktop/tests/presence-reporter.test.ts)             | 37    | Fake timers: first report at once, then every 5 s from the previous start, immediate send on a status or reason change, none for count-only changes, the six-field request, every pause reason including `authorization_unavailable` sent as `permission_lost`, one request in flight and one follow-up, nothing queued across eight failed intervals for seven failure kinds, 401, 403, 404 and 409 handling, Stop with one last idle report, sign-out and account change, no token in logs.                                                                                                                                                                                                                                 |
| [presence-recorder.test.ts](../apps/desktop/tests/presence-recorder.test.ts)             | 6     | The real recorder and journal with the report failing (no network, timeout, 503, exception, never answering): the recorder stays `recording`, saves all 12 chunks in order and with the same hashes as a run with a working report.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [openapi.test.ts](../apps/api/tests/openapi.test.ts)                                     | +1    | A heartbeat with button text, a device label or a client time fails the schema. The operation is marked implemented.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Three existing tests changed with the intentional new migration and capability: the five migration-count assertions in `database.integration.ts` and one in `projects.integration.ts` moved from 6 to 7, and the capability matrix test in `projects.test.ts` gained `presence.reportOwn`. No assertion was weakened.

### Local verification instead of CI

Run on Windows 11 with Node 24, PostgreSQL 17 in Docker on host port 5433. `npm run lint`, `npm run typecheck`, `npm run format:check`, `npm test` (75 files, 1,312 passed, 3 skipped) and `npm run build` passed. `npm run test:db`: `database`, `projects`, `meetings` and `presence` passed (84 tests). `recordings.integration.ts` (19 tests) **was not run**: its audio storage needs Linux file ownership and FFmpeg and fails on Windows with "Audio storage requires a private directory" before reaching any presence code, so it can only run in a Linux container. Two runs of the existing `meetings` test "enforces all meeting roles" timed out at its default 5 s while another job used the CPU, and it passed alone and in the clean rerun.

### Manual Windows steps

Written for Windows PowerShell 5.1, and the API steps (2 to 5) ran as written on 2026-12-11 against an API on a scratch database. The maintainer ran the desktop table in step 6 on one Windows laptop on 2026-12-11 and reported that every row matched. The author did not run it, and the microphone model was not recorded. The connection-loss check in step 6 was not reported. Open each new PowerShell window in the repository root.

1. **Setup.** Use a separate database so cleanup is one command. In window 1:

   ```powershell
   $env:POSTGRES_PORT = "5433"
   $env:TEST_DATABASE_URL = "postgresql://tracemate:tracemate_local@127.0.0.1:5433/tracemate"
   npm run infra:up
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "CREATE DATABASE tracemate_presence"
   $env:DATABASE_URL = "postgresql://tracemate:tracemate_local@127.0.0.1:5433/tracemate_presence"
   npm run db:migrate
   docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_presence -c "\d recorder_presence"
   npm run dev:api
   ```

   **Expect:** `npm run db:migrate` prints `PostgreSQL migrations are up to date.`, the `\d` command lists the columns `participant_id`, `status`, `pause_reason`, `mute_mode`, `chunks_saved`, `chunks_uploaded`, `chunks_waiting` and `last_heartbeat_at` with five check constraints, and the API keeps running. The API serves `http://127.0.0.1:3000`. Leave window 1 open. The API has no audio storage on Windows, which presence does not need.

2. **Accounts, project, meeting and consent.** In window 2, define the helpers once, then create the data. `Call` prints the HTTP status and body of an error instead of stopping.

   ```powershell
   $Api = "http://127.0.0.1:3000"
   function Call($Method, $Path, $Token, $Body, $Key) {
     $headers = @{}
     if ($Token) { $headers["Authorization"] = "Bearer $Token" }
     if ($Key) { $headers["Idempotency-Key"] = $Key }
     $request = @{ Method = $Method; Uri = "$Api$Path"; Headers = $headers }
     if ($null -ne $Body) {
       if ($Body -is [string]) { $request.Body = $Body } else { $request.Body = ($Body | ConvertTo-Json -Compress) }
       $request.ContentType = "application/json"
     }
     try { Invoke-RestMethod @request }
     catch {
       $status = [int]$_.Exception.Response.StatusCode
       Write-Host "HTTP $status $($_.ErrorDetails.Message)" -ForegroundColor Yellow
     }
   }
   function NewKey { [guid]::NewGuid().ToString() }
   function Show {
     (Call GET "/api/v1/meetings/$M/participants" $LT).items | ForEach-Object {
       [pscustomobject]@{
         participant = $_.id.Substring(0, 8); consent = $_.consentState
         presence = $_.recorderPresence.status; pauseReason = $_.recorderPresence.pauseReason
         muteMode = $_.recorderPresence.muteMode; saved = $_.recorderPresence.chunksSaved
         uploaded = $_.recorderPresence.chunksUploaded; waiting = $_.recorderPresence.chunksWaiting
         lastHeartbeatAt = $_.recorderPresence.lastHeartbeatAt
       }
     } | Format-Table -AutoSize
   }
   ```

   ```powershell
   $stamp = Get-Date -Format "HHmmss"
   $pw = "Disposable presence password"
   foreach ($n in "leader", "starter", "member", "other", "outsider") {
     Call POST "/api/v1/auth/accounts" $null @{ email = "$n$stamp@example.test"; password = $pw; displayName = $n } | Out-Null
   }
   $LT = (Call POST "/api/v1/auth/sessions" $null @{ email = "leader$stamp@example.test"; password = $pw }).accessToken
   $ST = (Call POST "/api/v1/auth/sessions" $null @{ email = "starter$stamp@example.test"; password = $pw }).accessToken
   $MT = (Call POST "/api/v1/auth/sessions" $null @{ email = "member$stamp@example.test"; password = $pw }).accessToken
   $OT = (Call POST "/api/v1/auth/sessions" $null @{ email = "other$stamp@example.test"; password = $pw }).accessToken
   $XT = (Call POST "/api/v1/auth/sessions" $null @{ email = "outsider$stamp@example.test"; password = $pw }).accessToken
   $P = (Call POST "/api/v1/projects" $LT @{ name = "Presence check" } (NewKey)).id
   foreach ($n in "member", "other") {
     Call POST "/api/v1/projects/$P/members" $LT @{ email = "$n$stamp@example.test"; roleKey = "member" } (NewKey) | Out-Null
   }
   # Only a leader starts a meeting (FIX-05), so "starter" is added as the leader.
   Call POST "/api/v1/projects/$P/members" $LT @{ email = "starter$stamp@example.test"; roleKey = "leader" } (NewKey) | Out-Null
   $M = (Call POST "/api/v1/projects/$P/meetings" $LT @{ title = "Presence meeting"; startsAt = [DateTime]::UtcNow.ToString("o") } (NewKey)).id
   Call PATCH "/api/v1/meetings/$M" $ST @{ status = "in_progress" } | Format-List status
   $notice = (Call GET "/api/v1/meetings/$M/consent-notice" $MT).version
   $memberPart = Call PUT "/api/v1/meetings/$M/participants/me" $MT @{ conferenceApp = "zoom" }
   $otherPart = Call PUT "/api/v1/meetings/$M/participants/me" $OT @{ conferenceApp = "zoom" }
   Call POST "/api/v1/participants/$($memberPart.id)/consents" $MT @{ decision = "granted"; noticeVersion = $notice } (NewKey) | Format-List decision
   $Beat = "/api/v1/meetings/$M/participants/me/recording-presence"
   ```

   **Expect:** `status : in_progress` and `decision : granted`. The leader (the project owner) and the member have a token, `starter` holds the leader role and starts meetings (FIX-05), `other` has joined without consent (pending), and `outsider` is not in the project.

3. **Send heartbeats and read them as the leader.**

   ```powershell
   Show
   Call PUT $Beat $MT @{ status = "recording"; pauseReason = $null; muteMode = "default"; chunksSaved = 6; chunksUploaded = 4; chunksWaiting = 2 } | Format-List
   Show
   foreach ($reason in "mute_detected", "mute_unavailable", "manual", "device_interrupted", "permission_lost") {
     Call PUT $Beat $MT @{ status = "paused"; pauseReason = $reason; muteMode = "default"; chunksSaved = 7; chunksUploaded = 5; chunksWaiting = 2 } | Format-List status, pauseReason
     Show
   }
   Call PUT $Beat $MT @{ status = "idle"; pauseReason = $null; muteMode = "default"; chunksSaved = 7; chunksUploaded = 7; chunksWaiting = 0 } | Format-List status, muteMode
   ```

   **Expect:** the first `Show` lists two participants with an empty `presence` (never reported). After the recording report the reply shows `status : recording`, `pauseReason` empty, the three counts and a `lastHeartbeatAt` close to now, and `Show` lists `recording` for the member and nothing for `other`. Each paused call replies with the same reason you sent, and `Show` after it lists `paused` and that reason. The idle call replies `status : idle`, `muteMode : default`. A heartbeat with `muteMode = "strict"` is refused with 400 since ADR 042.

   Malformed reports:

   ```powershell
   Call PUT $Beat $MT @{ status = "paused"; pauseReason = $null; muteMode = "default"; chunksSaved = 1; chunksUploaded = 1; chunksWaiting = 0 }
   Call PUT $Beat $MT @{ status = "recording"; pauseReason = $null; muteMode = "default"; chunksSaved = 1; chunksUploaded = 1; chunksWaiting = 0; buttonText = "Unmute" }
   Call PUT $Beat $MT '{"status":'
   ```

   **Expect:** each prints `HTTP 400` with `"code":"invalid_input"`, and `Show` is unchanged.

4. **No signal after 20 seconds.**

   ```powershell
   Call PUT $Beat $MT @{ status = "recording"; pauseReason = $null; muteMode = "default"; chunksSaved = 8; chunksUploaded = 8; chunksWaiting = 0 } | Out-Null
   Show
   Start-Sleep -Seconds 21
   Show
   Call PUT $Beat $MT @{ status = "recording"; pauseReason = $null; muteMode = "default"; chunksSaved = 9; chunksUploaded = 9; chunksWaiting = 0 } | Out-Null
   Show
   ```

   **Expect:** the first `Show` lists `recording` (8, 8, 0). After 21 seconds the member's presence is `no_signal`, with empty `pauseReason`, the same counts (8, 8, 0) and the old `lastHeartbeatAt`. After the new report it is `recording` (9, 9, 0) with a new time.

5. **Negative cases.**

   ```powershell
   $idle = @{ status = "idle"; pauseReason = $null; muteMode = "default"; chunksSaved = 0; chunksUploaded = 0; chunksWaiting = 0 }
   Call PUT $Beat $OT $idle
   Call PUT $Beat $LT $idle
   Call PUT $Beat $XT $idle
   Call PUT $Beat $null $idle
   Call PUT $Beat $MT (@{ participantId = $otherPart.id } + $idle)
   Call GET "/api/v1/meetings/$M/participants" $MT
   Call GET "/api/v1/meetings/$M/participants" $XT
   (Call GET "/api/v1/meetings/$M/participants/me" $MT).participant.recorderPresence | Format-List status
   (Call GET "/api/v1/meetings/$M/participants/me" $OT).participant | Format-List consentState, recorderPresence
   Call PATCH "/api/v1/meetings/$M" $LT @{ status = "ended" } | Format-List status
   Call PUT $Beat $MT $idle
   ```

   **Expect**, in order: `HTTP 403 ... recording_consent_required` (`other` has not granted consent), `HTTP 404 ... participant_not_found` (the leader never joined), `HTTP 404 ... meeting_not_found` (the outsider), `HTTP 401` (no token), `HTTP 400 ... invalid_input` (a member cannot name another participant, and the route has no such field), `HTTP 403 ... forbidden` (a member cannot list the others), `HTTP 404 ... meeting_not_found` (the outsider cannot list), `status : recording` (a member reads their own presence), `consentState : pending` with empty `recorderPresence` (`other` reads only their own), `status : ended`, and `HTTP 409 ... meeting_not_live`.

6. **Desktop.** This step watches from PowerShell. The leader panel from Task 3.8 can replace the watcher ([Leader live status panel](#leader-live-status-panel-task-38)). In window 2, create a fresh meeting that nobody has joined, and start the watcher:

   ```powershell
   $M = (Call POST "/api/v1/projects/$P/meetings" $LT @{ title = "Desktop presence"; startsAt = [DateTime]::UtcNow.ToString("o") } (NewKey)).id
   Call PATCH "/api/v1/meetings/$M" $ST @{ status = "in_progress" } | Format-List status
   "member email: member$stamp@example.test   password: $pw"
   while ($true) { Clear-Host; Get-Date -Format T; Show; Start-Sleep -Seconds 2 }
   ```

   In window 3, build and start the member's desktop with its own profile. Start `other` the same way in window 4 with `$env:TRACEMATE_EXTENSION_PORT = "47616"` and a new profile when you want two participants. These commands follow the [two-laptop setup](development/TWO_LAPTOP_ACCEPTANCE.md).

   ```powershell
   $env:POSTGRES_PORT = "5433"
   npm run build -w @tracemate/desktop
   $profile = Join-Path $env:TEMP ("TraceMate-Presence-" + [guid]::NewGuid())
   Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
   $env:TRACEMATE_API_URL = "http://127.0.0.1:3000"
   $env:TRACEMATE_RECORDER_CHUNK_MS = "5000"
   $env:TRACEMATE_RECORDING_DIAGNOSTICS = "1"
   Start-Process .\node_modules\electron\dist\electron.exe -NoNewWindow -ArgumentList '.\apps\desktop', ('"--user-data-dir={0}"' -f $profile)
   ```

   In the app, sign in with the member email and password printed above, open **Presence check**, select **Join** on **Desktop presence**, choose an app, select **Join meeting** and **Agree to recording**, select **Enable microphone**, choose your microphone and select **Start recording**. Watch window 2 after each action:

   | Action in the desktop                                                      | Expect in the watcher (within about 5 s, usually at once)                                        |
   | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
   | Enable microphone                                                          | `idle`, `muteMode` default, counts 0                                                             |
   | Start recording and speak                                                  | `recording`, `saved` rises every 5 s. `waiting` rises too because this API has no audio storage  |
   | Pause                                                                      | **Paused · By participant** (Task 3.9; Task 3.8 showed Paused alone)                             |
   | Resume                                                                     | `recording`, no reason                                                                           |
   | In window 5: `& $control console mute` (see below), with recording running | `paused`, `pauseReason` mute_detected, within about a second                                     |
   | `& $control console unmute`                                                | `recording` again once the app resumes                                                           |
   | Stop recording                                                             | `idle` at once, then `no_signal` about 20 s later (reporting stops on Stop, so this is expected) |

   The mute helper for window 5 compiles from the repository:

   ```powershell
   $control = Join-Path $env:TEMP "windows-input-mute.exe"
   & "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" -nologo "-out:$control" apps\desktop\tests\native\windows-input-mute.cs
   ```

   You can also mute the microphone in **Settings → System → Sound → Input** or the classic **Recording** device properties. Unmute before continuing. Window 3 prints the app's log. `[presence]` lines appear for failures, and for each successful report because `TRACEMATE_RECORDING_DIAGNOSTICS=1` is set. They show no token, device name or button text.

   **Connection loss.** Wi-Fi does not affect an API on the same laptop (`127.0.0.1`), so stop the API (Ctrl+C in window 1) for 30 seconds while recording, then start it again with `npm run dev:api`. With the API on a leader's laptop, disable Wi-Fi on the member's laptop for 30 seconds instead. **Expect ([ADR 024](decisions/024-recording-lifecycle.md#offline-recording-fr-040-2026-12-25)):** the app shows **Recording offline** and goes on recording. No new chunk appears in the folder until the connection returns, and then all of them do. The watcher shows `no_signal` once the last report is 20 seconds old. After the API or Wi-Fi returns, the watcher shows `recording` again with no click. The automated recorder test, not this step, shows that a failing report alone never stops recording.

7. **Cleanup.** Stop the API (Ctrl+C in window 1) and the watcher (Ctrl+C in window 2), close the desktop windows, then remove the test database and profile.

   ```powershell
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "DROP DATABASE tracemate_presence WITH (FORCE)"
   Remove-Item -Recurse -Force $profile
   ```

   Nothing else changed. `npm run infra:down` stops PostgreSQL and Redis if you want them off.

Record the Windows version, microphone, commit and each result. **Not run or not reported:** the connection-loss check in step 6, the same steps on macOS, two laptops, a screen reader and hosted CI. The [Electron visual verification](design/VISUAL_VERIFICATION.md) does not apply, because no renderer screen changed.

## Leader live status panel (Task 3.8)

FEAT-07 retired this page on 2026-12-22. The [meeting panel](#meeting-panel-feat-07) replaces it, and the steps below record the page as it was checked.

[ADR 029](decisions/029-leader-live-status.md) records the design. Status: **implemented. Checked by automated tests and by one run of the built app on one Windows laptop against synthetic heartbeats. Not verified** with a second real recorder, two laptops, macOS, a screen reader or hosted CI.

### Automated checks

| File                                                                                                                                                                      | Tests         | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [live-status-poller.test.ts](../apps/desktop/tests/live-status-poller.test.ts)                                                                                            | 24            | Fake timers: loading at once, then rows and a read every 5 s from the previous start, one request in flight, a slow cycle delays the next, 3 s timeout aborts the request, stale on network, timeout, 429, 500, 503 and an unreadable body with one log line per class and recovery, stop on 401 (ends the sign-in), 403, 404, 409, an ended meeting, sign-out and unwatch, 123 participants over three pages, a failed later page keeps the old rows, a repeating cursor, the server status passed through, no token or user ID in snapshots or logs. |
| [live-status-model.test.ts](../apps/desktop/tests/live-status-model.test.ts)                                                                                              | 37            | Row mapping for recording, idle, No signal with last known counts, paused with each of the five reasons (kept in the model), null presence as Not reported yet, all four consent states, sorting, summary counts and the heartbeat-based waiting total, role gating, report age that never contradicts the server, and the strict participant validator.                                                                                                                                                                                               |
| [live-status-panel.test.tsx](https://github.com/Meeting-Trace-b013/TraceMate/blob/0cc82f6687f168040b45a1694fa2f020346c5aa1/apps/desktop/tests/live-status-panel.test.tsx) | 27            | Every column, Paused without its reason for each of the five reasons, summary above the table, the No signal tooltip and legend, a 24-row table in a labelled focusable region with one live region, stale with the last update time, each stopped state, the 403 role message, the Live status button for owner and leader only, watch and unwatch, the sign-out path, logical CSS.                                                                                                                                                                   |
| [live-status-ipc.test.ts](../apps/desktop/tests/live-status-ipc.test.ts)                                                                                                  | 5             | Watch takes exactly one meeting UUID, unwatch takes none, an untrusted sender, a subframe and a null frame are refused before the poller runs, rows reach trusted windows only, the preload passes the snapshot without the IPC event.                                                                                                                                                                                                                                                                                                                 |
| [upload-status-panel.test.tsx](../apps/desktop/tests/upload-status-panel.test.tsx)                                                                                        | +13           | Every reason code has what happened and a next step with no numbers, next steps for offline, signed out, withdrawn, timing, session conflict, missing consent reference and missing files, a stall, All uploaded, the last upload and next try times outside the live regions, None yet, and the renderer-visible fields.                                                                                                                                                                                                                              |
| [upload-journal.test.ts](../apps/desktop/tests/upload-journal.test.ts)                                                                                                    | +1            | `lastUploadedAt` is the latest receipt time.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [meetings](../apps/api/tests/meetings.integration.ts) and [presence](../apps/api/tests/presence.integration.ts) suites (`npm run test:db`)                                | +4 assertions | The participant list, the join response and own attendance carry the account display name, across both pages of a 51-participant list.                                                                                                                                                                                                                                                                                                                                                                                                                 |

Changed assertions, all for intentional behavior: `displayName` was added to three participant fixtures, `lastUploadedAt` and the two live status channels were added to the exact-field and channel allow-lists, an idle queue with every chunk uploaded now shows All uploaded instead of nothing, and the not-uploaded count now shows at zero. No assertion was weakened.

### Local verification instead of CI

Run on 2026-12-11 on Windows 11 Home (build 10.0.26200.9974) with Node 24. `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test` (79 files, 1,419 passed, 3 skipped) and `npm run build` passed. In the first full run the existing FFmpeg FLAC test in `packages/shared` timed out at 5.2 s while the machine was busy. It passed alone and in the clean full rerun. `npm run test:db` against the local PostgreSQL 17 container: `database`, `projects`, `meetings` and `presence` passed (84 tests). `recordings.integration.ts` (19 tests) failed at setup with "Audio storage requires a private directory", the Windows limitation recorded under [Recorder presence](#recorder-presence-task-33), so it was not exercised. A second `npm run test:db`, started straight after the full test and build run, timed out in 24 tests across all five files (5 s test and 10 s hook limits, no assertion failures). The four suites passed again on their own (84 tests). Hosted CI did not run.

### Manual Windows steps

Written for Windows PowerShell 5.1. They reuse the [recorder presence](#recorder-presence-task-33) setup. The `leader` account there is the project owner, which may open the panel. Open each new PowerShell window in the repository root.

1. **Setup.** Run steps 1 and 2 of [Recorder presence](#recorder-presence-task-33) (API, accounts, project, live meeting, member grant). Then run the first block of its step 6 in window 2 to create **Desktop presence**, but skip the `while` watcher: the panel replaces it.
2. **Leader app.** In window 3, start a desktop with its own profile and sign in with `leader$stamp@example.test` and `$pw`:

   ```powershell
   npm run build -w @tracemate/desktop
   $leaderProfile = Join-Path $env:TEMP ("TraceMate-Leader-" + [guid]::NewGuid())
   Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
   $env:TRACEMATE_API_URL = "http://127.0.0.1:3000"
   $env:TRACEMATE_EXTENSION_PORT = "47617"
   Start-Process .\node_modules\electron\dist\electron.exe -NoNewWindow -ArgumentList '.\apps\desktop', ('"--user-data-dir={0}"' -f $leaderProfile)
   ```

   Open **Presence check**. **Expect:** **Desktop presence** shows **Join** and **Live status**. Select **Live status**. **Expect:** "Nobody has joined this meeting yet" until someone joins.

3. **Member app.** Start the member's desktop in window 4 exactly as in step 6 of [Recorder presence](#recorder-presence-task-33), join **Desktop presence** and grant consent. To show a joined participant who has not recorded, join `other` from window 2 with `Call PUT "/api/v1/meetings/$M/participants/me" $OT @{ conferenceApp = "teams" }`. With no second app, step 3 and step 4 of Recorder presence send the same reports from PowerShell.

4. **Watch the panel** at 1280 × 720 or larger after each action in the member app:

   | Action                                                                             | Expect in the leader's Live status (within about 5 s)                                                                                                                        |
   | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Member joined and granted, nothing enabled; `other` joined                         | `member` and `other`: **Not reported yet**, counts —, Last report Never. Consent Granted and Pending                                                                         |
   | Enable microphone                                                                  | `member`: **Idle**, **Default mode** below it, 0 / 0 / 0                                                                                                                     |
   | Start recording and speak                                                          | **Recording**, saved rises every 5 s. Waiting rises too, because the Windows API has no audio storage                                                                        |
   | Pause                                                                              | **Paused**, no reason text (Task 3.9)                                                                                                                                        |
   | Resume                                                                             | **Recording**                                                                                                                                                                |
   | System mute (`& $control console mute`, see Recorder presence step 6), then unmute | **Paused · Muted** (Task 3.9), then **Recording**                                                                                                                            |
   | Stop recording                                                                     | **Idle** at once, then **No signal** about 20 s later with the counts marked **Last known**, and the tooltip "No report in 20 s"                                             |
   | Start again, then close the member app                                             | **No signal** about 20 s after closing                                                                                                                                       |
   | Stop the API for 30 s (Ctrl+C in window 1), then `npm run dev:api`                 | The panel keeps the rows and says "Cannot reach the server. Showing what was known at …" with **Last updated … (stale)**, then **Updated …** within 5 s of the API returning |
   | `Call PATCH "/api/v1/meetings/$M" $LT @{ status = "ended" }`                       | "This meeting has ended. Live status has stopped updating." and no further participant reads in the API log                                                                  |

   The count strip shows each state (the summary line before FE-07), and the summary shows **Waiting uploads across reporting laptops** with "From the latest heartbeats, not a final count".

5. **Member cannot see it.** Start a new live meeting from window 2 (the first block of Recorder presence step 6 again). In the leader app, select **Sign out** and sign in as `member$stamp@example.test`. **Expect:** the live meeting shows **Join** and no **Live status**.
6. **Upload counts moving.** Uploaded counts rise only against an API with audio storage, which the Windows dev API does not have. Run steps 3 and 4 against the [leader-hosted deployment](development/DEPLOYMENT.md) or the [two-laptop setup](development/TWO_LAPTOP_ACCEPTANCE.md). **Expect:** uploaded rises with saved. Disabling Wi-Fi on the member laptop makes waiting rise (and the member's own panel show **Offline** with a next step), and the counts drain after it returns. The member's upload panel shows **All uploaded** once waiting is 0.
7. **Cleanup.** Step 7 of [Recorder presence](#recorder-presence-task-33), and also `Remove-Item -Recurse -Force $leaderProfile`.

### What ran on 2026-12-11

On one Windows 11 Home laptop (build 10.0.26200.9974), the author ran the built app (`npm run build`) against the branch API on port 3100 and the local PostgreSQL container. A Node script, kept outside the repository, did the work of steps 1 to 3 through the same API routes: an owner, a leader, a member and 23 synthetic participants (one with an Arabic name), every consent state, and heartbeats every 5 seconds with recording, paused (manual and mute detected) and idle. Two participants stopped reporting to reach No signal, and five never reported. The leader app was driven through a local DevTools port. Results:

| Check                                                               | Result                                                                                                                                                                         |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Leader sees **Live status** on the live meeting                     | Pass (one button)                                                                                                                                                              |
| 23 rows with names, consent, app, mute mode, counts and last report | Pass. Recording, Paused, Idle, No signal "(last known)", Not reported yet "Never". The summary read 6 recording, 6 paused, 4 idle, 2 no signal, 5 not reported yet, waiting 54 |
| Paused shows no reason                                              | Pass                                                                                                                                                                           |
| 1280 × 720 (emulated content viewport)                              | All seven columns fit with no sideways scroll                                                                                                                                  |
| Default 900 × 640 window (887 × 578 content at 125 % scale)         | The last column scrolls inside the table region, which takes keyboard focus with a visible ring                                                                                |
| API stopped                                                         | Pass: rows kept, "Cannot reach the server. Showing what was known at …", "(stale)". One `[live-status]` log line, `network`, no token                                          |
| API restarted                                                       | Pass: Updated within one cycle                                                                                                                                                 |
| Meeting ended by the owner                                          | Pass: ended message. The API log shows one meeting read after the end and no further participant reads                                                                         |
| Member on a live meeting                                            | Pass: Join, no Live status                                                                                                                                                     |

**Not run:** a second app instance recording with a real microphone, system mute and Stop from a real recorder, closing a real member app, upload counts moving and going offline (step 6, needs audio storage), the member's richer upload panel in the running app (covered by automated tests only), 200 % zoom, a screen reader, two laptops, macOS and hosted CI.

### Pause reasons (Task 3.9)

[ADR 029](decisions/029-leader-live-status.md#pause-reason-task-39) records the labels. Status: **implemented. Checked by automated tests and by one Windows run with a real recorder. Not verified** for a microphone unplug, two laptops, macOS, a real screen reader or hosted CI.

**Automated.** [live-status-model.test.ts](../apps/desktop/tests/live-status-model.test.ts) (37 to 52) covers the label, summary word and hint for every `PauseReason`, that the words cover exactly the contract values, that "Muted" names no app or device, the `permission_lost` wording for `authorization_unavailable`, the Other reason fallback, a stale reason dropped from recording, idle and No signal rows, an unknown code mapped to `other`, the ordered breakdown without empty reasons, a validator that accepts a well-formed unknown code and still rejects a malformed one. [live-status-panel.test.tsx](https://github.com/Meeting-Trace-b013/TraceMate/blob/0cc82f6687f168040b45a1694fa2f020346c5aa1/apps/desktop/tests/live-status-panel.test.tsx) (27 to 37) renders "Paused · <reason>" with its hint for each reason and never the code, no reason next to Recording, Idle or No signal even when one is present, `RecorderStatus` ignoring a reason for every other status, Paused alone with no reason, an unknown code as Other reason and the summary "3 paused (2 muted, 1 by participant)". Replaced: the Task 3.8 test that each reason is **not** rendered, because Task 3.9 renders it; the validator test that rejected the unknown code `nap` now rejects a malformed code, because a newer API must not turn the panel stale.

**Local checks.** On 2026-12-11 on the same laptop with Node 24, `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm test` (79 files, 1,444 passed, 3 skipped) and `npm run build` passed. `npm run test:db` was not run: no API, database, contract or shared package code changed. Hosted CI did not run.

**Manual steps.** Use steps 1 to 4 of the panel section above with a real member app on the same laptop. **Retired ([ADR 042](decisions/042-default-mute-only.md)):** for Strict, start the member app with `$env:TRACEMATE_RECORDER_MUTE_MODE = "strict"` and select the named microphone, not **System default**.

| Action in the member app                                  | Expect in the leader's panel                                                                         |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Pause, then Resume                                        | **Paused · By participant**, then **Recording** with no reason                                       |
| Windows input mute on the default microphone, then unmute | **Paused · Muted**, then **Recording**                                                               |
| Strict, named microphone, Start recording                 | **Paused · Mute status unknown**                                                                     |
| Unplug a USB or headset microphone while recording        | **Idle**, then **No signal** (today's desktop ends the session; it never sends `device_interrupted`) |
| Pause, then close the member app                          | **Paused · By participant**, then **No signal** with no reason about 20 s later                      |
| Stop recording while paused in Strict                     | **Idle** with no reason                                                                              |

**What ran on 2026-12-11.** Windows 11 Home, build 10.0.26200.9974, built app against the branch API on port 3100 and the local PostgreSQL container. The member app recorded from the laptop's built-in Microphone Array (Realtek(R) Audio) and was driven through its DevTools port. Windows input mute was set and cleared on the default capture device through the Core Audio endpoint API and restored to unmuted afterwards. The leader app showed the panel. Recorded audio stayed in a throwaway profile that was deleted after the run.

| Check                                                                                             | Result                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Pause                                                                                             | Pass: **Paused · By participant** within one poll; summary "3 by participant"                                                                                                        |
| Resume                                                                                            | Pass: **Recording**, no reason                                                                                                                                                       |
| Windows input mute                                                                                | Pass: member "Smart Mute detected a muted microphone."; leader **Paused · Muted**                                                                                                    |
| Unmute                                                                                            | Pass: automatic resume; leader **Recording**, no reason                                                                                                                              |
| Pause, then the member app killed                                                                 | Pass: **Paused · By participant** until the last report aged, then **No signal**, "(last known)", no reason                                                                          |
| Strict with the named microphone                                                                  | Pass: member notice "Windows microphone cannot be read. Select System default…"; leader **Paused · Mute status unknown**, Mute mode Strict                                           |
| Stop while paused                                                                                 | Pass: **Idle**, no reason                                                                                                                                                            |
| Every reason at once, 24 rows, 1280 × 720 (emulated)                                              | Pass with synthetic heartbeats for the other 23 rows: all five labels, the long permission label wraps in two lines, no sideways scroll, legend lists only the reasons shown         |
| Unplug a microphone                                                                               | **Not run**: the laptop has only a built-in microphone array. From the code, a lost device ends the session, so expect Idle then No signal                                           |
| Windows "Let desktop apps access your microphone" set to off while recording, restored after 12 s | **No effect**: recording continued and the server saw no change. Windows appears to apply it only to new streams. Not a substitute for an unplug                                     |
| One consent check reset (ECONNRESET) by a local proxy, five times                                 | Server stored **paused · permission_lost** for 100 to 200 ms on 2 of 5 (read every 100 ms), member "Reconnecting", then Recording. The leader's 5 s poll never landed in that window |
| Consent check left unanswered by the proxy                                                        | Member **Recording interrupted** within about 3 s ("authorization check expired"); leader **Recording**, then **No signal**, never a reason                                          |
| 200 % zoom of a 1280 × 720 window (640 × 360 CSS at scale 2)                                      | Pass: no page-level sideways scroll; reasons wrap in the cell (the longest on five lines); the other columns scroll inside the focusable table region                                |
| Accessibility tree (Chrome DevTools Protocol, not a screen reader)                                | Pass: each paused cell exposes its visible text, for example "Paused · Muted", and the hint as its description; legend terms are named "Paused · Muted" and so on                    |

The proxy steps forward the member app through a local Node proxy, kept outside the repository, on port 3101. **Finding:** from today's desktop, `permission_lost` lasts only while one consent check is retried (well under a second), and a longer outage stops recording, so a leader will rarely see **Paused · Recording permission lost or can’t be verified**; they see No signal instead. The label is still correct when it does appear.

**Not run:** a microphone unplug and `device_interrupted` from a real recorder (shown only from synthetic heartbeats), `permission_lost` on the leader's panel from a real recorder (only on the server), a real screen reader, the two-laptop run, macOS and hosted CI. Uploaded stayed 0 because the Windows dev API has no audio storage, which Task 3.9 does not touch.

## Processing jobs and Finalize (Task 3.2)

[ADR 030](decisions/030-processing-jobs.md) records the design. Status: **part 1 implemented. Verified by automated tests and by the PowerShell steps below on one Windows laptop.** Not verified: any worker (none exists yet), a desktop that seals a manifest (the desktop did not call the sealing route then; see [Desktop manifest sealing](#desktop-manifest-sealing-unassigned)), two laptops, macOS and hosted CI. Part 2 (worker API, leases, reruns) is covered by [its own section](#private-worker-api-leases-and-reruns-task-32-part-2). Part 3 (the checked audio read) is covered by [its own section](#checked-audio-read-task-32-part-3).

### Automated checks

| File                                                                                                            | Tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [processing.integration.ts](../apps/api/tests/processing.integration.ts) (`test:db`)                            | 32    | Live HTTP on disposable PostgreSQL with seeded sessions and receipts: sealing (replay, conflict, count below the receipts, owner only, quarantine on withdrawal with nothing else changed), coverage (roles, missing, incomplete, complete, eligibility only after the end, declined, pending and withdrawn excluded and not named, gaps do not block, empty sealed session), Finalize (role matrix, key required, frozen snapshot and public shape, replay, new key 409, body refused, concurrent requests, not ended, 409 lists, nobody expected, withdrawn before excluded, withdrawal after freeze, a withdrawal racing the freeze, chunk after freeze, lock timeout 503 with Retry-After), job reads (member, outsider, other project, progress, failure, no internal field, latest), database guards (immutability, no job without a chunk, identity, one active job, bounded states and errors). |
| [processing.test.ts](../apps/api/tests/processing.test.ts)                                                      | 21    | Missing sequence ranges, the sealing body validation (ordered gaps of both kinds, clock samples), the capability roles, retryable lock errors and that the public job never carries internal fields.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [database.integration.ts](../apps/api/tests/database.integration.ts) (`test:db`)                                | +1    | Upgrade from the 0006 schema: an existing account is unchanged, the three new tables exist and the widened status check allows `finalized`. The migration count assertions moved from 7 to 8.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [openapi.test.ts](../apps/api/tests/openapi.test.ts) and [projects.test.ts](../apps/api/tests/projects.test.ts) | 0     | The six operations are marked implemented, and the capability matrix gained the three new capabilities.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Three existing tests changed with intentional behavior, and no assertion was weakened. The migration counts in `projects.integration.ts` moved from 7 to 8. The test "adopts a populated pre-binding Task 2.5 volume" in `recordings.integration.ts` inserted its legacy session with the current Drizzle table, which now also lists the manifest columns that exist only after migration 0007. It now inserts that row with SQL that names only the columns present at schema 0005, so it still tests the same upgrade. The capability matrix test gained the three capabilities.

### Local verification instead of CI

`npm run test:db` runs one file at a time since Task 3.2 part 1 (`fileParallelism: false` in `vitest.database.config.ts`). With the six files in parallel in the Linux container at default timeouts, three tests of the suites exceeded their 5-second timeouts on the verification laptop, with a different set on each run, including existing tests. Sequentially, at default timeouts, all 136 tests passed in three runs (two with the CLI flag, one with the committed config): 248 s, 233 s and 250 s. The slowest files were `processing` (about 75 to 79 s), `recordings` (45 to 50 s) and `projects` (35 to 40 s). Clean `origin/dev` (5 files, 103 tests) passed in 147 s and 138 s the same way. Total time is longer than a parallel run would be, in return for stable default timeouts.

Run on Windows 11 with Node 24 and PostgreSQL 17 in Docker on host port 5433. `npm run lint`, `npm run format:check`, `npm run typecheck` and `npm run build` passed. `npm test` passed (80 files, 1,465 tests passed, 3 skipped). On Windows, `database`, `projects`, `presence` and `processing` passed natively, and `meetings` passed with a 60-second timeout. At the default 5-second timeout its test "enforces all meeting roles" times out on this laptop, as an earlier task already recorded. `recordings.integration.ts` cannot start on Windows (its audio storage needs POSIX file ownership and FFmpeg). The full `test:db` ran in a Linux container (the API image with Node 24 and FFmpeg, `npm ci` inside, PostgreSQL on the host) as described above. Hosted CI has not run.

### Manual Windows steps

Written for PowerShell. Steps 1 to 8 ran as written on 2026-12-11 on one Windows laptop with Docker Desktop. They use a throwaway API container built from this branch, because the audio storage the seed script needs cannot run natively on Windows. Open the PowerShell window in the repository root. The Compose PostgreSQL from `npm run infra:up` (container `tracemate-postgres-1`, host port 5433) must be running.

1. **Build and start a throwaway API.** It uses its own database and a memory-backed audio folder, so cleanup removes nothing else.

   ```powershell
   npm run build:packages
   docker build -f apps/api/Dockerfile -t tracemate-api:pr1-check .
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "CREATE DATABASE tracemate_pr1_check"
   $secret = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
   docker run -d --rm --name tm-pr1-api -p 127.0.0.1:3300:3000 --tmpfs "/var/lib/tracemate/audio:uid=1000,gid=1000,mode=700" -e NODE_ENV=production -e API_HOST=0.0.0.0 -e API_PORT=3000 -e "DATABASE_URL=postgresql://tracemate:tracemate_local@host.docker.internal:5433/tracemate_pr1_check" -e API_AUDIO_STORAGE_DIRECTORY=/var/lib/tracemate/audio -e "JWT_SECRET=$secret" tracemate-api:pr1-check sh -c "node dist/db/migrate-cli.js && node dist/index.js"
   Start-Sleep -Seconds 8
   Invoke-RestMethod http://127.0.0.1:3300/api/v1/health
   docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_pr1_check -c "select count(*) as migrations from drizzle.__drizzle_migrations" -c "\dt"
   ```

   **Expect:** health shows `status : ok`, the migration count is 8, and the table list includes `processing_jobs`, `job_inputs` and `job_input_sessions`.

2. **Helpers and seed.** The seed script creates two disposable accounts, a project, one ended meeting and one 600 ms synthetic tone per participant, uploads three chunks for each and seals both manifests. It prints tokens for those accounts only.

   ```powershell
   $Api = "http://127.0.0.1:3300"
   function Call($Method, $Path, $Token, $Body, $Key) {
     $headers = @{}
     if ($Token) { $headers["Authorization"] = "Bearer $Token" }
     if ($Key) { $headers["Idempotency-Key"] = $Key }
     $request = @{ Method = $Method; Uri = "$Api$Path"; Headers = $headers }
     if ($null -ne $Body) {
       if ($Body -is [string]) { $request.Body = $Body } else { $request.Body = ($Body | ConvertTo-Json -Compress -Depth 8) }
       $request.ContentType = "application/json"
     }
     try { Invoke-RestMethod @request }
     catch {
       $status = [int]$_.Exception.Response.StatusCode
       Write-Host "HTTP $status $($_.ErrorDetails.Message)" -ForegroundColor Yellow
     }
   }
   function NewKey { [guid]::NewGuid().ToString() }
   $seed = node scripts/dev/seed-meeting.mjs --api $Api | ConvertFrom-Json
   $M = $seed.meetingId; $LT = $seed.leaderToken; $MT = $seed.memberToken
   ```

   **Expect:** no error, and `$seed.sealed` is `both participants`.

3. **Coverage.**

   ```powershell
   $cov = Call GET "/api/v1/meetings/$M/recording-coverage" $LT
   $cov | ConvertTo-Json -Depth 8
   ```

   **Expect:** two expected participants, each `complete` with `receivedChunkCount` 3 and `expectedChunkCount` 3, `uploadReady` true, `meetingStatus` `ended` and `eligibleForFinalization` true.

4. **A member cannot finalize, and a key is required.**

   ```powershell
   Call POST "/api/v1/meetings/$M/processing-jobs" $MT "{}" (NewKey)
   Call GET "/api/v1/meetings/$M/recording-coverage" $MT
   Call POST "/api/v1/meetings/$M/processing-jobs" $LT "{}" $null
   ```

   **Expect:** HTTP 403 `forbidden` twice, then HTTP 400 `invalid_input` about the Idempotency-Key header.

5. **Finalize, replay and a second request.**

   ```powershell
   $key = NewKey
   $job = Call POST "/api/v1/meetings/$M/processing-jobs" $LT "{}" $key
   $job | ConvertTo-Json -Depth 8
   $again = Call POST "/api/v1/meetings/$M/processing-jobs" $LT "{}" $key
   "same job on replay: $($again.id -eq $job.id)"
   Call POST "/api/v1/meetings/$M/processing-jobs" $LT "{}" (NewKey)
   ```

   **Expect:** a job with `status` `queued`, `inputCoverage` `complete`, `omissions` empty, `progressPercent` 0 and `failure` null, and no participant, lease or checkpoint field. The replay prints `same job on replay: True`. The second key prints HTTP 409 `processing_already_requested`.

6. **Read the job.**

   ```powershell
   (Call GET "/api/v1/processing-jobs/$($job.id)" $MT).status
   (Call GET "/api/v1/meetings/$M/processing-jobs/latest" $MT).id -eq $job.id
   ```

   **Expect:** `queued`, then `True`. A meeting with no job returns HTTP 404 `processing_job_not_found`.

7. **Withdraw after the freeze.** The member's audio is quarantined and the frozen job is unchanged.

   ```powershell
   $memberPart = (Call GET "/api/v1/meetings/$M/participants" $LT).items | Where-Object { $_.displayName -eq "seed-member" }
   $notice = (Call GET "/api/v1/meetings/$M/consent-notice" $MT).version
   Call POST "/api/v1/participants/$($memberPart.id)/consents" $MT @{ decision = "withdrawn"; noticeVersion = $notice } (NewKey) | Select-Object decision
   $sid = ($cov.expectedParticipants | Where-Object { $_.participantId -eq $memberPart.id }).sessions[0].sessionId
   (Call GET "/api/v1/recording-sessions/$sid" $MT).session.status
   (Call GET "/api/v1/processing-jobs/$($job.id)" $LT) | ConvertTo-Json -Depth 8
   ```

   **Expect:** `decision` `withdrawn`, the session status `quarantined`, and the job still `queued` with `inputCoverage` `complete`.

8. **A meeting that is not ready.** Seed a second meeting whose second manifest stays unsealed.

   ```powershell
   $seed2 = node scripts/dev/seed-meeting.mjs --api $Api --leave-unsealed | ConvertFrom-Json
   $cov2 = Call GET "/api/v1/meetings/$($seed2.meetingId)/recording-coverage" $seed2.leaderToken
   "uploadReady: $($cov2.uploadReady)  eligible: $($cov2.eligibleForFinalization)"
   Call POST "/api/v1/meetings/$($seed2.meetingId)/processing-jobs" $seed2.leaderToken "{}" (NewKey)
   ```

   **Expect:** `uploadReady: False  eligible: False`, then HTTP 409 `recordings_incomplete` with a `coverage` list in which one participant is `incomplete` with `expectedChunkCount` null and the other is `complete`.

9. **Clean up.** This stops only the container this guide started, drops only its database and removes only its image. The disposable accounts live in that database.

   ```powershell
   docker stop tm-pr1-api
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "DROP DATABASE tracemate_pr1_check WITH (FORCE)"
   docker rmi tracemate-api:pr1-check
   ```

   **Expect:** the container stops (it removes itself), the database is dropped and the image is removed. Nothing else changed.

**Limits.** The lock-timeout 503 and the freeze race are covered by the automated suite, not by these steps. The steps use synthetic tones, not a microphone, and a worker does not exist yet, so the job stays `queued`.

## Private worker API, leases and reruns (Task 3.2 part 2)

[ADR 030](decisions/030-processing-jobs.md) and the [worker API contract](api/WORKER_API.md) record the design. Status: **part 2 implemented and verified against a development fake worker only.** Automated tests and the PowerShell steps below ran on one Windows laptop. Not verified: any real speech or extraction worker (none exists, so no transcription, extraction or summary ran), a worker in another container or on another host, two laptops, macOS and hosted CI (the Actions minutes limit has ended). The lease, attempt, progress-weight and checkpoint-size numbers and the rerun rules are proposals awaiting team approval. Part 3 (the checked audio read) is covered by [its own section](#checked-audio-read-task-32-part-3).

### Automated checks

| File                                                                                                                                                                        | Tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [processing-state.test.ts](../apps/api/tests/processing-state.test.ts)                                                                                                      | 18    | The pure state machine with a fake clock: stage order, progress weights (5, 45, 10, 25, 10, 5) and the cap of 99 until success, progress never decreasing, lease expiry requeueing with the next attempt, `max_attempts_exceeded` on the last attempt, every illegal transition, the stages a rerun carries for each mode, and the lease and heartbeat arithmetic.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [worker-config.test.ts](../apps/api/tests/worker-config.test.ts)                                                                                                            | 14    | The listener settings: no token, a token under 32 characters or no database leaves the listener off with a named reason that never contains the token, the port and lease and attempt ranges, and a worker port equal to the public port.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts) (`test:db`)                                                                                        | 45    | Live HTTP on disposable PostgreSQL with two real listeners and a fake clock. Authentication (missing, wrong and malformed token, a user's session token on the worker port, the worker token on the public port, no worker route on the public port and no public route on the worker port, no listener without a token). Claims and leases (exactly one of two concurrent claims wins, a repeated claim by the same worker ID, heartbeat, expiry requeueing with a new fencing token, a stale token refused even when the same name claims again, a late worker refused before any sweep, expiry found by a claim, `max_attempts_exceeded`, two sweeps at once, resume after an API restart). Stages, checkpoints and completion (a whole job with rising progress, repeated calls answered without harm, progress never decreasing, order and input checks, the 128 KiB checkpoint limit and the 1 MiB column limit, a worker-reported failure recorded once and never retried). Withdrawal during and after a job (recorded in the internal column only, also for a failed job). All three rerun modes with the fake worker script, the refusals (`rerun_requires_failed_job`, `rerun_requires_transcript`, `job_superseded`, `processing_active`, `rerun_blocked_by_withdrawal`), copying of the frozen inputs, one rerun per job, racing reruns, replay with the same key, the capability table, Finalize unable to start a rerun, a worker that dies and the next worker resuming, and attempts running out. Shutdown frees the audio lock after both listeners close (Linux only). |
| [database.integration.ts](../apps/api/tests/database.integration.ts) (`test:db`)                                                                                            | +1    | Upgrade from the 0007 schema: an existing job is kept and the new columns take their defaults, and the lineage and superseded checks and the identity trigger hold. The migration count assertions moved from 8 to 9.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [deploy.test.mjs](../scripts/deploy/deploy.test.mjs)                                                                                                                        | +7    | The generated worker token: 43 URL-safe characters that differ every time, blank in the template so `init` fills it in, added to an older file with nothing else changed, never replaced when set, every value kept when the script runs again on an existing file (including the database password and the tunnel settings), and a weak token reported while an absent or strong one is accepted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [openapi.test.ts](../apps/api/tests/openapi.test.ts), [projects.test.ts](../apps/api/tests/projects.test.ts) and [processing.test.ts](../apps/api/tests/processing.test.ts) | 0     | The rerun operation is marked implemented, the capability matrix gained `processing.rerun` for owner and leader, and the public job gained three nullable fields and still hides the lease epoch.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

Existing tests changed with intentional behavior, and no assertion was weakened. The key lists and exact job bodies in `processing.test.ts`, `openapi.test.ts` and `processing.integration.ts` gained `previousJobId`, `rerunMode` and `supersededAt`. The migration counts in `database.integration.ts` and `projects.integration.ts` moved from 8 to 9. The capability matrix gained `processing.rerun`.

A mutation check showed that the fencing and lease tests can fail: with the fencing-token comparison and the live-lease check removed from the worker store, two tests failed, and the file was restored afterwards.

### Local verification instead of CI

Hosted CI did not run. `scripts/dev/` is not listed in `scripts/ci/changed-areas.mjs`, so a change there selects every CI job once Actions is available again.

`npm run test:db` runs one file at a time in the Linux container (the API image with Node 24 and FFmpeg, `npm ci` inside, PostgreSQL 17 on host port 5433), at default timeouts. Three runs are on record:

- **First run (code before the fixes below):** 177 of 182 passed, 5 failed. Three failures were defects in my tests: the two exact job bodies in `processing.integration.ts` lacked the three new nullable fields, and the shutdown test used the suite database, which holds seeded chunk receipts without files, so a new audio volume was refused with `ENOENT`. Both defects were fixed in the tests (the product behavior was right). The other two failures were timeouts at 5 seconds (`meetings` "enforces all meeting roles", `recordings` "checks the server cutoff", which also timed out its cleanup hook). They did not repeat in the next two runs.
- **Second run (final code):** 181 of 182 passed. The one failure was a `pg` connection timeout in `presence.integration.ts` ("reports idle and each pause reason"), a file this task does not touch. That file then passed 13 of 13 twice on its own.
- **Third run (final code):** all 182 passed in 272 s (7 files: `worker-api` 45, `projects` 49, `processing` 32, `recordings` 19, `meetings` 8, `presence` 13, `database` 16).

The timeouts and the connection timeout are load on a single laptop running Docker, not a result of this change, but they are not proven to be unrelated, so a green hosted run is still needed.

Run on Windows 11 with Node 24 and PostgreSQL 17 in Docker on host port 5433. On the final code, `npm run lint`, `npm run format:check`, `npm run typecheck` and `npm run build` passed, and `npm test` passed (82 files, 1,504 tests passed, 3 skipped). On Windows, `worker-api.integration.ts` ran natively (43 passed, 1 skipped: the shutdown test needs the POSIX audio directory) and `database.integration.ts` passed (16 tests). Everything else in `test:db`, including the shutdown test, ran only in the Linux container.

### Manual Windows steps

Written for Windows PowerShell 5.1 and run as written on 2026-12-11 with PowerShell 5.1.26100 on one Windows laptop with Docker Desktop (steps 1 to 12; step 12 also ran as the cleanup). They use a throwaway API container built from this branch, because the audio storage the seed script needs cannot run natively on Windows, and a lease of 15 seconds and 2 attempts so that expiry takes seconds instead of minutes. Open the PowerShell window in the repository root. The Compose PostgreSQL from `npm run infra:up` (container `tracemate-postgres-1`, host port 5433) must be running. Run all steps in one window: the token lives in that window's environment.

1. **Build and start a throwaway API with the worker listener.** It uses its own database and a memory-backed audio folder, so cleanup removes nothing else. The worker port is published on loopback only for this check; a real deployment never publishes it.

   ```powershell
   npm run build:packages
   docker build -f apps/api/Dockerfile -t tracemate-api:pr2-check .
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "CREATE DATABASE tracemate_pr2_check"
   $secret = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
   $env:WORKER_API_TOKEN = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
   docker run -d --rm --name tm-pr2-api -p 127.0.0.1:3300:3000 -p 127.0.0.1:3301:3001 --tmpfs "/var/lib/tracemate/audio:uid=1000,gid=1000,mode=700" -e NODE_ENV=production -e API_HOST=0.0.0.0 -e API_PORT=3000 -e "DATABASE_URL=postgresql://tracemate:tracemate_local@host.docker.internal:5433/tracemate_pr2_check" -e API_AUDIO_STORAGE_DIRECTORY=/var/lib/tracemate/audio -e "JWT_SECRET=$secret" -e "WORKER_API_TOKEN=$($env:WORKER_API_TOKEN)" -e WORKER_API_HOST=0.0.0.0 -e WORKER_API_PORT=3001 -e WORKER_API_LEASE_SECONDS=15 -e WORKER_API_MAX_ATTEMPTS=2 tracemate-api:pr2-check sh -c "node dist/db/migrate-cli.js && node dist/index.js"
   Start-Sleep -Seconds 8
   (Invoke-RestMethod http://127.0.0.1:3300/api/v1/health).status
   docker logs tm-pr2-api 2>&1 | Select-String "Worker API listening"
   ```

   **Expect:** `ok`, and a log line `Worker API listening on a private port`. Without a token of at least 32 characters the API starts without that line and says why, without printing the token. If the database was used by an earlier container, drop and create it again: it remembers the audio volume of that container.

2. **Helpers and a seeded meeting.** The seed script is the one from [part 1](#manual-windows-steps). `Watch` polls a job until it reaches one of the given statuses and prints each change. `RunWorker` starts the fake worker and keeps its call log. `Stages` lists the stages the worker started.

   ```powershell
   $Api = "http://127.0.0.1:3300"; $Worker = "http://127.0.0.1:3301"
   function Call($Method, $Path, $Token, $Body, $Key) {
     $headers = @{}
     if ($Token) { $headers["Authorization"] = "Bearer $Token" }
     if ($Key) { $headers["Idempotency-Key"] = $Key }
     $request = @{ Method = $Method; Uri = "$Api$Path"; Headers = $headers; UseBasicParsing = $true }
     if ($null -ne $Body) {
       if ($Body -is [string]) { $request.Body = $Body } else { $request.Body = ($Body | ConvertTo-Json -Compress -Depth 8) }
       $request.ContentType = "application/json"
     }
     try { Invoke-RestMethod @request }
     catch { Write-Host "HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" -ForegroundColor Yellow }
   }
   function WorkerCall($Method, $Path, $Headers, $Body) {
     $request = @{ Method = $Method; Uri = "$Worker/internal/v1/processing$Path"; Headers = $Headers; UseBasicParsing = $true }
     if ($null -ne $Body) { $request.Body = ($Body | ConvertTo-Json -Compress); $request.ContentType = "application/json" }
     try { Invoke-RestMethod @request }
     catch { Write-Host "HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" -ForegroundColor Yellow }
   }
   function NewKey { [guid]::NewGuid().ToString() }
   function Watch($JobId, $Token, $Until, $Seconds) {
     $last = ""; $end = (Get-Date).AddSeconds($Seconds)
     while ((Get-Date) -lt $end) {
       $j = Call GET "/api/v1/processing-jobs/$JobId" $Token
       $line = "{0,-14} {1,3}%" -f $j.status, $j.progressPercent
       if ($line -ne $last) { Write-Host $line; $last = $line }
       if ($Until -contains $j.status) { return $j }
       Start-Sleep -Milliseconds 400
     }
     Write-Host "timed out waiting for $($Until -join '/')" -ForegroundColor Red
   }
   function RunWorker($Options) {
     $out = Join-Path $env:TEMP ("tm-fw-" + [guid]::NewGuid().ToString("N") + ".log")
     $calls = $out + ".calls"
     $arguments = @("scripts/dev/fake-worker.mjs", "--url", $Worker, "--stage-delay-ms", "600", "--steps", "2", "--call-log", $calls) + $Options
     $p = Start-Process node -ArgumentList $arguments -NoNewWindow -PassThru -RedirectStandardOutput $out
     $null = $p.Handle
     [pscustomobject]@{ Process = $p; Log = $out; Calls = $calls }
   }
   function Stages($Run) {
     (Get-Content $Run.Calls | ConvertFrom-Json | Where-Object { $_.route -like "*/start" } | ForEach-Object { $_.stage }) -join " "
   }
   function NewMeeting { node scripts/dev/seed-meeting.mjs --api $Api | ConvertFrom-Json }
   function Finalize($S) { Call POST "/api/v1/meetings/$($S.meetingId)/processing-jobs" $S.leaderToken "{}" (NewKey) }

   $A = NewMeeting
   $jobA = Finalize $A
   "seeded: $($A.sealed); job: $($jobA.status) $($jobA.progressPercent)%"
   ```

   **Expect:** `seeded: both participants; job: queued 0%`. The fake worker takes the token from `$env:WORKER_API_TOKEN` and never prints it.

3. **The worker routes are not on the public port, and the worker port needs the token.**

   ```powershell
   $claimBody = '{"workerId":"probe"}'
   try { Invoke-WebRequest -Method Post -Uri "$Api/internal/v1/processing/claims" -Headers @{ Authorization = "Bearer $($env:WORKER_API_TOKEN)" } -ContentType "application/json" -Body $claimBody -UseBasicParsing | Out-Null } catch { "public port, worker token: HTTP $([int]$_.Exception.Response.StatusCode)" }
   try { Invoke-WebRequest -Method Get -Uri "$Api/api/v1/projects" -Headers @{ Authorization = "Bearer $($env:WORKER_API_TOKEN)" } -UseBasicParsing | Out-Null } catch { "worker token on a public route: HTTP $([int]$_.Exception.Response.StatusCode)" }
   try { Invoke-WebRequest -Method Post -Uri "$Worker/internal/v1/processing/claims" -ContentType "application/json" -Body $claimBody -UseBasicParsing | Out-Null } catch { "worker port, no token: HTTP $([int]$_.Exception.Response.StatusCode)" }
   try { Invoke-WebRequest -Method Post -Uri "$Worker/internal/v1/processing/claims" -Headers @{ Authorization = "Bearer wrong-token-value-wrong-token-value-1234" } -ContentType "application/json" -Body $claimBody -UseBasicParsing | Out-Null } catch { "worker port, wrong token: HTTP $([int]$_.Exception.Response.StatusCode)" }
   try { Invoke-WebRequest -Method Post -Uri "$Worker/internal/v1/processing/claims" -Headers @{ Authorization = "Bearer $($A.leaderToken)" } -ContentType "application/json" -Body $claimBody -UseBasicParsing | Out-Null } catch { "worker port, a user's session token: HTTP $([int]$_.Exception.Response.StatusCode)" }
   try { Invoke-WebRequest -Method Get -Uri "$Worker/api/v1/health" -UseBasicParsing | Out-Null } catch { "worker port, a public route: HTTP $([int]$_.Exception.Response.StatusCode)" }
   ```

   **Expect:** HTTP 404 for the worker route on the public port, HTTP 401 for the worker token on a public route, and HTTP 401 on the worker port for no token, a wrong token, a user's session token and a public route (the token check comes first, so an unknown path also answers 401).

4. **Run the fake worker and watch the job.** The job reaches every stage in order with rising progress.

   ```powershell
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $jobA.id $A.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "worker exit code: $($run.Process.ExitCode); stages started: $(Stages $run)"
   ```

   **Expect:** `queued 0%`, then `preparing`, `transcribing`, `synchronizing`, `extracting`, `summarizing` and `validating` with progress rising to 97, then `succeeded 100%`. Worker exit code 0 and all six stages started. A job a worker has claimed but not yet started a stage on still reads `queued` in the public API.

5. **Rerun a finished job.** Resume needs a failed job. `analysis_only` runs only the analysis stages. The old job is marked replaced, and only the newest job can be rerun.

   ```powershell
   Call POST "/api/v1/processing-jobs/$($jobA.id)/reruns" $A.leaderToken @{ mode = "resume_from_checkpoint" } (NewKey)
   $r2 = Call POST "/api/v1/processing-jobs/$($jobA.id)/reruns" $A.leaderToken @{ mode = "analysis_only" } (NewKey)
   "analysis_only rerun: $($r2.status) previous=$($r2.previousJobId -eq $jobA.id) mode=$($r2.rerunMode)"
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $r2.id $A.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "stages started: $(Stages $run)"
   "old job replaced: $((Call GET "/api/v1/processing-jobs/$($jobA.id)" $A.leaderToken).supersededAt -ne $null)"
   Call POST "/api/v1/processing-jobs/$($jobA.id)/reruns" $A.leaderToken @{ mode = "from_start" } (NewKey)
   ```

   **Expect:** HTTP 409 `rerun_requires_failed_job`, then `analysis_only rerun: queued previous=True mode=analysis_only`. The watch starts at `queued 60%` and the worker starts only `extracting summarizing validating`. The old job shows as replaced (`True`), and a rerun of it is HTTP 409 `job_superseded`.

6. **Fail at transcribing, then each rerun mode.** A failure a worker reports is final: nothing retries it.

   ```powershell
   $B = NewMeeting; $jobB = Finalize $B
   $run = RunWorker @("--fail-at", "transcribing", "--fail-code", "demo_failure", "--wait-seconds", "10")
   $failed = Watch $jobB.id $B.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "failure: $($failed.failure.stage) $($failed.failure.code); stages started: $(Stages $run)"
   Call POST "/api/v1/processing-jobs/$($jobB.id)/reruns" $B.leaderToken @{ mode = "analysis_only" } (NewKey)
   $rB = Call POST "/api/v1/processing-jobs/$($jobB.id)/reruns" $B.leaderToken @{ mode = "resume_from_checkpoint" } (NewKey)
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $rB.id $B.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "resume stages started: $(Stages $run)"

   $C = NewMeeting; $jobC = Finalize $C
   $run = RunWorker @("--fail-at", "extracting", "--wait-seconds", "10")
   $null = Watch $jobC.id $C.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   $rC = Call POST "/api/v1/processing-jobs/$($jobC.id)/reruns" $C.leaderToken @{ mode = "analysis_only" } (NewKey)
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $rC.id $C.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "analysis stages started: $(Stages $run)"

   $D = NewMeeting; $jobD = Finalize $D
   $run = RunWorker @("--fail-at", "transcribing", "--wait-seconds", "10")
   $null = Watch $jobD.id $D.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   $rD = Call POST "/api/v1/processing-jobs/$($jobD.id)/reruns" $D.leaderToken @{ mode = "from_start" } (NewKey)
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $rD.id $D.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "from_start stages started: $(Stages $run)"
   ```

   **Expect:** the first job ends `failed` at 27% with `failure: transcribing demo_failure` after `preparing transcribing`. `analysis_only` on it is HTTP 409 `rerun_requires_transcript`. The resume job starts at `queued 5%` and starts `transcribing synchronizing extracting summarizing validating`, so it skips `preparing`. After a failure at `extracting` (72%), `analysis_only` is accepted at 60% and starts `extracting summarizing validating`. `from_start` after the failure at `transcribing` starts all six stages. Each rerun ends `succeeded 100%`.

7. **A withdrawal blocks `from_start` but not resume.** Starting over would feed the withdrawn participant's audio to the worker again, so it is refused.

   ```powershell
   $E = NewMeeting; $jobE = Finalize $E
   $run = RunWorker @("--fail-at", "transcribing", "--wait-seconds", "10")
   $null = Watch $jobE.id $E.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   $part = (Call GET "/api/v1/meetings/$($E.meetingId)/participants" $E.leaderToken).items | Where-Object { $_.displayName -eq "seed-member" }
   $notice = (Call GET "/api/v1/meetings/$($E.meetingId)/consent-notice" $E.memberToken).version
   (Call POST "/api/v1/participants/$($part.id)/consents" $E.memberToken @{ decision = "withdrawn"; noticeVersion = $notice } (NewKey)).decision
   Call POST "/api/v1/processing-jobs/$($jobE.id)/reruns" $E.leaderToken @{ mode = "from_start" } (NewKey)
   $rE = Call POST "/api/v1/processing-jobs/$($jobE.id)/reruns" $E.leaderToken @{ mode = "resume_from_checkpoint" } (NewKey)
   "resume after the withdrawal: $($rE.status)"
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $rE.id $E.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   ```

   **Expect:** `withdrawn`, then HTTP 409 `rerun_blocked_by_withdrawal` for `from_start`, then `resume after the withdrawal: queued` and a job that finishes `succeeded`. The last run clears the queue for the next steps, which claim the oldest queued job.

8. **Kill a worker mid-stage and watch the lease expire.** `--die-at` ends the process without a failure report or another heartbeat, which is what a crash looks like to the API.

   ```powershell
   $F = NewMeeting; $jobF = Finalize $F
   $run = RunWorker @("--die-at", "transcribing", "--wait-seconds", "10")
   $run.Process.WaitForExit()
   "first worker exit code: $($run.Process.ExitCode)"
   $stamp = Get-Date
   $null = Watch $jobF.id $F.leaderToken @("queued") 90
   "back in the queue after $([int]((Get-Date) - $stamp).TotalSeconds) s"
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $jobF.id $F.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   Get-Content $run.Log | Select-Object -First 1
   "second worker stages started: $(Stages $run)"
   ```

   **Expect:** exit code 137 and a job that stays at `transcribing 27%` until the 15-second lease ends and the sweep (every 15 seconds) finds it, then `queued 27%` (progress is kept). The run printed 20 s here; expect 15 to 30 s. The second worker prints `Claimed a job (attempt 2). Next stage: transcribing.`, starts `transcribing synchronizing extracting summarizing validating` and the job ends `succeeded`. The attempt number is visible only in the worker's own claim, not in the public job.

9. **Run out of attempts.** With two attempts allowed, a second death fails the job for good.

   ```powershell
   $G = NewMeeting; $jobG = Finalize $G
   $run = RunWorker @("--die-at", "preparing", "--wait-seconds", "10")
   $run.Process.WaitForExit()
   $null = Watch $jobG.id $G.leaderToken @("queued") 90
   $run = RunWorker @("--die-at", "preparing", "--wait-seconds", "10")
   $run.Process.WaitForExit()
   $g = Watch $jobG.id $G.leaderToken @("failed") 90
   "final: $($g.status) $($g.failure.code)"
   ```

   **Expect:** `final: failed max_attempts_exceeded`.

10. **Raw worker calls and a late write.** Claim by hand, then send wrong, foreign and late credentials.

    ```powershell
    $H = NewMeeting; $jobH = Finalize $H
    $auth = @{ Authorization = "Bearer $($env:WORKER_API_TOKEN)" }
    $claim = WorkerCall POST "/claims" $auth @{ workerId = "by-hand" }
    "claimed: attempt $($claim.attempt) fencing $($claim.fencingToken)"
    $mine = @{ Authorization = $auth.Authorization; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = [string]$claim.fencingToken }
    $wrong = @{ Authorization = $auth.Authorization; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = "999" }
    $other = @{ Authorization = $auth.Authorization; "X-Worker-Id" = "someone-else"; "X-Fencing-Token" = [string]$claim.fencingToken }
    WorkerCall POST "/jobs/$($claim.jobId)/heartbeat" $wrong @{}
    WorkerCall POST "/jobs/$($claim.jobId)/heartbeat" $other @{}
    (WorkerCall POST "/jobs/$($claim.jobId)/heartbeat" $mine @{}).status
    Start-Sleep -Seconds 20
    "after the lease ended:"
    WorkerCall POST "/jobs/$($claim.jobId)/heartbeat" $mine @{}
    ```

    **Expect:** `claimed: attempt 1 fencing 1`, HTTP 409 `lease_lost` for the wrong fencing token and for the other worker name, `queued` for the right credentials (the lease is extended), and HTTP 409 `lease_lost` for the right credentials once the 15-second lease has ended with no heartbeat in between, even though no sweep has necessarily run.

11. **The logs hold no token.**

    ```powershell
    $logs = docker logs tm-pr2-api 2>&1 | Out-String
    "token in API logs: $($logs.Contains($env:WORKER_API_TOKEN))"
    ```

    **Expect:** `token in API logs: False`.

12. **Clean up.** This stops only the container this guide started, drops only its database, removes only its image and the worker logs it wrote in the temp folder, and clears the token from this window. The disposable accounts live in that database.

    ```powershell
    docker stop tm-pr2-api
    docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "DROP DATABASE tracemate_pr2_check WITH (FORCE)"
    docker rmi tracemate-api:pr2-check
    Remove-Item "$env:TEMP\tm-fw-*"
    Remove-Item Env:WORKER_API_TOKEN
    ```

    **Expect:** the container stops (it removes itself), the database is dropped, the image is removed and the temp logs are gone. Nothing else changed.

**Limits.** These steps cannot reproduce by hand: two workers claiming the same job at the same instant, two sweeps at once, the lock-timeout 503, a restart of the API in the middle of a job, the checkpoint size limits, the exact fencing and expiry edge cases (the automated suite moves a fake clock instead of waiting) and the shutdown order of the two listeners and the audio lock. The automated suite covers them. The steps use synthetic tones, a fake worker that does no speech or language work, a 15-second lease and 2 attempts instead of the defaults of 60 seconds and 3, and one API process, so they say nothing about the speed or accuracy of a real worker, about a worker on another host, or about the real defaults.

## Checked audio read (Task 3.2 part 3)

[ADR 030](decisions/030-processing-jobs.md#implemented-in-part-3) and the [worker API contract](api/WORKER_API.md#reading-audio) record the design. Status: **part 3 implemented and verified against disposable PostgreSQL, a real audio volume in a Linux container and a development fake worker (a PowerShell script playing the worker).** Not verified: any real speech or extraction worker (none exists, so nothing has deleted a scratch directory after a job), a worker in another container or on another host, two laptops, macOS and hosted CI (the Actions minutes limit has ended). The read-slot default, the 503 policy and the scratch-directory rule are proposals awaiting team approval.

### Automated checks

| File                                                                         | Tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [worker-audio.integration.ts](../apps/api/tests/worker-audio.integration.ts) | 20    | Live HTTP against the worker listener with real uploads through the public routes and a real audio volume: no token, wrong token and a user's token (401), missing lease headers (400), a stranger, a stale fencing token, an ended lease and a new holder (409 `lease_lost`), a finished job (409), a chunk outside the job, another job's chunk and an unknown session (the same 404 body), path-like input, no listing, no HEAD, ranges and queries ignored, no route on the public port; bytes, digest and headers; a read does not extend the lease; `Cache-Control: no-store` on the bytes and on every refusal; a withdrawn participant (409 `consent_withdrawn`, no bytes read, the job keeps running, the note is internal only); a quarantined session; a withdrawal that commits between the verify and the second check; a read that waits for a withdrawal's lock; a participant lock held past `lock_timeout` (503 `processing_unavailable` with `Retry-After: 2` after about 5 s, job and lease untouched, the next read served) and a statement timeout (the same answer, shaped by the hook because a real 10 s statement cannot be reached, with the read slot freed); the residual window (a withdrawal after the second check still lets that one chunk through and the next read is refused); a changed byte, a short file and a missing file (503, receipt and file kept, other participants unaffected, 200 again once the bytes are restored); the read limit (a third read is 429 with `Retry-After`, an upload still succeeds through its own slot, slots are released) and the admission counter on its own. |
| [worker-config.test.ts](../apps/api/tests/worker-config.test.ts)             | 17    | The listener settings, now including `WORKER_API_READ_SLOTS`: the default of 4, a custom value, and a value of 0, 33 or text refused. (The 14 tests of the part 2 table plus three.)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

`worker-audio.integration.ts` is listed in `vitest.database.config.ts` and skipped on Windows, because the audio storage needs a POSIX directory and the uploads need FFmpeg. It runs in the Linux container with the rest of `npm run test:db`.

### Mutation check

Each change below was applied to a throwaway copy of the code in the container, never to the repository, and the suite was run against it.

| Change                                                 | Result                                                                          |
| ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| Remove the second consent check before the first byte  | 1 test failed (the read that a withdrawal overtakes).                           |
| Make the consent and quarantine condition always false | 5 tests failed (withdrawn, quarantined, overtaken, lock wait, residual window). |
| Make the lease condition always false                  | 2 tests failed (missing lease headers, stale fencing token).                    |
| Remove the SHA-256 comparison in the storage read      | 1 test failed (the changed byte).                                               |
| Remove the `Retry-After` handling of the error handler | 2 tests failed (the lock timeout and the statement timeout).                    |
| Remove only the statement-timeout mapping              | 1 test failed (the statement timeout).                                          |

### Local verification instead of CI

Hosted CI did not run. `scripts/dev/` is not listed in `scripts/ci/changed-areas.mjs`, so a change there selects every CI job once Actions is available again.

`npm run test:db` runs one file at a time in the Linux container (the API image with Node 24 and FFmpeg, `npm ci` inside, PostgreSQL 17 on host port 5433), at default timeouts. Four full runs are on record. Runs 1 to 3 are on the code before the review fixes (17 tests in `worker-audio`); run 4 is on the final code (one earlier run also exited with success, but its log was lost, so it is not counted):

- **Run 1:** all 199 passed in 304 s (`worker-api` 45, `projects` 49, `processing` 32, `recordings` 19, `worker-audio` 17, `meetings` 8, `presence` 13, `database` 16), which is the 182 of part 2 plus the 17 new tests.
- **Run 2 (failed):** 198 of 199 passed in 363 s. The failure was `meetings.integration.ts` "enforces all meeting roles, project isolation and participant ownership", a test timeout at the default 5 s (and the hook after it timed out at 10 s). The file is not part of this change. Run alone three times on this branch it passed in 5.0 to 5.4 s, and on the `origin/dev` baseline three times in 4.9 to 5.2 s, so the test sits at the edge of its timeout on this laptop (it creates many accounts with bcrypt at cost 12) and a slower run fails it. It is not proven that the branch adds no time to it, only that the baseline measures the same. I did not change the test or its timeout.
- **Run 3:** all 199 passed in 324 s.
- **Run 4 (final code, 20 tests in `worker-audio`):** all 202 passed in 343 s. A first attempt on this code ran no tests, because `npm ci` failed inside the container (the cause was not kept; the same command succeeded on the retry), so it is not counted.

A green hosted run is still needed. The suite of this part alone passed 17 of 17 (20 of 20 after the review fixes, once a wrong job-state assertion in my own new lock-timeout test was corrected) after one defect in my own test (the lock-wait test connected its second client to the wrong database) was fixed.

Run on Windows 11 with Node 24 and PostgreSQL 17 in Docker on host port 5433. On the final code, `npm run lint`, `npm run format:check`, `npm run typecheck` and `npm run build` passed, and `npm test` passed (82 files, 1,507 tests passed, 3 skipped). On Windows, `worker-audio.integration.ts` is skipped (it needs the POSIX audio directory and FFmpeg), so the 17 tests ran only in the Linux container.

### Manual Windows steps

Written for Windows PowerShell 5.1 and run as written on 2026-12-12 with PowerShell 5.1.26100 on one Windows laptop with Docker Desktop and FFmpeg 9.1 from WinGet (the decode in step 4 is skipped when `ffmpeg` is not installed). They use a throwaway API container built from this branch, because the audio storage cannot run natively on Windows, a memory-backed audio folder, a lease of 120 seconds and two read slots. The worker port is published on loopback for this check only; a real deployment never publishes it. Each run needs its own database, because an audio volume is bound to the database that first used it.

1. **Build and start a throwaway API with the worker listener.**

   ```powershell
   npm run build:packages
   docker build -f apps/api/Dockerfile -t tracemate-api:pr3-check .
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "CREATE DATABASE tracemate_pr3_check"
   $secret = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
   $env:WORKER_API_TOKEN = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
   docker run -d --rm --name tm-pr3-api -p 127.0.0.1:3300:3000 -p 127.0.0.1:3301:3001 --tmpfs "/var/lib/tracemate/audio:uid=1000,gid=1000,mode=700" -e NODE_ENV=production -e API_HOST=0.0.0.0 -e API_PORT=3000 -e "DATABASE_URL=postgresql://tracemate:tracemate_local@host.docker.internal:5433/tracemate_pr3_check" -e API_AUDIO_STORAGE_DIRECTORY=/var/lib/tracemate/audio -e "JWT_SECRET=$secret" -e "WORKER_API_TOKEN=$($env:WORKER_API_TOKEN)" -e WORKER_API_HOST=0.0.0.0 -e WORKER_API_PORT=3001 -e WORKER_API_LEASE_SECONDS=120 -e WORKER_API_READ_SLOTS=2 tracemate-api:pr3-check sh -c "node dist/db/migrate-cli.js && node dist/index.js"
   Start-Sleep -Seconds 8
   (Invoke-RestMethod http://127.0.0.1:3300/api/v1/health).status
   ```

   **Expect:** `ok`.

2. **Define the helpers, seed a meeting and finalize it.** The seed script uploads real synthetic tones through the intake route for two participants.

   ```powershell
   $Api = "http://127.0.0.1:3300"; $Worker = "http://127.0.0.1:3301"
   $Scratch = Join-Path $env:TEMP ("tm-audio-" + [guid]::NewGuid().ToString("N"))
   New-Item -ItemType Directory -Path $Scratch | Out-Null
   function Call($Method, $Path, $Token, $Body, $Key) {
     $headers = @{}
     if ($Token) { $headers["Authorization"] = "Bearer $Token" }
     if ($Key) { $headers["Idempotency-Key"] = $Key }
     $request = @{ Method = $Method; Uri = "$Api$Path"; Headers = $headers; UseBasicParsing = $true }
     if ($null -ne $Body) {
       if ($Body -is [string]) { $request.Body = $Body } else { $request.Body = ($Body | ConvertTo-Json -Compress -Depth 8) }
       $request.ContentType = "application/json"
     }
     try { Invoke-RestMethod @request }
     catch { Write-Host "HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" -ForegroundColor Yellow }
   }
   function WorkerCall($Method, $Path, $Headers, $Body) {
     $request = @{ Method = $Method; Uri = "$Worker/internal/v1/processing$Path"; Headers = $Headers; UseBasicParsing = $true }
     if ($null -ne $Body) { $request.Body = ($Body | ConvertTo-Json -Compress); $request.ContentType = "application/json" }
     try { Invoke-RestMethod @request }
     catch { Write-Host "HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" -ForegroundColor Yellow }
   }
   function ReadChunk($JobId, $SessionId, $Sequence, $Headers, $OutFile) {
     try { Invoke-WebRequest -Uri "$Worker/internal/v1/processing/jobs/$JobId/audio/$SessionId/$Sequence" -Headers $Headers -OutFile $OutFile -PassThru -UseBasicParsing }
     catch { Write-Host "HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" -ForegroundColor Yellow }
   }
   function NewKey { [guid]::NewGuid().ToString() }
   $seed = node scripts/dev/seed-meeting.mjs --api $Api | ConvertFrom-Json
   $M = $seed.meetingId; $LT = $seed.leaderToken; $MT = $seed.memberToken
   $job = Call POST "/api/v1/meetings/$M/processing-jobs" $LT "{}" (NewKey)
   "job: $($job.status)"
   ```

   **Expect:** `job: queued`.

3. **Claim the job by hand and read the manifest.**

   ```powershell
   $auth = @{ Authorization = "Bearer $($env:WORKER_API_TOKEN)" }
   $claim = WorkerCall POST "/claims" $auth @{ workerId = "by-hand" }
   $mine = @{ Authorization = $auth.Authorization; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = [string]$claim.fencingToken }
   $manifest = WorkerCall GET "/jobs/$($job.id)/manifest" $mine
   "manifest: $($manifest.sessions.Count) sessions, $($manifest.chunks.Count) chunks"
   $first = $manifest.chunks[0]
   ```

   **Expect:** `manifest: 2 sessions, 6 chunks`.

4. **Read a chunk, save it, compare the digest and decode it.**

   ```powershell
   $file = Join-Path $Scratch "chunk0.flac"
   $r = ReadChunk $job.id $first.sessionId $first.sequence $mine $file
   "status: $($r.StatusCode)"
   "content-type: $($r.Headers['Content-Type']); length: $($r.Headers['Content-Length']); cache-control: $($r.Headers['Cache-Control'])"
   "duration: $($r.Headers['X-Chunk-Duration-Ms']) ms; start offset: $($r.Headers['X-Chunk-Start-Offset-Ms']) ms"
   $hash = (Get-FileHash -Algorithm SHA256 -Path $file).Hash.ToLower()
   "file sha256 equals the receipt in the manifest: $($hash -eq $first.sha256)"
   "header sha256 equals the receipt: $($r.Headers['X-Chunk-Sha256'] -eq $first.sha256)"
   "file size equals byteLength: $((Get-Item $file).Length -eq $first.byteLength)"
   if (Get-Command ffmpeg -ErrorAction SilentlyContinue) { ffmpeg -v error -i $file -f null -; "ffmpeg decode exit code: $LASTEXITCODE" } else { "ffmpeg is not installed: decode skipped" }
   ```

   **Expect:** status 200, `audio/flac`, `no-store`, a duration of 200 ms and an offset of 0, three `True` lines and `ffmpeg decode exit code: 0`. The run recorded a length of 1955 bytes.

5. **Refusals.** Each probe needs the refusal named below and no bytes.

   ```powershell
   function Probe($Label, $Uri, $Headers) {
     try { $x = Invoke-WebRequest -Uri $Uri -Headers $Headers -UseBasicParsing; "${Label}: HTTP $([int]$x.StatusCode)" }
     catch { "${Label}: HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" }
   }
   $base = "$Worker/internal/v1/processing/jobs/$($job.id)/audio"
   $path0 = "$base/$($first.sessionId)/$($first.sequence)"
   Probe "no token" $path0 @{ "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = [string]$claim.fencingToken }
   Probe "wrong token" $path0 @{ Authorization = "Bearer wrong-token-value-wrong-token-value-1234"; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = [string]$claim.fencingToken }
   Probe "a user's session token" $path0 @{ Authorization = "Bearer $LT"; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = [string]$claim.fencingToken }
   Probe "no lease headers" $path0 $auth
   Probe "wrong fencing token" $path0 @{ Authorization = $auth.Authorization; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = "999" }
   Probe "another worker name" $path0 @{ Authorization = $auth.Authorization; "X-Worker-Id" = "someone-else"; "X-Fencing-Token" = [string]$claim.fencingToken }
   Probe "a sequence outside the job" "$base/$($first.sessionId)/99" $mine
   Probe "an unknown session" "$base/$([guid]::NewGuid())/0" $mine
   Probe "a path instead of a session" "$base/..%2F..%2Fetc%2Fpasswd/0" $mine
   Probe "a path instead of a sequence" "$base/$($first.sessionId)/..%2F1" $mine
   Probe "no listing" $base $mine
   Probe "the public port" "$Api/internal/v1/processing/jobs/$($job.id)/audio/$($first.sessionId)/0" $mine
   ```

   **Expect:** 401 `worker_unauthorized` for the first three, 400 for no lease headers, 409 `lease_lost` for the wrong fencing token and for the other worker name, 404 `audio_chunk_not_found` for the sequence outside the job and the unknown session, 400 `invalid_input` for both path-like values, 404 `not_found` for the listing and the public port.

6. **A withdrawal during a running job.** The member withdraws while the job runs. The member's chunk is refused, the leader's chunk still reads and the job finishes.

   ```powershell
   $parts = (Call GET "/api/v1/meetings/$M/participants" $LT).items
   $memberPart = $parts | Where-Object { $_.displayName -eq "seed-member" }
   $leaderPart = $parts | Where-Object { $_.displayName -eq "seed-leader" }
   $memberSession = ($manifest.sessions | Where-Object { $_.participantId -eq $memberPart.id }).sessionId
   $leaderSession = ($manifest.sessions | Where-Object { $_.participantId -eq $leaderPart.id }).sessionId
   $memberChunk = $manifest.chunks | Where-Object { $_.sessionId -eq $memberSession } | Select-Object -First 1
   $leaderChunk = $manifest.chunks | Where-Object { $_.sessionId -eq $leaderSession } | Select-Object -First 1
   (WorkerCall POST "/jobs/$($job.id)/stages/preparing/start" $mine @{}).status
   "before the withdrawal, the member's chunk: HTTP $((ReadChunk $job.id $memberChunk.sessionId $memberChunk.sequence $mine (Join-Path $Scratch 'member-before.flac')).StatusCode)"
   $notice = (Call GET "/api/v1/meetings/$M/consent-notice" $MT).version
   (Call POST "/api/v1/participants/$($memberPart.id)/consents" $MT @{ decision = "withdrawn"; noticeVersion = $notice } (NewKey)).decision
   $afterFile = Join-Path $Scratch "member-after.flac"
   $null = ReadChunk $job.id $memberChunk.sessionId $memberChunk.sequence $mine $afterFile
   "member file written after the refusal: $(Test-Path $afterFile)"
   "the leader's chunk: HTTP $((ReadChunk $job.id $leaderChunk.sessionId $leaderChunk.sequence $mine (Join-Path $Scratch 'leader-after.flac')).StatusCode)"
   $running = Call GET "/api/v1/processing-jobs/$($job.id)" $LT
   "job after the refusal: $($running.status); failure is null: $($null -eq $running.failure)"
   "the public job names the participant: $(($running | ConvertTo-Json -Depth 8).Contains($memberPart.id))"
   foreach ($stage in "preparing", "transcribing", "synchronizing", "extracting", "summarizing", "validating") {
     if ($stage -ne "preparing") { $null = WorkerCall POST "/jobs/$($job.id)/stages/$stage/start" $mine @{} }
     $null = WorkerCall POST "/jobs/$($job.id)/stages/$stage/complete" $mine @{}
   }
   $null = WorkerCall POST "/jobs/$($job.id)/complete" $mine @{}
   $done = Call GET "/api/v1/processing-jobs/$($job.id)" $LT
   "job at the end: $($done.status) $($done.progressPercent)%"
   $null = ReadChunk $job.id $leaderChunk.sessionId $leaderChunk.sequence $mine (Join-Path $Scratch 'leader-ended.flac')
   ```

   **Expect:** the member's chunk reads with 200 before the withdrawal, the withdrawal answers `withdrawn`, the member's chunk then answers 409 `consent_withdrawn` and no file is written (`False`), the leader's chunk answers 200, the job is `preparing` with a null failure, the public job does not name the participant (`False`), the job ends `succeeded 100%` and a read after that answers 409 `job_finished`.

7. **A damaged and a missing file.** This uses a second meeting, so the first job's files stay intact. The commands change a file only inside the throwaway container.

   ```powershell
   $seed2 = node scripts/dev/seed-meeting.mjs --api $Api | ConvertFrom-Json
   $job2 = Call POST "/api/v1/meetings/$($seed2.meetingId)/processing-jobs" $seed2.leaderToken "{}" (NewKey)
   $claim2 = WorkerCall POST "/claims" $auth @{ workerId = "by-hand-2" }
   $two = @{ Authorization = $auth.Authorization; "X-Worker-Id" = "by-hand-2"; "X-Fencing-Token" = [string]$claim2.fencingToken }
   $man2 = WorkerCall GET "/jobs/$($job2.id)/manifest" $two
   $c0 = $man2.chunks[0]; $c1 = $man2.chunks[1]
   $namespace = (docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_pr3_check -t -A -c "select namespace from audio_storage_identity").Trim()
   $key0 = (docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_pr3_check -t -A -c "select storage_key from audio_chunks where session_id = '$($c0.sessionId)' and sequence = $($c0.sequence)").Trim()
   $key1 = (docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_pr3_check -t -A -c "select storage_key from audio_chunks where session_id = '$($c1.sessionId)' and sequence = $($c1.sequence)").Trim()
   $f0 = "/var/lib/tracemate/audio/$namespace/$key0.flac"; $f1 = "/var/lib/tracemate/audio/$namespace/$key1.flac"
   docker exec tm-pr3-api sh -c "cp -p $f0 /tmp/keep0.flac && printf 'X' | dd of=$f0 bs=1 seek=40 conv=notrunc 2>/dev/null"
   "damaged chunk (same length, one byte changed):"
   $null = ReadChunk $job2.id $c0.sessionId $c0.sequence $two (Join-Path $Scratch "damaged.flac")
   "file written after the refusal: $(Test-Path (Join-Path $Scratch 'damaged.flac'))"
   docker exec tm-pr3-api sh -c "rm $f1"
   "missing chunk:"
   $null = ReadChunk $job2.id $c1.sessionId $c1.sequence $two (Join-Path $Scratch "missing.flac")
   "receipts kept for that session: $(docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_pr3_check -t -A -c "select count(*) from audio_chunks where session_id = '$($c0.sessionId)'")"
   "the file of the damaged chunk is still there: $((docker exec tm-pr3-api sh -c "test -f $f0 && echo yes").Trim())"
   docker exec tm-pr3-api sh -c "cp -p /tmp/keep0.flac $f0"
   "after restoring the bytes: HTTP $((ReadChunk $job2.id $c0.sessionId $c0.sequence $two (Join-Path $Scratch 'restored.flac')).StatusCode)"
   ```

   **Expect:** HTTP 503 `audio_chunk_unavailable` for the damaged and for the missing chunk, no file written (`False`), `receipts kept for that session: 3`, `yes`, and HTTP 200 once the bytes are back.

8. **The logs hold no secret and no audio detail.**

   ```powershell
   $logs = docker logs tm-pr3-api 2>&1 | Out-String
   $reads = ($logs -split "`n") | Where-Object { $_ -like '*"msg":"Audio read."*' }
   "audio read log lines: $($reads.Count)"
   $reads | Select-Object -First 2
   "log holds the worker token: $($logs.Contains($env:WORKER_API_TOKEN))"
   "log holds the chunk digest: $($logs.Contains($first.sha256))"
   "log holds a storage key: $($logs.Contains($key0))"
   "log holds the worker name: $($logs.Contains('by-hand'))"
   ```

   **Expect:** one line per read, each with only the job ID, session ID, sequence and outcome, and `False` four times. The run counted 12 lines.

9. **Clean up.** This stops only the container this guide started, drops only its database, removes only its image and scratch folder, and clears the token from this window.

   ```powershell
   docker stop tm-pr3-api
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "DROP DATABASE tracemate_pr3_check WITH (FORCE)"
   docker rmi tracemate-api:pr3-check
   Remove-Item -Recurse -Force $Scratch
   Remove-Item Env:WORKER_API_TOKEN
   ```

   **Expect:** the container stops (it removes itself), the database is dropped, the image is removed and the scratch folder is gone.

**Limits.** These steps cannot reproduce by hand: the 429 read limit, a withdrawal racing a read, a read waiting for a withdrawal's lock, or the residual window (the automated suite holds those moments with test hooks). They use synthetic tones, not a microphone, and a hand-driven script instead of a worker, so they do not show that a real worker keeps its audio only in a private scratch directory and deletes it when the job ends. The log check is manual only. Quarantined audio stays on disk (ADR 018) and no job can read it, which the automated suite covers.

## End-to-end walkthrough (Task 3.2, parts 1 to 3)

One walkthrough chains the manual steps of the three parts in the order a person would run them against one throwaway API: set up, seed, coverage, Finalize, the worker's authentication refusals, a fake worker that succeeds, a failure and each resume mode, a worker killed mid-stage, attempts used up, a withdrawal and the reruns it blocks, the checked audio read and its refusals, a withdrawal during a running job, a damaged and a missing file, the log check and the cleanup. The per-part steps above stay as the detailed record of each part.

Status: **all 19 steps ran on 2026-12-12** on the code of commit `a21f2c0` (the commit after it only adds this section) on one Windows 11 laptop with PowerShell 5.1.26100.10248, Docker Desktop and FFmpeg 9.1 from WinGet, starting from no database, container or image of its own and ending with none. The commands below are the ones that ran, saved as one script and run once with its output captured, so each output block is the real output of that run. It was not pasted step by step, so the pacing of a person between steps is untested (see the lease note below), and it was run by the author of the change, not by a second person.

Read the outputs as follows. Every ID, time, process ID and the generated worker name differs on each run. The lines a progress watch prints between stage changes depend on the polling and can differ by a line or two. The checks that matter are the status codes, the error codes, the stage order and the `True` and `False` lines. The lease is 15 seconds, so steps 14 to 16 (the audio read after a hand claim) must follow each other quickly: paste them together, or repeat from step 14 if a later step answers `lease_lost`.

**Not run by hand.** The read limit (`429`, which needs two reads held open at once), a withdrawal racing a read, a read waiting for a withdrawal's lock, the window after the last consent check, the lock-timeout 503 of Finalize, two workers claiming one job at the same instant, two sweeps at once, an API restart in the middle of a job, the checkpoint size limits and the shutdown order of the two listeners. The automated suites cover them (see the sections above). Also not covered: any real speech or extraction worker (the fake worker does no speech or language work), a worker on another host, a microphone (the audio is synthetic tones), two laptops, macOS and hosted CI.

1. **Build and start one throwaway API with the worker listener.** It uses its own database, a memory-backed audio folder, a lease of 15 seconds, 2 attempts and 2 read slots, so cleanup removes nothing else and expiry takes seconds. The worker port is published on loopback for this walkthrough only; a real deployment never publishes it. Run every step in one PowerShell 5.1 window opened in the repository root, because the token lives in that window. The Compose PostgreSQL from `npm run infra:up` (container `tracemate-postgres-1`, host port 5433) must be running.

   ```powershell
   npm run build:packages | Out-Null
   docker build -q -f apps/api/Dockerfile -t tracemate-api:e2e-check . | Out-Null
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "CREATE DATABASE tracemate_e2e_check"
   $secret = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
   $env:WORKER_API_TOKEN = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
   docker run -d --rm --name tm-e2e-api -p 127.0.0.1:3300:3000 -p 127.0.0.1:3301:3001 --tmpfs "/var/lib/tracemate/audio:uid=1000,gid=1000,mode=700" -e NODE_ENV=production -e API_HOST=0.0.0.0 -e API_PORT=3000 -e "DATABASE_URL=postgresql://tracemate:tracemate_local@host.docker.internal:5433/tracemate_e2e_check" -e API_AUDIO_STORAGE_DIRECTORY=/var/lib/tracemate/audio -e "JWT_SECRET=$secret" -e "WORKER_API_TOKEN=$($env:WORKER_API_TOKEN)" -e WORKER_API_HOST=0.0.0.0 -e WORKER_API_PORT=3001 -e WORKER_API_LEASE_SECONDS=15 -e WORKER_API_MAX_ATTEMPTS=2 -e WORKER_API_READ_SLOTS=2 tracemate-api:e2e-check sh -c "node dist/db/migrate-cli.js && node dist/index.js" | Out-Null
   Start-Sleep -Seconds 8
   "health: $((Invoke-RestMethod http://127.0.0.1:3300/api/v1/health).status)"
   docker logs tm-e2e-api 2>&1 | Select-String "Worker API listening" | ForEach-Object { $_.Line }
   "migrations: $(docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_e2e_check -t -A -c 'select count(*) from drizzle.__drizzle_migrations')"
   "job tables: $(docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_e2e_check -t -A -c "select string_agg(table_name, ',' order by table_name) from information_schema.tables where table_name in ('processing_jobs','job_inputs','job_input_sessions')")"
   ```

   Output of the run:

   ```text
   CREATE DATABASE
   health: ok
   {"level":30,"time":1797029780878,"pid":19,"hostname":"fb4bb8765296","host":"0.0.0.0","port":3001,"msg":"Worker API listening on a private port"}
   migrations: 9
   job tables: job_input_sessions,job_inputs,processing_jobs
   ```

   **Expect:** `CREATE DATABASE`, `health: ok`, the log line `Worker API listening on a private port`, `migrations: 9` (0000 to 0008) and the three job tables. The log line carries a time, a process ID and a host name that differ on every run. Without a worker token of at least 32 characters the API starts without that line and says why, without printing the token. If the database was used by an earlier container, drop it and create it again: it remembers the audio volume of that container.

2. **Define the helpers.** `Call` talks to the public API and `WorkerCall` to the worker listener; both print `HTTP <status> <body>` for an error answer and return nothing. `Watch` polls a job until it reaches one of the given statuses and prints each change. `RunWorker` starts the development fake worker and keeps its call log, and `Stages` lists the stages that worker started. `ReadChunk` saves one chunk to a file, and `Probe` prints the status and body of one read. `NewMeeting` seeds a meeting with two disposable accounts and three synthetic 200 ms tone chunks each, both manifests sealed, and `Finalize` freezes it into a job.

   ```powershell
   $Api = "http://127.0.0.1:3300"; $Worker = "http://127.0.0.1:3301"
   $Scratch = Join-Path $env:TEMP ("tm-e2e-" + [guid]::NewGuid().ToString("N"))
   New-Item -ItemType Directory -Path $Scratch | Out-Null
   function Call($Method, $Path, $Token, $Body, $Key) {
     $headers = @{}
     if ($Token) { $headers["Authorization"] = "Bearer $Token" }
     if ($Key) { $headers["Idempotency-Key"] = $Key }
     $request = @{ Method = $Method; Uri = "$Api$Path"; Headers = $headers; UseBasicParsing = $true }
     if ($null -ne $Body) {
       if ($Body -is [string]) { $request.Body = $Body } else { $request.Body = ($Body | ConvertTo-Json -Compress -Depth 8) }
       $request.ContentType = "application/json"
     }
     try { Invoke-RestMethod @request }
     catch { Write-Host "HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" -ForegroundColor Yellow }
   }
   function WorkerCall($Method, $Path, $Headers, $Body) {
     $request = @{ Method = $Method; Uri = "$Worker/internal/v1/processing$Path"; Headers = $Headers; UseBasicParsing = $true }
     if ($null -ne $Body) { $request.Body = ($Body | ConvertTo-Json -Compress); $request.ContentType = "application/json" }
     try { Invoke-RestMethod @request }
     catch { Write-Host "HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" -ForegroundColor Yellow }
   }
   function NewKey { [guid]::NewGuid().ToString() }
   function Watch($JobId, $Token, $Until, $Seconds) {
     $last = ""; $end = (Get-Date).AddSeconds($Seconds)
     while ((Get-Date) -lt $end) {
       $j = Call GET "/api/v1/processing-jobs/$JobId" $Token
       $line = "{0,-14} {1,3}%" -f $j.status, $j.progressPercent
       if ($line -ne $last) { Write-Host $line; $last = $line }
       if ($Until -contains $j.status) { return $j }
       Start-Sleep -Milliseconds 400
     }
     Write-Host "timed out waiting for $($Until -join '/')" -ForegroundColor Red
   }
   function RunWorker($Options) {
     $out = Join-Path $env:TEMP ("tm-fw-" + [guid]::NewGuid().ToString("N") + ".log")
     $calls = $out + ".calls"
     $arguments = @("scripts/dev/fake-worker.mjs", "--url", $Worker, "--stage-delay-ms", "600", "--steps", "2", "--call-log", $calls) + $Options
     $p = Start-Process node -ArgumentList $arguments -NoNewWindow -PassThru -RedirectStandardOutput $out
     $null = $p.Handle
     [pscustomobject]@{ Process = $p; Log = $out; Calls = $calls }
   }
   function Stages($Run) {
     (Get-Content $Run.Calls | ConvertFrom-Json | Where-Object { $_.route -like "*/start" } | ForEach-Object { $_.stage }) -join " "
   }
   function NewMeeting { node scripts/dev/seed-meeting.mjs --api $Api | ConvertFrom-Json }
   function Finalize($S) { Call POST "/api/v1/meetings/$($S.meetingId)/processing-jobs" $S.leaderToken "{}" (NewKey) }
   function ReadChunk($JobId, $SessionId, $Sequence, $Headers, $OutFile) {
     try { Invoke-WebRequest -Uri "$Worker/internal/v1/processing/jobs/$JobId/audio/$SessionId/$Sequence" -Headers $Headers -OutFile $OutFile -PassThru -UseBasicParsing }
     catch { Write-Host "HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" -ForegroundColor Yellow }
   }
   function Probe($Label, $Uri, $Headers) {
     try { $x = Invoke-WebRequest -Uri $Uri -Headers $Headers -UseBasicParsing; "${Label}: HTTP $([int]$x.StatusCode)" }
     catch { "${Label}: HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" }
   }
   "helpers defined; scratch folder created: $(Test-Path $Scratch)"
   ```

   Output of the run:

   ```text
   helpers defined; scratch folder created: True
   ```

   **Expect:** `helpers defined; scratch folder created: True`.

3. **Seed a meeting and read its coverage.** The seed script creates two disposable accounts (a leader and a member), a project and one ended meeting, uploads three chunks for each participant through the real intake route and seals both manifests. It prints tokens for those accounts only.

   ```powershell
   $A = NewMeeting
   "seeded: $($A.sealed)"
   $cov = Call GET "/api/v1/meetings/$($A.meetingId)/recording-coverage" $A.leaderToken
   "meeting $($cov.meetingStatus); uploadReady $($cov.uploadReady); eligible $($cov.eligibleForFinalization)"
   foreach ($p in $cov.expectedParticipants) { "participant $($p.uploadStatus): $($p.sessions.Count) session, received $($p.sessions[0].receivedChunkCount) of $($p.sessions[0].expectedChunkCount)" }
   ```

   Output of the run:

   ```text
   seeded: both participants
   meeting ended; uploadReady True; eligible True
   participant complete: 1 session, received 3 of 3
   participant complete: 1 session, received 3 of 3
   ```

   **Expect:** `seeded: both participants`, a meeting that is `ended`, `uploadReady True` and `eligible True`, and two participants that are `complete` with 1 session and `received 3 of 3`.

4. **A meeting that is not ready cannot be finalized.** A second meeting leaves one manifest unsealed.

   ```powershell
   $N = node scripts/dev/seed-meeting.mjs --api $Api --leave-unsealed | ConvertFrom-Json
   $covN = Call GET "/api/v1/meetings/$($N.meetingId)/recording-coverage" $N.leaderToken
   "uploadReady: $($covN.uploadReady)  eligible: $($covN.eligibleForFinalization)"
   Call POST "/api/v1/meetings/$($N.meetingId)/processing-jobs" $N.leaderToken "{}" (NewKey)
   ```

   Output of the run:

   ```text
   uploadReady: False  eligible: False
   HTTP 409 {"error":"Conflict","message":"Every expected recording must be complete before processing.","code":"recordings_incomplete","coverage":{"meetingId":"d5e47631-cb38-4cda-945b-ac2881f3597b","meetingStatus":"ended","expectedParticipants":[{"participantId":"4d6fd6e4-b6f3-463d-932d-16c100577fcd","uploadStatus":"complete","sessions":[{"sessionId":"e418bec6-9a5a-4ca3-b058-71b30ae9df47","receivedChunkCount":3,"uploadStatus":"complete","expectedChunkCount":3,"missingSequenceRanges":[]}]},{"participantId":"6cafe598-c7c9-4f1d-9e00-91543706f27f","uploadStatus":"incomplete","sessions":[{"sessionId":"c4b76b83-0146-4427-9cb3-f8c0e49ecd73","receivedChunkCount":3,"uploadStatus":"incomplete","expectedChunkCount":null,"missingSequenceRanges":[]}]}],"uploadReady":false,"eligibleForFinalization":false}}
   ```

   **Expect:** `uploadReady: False  eligible: False`, then HTTP 409 `recordings_incomplete` with a `coverage` object in which one participant is `complete` and the other is `incomplete` with `expectedChunkCount` null. The IDs differ on every run.

5. **Finalize, replay and the guards around it.** A member cannot read coverage or finalize, the request needs an Idempotency-Key, the same key returns the same job, and a second key for the same meeting is refused.

   ```powershell
   Call POST "/api/v1/meetings/$($A.meetingId)/processing-jobs" $A.memberToken "{}" (NewKey)
   Call GET "/api/v1/meetings/$($A.meetingId)/recording-coverage" $A.memberToken
   Call POST "/api/v1/meetings/$($A.meetingId)/processing-jobs" $A.leaderToken "{}" $null
   $key = NewKey
   $jobA = Call POST "/api/v1/meetings/$($A.meetingId)/processing-jobs" $A.leaderToken "{}" $key
   "job: $($jobA.status) $($jobA.progressPercent)%; coverage $($jobA.inputCoverage); omissions $($jobA.omissions.Count); failure null: $($null -eq $jobA.failure)"
   $again = Call POST "/api/v1/meetings/$($A.meetingId)/processing-jobs" $A.leaderToken "{}" $key
   "same job on replay: $($again.id -eq $jobA.id)"
   Call POST "/api/v1/meetings/$($A.meetingId)/processing-jobs" $A.leaderToken "{}" (NewKey)
   "a member reads the job: $((Call GET "/api/v1/processing-jobs/$($jobA.id)" $A.memberToken).status)"
   "latest job of the meeting is the same: $((Call GET "/api/v1/meetings/$($A.meetingId)/processing-jobs/latest" $A.memberToken).id -eq $jobA.id)"
   ```

   Output of the run:

   ```text
   HTTP 403 {"error":"Forbidden","message":"Your project role does not allow this action.","code":"forbidden"}
   HTTP 403 {"error":"Forbidden","message":"Your project role does not allow this action.","code":"forbidden"}
   HTTP 400 {"error":"Bad Request","message":"An Idempotency-Key header of 1 to 128 printable characters is required.","code":"invalid_input"}
   job: queued 0%; coverage complete; omissions 0; failure null: True
   same job on replay: True
   HTTP 409 {"error":"Conflict","message":"Processing was already requested for this meeting.","code":"processing_already_requested"}
   a member reads the job: queued
   latest job of the meeting is the same: True
   ```

   **Expect:** HTTP 403 `forbidden` twice (a member cannot finalize or read coverage), HTTP 400 `invalid_input` about the Idempotency-Key, a job that is `queued 0%` with `coverage complete`, no omissions and a null failure, `same job on replay: True`, HTTP 409 `processing_already_requested` for a second key, and `queued` and `True` for the member's reads.

6. **The worker routes are closed to everyone without the worker token.** The worker routes do not exist on the public port, the worker token does nothing there, and the worker port answers 401 before it looks at anything else.

   ```powershell
   $claimBody = '{"workerId":"probe"}'
   try { Invoke-WebRequest -Method Post -Uri "$Api/internal/v1/processing/claims" -Headers @{ Authorization = "Bearer $($env:WORKER_API_TOKEN)" } -ContentType "application/json" -Body $claimBody -UseBasicParsing | Out-Null } catch { "public port, worker token: HTTP $([int]$_.Exception.Response.StatusCode)" }
   try { Invoke-WebRequest -Method Get -Uri "$Api/api/v1/projects" -Headers @{ Authorization = "Bearer $($env:WORKER_API_TOKEN)" } -UseBasicParsing | Out-Null } catch { "worker token on a public route: HTTP $([int]$_.Exception.Response.StatusCode)" }
   try { Invoke-WebRequest -Method Post -Uri "$Worker/internal/v1/processing/claims" -ContentType "application/json" -Body $claimBody -UseBasicParsing | Out-Null } catch { "worker port, no token: HTTP $([int]$_.Exception.Response.StatusCode)" }
   try { Invoke-WebRequest -Method Post -Uri "$Worker/internal/v1/processing/claims" -Headers @{ Authorization = "Bearer wrong-token-value-wrong-token-value-1234" } -ContentType "application/json" -Body $claimBody -UseBasicParsing | Out-Null } catch { "worker port, wrong token: HTTP $([int]$_.Exception.Response.StatusCode)" }
   try { Invoke-WebRequest -Method Post -Uri "$Worker/internal/v1/processing/claims" -Headers @{ Authorization = "Bearer $($A.leaderToken)" } -ContentType "application/json" -Body $claimBody -UseBasicParsing | Out-Null } catch { "worker port, a user's session token: HTTP $([int]$_.Exception.Response.StatusCode)" }
   try { Invoke-WebRequest -Method Get -Uri "$Worker/api/v1/health" -UseBasicParsing | Out-Null } catch { "worker port, a public route: HTTP $([int]$_.Exception.Response.StatusCode)" }
   ```

   Output of the run:

   ```text
   public port, worker token: HTTP 404
   worker token on a public route: HTTP 401
   worker port, no token: HTTP 401
   worker port, wrong token: HTTP 401
   worker port, a user's session token: HTTP 401
   worker port, a public route: HTTP 401
   ```

   **Expect:** HTTP 404 for the worker route on the public port, HTTP 401 for the worker token on a public route, and HTTP 401 on the worker port for no token, a wrong token, a user's session token and a public route (the token check comes first, so an unknown path also answers 401).

7. **The fake worker runs the job to the end.** The development fake worker claims the queued job, runs the six stages and completes it. The job reaches every stage in order with rising progress.

   ```powershell
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $jobA.id $A.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "worker exit code: $($run.Process.ExitCode); stages started: $(Stages $run)"
   ```

   Output of the run:

   ```text
   queued           0%
   preparing        0%
   preparing        2%
   transcribing     5%
   transcribing    27%
   synchronizing   50%
   synchronizing   55%
   extracting      60%
   extracting      72%
   summarizing     85%
   summarizing     90%
   validating      95%
   validating      97%
   succeeded      100%
   worker exit code: 0; stages started: preparing transcribing synchronizing extracting summarizing validating
   ```

   **Expect:** `queued 0%`, then each stage in order (`preparing`, `transcribing`, `synchronizing`, `extracting`, `summarizing`, `validating`) with rising progress up to 97, then `succeeded 100%`, worker exit code 0 and all six stages started. The lines between the stage changes depend on the polling and can differ by a line or two.

8. **Rerun a finished job.** Resume needs a failed job. `analysis_only` runs only the analysis stages. The old job is marked replaced, and only the newest job can be rerun.

   ```powershell
   Call POST "/api/v1/processing-jobs/$($jobA.id)/reruns" $A.leaderToken @{ mode = "resume_from_checkpoint" } (NewKey)
   $r2 = Call POST "/api/v1/processing-jobs/$($jobA.id)/reruns" $A.leaderToken @{ mode = "analysis_only" } (NewKey)
   "analysis_only rerun: $($r2.status) previous=$($r2.previousJobId -eq $jobA.id) mode=$($r2.rerunMode)"
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $r2.id $A.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "stages started: $(Stages $run)"
   "old job replaced: $((Call GET "/api/v1/processing-jobs/$($jobA.id)" $A.leaderToken).supersededAt -ne $null)"
   Call POST "/api/v1/processing-jobs/$($jobA.id)/reruns" $A.leaderToken @{ mode = "from_start" } (NewKey)
   ```

   Output of the run:

   ```text
   HTTP 409 {"error":"Conflict","message":"Only a failed job can resume from a checkpoint.","code":"rerun_requires_failed_job"}
   analysis_only rerun: queued previous=True mode=analysis_only
   queued          60%
   extracting      60%
   extracting      72%
   extracting      85%
   summarizing     85%
   summarizing     90%
   summarizing     95%
   validating      95%
   validating      97%
   succeeded      100%
   stages started: extracting summarizing validating
   old job replaced: True
   HTTP 409 {"error":"Conflict","message":"A later job already replaced this one. Rerun the latest job.","code":"job_superseded"}
   ```

   **Expect:** HTTP 409 `rerun_requires_failed_job` for a resume of a finished job, then `analysis_only rerun: queued previous=True mode=analysis_only`. The watch starts at `queued 60%` and the worker starts only `extracting summarizing validating`. The old job shows as replaced (`True`) and a rerun of it is HTTP 409 `job_superseded`.

9. **A failure, then each rerun mode.** A failure a worker reports is final: nothing retries it. Meeting B fails at transcribing and is resumed, meeting C fails at extracting and is rerun with `analysis_only`, and meeting D fails at transcribing and is rerun with `from_start`.

   ```powershell
   $B = NewMeeting; $jobB = Finalize $B
   $run = RunWorker @("--fail-at", "transcribing", "--fail-code", "demo_failure", "--wait-seconds", "10")
   $failed = Watch $jobB.id $B.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "failure: $($failed.failure.stage) $($failed.failure.code); stages started: $(Stages $run)"
   Call POST "/api/v1/processing-jobs/$($jobB.id)/reruns" $B.leaderToken @{ mode = "analysis_only" } (NewKey)
   $rB = Call POST "/api/v1/processing-jobs/$($jobB.id)/reruns" $B.leaderToken @{ mode = "resume_from_checkpoint" } (NewKey)
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $rB.id $B.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "resume stages started: $(Stages $run)"

   $C = NewMeeting; $jobC = Finalize $C
   $run = RunWorker @("--fail-at", "extracting", "--wait-seconds", "10")
   $null = Watch $jobC.id $C.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   $rC = Call POST "/api/v1/processing-jobs/$($jobC.id)/reruns" $C.leaderToken @{ mode = "analysis_only" } (NewKey)
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $rC.id $C.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "analysis stages started: $(Stages $run)"

   $D = NewMeeting; $jobD = Finalize $D
   $run = RunWorker @("--fail-at", "transcribing", "--wait-seconds", "10")
   $null = Watch $jobD.id $D.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   $rD = Call POST "/api/v1/processing-jobs/$($jobD.id)/reruns" $D.leaderToken @{ mode = "from_start" } (NewKey)
   $run = RunWorker @("--wait-seconds", "10")
   $null = Watch $rD.id $D.leaderToken @("succeeded", "failed") 60
   $run.Process.WaitForExit()
   "from_start stages started: $(Stages $run)"
   ```

   Output of the run:

   ```text
   queued           0%
   preparing        0%
   preparing        2%
   transcribing     5%
   failed          27%
   failure: transcribing demo_failure; stages started: preparing transcribing
   HTTP 409 {"error":"Conflict","message":"Analysis only needs a job whose transcript is complete.","code":"rerun_requires_transcript"}
   queued           5%
   transcribing     5%
   transcribing    27%
   synchronizing   50%
   synchronizing   55%
   extracting      60%
   extracting      72%
   extracting      85%
   summarizing     85%
   summarizing     90%
   validating      95%
   validating      97%
   succeeded      100%
   resume stages started: transcribing synchronizing extracting summarizing validating
   queued           0%
   preparing        0%
   preparing        2%
   transcribing     5%
   transcribing    27%
   transcribing    50%
   synchronizing   50%
   synchronizing   55%
   extracting      60%
   failed          72%
   queued          60%
   extracting      60%
   extracting      72%
   summarizing     85%
   summarizing     90%
   summarizing     95%
   validating      95%
   validating      97%
   validating      99%
   succeeded      100%
   analysis stages started: extracting summarizing validating
   queued           0%
   preparing        0%
   preparing        2%
   transcribing     5%
   failed          27%
   queued           0%
   preparing        0%
   preparing        2%
   transcribing     5%
   transcribing    27%
   synchronizing   50%
   synchronizing   55%
   synchronizing   60%
   extracting      60%
   extracting      72%
   summarizing     85%
   summarizing     90%
   validating      95%
   validating      97%
   validating      99%
   succeeded      100%
   from_start stages started: preparing transcribing synchronizing extracting summarizing validating
   ```

   **Expect:** The first job ends `failed 27%` with `failure: transcribing demo_failure` after `preparing transcribing`, and `analysis_only` on it is HTTP 409 `rerun_requires_transcript`. The resume job starts at `queued 5%`, skips `preparing` and ends `succeeded 100%`. After a failure at `extracting` (72%), `analysis_only` is accepted at `queued 60%` and starts `extracting summarizing validating`. `from_start` after a failure at `transcribing` starts all six stages. Every rerun ends `succeeded 100%`.

10. **Kill a worker mid-stage and watch the lease expire.** `--die-at` ends the process without a failure report or another heartbeat, which is what a crash looks like to the API. This step waits for the 15-second lease and the sweep.

```powershell
$F = NewMeeting; $jobF = Finalize $F
$run = RunWorker @("--die-at", "transcribing", "--wait-seconds", "10")
$run.Process.WaitForExit()
"first worker exit code: $($run.Process.ExitCode)"
$stamp = Get-Date
$null = Watch $jobF.id $F.leaderToken @("queued") 90
"back in the queue after $([int]((Get-Date) - $stamp).TotalSeconds) s"
$run = RunWorker @("--wait-seconds", "10")
$null = Watch $jobF.id $F.leaderToken @("succeeded", "failed") 60
$run.Process.WaitForExit()
Get-Content $run.Log | Select-Object -First 1
"second worker stages started: $(Stages $run)"
```

Output of the run:

```text
first worker exit code: 137
transcribing    27%
queued          27%
back in the queue after 24 s
queued          27%
transcribing    27%
synchronizing   50%
synchronizing   55%
extracting      60%
extracting      72%
extracting      85%
summarizing     85%
summarizing     90%
validating      95%
validating      97%
succeeded      100%
[fake-worker fake-3bf1a2e3] Claimed a job (attempt 2). Next stage: transcribing.
second worker stages started: transcribing synchronizing extracting summarizing validating
```

**Expect:** Exit code 137, a job that stays at `transcribing 27%` until the 15-second lease ends and the sweep (every 15 seconds) finds it, then `queued 27%` (progress is kept). It took 24 s here; expect 15 to 30 s. The second worker prints `Claimed a job (attempt 2). Next stage: transcribing.` after its own generated name, starts `transcribing synchronizing extracting summarizing validating` and the job ends `succeeded 100%`.

11. **Run out of attempts.** With two attempts allowed, a second death fails the job for good.

```powershell
$Gm = NewMeeting; $jobG = Finalize $Gm
$run = RunWorker @("--die-at", "preparing", "--wait-seconds", "10")
$run.Process.WaitForExit()
$null = Watch $jobG.id $Gm.leaderToken @("queued") 90
$run = RunWorker @("--die-at", "preparing", "--wait-seconds", "10")
$run.Process.WaitForExit()
$gone = Watch $jobG.id $Gm.leaderToken @("failed") 90
"final: $($gone.status) $($gone.failure.code)"
```

Output of the run:

```text
preparing        2%
queued           2%
preparing        2%
failed           2%
final: failed max_attempts_exceeded
```

**Expect:** `final: failed max_attempts_exceeded`, after the job returned to `queued 2%` once.

12. **Raw worker calls and a late write.** Claim by hand, then send wrong, foreign and late credentials. Afterwards a fake worker finishes the job so that the queue is empty for the audio steps.

```powershell
$H = NewMeeting; $jobH = Finalize $H
$auth = @{ Authorization = "Bearer $($env:WORKER_API_TOKEN)" }
$claim = WorkerCall POST "/claims" $auth @{ workerId = "by-hand" }
"claimed: attempt $($claim.attempt) fencing $($claim.fencingToken)"
$mine = @{ Authorization = $auth.Authorization; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = [string]$claim.fencingToken }
$wrong = @{ Authorization = $auth.Authorization; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = "999" }
$other = @{ Authorization = $auth.Authorization; "X-Worker-Id" = "someone-else"; "X-Fencing-Token" = [string]$claim.fencingToken }
WorkerCall POST "/jobs/$($claim.jobId)/heartbeat" $wrong @{}
WorkerCall POST "/jobs/$($claim.jobId)/heartbeat" $other @{}
"right credentials: $((WorkerCall POST "/jobs/$($claim.jobId)/heartbeat" $mine @{}).status)"
Start-Sleep -Seconds 20
"after the lease ended:"
WorkerCall POST "/jobs/$($claim.jobId)/heartbeat" $mine @{}
$run = RunWorker @("--wait-seconds", "40")
$done = Watch $jobH.id $H.leaderToken @("succeeded", "failed") 90
$run.Process.WaitForExit()
"queue cleared: $($done.status)"
```

Output of the run:

```text
claimed: attempt 1 fencing 1
HTTP 409 {"error":"Conflict","message":"This worker no longer holds the job. Stop work on it and claim again.","code":"lease_lost"}
HTTP 409 {"error":"Conflict","message":"This worker no longer holds the job. Stop work on it and claim again.","code":"lease_lost"}
right credentials: queued
after the lease ended:
HTTP 409 {"error":"Conflict","message":"This worker no longer holds the job. Stop work on it and claim again.","code":"lease_lost"}
queued           0%
preparing        0%
preparing        2%
transcribing     5%
transcribing    27%
transcribing    50%
synchronizing   50%
synchronizing   55%
extracting      60%
extracting      72%
summarizing     85%
summarizing     90%
validating      95%
validating      97%
succeeded      100%
queue cleared: succeeded
```

**Expect:** `claimed: attempt 1 fencing 1`, HTTP 409 `lease_lost` for the wrong fencing token and for the other worker name, `right credentials: queued` (the lease is extended), and HTTP 409 `lease_lost` for the right credentials once the 15-second lease has ended with no heartbeat in between. The fake worker then claims and finishes the job: `queue cleared: succeeded`.

13. **A withdrawal after the freeze blocks `from_start` but not resume.** Meeting E fails at transcribing and then the member withdraws consent. The member's audio is quarantined, the frozen job is unchanged, starting over would feed the withdrawn participant's audio to the worker again so it is refused, and resuming is allowed.

```powershell
$E = NewMeeting; $jobE = Finalize $E
$covE = Call GET "/api/v1/meetings/$($E.meetingId)/recording-coverage" $E.leaderToken
$run = RunWorker @("--fail-at", "transcribing", "--wait-seconds", "10")
$null = Watch $jobE.id $E.leaderToken @("succeeded", "failed") 60
$run.Process.WaitForExit()
$part = (Call GET "/api/v1/meetings/$($E.meetingId)/participants" $E.leaderToken).items | Where-Object { $_.displayName -eq "seed-member" }
$sidE = ($covE.expectedParticipants | Where-Object { $_.participantId -eq $part.id }).sessions[0].sessionId
$notice = (Call GET "/api/v1/meetings/$($E.meetingId)/consent-notice" $E.memberToken).version
"decision: $((Call POST "/api/v1/participants/$($part.id)/consents" $E.memberToken @{ decision = "withdrawn"; noticeVersion = $notice } (NewKey)).decision)"
"member's session: $((Call GET "/api/v1/recording-sessions/$sidE" $E.memberToken).session.status)"
$frozen = Call GET "/api/v1/processing-jobs/$($jobE.id)" $E.leaderToken
"frozen job: $($frozen.status), coverage $($frozen.inputCoverage), omissions $($frozen.omissions.Count)"
Call POST "/api/v1/processing-jobs/$($jobE.id)/reruns" $E.leaderToken @{ mode = "from_start" } (NewKey)
$rE = Call POST "/api/v1/processing-jobs/$($jobE.id)/reruns" $E.leaderToken @{ mode = "resume_from_checkpoint" } (NewKey)
"resume after the withdrawal: $($rE.status)"
$run = RunWorker @("--wait-seconds", "10")
$last = Watch $rE.id $E.leaderToken @("succeeded", "failed") 60
$run.Process.WaitForExit()
"resumed job: $($last.status)"
```

Output of the run:

```text
queued           0%
preparing        0%
preparing        2%
transcribing     5%
failed          27%
decision: withdrawn
member's session: quarantined
frozen job: failed, coverage complete, omissions 0
HTTP 409 {"error":"Conflict","message":"A participant withdrew consent after the recordings were frozen. Resume from a checkpoint or rerun the analysis instead.","code":"rerun_blocked_by_withdrawal"}
resume after the withdrawal: queued
queued           5%
transcribing     5%
transcribing    27%
synchronizing   50%
synchronizing   55%
extracting      60%
extracting      72%
extracting      85%
summarizing     85%
summarizing     90%
validating      95%
validating      97%
succeeded      100%
resumed job: succeeded
```

**Expect:** `decision: withdrawn`, `member's session: quarantined`, the frozen job unchanged (`failed, coverage complete, omissions 0`), HTTP 409 `rerun_blocked_by_withdrawal` for `from_start`, `resume after the withdrawal: queued` and a resumed job that ends `succeeded`.

14. **Claim a job by hand and read one chunk of its audio.** The checked audio read sends one frozen chunk after it checks the worker token, the lease, the frozen inputs, the participant's consent and the stored digest. The claim lease lasts 15 seconds, so run this step and the next two straight after each other (paste them together), or repeat from this step with a new meeting. The saved file must hash to the receipt in the manifest, and FFmpeg decodes it when it is installed.

```powershell
$I = NewMeeting; $jobI = Finalize $I
$auth = @{ Authorization = "Bearer $($env:WORKER_API_TOKEN)" }
$claim = WorkerCall POST "/claims" $auth @{ workerId = "by-hand" }
$mine = @{ Authorization = $auth.Authorization; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = [string]$claim.fencingToken }
$manifest = WorkerCall GET "/jobs/$($jobI.id)/manifest" $mine
"claimed the new job: $($claim.jobId -eq $jobI.id); manifest: $($manifest.sessions.Count) sessions, $($manifest.chunks.Count) chunks"
$first = $manifest.chunks[0]
$file = Join-Path $Scratch "chunk0.flac"
$r = ReadChunk $jobI.id $first.sessionId $first.sequence $mine $file
"status: $($r.StatusCode)"
"content-type: $($r.Headers['Content-Type']); length: $($r.Headers['Content-Length']); cache-control: $($r.Headers['Cache-Control'])"
"duration: $($r.Headers['X-Chunk-Duration-Ms']) ms; start offset: $($r.Headers['X-Chunk-Start-Offset-Ms']) ms"
$hash = (Get-FileHash -Algorithm SHA256 -Path $file).Hash.ToLower()
"file sha256 equals the receipt in the manifest: $($hash -eq $first.sha256)"
"header sha256 equals the receipt: $($r.Headers['X-Chunk-Sha256'] -eq $first.sha256)"
"file size equals byteLength: $((Get-Item $file).Length -eq $first.byteLength)"
if (Get-Command ffmpeg -ErrorAction SilentlyContinue) { ffmpeg -v error -i $file -f null - ; "ffmpeg decode exit code: $LASTEXITCODE" } else { "ffmpeg is not installed: decode skipped" }
```

Output of the run:

```text
claimed the new job: True; manifest: 2 sessions, 6 chunks
status: 200
content-type: audio/flac; length: 1955; cache-control: no-store
duration: 200 ms; start offset: 0 ms
file sha256 equals the receipt in the manifest: True
header sha256 equals the receipt: True
file size equals byteLength: True
ffmpeg decode exit code: 0
```

**Expect:** `claimed the new job: True; manifest: 2 sessions, 6 chunks`, status 200, `audio/flac`, `no-store`, a duration of 200 ms and an offset of 0, three `True` lines and `ffmpeg decode exit code: 0` (or `ffmpeg is not installed: decode skipped`). The length of 1955 bytes belongs to this synthetic tone and may differ between versions of the seed script.

15. **What the audio read refuses.** Each probe must be refused with the answer named below and no bytes.

```powershell
"heartbeat keeps the lease: $((WorkerCall POST "/jobs/$($jobI.id)/heartbeat" $mine @{}).status)"
$base = "$Worker/internal/v1/processing/jobs/$($jobI.id)/audio"
$path0 = "$base/$($first.sessionId)/$($first.sequence)"
Probe "no token" $path0 @{ "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = [string]$claim.fencingToken }
Probe "wrong token" $path0 @{ Authorization = "Bearer wrong-token-value-wrong-token-value-1234"; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = [string]$claim.fencingToken }
Probe "a user's session token" $path0 @{ Authorization = "Bearer $($I.leaderToken)"; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = [string]$claim.fencingToken }
Probe "no lease headers" $path0 $auth
Probe "wrong fencing token" $path0 @{ Authorization = $auth.Authorization; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = "999" }
Probe "another worker name" $path0 @{ Authorization = $auth.Authorization; "X-Worker-Id" = "someone-else"; "X-Fencing-Token" = [string]$claim.fencingToken }
Probe "a sequence outside the job" "$base/$($first.sessionId)/99" $mine
Probe "an unknown session" "$base/$([guid]::NewGuid())/0" $mine
Probe "a path instead of a session" "$base/..%2F..%2Fetc%2Fpasswd/0" $mine
Probe "a path instead of a sequence" "$base/$($first.sessionId)/..%2F1" $mine
Probe "no listing" $base $mine
Probe "the public port" "$Api/internal/v1/processing/jobs/$($jobI.id)/audio/$($first.sessionId)/0" $mine
```

Output of the run:

```text
heartbeat keeps the lease: queued
no token: HTTP 401 {"error":"Unauthorized","message":"A valid worker token is required.","code":"worker_unauthorized"}
wrong token: HTTP 401 {"error":"Unauthorized","message":"A valid worker token is required.","code":"worker_unauthorized"}
a user's session token: HTTP 401 {"error":"Unauthorized","message":"A valid worker token is required.","code":"worker_unauthorized"}
no lease headers: HTTP 400 {"error":"Bad Request","message":"Send a job ID, an X-Worker-Id header and an X-Fencing-Token header.","code":"invalid_input"}
wrong fencing token: HTTP 409 {"error":"Conflict","message":"This worker no longer holds the job. Stop work on it and claim again.","code":"lease_lost"}
another worker name: HTTP 409 {"error":"Conflict","message":"This worker no longer holds the job. Stop work on it and claim again.","code":"lease_lost"}
a sequence outside the job: HTTP 404 {"error":"Not Found","message":"Audio chunk not found.","code":"audio_chunk_not_found"}
an unknown session: HTTP 404 {"error":"Not Found","message":"Audio chunk not found.","code":"audio_chunk_not_found"}
a path instead of a session: HTTP 400 {"error":"Bad Request","message":"Send a session ID and a chunk sequence number.","code":"invalid_input"}
a path instead of a sequence: HTTP 400 {"error":"Bad Request","message":"Send a session ID and a chunk sequence number.","code":"invalid_input"}
no listing: HTTP 404 {"error":"Not Found","message":"Route not found.","code":"not_found"}
the public port: HTTP 404 {"error":"Not Found","message":"Route not found."}
```

**Expect:** `heartbeat keeps the lease: queued`, HTTP 401 `worker_unauthorized` for no token, a wrong token and a user's session token, HTTP 400 `invalid_input` without lease headers, HTTP 409 `lease_lost` for the wrong fencing token and for the other worker name, HTTP 404 `audio_chunk_not_found` for the sequence outside the job and for the unknown session, HTTP 400 `invalid_input` for both path-like values, HTTP 404 `not_found` for the listing, and HTTP 404 on the public port.

16. **A withdrawal during a running job.** The member withdraws while the job runs. The member's chunk is refused, the leader's chunk still reads, the job is not failed and it finishes.

```powershell
$parts = (Call GET "/api/v1/meetings/$($I.meetingId)/participants" $I.leaderToken).items
$memberPart = $parts | Where-Object { $_.displayName -eq "seed-member" }
$leaderPart = $parts | Where-Object { $_.displayName -eq "seed-leader" }
$memberSession = ($manifest.sessions | Where-Object { $_.participantId -eq $memberPart.id }).sessionId
$leaderSession = ($manifest.sessions | Where-Object { $_.participantId -eq $leaderPart.id }).sessionId
$memberChunk = $manifest.chunks | Where-Object { $_.sessionId -eq $memberSession } | Select-Object -First 1
$leaderChunk = $manifest.chunks | Where-Object { $_.sessionId -eq $leaderSession } | Select-Object -First 1
"preparing started: $((WorkerCall POST "/jobs/$($jobI.id)/stages/preparing/start" $mine @{}).status)"
"before the withdrawal, the member's chunk: HTTP $((ReadChunk $jobI.id $memberChunk.sessionId $memberChunk.sequence $mine (Join-Path $Scratch 'member-before.flac')).StatusCode)"
$notice = (Call GET "/api/v1/meetings/$($I.meetingId)/consent-notice" $I.memberToken).version
"decision: $((Call POST "/api/v1/participants/$($memberPart.id)/consents" $I.memberToken @{ decision = "withdrawn"; noticeVersion = $notice } (NewKey)).decision)"
$afterFile = Join-Path $Scratch "member-after.flac"
$null = ReadChunk $jobI.id $memberChunk.sessionId $memberChunk.sequence $mine $afterFile
"member file written after the refusal: $(Test-Path $afterFile)"
"the leader's chunk: HTTP $((ReadChunk $jobI.id $leaderChunk.sessionId $leaderChunk.sequence $mine (Join-Path $Scratch 'leader-after.flac')).StatusCode)"
$running = Call GET "/api/v1/processing-jobs/$($jobI.id)" $I.leaderToken
"job after the refusal: $($running.status); failure is null: $($null -eq $running.failure)"
"the public job names the participant: $(($running | ConvertTo-Json -Depth 8).Contains($memberPart.id))"
foreach ($stage in "preparing", "transcribing", "synchronizing", "extracting", "summarizing", "validating") {
  if ($stage -ne "preparing") { $null = WorkerCall POST "/jobs/$($jobI.id)/stages/$stage/start" $mine @{} }
  $null = WorkerCall POST "/jobs/$($jobI.id)/stages/$stage/complete" $mine @{}
}
$null = WorkerCall POST "/jobs/$($jobI.id)/complete" $mine @{}
$ended = Call GET "/api/v1/processing-jobs/$($jobI.id)" $I.leaderToken
"job at the end: $($ended.status) $($ended.progressPercent)%"
"after the job ended, the leader's chunk:"
$null = ReadChunk $jobI.id $leaderChunk.sessionId $leaderChunk.sequence $mine (Join-Path $Scratch 'leader-ended.flac')
```

Output of the run:

```text
preparing started: preparing
before the withdrawal, the member's chunk: HTTP 200
decision: withdrawn
HTTP 409 {"error":"Conflict","message":"This audio can no longer be read. Skip it and carry on with the job.","code":"consent_withdrawn"}
member file written after the refusal: False
the leader's chunk: HTTP 200
job after the refusal: preparing; failure is null: True
the public job names the participant: False
job at the end: succeeded 100%
after the job ended, the leader's chunk:
HTTP 409 {"error":"Conflict","message":"The processing job has already finished.","code":"job_finished"}
```

**Expect:** The member's chunk reads with 200 before the withdrawal and the decision is `withdrawn`. The member's chunk then answers HTTP 409 `consent_withdrawn` and no file is written (`False`), the leader's chunk answers 200, the job is still `preparing` with a null failure, the public job does not name the participant (`False`), the job ends `succeeded 100%` and a read after that answers HTTP 409 `job_finished`.

17. **A damaged and a missing file.** This uses a second meeting, so the first job's files stay intact. The commands change a file only inside the throwaway container. A damaged or missing file answers 503 and the receipt is kept.

```powershell
$J = NewMeeting; $jobJ = Finalize $J
$claim2 = WorkerCall POST "/claims" $auth @{ workerId = "by-hand-2" }
$two = @{ Authorization = $auth.Authorization; "X-Worker-Id" = "by-hand-2"; "X-Fencing-Token" = [string]$claim2.fencingToken }
$man2 = WorkerCall GET "/jobs/$($jobJ.id)/manifest" $two
$c0 = $man2.chunks[0]; $c1 = $man2.chunks[1]
$namespace = (docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_e2e_check -t -A -c "select namespace from audio_storage_identity").Trim()
$key0 = (docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_e2e_check -t -A -c "select storage_key from audio_chunks where session_id = '$($c0.sessionId)' and sequence = $($c0.sequence)").Trim()
$key1 = (docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_e2e_check -t -A -c "select storage_key from audio_chunks where session_id = '$($c1.sessionId)' and sequence = $($c1.sequence)").Trim()
$f0 = "/var/lib/tracemate/audio/$namespace/$key0.flac"; $f1 = "/var/lib/tracemate/audio/$namespace/$key1.flac"
docker exec tm-e2e-api sh -c "cp -p $f0 /tmp/keep0.flac && printf 'X' | dd of=$f0 bs=1 seek=40 conv=notrunc 2>/dev/null"
"damaged chunk (same length, one byte changed):"
$null = ReadChunk $jobJ.id $c0.sessionId $c0.sequence $two (Join-Path $Scratch "damaged.flac")
"file written after the refusal: $(Test-Path (Join-Path $Scratch 'damaged.flac'))"
docker exec tm-e2e-api sh -c "rm $f1"
"missing chunk:"
$null = ReadChunk $jobJ.id $c1.sessionId $c1.sequence $two (Join-Path $Scratch "missing.flac")
"receipts kept for that session: $(docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_e2e_check -t -A -c "select count(*) from audio_chunks where session_id = '$($c0.sessionId)'")"
"the file of the damaged chunk is still there: $((docker exec tm-e2e-api sh -c "test -f $f0 && echo yes").Trim())"
docker exec tm-e2e-api sh -c "cp -p /tmp/keep0.flac $f0"
"after restoring the bytes: HTTP $((ReadChunk $jobJ.id $c0.sessionId $c0.sequence $two (Join-Path $Scratch 'restored.flac')).StatusCode)"
```

Output of the run:

```text
damaged chunk (same length, one byte changed):
HTTP 503 {"error":"Service Unavailable","message":"The stored audio could not be verified. The recording is kept.","code":"audio_chunk_unavailable"}
file written after the refusal: False
missing chunk:
HTTP 503 {"error":"Service Unavailable","message":"The stored audio could not be verified. The recording is kept.","code":"audio_chunk_unavailable"}
receipts kept for that session: 3
the file of the damaged chunk is still there: yes
after restoring the bytes: HTTP 200
```

**Expect:** HTTP 503 `audio_chunk_unavailable` for the damaged and for the missing chunk, no file written (`False`), `receipts kept for that session: 3`, `yes`, and HTTP 200 once the bytes are back.

18. **The logs hold no secret and no audio detail.** The API logs one line per audio read with the job ID, session ID, sequence and outcome only.

```powershell
$logs = docker logs tm-e2e-api 2>&1 | Out-String
$reads = ($logs -split "`n") | Where-Object { $_ -like '*"msg":"Audio read."*' }
"audio read log lines: $($reads.Count)"
$reads | Select-Object -First 1 | ForEach-Object { "fields of one line: " + (($_ | ConvertFrom-Json).PSObject.Properties.Name -join ",") }
"log holds the worker token: $($logs.Contains($env:WORKER_API_TOKEN))"
"log holds a chunk digest: $($logs.Contains($first.sha256))"
"log holds a storage key: $($logs.Contains($key0))"
"log holds the worker name: $($logs.Contains('by-hand'))"
```

Output of the run:

```text
audio read log lines: 12
fields of one line: level,time,pid,hostname,listener,reqId,jobId,sessionId,sequence,outcome,msg
log holds the worker token: False
log holds a chunk digest: False
log holds a storage key: False
log holds the worker name: False
```

**Expect:** One line per audio read that reached the route (12 here), each carrying the Fastify fields `level`, `time`, `pid`, `hostname`, `listener`, `reqId` and `msg` and, from the route, only `jobId`, `sessionId`, `sequence` and `outcome`, and `False` four times.

19. **Clean up.** This stops only the container this walkthrough started, drops only its database, removes only its image, the worker logs and the scratch folder it wrote in the temp folder, and clears the token from this window. The disposable accounts live in that database.

```powershell
docker stop tm-e2e-api
docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "DROP DATABASE tracemate_e2e_check WITH (FORCE)"
docker rmi tracemate-api:e2e-check | Select-Object -First 1
Remove-Item -Recurse -Force $Scratch
Remove-Item "$env:TEMP\tm-fw-*"
Remove-Item Env:WORKER_API_TOKEN
"leftovers: containers $(@(docker ps -a --format '{{.Names}}' | Where-Object { $_ -like 'tm-e2e*' }).Count), scratch folder $(Test-Path $Scratch), worker logs $(@(Get-ChildItem $env:TEMP -Filter 'tm-fw-*').Count)"
```

Output of the run:

```text
tm-e2e-api
DROP DATABASE
Untagged: tracemate-api:e2e-check
leftovers: containers 0, scratch folder False, worker logs 0
```

**Expect:** The container stops (it removes itself), the database is dropped, the image is untagged and `leftovers: containers 0, scratch folder False, worker logs 0`.

## Partial finalize (Task 3.4)

[ADR 030](decisions/030-processing-jobs.md#partial-finalize-task-34) records the design. Status: **implemented and verified by automated tests and by the PowerShell steps below on one Windows laptop.** Not verified: any real speech or extraction worker (the fake worker does no speech or language work), a desktop screen (none exists and the desktop does not call Finalize), two laptops, macOS and hosted CI (the Actions minutes limit has ended). The `participant_omitted` reason and the other details marked proposed in the ADR awaited team approval; the maintainer accepted ADR 030 as implemented on 2026-12-23.

### Automated checks

| File                                                                                            | New tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [omissions.test.ts](../apps/api/tests/omissions.test.ts)                                        | 14        | The body rules (no body, `{}`, empty list, 50 and 51 IDs, duplicates in any case, malformed shapes), every omission reason including the three `participant_omitted` cases, and the order of the refusals.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [processing.integration.ts](../apps/api/tests/processing.integration.ts) (`test:db`)            | 25        | Live HTTP on disposable PostgreSQL: a complete meeting unchanged; each reason; all sessions of a participant left out; one identical `invalid_omission` for a complete, unknown, foreign, declined, pending or withdrawn ID; partly named and fully named meetings; malformed bodies; permissions; replay, another body and a released key; a participant finishing between the coverage read and the write; a seal and a withdrawal on both sides of the write; a withdrawn participant never named; two concurrent Finalize requests; the job and latest reads; the meeting end and an earlier job answered before the omissions; the sign-in and role judged before the body is read, invalid JSON included. |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts) (`test:db`)            | 1         | The worker manifest lists only the included session, and the three rerun modes keep the coverage, the omissions and the same inputs, also after the left-out participant withdraws.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [worker-audio.integration.ts](../apps/api/tests/worker-audio.integration.ts) (`test:db`, Linux) | 1         | With real uploads, every chunk of a left-out participant is `404 audio_chunk_not_found`, their sealed session included, while the other participant's bytes are served.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [openapi.test.ts](../apps/api/tests/openapi.test.ts)                                            | 1         | The request schema and the list of omission reasons.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

One existing assertion changed with intentional behavior: the OpenAPI test required Finalize to have no request body, and now requires an optional one. No other existing test changed.

The race tests do not depend on timing. A second database client holds one row lock, the test waits until `pg_stat_activity` shows the requests blocked, and only then releases it. To pause Finalize after it has the meeting row, the client locks the caller's membership row. To pause a seal or a withdrawal there, it locks the participant row.

### Local verification instead of CI

Run on 2026-12-12 on Windows 11 with Node 24 and PostgreSQL 17 in Docker on host port 5433.

The results below are for the branch after `dev` was merged into it (with the FE-02 desktop design work). `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm run format:check` and `npm run build` passed. `npm test` passed (86 files, 1,552 tests passed, 3 skipped), and the OpenAPI test alone passed 39 of 39.

`npm run test:db` ran one file at a time in a Linux container (the API image with Node 24 and FFmpeg, `npm ci` inside, PostgreSQL on the host), at default timeouts: all 229 tests passed in 411 s (`processing` 57, `projects` 49, `worker-api` 46, `worker-audio` 21, `recordings` 19, `database` 16, `presence` 13, `meetings` 8). That is the 202 of Task 3.2 plus 27 new database tests. Before the merge, one full run passed 229 of 229, and two full runs before the review changes (the restored `eligibleForFinalization` check on the empty-list path and two more tests) passed 227 of 227. The Python tests did not run, because no worker code changed. Hosted CI has not run.

### Manual Windows steps

Written for Windows PowerShell 5.1 and run on 2026-12-12 with PowerShell 5.1.26100.10248 and Docker Desktop. The commands below ran as one saved script with a marker line before each step, so each output block is real output, and the pacing of a person between steps is untested. The first run had a mistake in step 9 of the script itself (it read `id` instead of `participant.id` from the own-attendance read); it was corrected and the whole walkthrough ran again from a clean start, which is the run shown. It was run by the author of the change, not by a second person. IDs differ on every run. The walkthrough ran once more on 2026-12-13, on the merged branch, with the commands taken from this section. Every step matched its **Expect** text. The outputs of steps 1 to 3, 5, 6, 9, 11 and 12 were identical and step 4 differed only in IDs. The outputs of steps 7, 8 and 10 differed only in which progress values the polling caught and in the order of two participant lines, so those three blocks now show this later run.

Run every step in one PowerShell 5.1 window opened in the repository root. The Compose PostgreSQL from `npm run infra:up` (container `tracemate-postgres-1`, host port 5433) must be running, and ports 3300 and 3301 must be free.

1. **Build and start a throwaway API with the worker listener.** It uses its own database, a memory-backed audio folder and a lease of 15 seconds. The worker port is published on loopback for this check only; a real deployment never publishes it. If the database exists from an earlier attempt, drop it first, because it remembers the audio volume of that container.

   ```powershell
   npm run build:packages | Out-Null
   docker build -q -f apps/api/Dockerfile -t tracemate-api:pr34-check . | Out-Null
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "CREATE DATABASE tracemate_pr34_check"
   $secret = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
   $env:WORKER_API_TOKEN = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
   docker run -d --rm --name tm-pr34-api -p 127.0.0.1:3300:3000 -p 127.0.0.1:3301:3001 --tmpfs "/var/lib/tracemate/audio:uid=1000,gid=1000,mode=700" -e NODE_ENV=production -e API_HOST=0.0.0.0 -e API_PORT=3000 -e "DATABASE_URL=postgresql://tracemate:tracemate_local@host.docker.internal:5433/tracemate_pr34_check" -e API_AUDIO_STORAGE_DIRECTORY=/var/lib/tracemate/audio -e "JWT_SECRET=$secret" -e "WORKER_API_TOKEN=$($env:WORKER_API_TOKEN)" -e WORKER_API_HOST=0.0.0.0 -e WORKER_API_PORT=3001 -e WORKER_API_LEASE_SECONDS=15 tracemate-api:pr34-check sh -c "node dist/db/migrate-cli.js && node dist/index.js" | Out-Null
   Start-Sleep -Seconds 8
   "health: $((Invoke-RestMethod http://127.0.0.1:3300/api/v1/health).status)"
   "migrations: $(docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_pr34_check -t -A -c 'select count(*) from drizzle.__drizzle_migrations')"
   ```

   Output of the run:

   ```text
   CREATE DATABASE
   health: ok
   migrations: 9
   ```

   **Expect:** `CREATE DATABASE`, `health: ok` and `migrations: 9`. Task 3.4 adds no migration.

2. **Define the helpers.** `Call` talks to the public API and prints `HTTP <status> <body>` for an error answer. `Omit` writes the request body, `Finalize` sends it, and `ShowCoverage` and `ShowJob` print the parts that matter. `RunWorker` starts the development fake worker, `Watch` prints each status change and `Probe` reads one chunk as the worker.

   ```powershell
   $Api = "http://127.0.0.1:3300"; $Worker = "http://127.0.0.1:3301"
   $Scratch = Join-Path $env:TEMP ("tm-pr34-" + [guid]::NewGuid().ToString("N"))
   New-Item -ItemType Directory -Path $Scratch | Out-Null
   function Call($Method, $Path, $Token, $Body, $Key) {
     $headers = @{}
     if ($Token) { $headers["Authorization"] = "Bearer $Token" }
     if ($Key) { $headers["Idempotency-Key"] = $Key }
     $request = @{ Method = $Method; Uri = "$Api$Path"; Headers = $headers; UseBasicParsing = $true }
     if ($null -ne $Body) {
       if ($Body -is [string]) { $request.Body = $Body } else { $request.Body = ($Body | ConvertTo-Json -Compress -Depth 8) }
       $request.ContentType = "application/json"
     }
     try { Invoke-RestMethod @request }
     catch { Write-Host "HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" -ForegroundColor Yellow }
   }
   function NewKey { [guid]::NewGuid().ToString() }
   function Omit($Ids) { '{"omitParticipantIds":[' + (($Ids | ForEach-Object { '"' + $_ + '"' }) -join ",") + ']}' }
   function Finalize($S, $Body, $Token, $Key) {
     if (-not $Token) { $Token = $S.leaderToken }
     if (-not $Key) { $Key = NewKey }
     Call POST "/api/v1/meetings/$($S.meetingId)/processing-jobs" $Token $Body $Key
   }
   function Coverage($S) { Call GET "/api/v1/meetings/$($S.meetingId)/recording-coverage" $S.leaderToken }
   function ShowCoverage($C) {
     "eligible for complete finalize: $($C.eligibleForFinalization)"
     foreach ($p in $C.expectedParticipants) { "participant $($p.uploadStatus): $(@($p.sessions).Count) session(s)" }
   }
   function ShowJob($J) {
     "job: $($J.status) $($J.progressPercent)%; coverage $($J.inputCoverage); omissions $(@($J.omissions).Count)"
     foreach ($o in $J.omissions) { "  omitted: reason $($o.reason); session is null: $($null -eq $o.sessionId)" }
   }
   function Watch($JobId, $Token, $Seconds) {
     $last = ""; $end = (Get-Date).AddSeconds($Seconds)
     while ((Get-Date) -lt $end) {
       $j = Call GET "/api/v1/processing-jobs/$JobId" $Token
       $line = "{0,-14} {1,3}%" -f $j.status, $j.progressPercent
       if ($line -ne $last) { Write-Host $line; $last = $line }
       if (@("succeeded", "failed") -contains $j.status) { return $j }
       Start-Sleep -Milliseconds 400
     }
     Write-Host "timed out" -ForegroundColor Red
   }
   function RunWorker($Options) {
     $out = Join-Path $Scratch ([guid]::NewGuid().ToString("N") + ".log")
     $calls = $out + ".calls"
     $arguments = @("scripts/dev/fake-worker.mjs", "--url", $Worker, "--stage-delay-ms", "300", "--steps", "1", "--wait-seconds", "10", "--call-log", $calls) + $Options
     $p = Start-Process node -ArgumentList $arguments -NoNewWindow -PassThru -RedirectStandardOutput $out
     $null = $p.Handle
     [pscustomobject]@{ Process = $p; Log = $out; Calls = $calls }
   }
   function Stages($Run) {
     (Get-Content $Run.Calls | ConvertFrom-Json | Where-Object { $_.route -like "*/start" } | ForEach-Object { $_.stage }) -join " "
   }
   function Probe($Label, $JobId, $SessionId, $Sequence, $Headers) {
     try { $x = Invoke-WebRequest -Uri "$Worker/internal/v1/processing/jobs/$JobId/audio/$SessionId/$Sequence" -Headers $Headers -UseBasicParsing; "${Label}: HTTP $([int]$x.StatusCode), $($x.RawContentLength) bytes" }
     catch { "${Label}: HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" }
   }
   "helpers defined: $(Test-Path $Scratch)"
   ```

   Output of the run:

   ```text
   helpers defined: True
   ```

   **Expect:** `helpers defined: True`.

3. **Seed a meeting in which one recording is uploaded and never sealed.** The leader's recording is complete. The member uploaded three chunks and did not seal the manifest.

   ```powershell
   $A = node scripts/dev/seed-meeting.mjs --api $Api --leave-unsealed | ConvertFrom-Json
   $covA = Coverage $A
   ShowCoverage $covA
   $done = $covA.expectedParticipants | Where-Object { $_.uploadStatus -eq "complete" }
   $late = $covA.expectedParticipants | Where-Object { $_.uploadStatus -eq "incomplete" }
   $lateSession = $late.sessions[0].sessionId
   "the incomplete participant uploaded $($late.sessions[0].receivedChunkCount) chunks and never sealed"
   ```

   Output of the run:

   ```text
   eligible for complete finalize: False
   participant incomplete: 1 session(s)
   participant complete: 1 session(s)
   the incomplete participant uploaded 3 chunks and never sealed
   ```

   **Expect:** `eligible for complete finalize: False`, one `incomplete` and one `complete` participant, and 3 uploaded chunks. The two participant lines can come in either order, because they are sorted by random IDs.

4. **Refusals before any job exists.** Finalize without names blocks as before. A complete participant and an unknown ID get the same answer. A duplicate is malformed and a member has no right.

   ```powershell
   "--- no names"
   Finalize $A "{}" | Out-Null
   "--- a complete participant"
   Finalize $A (Omit @($done.participantId))
   "--- an ID nobody has"
   Finalize $A (Omit @([guid]::NewGuid().ToString()))
   "--- the same ID twice"
   Finalize $A (Omit @($late.participantId, $late.participantId))
   "--- a member asks"
   Finalize $A (Omit @($late.participantId)) $A.memberToken
   "--- jobs created so far"
   Call GET "/api/v1/meetings/$($A.meetingId)/processing-jobs/latest" $A.leaderToken
   ```

   Output of the run:

   ```text
   --- no names
   HTTP 409 {"error":"Conflict","message":"Every expected recording must be complete before processing.","code":"recordings_incomplete","coverage":{"meetingId":"7555d076-a497-4bc1-ae1c-41641469ce47","meetingStatus":"ended","expectedParticipants":[{"participantId":"13d6c56d-a81f-446c-b483-92775a95466a","uploadStatus":"incomplete","sessions":[{"sessionId":"3dde82c5-0def-4b75-b043-1db064f56b9d","receivedChunkCount":3,"uploadStatus":"incomplete","expectedChunkCount":null,"missingSequenceRanges":[]}]},{"participantId":"a5148879-c502-4249-beef-9134a95687d5","uploadStatus":"complete","sessions":[{"sessionId":"e1bf6ebc-e200-4085-8581-bc76c77e16a5","receivedChunkCount":3,"uploadStatus":"complete","expectedChunkCount":3,"missingSequenceRanges":[]}]}],"uploadReady":false,"eligibleForFinalization":false}}
   --- a complete participant
   HTTP 409 {"error":"Conflict","message":"A named participant cannot be left out. Read the recording coverage again.","code":"invalid_omission"}
   --- an ID nobody has
   HTTP 409 {"error":"Conflict","message":"A named participant cannot be left out. Read the recording coverage again.","code":"invalid_omission"}
   --- the same ID twice
   HTTP 400 {"error":"Bad Request","message":"Send no body, {} or {\"omitParticipantIds\": [...]} with up to 50 distinct participant IDs.","code":"invalid_input"}
   --- a member asks
   HTTP 403 {"error":"Forbidden","message":"Your project role does not allow this action.","code":"forbidden"}
   --- jobs created so far
   HTTP 404 {"error":"Not Found","message":"Processing job not found.","code":"processing_job_not_found"}
   ```

   **Expect:** HTTP 409 `recordings_incomplete` with the coverage, two identical HTTP 409 `invalid_omission` answers, HTTP 400 `invalid_input`, HTTP 403 `forbidden`, and HTTP 404 `processing_job_not_found` because nothing was created.

5. **Finalize and leave the member out.** This also replays the key, reuses it with another body and reads the job as a member.

   ```powershell
   $key = NewKey
   $job = Finalize $A (Omit @($late.participantId)) $null $key
   ShowJob $job
   "names the incomplete participant and their session: $($job.omissions[0].participantId -eq $late.participantId -and $job.omissions[0].sessionId -eq $lateSession)"
   "same job on replay: $((Finalize $A (Omit @($late.participantId)) $null $key).id -eq $job.id)"
   "--- the same key, another body"
   Finalize $A "{}" $null $key
   "--- another key"
   Finalize $A (Omit @($late.participantId))
   "--- a member reads the job"
   ShowJob (Call GET "/api/v1/processing-jobs/$($job.id)" $A.memberToken)
   "latest is the same job: $((Call GET "/api/v1/meetings/$($A.meetingId)/processing-jobs/latest" $A.memberToken).id -eq $job.id)"
   ```

   Output of the run:

   ```text
   job: queued 0%; coverage partial; omissions 1
     omitted: reason unfinished_session; session is null: False
   names the incomplete participant and their session: True
   same job on replay: True
   --- the same key, another body
   HTTP 409 {"error":"Conflict","message":"The Idempotency-Key was already used with a different request.","code":"idempotency_key_conflict"}
   --- another key
   HTTP 409 {"error":"Conflict","message":"Processing was already requested for this meeting.","code":"processing_already_requested"}
   --- a member reads the job
   job: queued 0%; coverage partial; omissions 1
     omitted: reason unfinished_session; session is null: False
   latest is the same job: True
   ```

   **Expect:** A `queued` job with `coverage partial` and one `unfinished_session` omission, two `True` lines, HTTP 409 `idempotency_key_conflict`, HTTP 409 `processing_already_requested`, and the same job read by the member.

6. **A worker cannot read the left-out audio.** Claim the job by hand and read it. **Paste this step as one block**: the lease is 15 seconds.

   ```powershell
   $auth = @{ Authorization = "Bearer $($env:WORKER_API_TOKEN)" }
   $claim = Invoke-RestMethod -Method Post -Uri "$Worker/internal/v1/processing/claims" -Headers $auth -ContentType "application/json" -Body '{"workerId":"by-hand"}' -UseBasicParsing
   $mine = @{ Authorization = $auth.Authorization; "X-Worker-Id" = "by-hand"; "X-Fencing-Token" = [string]$claim.fencingToken }
   $manifest = Invoke-RestMethod -Uri "$Worker/internal/v1/processing/jobs/$($job.id)/manifest" -Headers $mine -UseBasicParsing
   "claimed this job: $($claim.jobId -eq $job.id)"
   "manifest: coverage $($manifest.inputCoverage); $(@($manifest.sessions).Count) session; $(@($manifest.chunks).Count) chunks"
   "left-out session in the manifest: $(@($manifest.sessions.sessionId) -contains $lateSession)"
   Probe "included chunk" $job.id $manifest.sessions[0].sessionId 0 $mine
   Probe "left-out chunk 0" $job.id $lateSession 0 $mine
   Probe "left-out chunk 2" $job.id $lateSession 2 $mine
   "left-out receipts in the database: $(docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_pr34_check -t -A -c "select count(*) from audio_chunks where session_id = '$lateSession'")"
   ```

   Output of the run:

   ```text
   claimed this job: True
   manifest: coverage partial; 1 session; 3 chunks
   left-out session in the manifest: False
   included chunk: HTTP 200, 1955 bytes
   left-out chunk 0: HTTP 404 {"error":"Not Found","message":"Audio chunk not found.","code":"audio_chunk_not_found"}
   left-out chunk 2: HTTP 404 {"error":"Not Found","message":"Audio chunk not found.","code":"audio_chunk_not_found"}
   left-out receipts in the database: 3
   ```

   **Expect:** A manifest with `coverage partial`, 1 session and 3 chunks, without the left-out session. The included chunk is served. Both reads of the left-out chunks are HTTP 404 `audio_chunk_not_found`, although their 3 receipts are still in the database.

7. **The fake worker runs the partial job to success.** It uses the worker ID of the hand claim, so it takes the same claim. If the lease has ended it claims the job again.

   ```powershell
   $run = RunWorker @("--worker-id", "by-hand")
   $null = Watch $job.id $A.leaderToken 60
   $run.Process.WaitForExit()
   "worker exit code: $($run.Process.ExitCode); stages started: $(Stages $run)"
   Get-Content $run.Log | Where-Object { $_ -like "*chunk entries*" } | ForEach-Object { $_ -replace '^\[[^\]]*\] ', '' }
   ShowJob (Call GET "/api/v1/processing-jobs/$($job.id)" $A.leaderToken)
   ```

   Output of the run:

   ```text
   queued           0%
   preparing        0%
   transcribing     5%
   synchronizing   50%
   extracting      60%
   summarizing     85%
   validating      95%
   succeeded      100%
   worker exit code: 0; stages started: preparing transcribing synchronizing extracting summarizing validating
   Read 3 chunk entries in 1 sessions and 0 checkpoints.
   job: succeeded 100%; coverage partial; omissions 1
     omitted: reason unfinished_session; session is null: False
   ```

   **Expect:** The status passes through the stages to `succeeded 100%` (which lines appear depends on the polling), exit code 0, all six stages, 3 chunk entries in 1 session, and the job still `partial`.

8. **A late upload stays out, in all three rerun modes.** The member seals the manifest after the job exists. Then `analysis_only` reruns the analysis, `from_start` is made to fail at transcribing, and `resume_from_checkpoint` finishes it.

   ```powershell
   $seal = '{"expectedChunkCount":3,"captureGaps":[],"clockSamples":[]}'
   "late seal: $((Call PUT "/api/v1/recording-sessions/$lateSession/finalization" $A.memberToken $seal).session.status)"
   ShowCoverage (Coverage $A)
   "--- analysis_only"
   $r1 = Call POST "/api/v1/processing-jobs/$($job.id)/reruns" $A.leaderToken @{ mode = "analysis_only" } (NewKey)
   $run = RunWorker @()
   $null = Watch $r1.id $A.leaderToken 60
   $run.Process.WaitForExit()
   ShowJob (Call GET "/api/v1/processing-jobs/$($r1.id)" $A.leaderToken)
   "--- from_start, failing at transcribing"
   $r2 = Call POST "/api/v1/processing-jobs/$($r1.id)/reruns" $A.leaderToken @{ mode = "from_start" } (NewKey)
   $run = RunWorker @("--fail-at", "transcribing")
   $null = Watch $r2.id $A.leaderToken 60
   $run.Process.WaitForExit()
   Get-Content $run.Log | Where-Object { $_ -like "*chunk entries*" } | ForEach-Object { $_ -replace '^\[[^\]]*\] ', '' }
   "--- resume_from_checkpoint"
   $r3 = Call POST "/api/v1/processing-jobs/$($r2.id)/reruns" $A.leaderToken @{ mode = "resume_from_checkpoint" } (NewKey)
   $run = RunWorker @()
   $null = Watch $r3.id $A.leaderToken 60
   $run.Process.WaitForExit()
   ShowJob (Call GET "/api/v1/processing-jobs/$($r3.id)" $A.leaderToken)
   "omissions unchanged: $(($r3.omissions | ConvertTo-Json -Compress) -eq ($job.omissions | ConvertTo-Json -Compress))"
   ```

   Output of the run:

   ```text
   late seal: finalized
   eligible for complete finalize: False
   participant complete: 1 session(s)
   participant complete: 1 session(s)
   --- analysis_only
   queued          60%
   extracting      60%
   summarizing     85%
   validating      95%
   succeeded      100%
   job: succeeded 100%; coverage partial; omissions 1
     omitted: reason unfinished_session; session is null: False
   --- from_start, failing at transcribing
   queued           0%
   preparing        0%
   transcribing     5%
   failed          50%
   Read 3 chunk entries in 1 sessions and 0 checkpoints.
   --- resume_from_checkpoint
   queued           5%
   transcribing     5%
   synchronizing   50%
   extracting      60%
   summarizing     85%
   validating      95%
   succeeded      100%
   job: succeeded 100%; coverage partial; omissions 1
     omitted: reason unfinished_session; session is null: False
   omissions unchanged: True
   ```

   **Expect:** `late seal: finalized` and two `complete` participants, still `eligible for complete finalize: False`. Every rerun stays `partial` with the same omission, the worker reads 3 chunk entries in 1 session, and `omissions unchanged: True`.

9. **The left-out participant withdraws afterwards.** Their audio is quarantined and the stored omission stays.

   ```powershell
   $partId = (Call GET "/api/v1/meetings/$($A.meetingId)/participants/me" $A.memberToken).participant.id
   "the left-out participant is the member: $($partId -eq $late.participantId)"
   $notice = (Call GET "/api/v1/meetings/$($A.meetingId)/consent-notice" $A.memberToken).version
   "decision: $((Call POST "/api/v1/participants/$partId/consents" $A.memberToken @{ decision = "withdrawn"; noticeVersion = $notice } (NewKey)).decision)"
   "session: $((Call GET "/api/v1/recording-sessions/$lateSession" $A.memberToken).session.status)"
   ShowJob (Call GET "/api/v1/processing-jobs/$($r3.id)" $A.leaderToken)
   ```

   Output of the run:

   ```text
   the left-out participant is the member: True
   decision: withdrawn
   session: quarantined
   job: succeeded 100%; coverage partial; omissions 1
     omitted: reason unfinished_session; session is null: False
   ```

   **Expect:** `the left-out participant is the member: True`, `decision: withdrawn`, `session: quarantined`, and the job unchanged.

10. **A participant with no recording at all.** `--leave-missing` seeds a member who consents and records nothing.

    ```powershell
    $B = node scripts/dev/seed-meeting.mjs --api $Api --leave-missing | ConvertFrom-Json
    $covB = Coverage $B
    ShowCoverage $covB
    $gone = $covB.expectedParticipants | Where-Object { $_.uploadStatus -eq "missing" }
    $jobB = Finalize $B (Omit @($gone.participantId))
    ShowJob $jobB
    $run = RunWorker @()
    $null = Watch $jobB.id $B.leaderToken 60
    $run.Process.WaitForExit()
    ShowJob (Call GET "/api/v1/processing-jobs/$($jobB.id)" $B.memberToken)
    ```

    Output of the run:

    ```text
    eligible for complete finalize: False
    participant missing: 0 session(s)
    participant complete: 1 session(s)
    job: queued 0%; coverage partial; omissions 1
      omitted: reason no_audio; session is null: True
    queued           0%
    preparing        0%
    transcribing     5%
    synchronizing   50%
    extracting      60%
    summarizing     85%
    validating      95%
    succeeded      100%
    job: succeeded 100%; coverage partial; omissions 1
      omitted: reason no_audio; session is null: True
    ```

    **Expect:** A `missing` participant with 0 sessions, a partial job whose omission is `no_audio` with a null session, and `succeeded 100%` from the fake worker.

11. **A withdrawal before Finalize is not an omission.** The member of a third meeting withdraws first.

    ```powershell
    $C = node scripts/dev/seed-meeting.mjs --api $Api --leave-unsealed | ConvertFrom-Json
    $covC = Coverage $C
    $gone = $covC.expectedParticipants | Where-Object { $_.uploadStatus -eq "incomplete" }
    $notice = (Call GET "/api/v1/meetings/$($C.meetingId)/consent-notice" $C.memberToken).version
    "decision: $((Call POST "/api/v1/participants/$($gone.participantId)/consents" $C.memberToken @{ decision = "withdrawn"; noticeVersion = $notice } (NewKey)).decision)"
    "--- naming the withdrawn participant"
    Finalize $C (Omit @($gone.participantId))
    "--- no names"
    ShowJob (Finalize $C "{}")
    ```

    Output of the run:

    ```text
    decision: withdrawn
    --- naming the withdrawn participant
    HTTP 409 {"error":"Conflict","message":"A named participant cannot be left out. Read the recording coverage again.","code":"invalid_omission"}
    --- no names
    job: queued 0%; coverage complete; omissions 0
    ```

    **Expect:** Naming them is HTTP 409 `invalid_omission`, the same answer as in step 4. Without names the job is `coverage complete` with 0 omissions.

12. **Clean up.** This stops only the container this guide started, drops only its database, removes only its image and scratch folder and clears the worker token. The Compose PostgreSQL keeps running.

    ```powershell
    docker stop tm-pr34-api
    docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "DROP DATABASE tracemate_pr34_check WITH (FORCE)"
    docker rmi tracemate-api:pr34-check | Out-Null
    "image left: $(@(docker images -q tracemate-api:pr34-check).Count)"
    Remove-Item -Recurse -Force $Scratch
    $env:WORKER_API_TOKEN = $null
    "scratch folder left: $(Test-Path $Scratch)"
    ```

    Output of the run:

    ```text
    tm-pr34-api
    DROP DATABASE
    image left: 0
    scratch folder left: False
    ```

    **Expect:** The container name, `DROP DATABASE`, `image left: 0` and `scratch folder left: False`.

**Not run by hand.** A participant with a sealed session that misses chunks, the three `participant_omitted` cases, leaving everyone out (`no_recordings_to_process`), the body limits, the races with an upload, a withdrawal or a second Finalize, and the lock-timeout 503. The automated suites cover them.

## Review API (Task 3.5)

Run `npm test -- apps/api/tests/openapi.test.ts apps/api/tests/projects.test.ts` and `npm run test:db -- apps/api/tests/reviews.integration.ts apps/api/tests/database.integration.ts` with `TEST_DATABASE_URL` pointing to disposable PostgreSQL. The [review fixtures](../apps/api/tests/reviews.integration.ts) seed a frozen job, transcript segments, pending items and evidence links. They test role and project isolation, retained and replaced evidence, warning recomputation, revision conflicts, pagination and immutability. Concurrent retries must produce one task and assignment record. An injected assignment failure must roll back the item, history, task and receipt. The database suite covers migration upgrades, reapplication and rollback.

The [December 13 VERIFY record](https://github.com/Meeting-Trace-b013/TraceMate/pull/69#issuecomment-7677305522) recorded 1,805 baseline tests passed with 10 Windows-only tests skipped and 244 database tests passed at `52dd4e2`. macOS package and Electron UI smoke, container startup and outage recovery passed. The combined acceptance runner exited with a failed backup assertion. The Electron UI fixture had already written four audio receipts, so restore verified five matching receipts where the backup smoke expected one. The unchanged backup smoke passed on the same commit with a fresh isolated stack, including encrypted restore, corruption and wrong-key rejection, and API recovery. The PR links verification for the final revision separately.

Task 3.15 acceptance must use committed pipeline outputs to trace proposed items to same-job segments, exercise evidence-free and unresolved-owner cases, and publish a qualifying TASK once after retries. Recheck the field and warning policy when agreed. Rerun reconciliation, the desktop review UI and notification delivery are outside the fixture result.

Under the [temporary local verification policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable), hosted TraceMate CI is deferred until free capacity returns. The shared review contracts select the platform job. The change is non-visual. Windows package and Electron smoke are deferred until a supported host is available.

## Desktop manifest sealing (unassigned)

The upload queue seals each participant's API recording session after the meeting ends, and gives `409 outside_recording_manifest` its own non-retryable chunk outcome ([ADR 027](decisions/027-upload-queue.md#manifest-sealing-desktop-manifest-sealing-unassigned)). This work has no task number.

### Automated checks

| Suite                                                              | What it shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Manifest builder](../apps/desktop/tests/upload-manifest.test.ts)  | The count includes failed chunks. Gaps sit on the API session's timeline across two local sessions, with `paused` or `interrupted` as ADR 027 states. No leading gap, no invented end after a crash, no clock samples when none were journaled (Task 3.7 adds them, [below](#clock-sync-task-37)), the same input gives the same bytes and a hole in the API sequences is refused.                                                                                                                                                                                                                                                                                                                                              |
| [Sealing in the queue](../apps/desktop/tests/upload-seal.test.ts)  | Fake API and a real journal. Seals only after the meeting ended with nothing open or staged; waits while it runs and while offline; seals after Stop, after a crash-recovered Interrupted session, after a restart and after a reconnect; a replay after a crash between the server commit and the journal update; every response class; a refused manifest is never resent, and with chunks still queued they keep uploading unless the refusal is a 403 or 404; `outside_recording_manifest` keeps the audio and later chunks go on; nothing for a withdrawn or declined participant, without an API session or signed out; account switch and origin scope; no new chunk onto a sealed session and no recorder start for it. |
| [Journal](../apps/desktop/tests/upload-journal.test.ts)            | The v5 to v6 upgrade keeps every row, the new table is `STRICT`, one manifest per API session, the constraints and a body computed once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [Retry policy](../apps/desktop/tests/upload-retry-policy.test.ts)  | The new chunk outcome and the response table of the sealing route.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [Status panel](../apps/desktop/tests/upload-status-panel.test.tsx) | Waiting, closed and could-not-close states, the two new reason codes and the states that say nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

One assertion order changed in the existing [upload manager tests](../apps/desktop/tests/upload-manager.test.ts): the "rechecks consent after it goes stale" case now withdraws consent before the second recording is saved, because the sealing recheck also wakes the queue. What it asserts is unchanged.

### Real-API run

Run on 2026-12-13 on Windows 11 against the production API image in a container with a memory-backed audio folder, on a disposable database of the local PostgreSQL 17. A one-off test, not committed, drove the real recorder, journal, upload queue and transport over live HTTP. The audio was synthetic and no window or microphone was used. Three cases, 14 checks, passed in five runs in a row.

- **Live meeting, then ended.** Three chunks uploaded. After three seconds nothing was sealed, the state was `waiting` and coverage was `incomplete`. After the end it was sealed, coverage `complete`, `eligibleForFinalization` true, 3 of 3 chunks. Replaying the identical manifest answered 200, a different one 409 `recording_manifest_conflict`, and Finalize 202.
- **Crash.** The app went away while a second local session was recording. Before the restart coverage was `incomplete`. After it, coverage was `complete`, the count was 4, the gaps were one `paused` gap from 2,000 to about 3,800 ms between the two sessions, and Finalize answered 202.
- **Two participants, one never seals.** Coverage showed the owner `complete` and the member `incomplete`, so it was not eligible. Finalize without names answered 409 `recordings_incomplete`, and naming the member answered 202 with `partial` coverage and one `unfinished_session` omission.

After the change that lets queued chunks keep uploading when a manifest is refused, the same test passed six more times, the last with its 14 check lines read. It refuses no manifest while chunks are queued, so that path rests on the automated suites.

An earlier attempt failed because the script started recording within milliseconds of consent. The recorder dates its first sample slightly earlier, and the API refuses audio from before the consent record (`timing_rejected`). That is existing Task 3.6 behaviour and a case for clock alignment (Task 3.7). The script now waits one second after joining.

### Local verification

Run on 2026-12-13 on Windows 11 with Node 24 and PostgreSQL 17 in Docker on host port 5433. `npm run build:packages`, `npm run typecheck`, `npm run lint`, `npm run format:check` and `npm run build` passed. `npm test` passed (88 files, 1,654 tests passed, 3 skipped), of which the desktop tests are 66 files with 1,272 passed and 2 skipped. `npm run test:db` ran one file at a time in a Linux container (the API image with Node 24 and FFmpeg, `npm ci` inside, PostgreSQL on the host): 8 files, all 229 tests passed in 386 s. That run was made before the refusal change, which touched only desktop code and documents, so it was not repeated. `npm run test:package -w @tracemate/desktop`, whose check now expects schema v6, passed on Windows x64. The Python tests did not run, because no worker code changed. Hosted CI did not run. macOS was not run.

### Manual Windows steps

Written for Windows PowerShell 5.1 and run on 2026-12-13. The output blocks come from one run of these commands as a saved script. In that run a script clicked through the app over Electron's DevTools port instead of a person, and the microphone was the laptop's real one. It was run by the author of the change, not by a second person, so the pacing of a person between steps is untested. IDs, the email and times differ on every run. In an earlier run the app window did not close within 15 seconds of one close request, for a reason not found, so steps 6 and 8 end the process if that happens, after printing `False`.

Run every block in one PowerShell 5.1 window opened in the repository root. You need `npm install`, Docker Desktop, the Compose PostgreSQL from `npm run infra:up` (container `tracemate-postgres-1`, host port 5433), a microphone that Windows lets desktop apps use and a free port 3310. If `node_modules\electron\dist\electron.exe` is missing, run `npx install-electron` once. Close any TraceMate window first.

1. **Build, and start a throwaway API with its own database.** The Windows development API has no audio storage, so this container has a memory-backed audio folder. If the database exists from an earlier attempt, drop it first (step 8), because it remembers the audio volume of that container.

   ```powershell
   npm run build | Out-Null
   docker build -q -f apps/api/Dockerfile -t tracemate-api:seal-check . | Out-Null
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "CREATE DATABASE tracemate_seal_check"
   $secret = [guid]::NewGuid().ToString("N") + [guid]::NewGuid().ToString("N")
   docker run -d --rm --name tm-seal-api -p 127.0.0.1:3310:3000 --tmpfs "/var/lib/tracemate/audio:uid=1000,gid=1000,mode=700" -e NODE_ENV=production -e API_HOST=0.0.0.0 -e API_PORT=3000 -e "DATABASE_URL=postgresql://tracemate:tracemate_local@host.docker.internal:5433/tracemate_seal_check" -e API_AUDIO_STORAGE_DIRECTORY=/var/lib/tracemate/audio -e "JWT_SECRET=$secret" tracemate-api:seal-check sh -c "node dist/db/migrate-cli.js && node dist/index.js" | Out-Null
   Start-Sleep -Seconds 8
   "health: $((Invoke-RestMethod http://127.0.0.1:3310/api/v1/health).status)"
   ```

   ```text
   CREATE DATABASE
   health: ok
   ```

   **Expect:** `CREATE DATABASE` and `health: ok`.

2. **Define the helpers and make a throwaway account.** `ShowJournal` reads the app's local journal, `StartApp` starts the built desktop app against the throwaway API with 2-second chunks, and `ShowSealLog` prints the sealing lines of the app's log.

   ```powershell
   $Api = "http://127.0.0.1:3310"
   $Scratch = Join-Path $env:TEMP ("tm-seal-" + [guid]::NewGuid().ToString("N"))
   $Data = Join-Path $Scratch "app-data"
   New-Item -ItemType Directory -Path $Data | Out-Null
   function NewKey { [guid]::NewGuid().ToString() }
   function Call($Method, $Path, $Token, $Body) {
     $headers = @{ "Idempotency-Key" = (NewKey) }
     if ($Token) { $headers["Authorization"] = "Bearer $Token" }
     $request = @{ Method = $Method; Uri = "$Api$Path"; Headers = $headers; UseBasicParsing = $true }
     if ($null -ne $Body) {
       $request.Body = ($Body | ConvertTo-Json -Compress -Depth 8)
       $request.ContentType = "application/json"
     }
     try { Invoke-RestMethod @request }
     catch { Write-Host "HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" -ForegroundColor Yellow }
   }
   $Email = "seal-$([guid]::NewGuid().ToString('N'))@example.test"
   $Password = [guid]::NewGuid().ToString("N")
   $null = Call POST "/api/v1/auth/accounts" $null @{ email = $Email; password = $Password; displayName = "Seal Check" }
   $Token = (Call POST "/api/v1/auth/sessions" $null @{ email = $Email; password = $Password }).accessToken
   # Only a leader starts a meeting (FIX-05). This account is added to each project as its leader.
   $LeaderEmail = "seal-leader-$([guid]::NewGuid().ToString('N'))@example.test"
   $null = Call POST "/api/v1/auth/accounts" $null @{ email = $LeaderEmail; password = $Password; displayName = "Seal Leader" }
   $LeaderToken = (Call POST "/api/v1/auth/sessions" $null @{ email = $LeaderEmail; password = $Password }).accessToken
   function NewMeeting($Name) {
     $project = Call POST "/api/v1/projects" $Token @{ name = "Project $Name" }
     $null = Call POST "/api/v1/projects/$($project.id)/members" $Token @{ email = $LeaderEmail; roleKey = "leader" }
     $meeting = Call POST "/api/v1/projects/$($project.id)/meetings" $Token @{ title = "Meeting $Name"; startsAt = (Get-Date).ToUniversalTime().ToString("o") }
     $null = Call PATCH "/api/v1/meetings/$($meeting.id)" $LeaderToken @{ status = "in_progress" }
     [pscustomobject]@{ Id = $meeting.id; Project = "Project $Name"; Title = "Meeting $Name" }
   }
   function EndMeeting($M) { "meeting: $((Call PATCH "/api/v1/meetings/$($M.Id)" $Token @{ status = 'ended' }).status)" }
   function ShowCoverage($M) {
     $c = Call GET "/api/v1/meetings/$($M.Id)/recording-coverage" $Token
     "meeting $($c.meetingStatus); eligible for Finalize: $($c.eligibleForFinalization)"
     foreach ($p in $c.expectedParticipants) {
       "participant $($p.uploadStatus)"
       foreach ($s in $p.sessions) { "  session: received $($s.receivedChunkCount) of expected $(if ($null -eq $s.expectedChunkCount) { 'not sealed' } else { $s.expectedChunkCount })" }
     }
   }
   function Finalize($M) {
     try {
       $r = Invoke-WebRequest -Method POST -Uri "$Api/api/v1/meetings/$($M.Id)/processing-jobs" -Headers @{ Authorization = "Bearer $Token"; "Idempotency-Key" = (NewKey) } -Body "{}" -ContentType "application/json" -UseBasicParsing
       $j = $r.Content | ConvertFrom-Json
       "Finalize: HTTP $($r.StatusCode); job $($j.status); coverage $($j.inputCoverage)"
     } catch { "Finalize: HTTP $([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" }
   }
   function ShowJournal {
     node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1],{readOnly:true,timeout:2000});const rows=db.prepare('SELECT body, sealed_at FROM upload_manifests ORDER BY created_at').all();console.log('manifests in the journal: '+rows.length);for(const r of rows)console.log('  '+(r.sealed_at?'sealed  ':'pending ')+r.body)" (Join-Path $Data "recordings\v1\journal.sqlite")
   }
   $Run = 0
   function StartApp {
     $env:TRACEMATE_API_URL = $Api
     $env:TRACEMATE_RECORDER_CHUNK_MS = "2000"
     $env:TRACEMATE_UPLOAD_DIAGNOSTICS = "1"
     $script:Run += 1
     $script:App = Start-Process -FilePath ".\node_modules\electron\dist\electron.exe" -ArgumentList @("apps\desktop", "--user-data-dir=$Data") -PassThru -RedirectStandardOutput (Join-Path $Scratch "app$($script:Run).out.log") -RedirectStandardError (Join-Path $Scratch "app$($script:Run).err.log")
     "app started"
   }
   function ShowSealLog {
     $lines = @(Get-Content (Join-Path $Scratch "app*.log") | Where-Object { $_ -match '"event":"seal' })
     "seal log lines: $($lines.Count)"
     $lines | ForEach-Object { "  " + ($_ -replace '"apiSessionId":"[0-9a-f-]+"', '"apiSessionId":"<id>"') }
   }
   "signed-up account ready: $($Token.Length -gt 20)"
   ```

   ```text
   signed-up account ready: True
   ```

   **Expect:** `signed-up account ready: True`.

3. **Record a short meeting.** Start the app and print the throwaway sign-in.

   ```powershell
   $A = NewMeeting "A"
   StartApp
   "email:    $Email"
   "password: $Password"
   ```

   In the app: sign in with that email and password, open **Project A**, choose **Join** on **Meeting A**, pick **Teams**, choose **Join meeting** and **Agree to recording**, then **Enable microphone**, then **Start recording**. Speak for about 10 seconds and choose **Stop recording**. Wait for **All uploaded** in the Upload panel.

   **Expect:** **Saved** and **Uploaded** show the same number (5 in the run shown) and **Not uploaded** is 0. Below them: **Waiting to close**, "TraceMate closes this recording after the meeting ends, so it can be processed."

4. **While the meeting is still running, nothing is sealed.** The wait is longer than the queue's 60-second recheck. Leave the app open.

   ```powershell
   Start-Sleep -Seconds 90
   ShowCoverage $A
   ShowJournal
   ShowSealLog
   ```

   ```text
   meeting in_progress; eligible for Finalize: False
   participant incomplete
     session: received 5 of expected not sealed
   manifests in the journal: 0
   seal log lines: 0
   ```

   **Expect:** `not sealed`, no manifest and no seal line. The panel still says **Waiting to close**.

5. **End the meeting; the seal appears.** The queue notices within its 60-second recheck.

   ```powershell
   EndMeeting $A
   Start-Sleep -Seconds 70
   ShowCoverage $A
   ShowJournal
   ShowSealLog
   Finalize $A
   ```

   ```text
   meeting: ended
   meeting ended; eligible for Finalize: True
   participant complete
     session: received 5 of expected 5
   manifests in the journal: 1
     sealed  {"expectedChunkCount":5,"captureGaps":[],"clockSamples":[]}
   seal log lines: 1
     [upload] {"event":"sealed","apiSessionId":"<id>","expectedChunkCount":5,"gapCount":0,"httpStatus":200}
   Finalize: HTTP 202; job queued; coverage complete
   ```

   **Expect:** participant `complete`, eligible `True`, one `sealed` manifest and Finalize `202`. The panel says **Recording closed**. Your chunk count depends on how long you spoke.

6. **Crash while recording.** Close the app, make a second meeting and start the app again.

   ```powershell
   "close requested: $($App.CloseMainWindow())"
   "closed within 15 s: $($App.WaitForExit(15000))"
   if (-not $App.HasExited) { taskkill /PID $App.Id /T /F | Out-Null; $App.WaitForExit(15000) | Out-Null }
   $B = NewMeeting "B"
   StartApp
   ```

   In the app (you stay signed in): open **Project B**, **Join** **Meeting B**, pick **Teams**, **Join meeting**, **Agree to recording**, **Enable microphone**, **Start recording** and speak for about 10 seconds. **Do not stop.** Kill the app from PowerShell while it records:

   ```powershell
   taskkill /PID $App.Id /T /F | Out-Null
   $App.WaitForExit(15000) | Out-Null
   "app killed while recording: $($App.HasExited)"
   EndMeeting $B
   ShowCoverage $B
   ```

   ```text
   close requested: True
   closed within 15 s: True
   app started
   app killed while recording: True
   meeting: ended
   meeting ended; eligible for Finalize: False
   participant incomplete
     session: received 5 of expected not sealed
   ```

   **Expect:** the meeting has ended and the session is still `not sealed`, because the app is gone.

7. **Restart; recovery, upload and seal happen on their own.** Do not click anything.

   ```powershell
   StartApp
   Start-Sleep -Seconds 20
   ShowCoverage $B
   ShowJournal
   Finalize $B
   ```

   ```text
   app started
   meeting ended; eligible for Finalize: True
   participant complete
     session: received 5 of expected 5
   manifests in the journal: 2
     sealed  {"expectedChunkCount":5,"captureGaps":[],"clockSamples":[]}
     sealed  {"expectedChunkCount":5,"captureGaps":[],"clockSamples":[]}
   Finalize: HTTP 202; job queued; coverage complete
   ```

   **Expect:** participant `complete`, two sealed manifests and Finalize `202`. The crash adds no trailing gap, because no end was measured. Audio that was only in memory when the app was killed is not in the count.

8. **Clean up.** This stops only the app and the container this guide started, drops only its database and removes only its image and scratch folder, including the recordings. The Compose PostgreSQL keeps running.

   ```powershell
   "close requested: $($App.CloseMainWindow())"
   "closed within 15 s: $($App.WaitForExit(15000))"
   if (-not $App.HasExited) { taskkill /PID $App.Id /T /F | Out-Null; $App.WaitForExit(15000) | Out-Null }
   docker stop tm-seal-api
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "DROP DATABASE tracemate_seal_check WITH (FORCE)"
   docker rmi tracemate-api:seal-check | Out-Null
   "image left: $(@(docker images -q tracemate-api:seal-check).Count)"
   Remove-Item -Recurse -Force $Scratch
   $env:TRACEMATE_API_URL = $null; $env:TRACEMATE_RECORDER_CHUNK_MS = $null; $env:TRACEMATE_UPLOAD_DIAGNOSTICS = $null
   "scratch folder left: $(Test-Path $Scratch)"
   ```

   ```text
   close requested: True
   closed within 15 s: True
   tm-seal-api
   DROP DATABASE
   image left: 0
   scratch folder left: False
   ```

   **Expect:** as shown.

Captures of the panel from an earlier run of the same flow: waiting to close at [900×640](design/manifest-sealing/waiting-900x640.png) and [360×440](design/manifest-sealing/waiting-360x440.png), and [closed](design/manifest-sealing/closed-900x640.png). The sizes were set through DevTools emulation, not by resizing the native window. No capture of the panel before this change was taken.

**Not run by hand.** A pause or a second local session in one meeting, offline sealing, every refusal of the sealing route, a withdrawal or account switch, the refused recorder start for a sealed session, two laptops and macOS. The automated suites cover the logic, not the platforms. A keyboard, screen reader or 200% zoom pass on the new panel lines was not run.

## Clock sync (Task 3.7)

Each laptop measures its offset from the server clock throughout recording, opens its API session with the measured start and seals its samples in the manifest ([ADR 010](decisions/010-clock-alignment.md), [FR-026](requirements/SRS.md#fr-026)). The two-laptop cue measurement belongs to Task 3.18.

### Automated checks

| Suite                                                                                                                                     | What it shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Shared clock maths](../packages/shared/tests/clock.test.ts) (7)                                                                          | Midpoint and RTT/2 + 1 ms bound, refusal of a negative round trip and of non-UTC timestamps, lowest-RTT selection, outlier rule (3 × median + 20 ms, at least three samples), linear interpolation with the larger bound, nearest-sample extrapolation with 100 ppm drift, thinning that keeps both ends and the tightest sample per slice.                                                                                                                                                                                                                                                                                                                                   |
| [Sampler](../apps/desktop/tests/clock-sync.test.ts) (9)                                                                                   | Fake timers, a fake monotonic clock and a scripted transport. The start burst of six keeps the lowest RTT, with one request in flight and a 2 s timeout. One sample per 30 s, merged requests, a burst after Resume and a single sample at Pause, interpolation under drift, an offline start (no estimate), 5 s retries, one log line per failure streak, recovery with a burst, 401, signed-out and malformed refusals, outlier rejection. A wall-clock jump of two minutes resamples and leaves the mapping unchanged. A system resume starts a new segment and discards a straddling request. Inactive means no request, and deactivate aborts. No token appears in logs. |
| [Recorder](../apps/desktop/tests/recorder-clock.test.ts) (5)                                                                              | A real journal. A laptop two minutes ahead and two minutes behind both send the measured start (server time of the first sample, bound plus 50 ms), journal pre-roll and later samples by media offset, and close the session on the server clock. An offline start uses the laptop clock with 1,050 ms, the queue is told to wait, and the first sample upgrades the start and the earlier chunk's `captured_at` without a write conflict. The upgrade is refused once the queue has drafted the session, and the wait ends at its limit. Without a clock the recorder behaves as before.                                                                                    |
| [Manifest](../apps/desktop/tests/upload-manifest.test.ts) (3 new)                                                                         | Samples by media offset on the API timeline across two local sessions, with the estimate at each session's first sample. Strictly increasing offsets with the tighter of two duplicates, at most 240 for an eight-hour recording, and the body is accepted by the API's own `readRecordingFinalize`.                                                                                                                                                                                                                                                                                                                                                                          |
| [Upload manager](../apps/desktop/tests/upload-manager.test.ts) (2 new)                                                                    | Fake API and real journal. Nothing is opened or sent while the recorder says the start is pending; the session then opens with the measured start and both chunks upload without `timing_rejected`. Journaled samples are sealed on the API timeline.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [Journal migrations](../apps/desktop/tests/recording-database.test.ts) and [upload journal](../apps/desktop/tests/upload-journal.test.ts) | Every earlier upgrade (from v1, v2, v3, v4, v5) now ends at v7 and keeps every row, with `clock_source` NULL for older sessions. A newer version is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [OpenAPI contract](../apps/api/tests/openapi.test.ts) (2 new)                                                                             | `/time` is implemented, authenticated, has no body and a `no-store` 200 with `ServerTime`; the `ServerTime` fixture validates and a non-UTC time does not. [Server injection](../apps/api/tests/server.test.ts): without a database the route answers 503 with `no-store`.                                                                                                                                                                                                                                                                                                                                                                                                    |
| [Server time over HTTP and PostgreSQL](../apps/api/tests/clock.integration.ts) (4)                                                        | 401 without or with a bad token, `no-store`, exactly `{ serverTime }` with milliseconds, and the reading lies between two `clock_timestamp()` reads of the same database. Eight concurrent requests all answer 200. A laptop two minutes ahead and two minutes behind: the start from the skewed wall clock is refused with `invalid_recording_timing`. The measured start opens the session, both chunks are accepted, and the manifest with the measured samples is sealed.                                                                                                                                                                                                 |

### Recording start, late joiners and windows (REC-01 to REC-04)

Added on 2026-12-26 ([ADR 010](decisions/010-clock-alignment.md#use)).

- **[Meeting timeline](../apps/desktop/tests/recording-timeline.integration.ts)** (`npm run test:db`). [Simulated laptops](../apps/desktop/tests/fakes/laptop.ts) run the real account service, clock sync, consent gate, recorder, journal and upload queue against the real API and PostgreSQL. Their clocks are wrong by up to two minutes and drift, and their links and audio delivery are slow. Every sample carries the moment it was heard. The test rebuilds each participant's track from the server's rows and checks sample counts, order, gaps, the true time of every chunk, the first captured sample and the alignment between participants. It covers automatic start, a late joiner, two recording windows, a mute, late uploads, a start on the laptop's clock corrected later, and consent withdrawn and given again.
- **[Capture start](../apps/desktop/tests/capture-start.test.ts)** checks the first sample's range and the consent floor as pure functions.
- **[Recorder](../apps/desktop/tests/recorder-clock.test.ts)** checks late audio delivery, resumed stretches, the wait after a new consent, refused corrections and the cut at the meeting end.
- **[Manifest](../apps/desktop/tests/upload-manifest.test.ts)** checks that correcting a second window, earlier or later, leaves the first where it was. **[Upload manager](../apps/desktop/tests/upload-manager.test.ts)** corrects a start while a request is on its way. **[Store](../apps/desktop/tests/recording-store.test.ts)** checks held copies.
- **Changed on purpose.** Four older tests delivered audio sooner than a microphone that had just opened could. They now open it earlier or deliver later, with the same expected values, except one uncertainty: 1,020 ms instead of 1,050 ms, because that first sample was heard within 40 ms of opening.

### Refused uploads and their recovery (REC-05 to REC-07)

Added on 2026-12-26 ([ADR 027](decisions/027-upload-queue.md#recovery-of-refused-recordings-rec-05-to-rec-07-2026-12-26)). Every recording is synthetic. No real journal was changed.

- **[Meeting timeline](../apps/desktop/tests/recording-timeline.integration.ts)** (`npm run test:db`). Two simulated laptops record two windows, and their journals are then dated as versions before REC-01 did. The real API refuses both. After Retry now without the network, then four times at once, the eligible one is stored as one session with every sample where it was heard and aligned with the Host's track. The other could not have started after the press and stays blocked without a session. The processing job that already existed is unchanged and no other starts.
- **[Recovery](../apps/desktop/tests/upload-recovery.test.ts)** runs the real journal and queue against a fake API with the server's rules: eligible starts, clock samples that move with the audio, later windows, returned permission, each ineligible case, partial uploads, repeated presses, restarts before and after the answer, a lost answer, a lost network, sign-out during the check and a recording still being written.
- **[Response classes](../apps/desktop/tests/upload-retry-policy.test.ts)** and the **[upload panel](../apps/desktop/tests/upload-status-panel.test.tsx)** check that only `forbidden` is shown as the project role, and the next step for every reason and check result.
- **[Audio intake](../apps/api/tests/recordings.integration.ts)** checks the evidence route: its windows, owner and role checks, the 24-hour limit, and a corrected request under the key of the refused one.
- **[Journal schema](../apps/desktop/tests/recording-database.test.ts)** upgrades v11 reasons, and **[Upload journal](../apps/desktop/tests/upload-journal.test.ts)** removes the kept start with its meeting.
- **Changed on purpose.** A 403 `recording_consent_required` for a whole recording is now `consent_not_covered` instead of `outside_consent_window`, `UploadStatus` has the field `recovery`, and the expected journal version is 12.
- **Deferred.** Windows and a run on two laptops with physical microphones ([tracker](development/CROSS_PLATFORM_VERIFICATION.md)), and hosted CI until its quota returns.

### Schema and older assertions

Two existing recorder assertions changed on purpose. Without a clock sample the start now claims a 1,050 ms bound instead of 50 ms ([recorder service tests](../apps/desktop/tests/recorder-service.test.ts)). The schema fixtures that roll a test journal back to an older version also drop the v7 additions, and the expected version is now 7. No assertion was removed.

### Manual acceptance on Windows

Prerequisites: the local API and PostgreSQL (`npm run infra:up`, `npm run db:migrate`, `npm run dev:api`), the built desktop app, a project with a live meeting and a consenting participant, and a microphone. Run with `TRACEMATE_RECORDING_DIAGNOSTICS=1` to see the `[clock-sync]` lines. Read the sealed samples from PostgreSQL, because no API route returns them: `docker compose -f infra/docker-compose.yml exec -T postgres psql -U tracemate -d tracemate -c "SELECT started_at, clock_uncertainty_ms, clock_samples FROM recording_sessions ORDER BY started_at DESC LIMIT 1"`.

1. **Normal clock.** Record for 3 minutes or more, stop and end the meeting. Expected: the sealed `clockSamples` start at offset 0, have about one entry per 30 seconds with strictly increasing offsets, and each `estimatedServerTime` is within a few milliseconds of the session `startedAt` plus its offset. Uncertainty is a few milliseconds on loopback. The `[clock-sync]` `sampled` line shows `wallOffsetMs` near 0.
2. **Skewed clock.** In Settings > Time & language > Date & time, turn off **Set time automatically**, move the clock 2 minutes ahead, record for one minute, stop and end the meeting. Repeat with the clock 2 minutes behind. Expected: no `timing_rejected` in the upload panel or the `[upload]` log, every chunk uploaded, the session sealed, `wallOffsetMs` about −120,000 (then +120,000) in the `[clock-sync]` log, and `startedAt` and `clockSamples` on the server's time, not the laptop's. Restore **Set time automatically** afterwards.
3. **Sleep.** Start recording, choose Pause, sleep the laptop for a minute, wake it and Resume. Expected: a `[clock-sync]` `sampled` line with reason `sleep` and one with `resume`, and the sealed samples continue with increasing offsets and no jump in `estimatedServerTime` minus offset larger than the sleep. Sleeping while recording stops capture with an audio gap ([ADR 022](decisions/022-recorder-core.md#stopping-and-failure)).
4. **Tunnel.** Repeat step 1 through the Cloudflare quick tunnel (`npm run deploy:quick`). Expected: larger uncertainty (about half the tunnel round trip), still no `timing_rejected`.

**Results.** None of these steps has run. Changing the Windows clock affects the whole machine and needs the owner's go-ahead, and the steps need a person at the microphone. The two-laptop cue test (Task 3.18) and macOS are pending. Hosted CI did not run (GitHub Actions has been blocked by billing since 2026-12-08).

### Local verification

Run on 2026-12-13 on Windows 11 Home 10.0.26200 x64 with Node 24.11.1, npm 11.6.2 and Docker 29.1.2, in a clean detached worktree of `2455186`. The classifier gave `database=true deployment=true platforms=true worker=false full=false`. The desktop tier is **platform-sensitive**, because the change touches the Electron main process, the recorder and its journal.

- **Passed:** `npm ci`, `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run build`, and `npm test` (100 files, 1,839 passed, 3 skipped). `npm run test:package -w @tracemate/desktop`, whose check now expects journal v7 and an empty `recording_clock_samples` table, passed on Windows x64.
- **Passed:** `npm run test:db` on Linux (Node 24.23.0 in `node:24-bookworm` with FFmpeg, from `git archive` of the commit, with a fresh `postgres:17-alpine`): 9 files, all 242 tests. That includes `clock.integration.ts` (4). An earlier run failed once, when the skewed-clock test sampled its start 20 ms after the consent grant. Admission needs `startedAt − clockUncertaintyMs` at or after the grant, so the test now waits 500 ms, as a laptop does between consent and capture. The product code did not change.
- **Passed in the acceptance runner** (`scripts\acceptance\run-windows.ps1`, report revision `2455186`, clean): the prerequisites (except Python), the npm gates, the package smoke, the API container, the health, account and authorization smoke, the log redaction check, and the restart, Redis outage, PostgreSQL outage, graceful stop and bad URL checks.
- **Failed, not caused by this change:** the runner's `npm run test:db` on Windows (25 failed, 195 passed, 22 skipped). The recordings and clock suites need the POSIX private audio directory. One worker API test expects the Unix kill code 137, and Windows reports 3221226505. The Linux run above covers all three.
- **Failed once, then passed 4 of 4:** the runner's Electron UI and synthetic capture check stopped 6.4 s in with `Runtime.evaluate failed`, during sign-in, before the microphone starts (the clock sampler starts with the microphone). The same smoke on the same commit, against a fresh acceptance server, then passed four times in a row, each with a decoded synthetic capture. The cause of the first failure was not captured.
- **Skipped:** the worker suites (`worker=false`; Python 3.12 is not installed here) and the encrypted backup smoke (needs POSIX permissions).
- **Blocked:** every macOS check (`npm test`, `npm run build`, the package check, the Electron UI and synthetic capture check). No Mac was available.
- **Deferred:** hosted CI (GitHub Actions has been blocked by billing since 2026-12-08), to run when it returns. The manual steps above and the two-laptop cue test (Task 3.18), as listed under Results.

The PR's **Local verification** comment repeats these checks on the final commit, which adds only the merge of `dev` (documents) and this record.

## Accepting the notice again (Task 3.22)

Accepting the notice version the current grant already covers must keep that grant, so earlier recordings stay complete ([ADR 030](decisions/030-processing-jobs.md#accepting-the-notice-again-task-322)).

**Automated.** The [processing suite](../apps/api/tests/processing.integration.ts) (`accepting the notice again`) covers a repeat accept before and after sealing and during an open session, two first accepts that race, the `Idempotency-Key` rules, a newer notice version, a decline followed by an agreement and a refused agreement after a withdrawal. The [recording suite](../apps/api/tests/recordings.integration.ts) takes the next chunk through the real open and upload routes after a repeat accept; it needs Linux or macOS, like the rest of that suite. The [desktop consent tests](../apps/desktop/tests/upload-consent-reaccept.test.ts) run the real journal and upload queue for the seal check, and the [account service tests](../apps/desktop/tests/account-service.test.ts) check that no second grant is sent. The newer notice version is seeded as an earlier agreement, because the API serves one version.

**Manual check, Windows PowerShell 5.1.** No microphone is used. The API on Windows cannot hold audio, so one synthetic session and chunk receipt are inserted with `psql`. Prerequisites: Docker running, `npm ci` done, ports 5433 and 3322 free or changed below. Open both windows in the repository root. Use a new database each time.

1. In window 1:

   ```powershell
   $env:POSTGRES_PORT = "5433"
   npm run infra:up
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "CREATE DATABASE tracemate_reaccept"
   $env:DATABASE_URL = "postgresql://tracemate:tracemate_local@127.0.0.1:5433/tracemate_reaccept"
   $env:JWT_SECRET = "manual-check-only-secret-0123456789abcdef"
   $env:API_PORT = "3322"
   npm run build:packages
   npm run db:migrate
   npm run dev:api
   ```

2. In window 2, sign up, start a meeting and accept the notice twice:

   ```powershell
   $api = "http://127.0.0.1:3322/api/v1"
   function Invoke-Api($method, $path, $body) {
     $headers = @{ "Idempotency-Key" = [guid]::NewGuid().ToString() }
     if ($script:token) { $headers["Authorization"] = "Bearer $script:token" }
     $request = @{ Method = $method; Uri = "$api$path"; Headers = $headers }
     if ($body) { $request.ContentType = "application/json"; $request.Body = ConvertTo-Json $body }
     Invoke-RestMethod @request
   }
   function Invoke-Sql($sql) { docker exec tracemate-postgres-1 psql -U tracemate -d tracemate_reaccept -t -A -c $sql }

   $token = $null
   $account = @{ email = "reaccept@example.test"; password = "Manual check password 1"; displayName = "Manual check" }
   Invoke-Api POST "/auth/accounts" $account | Out-Null
   $token = (Invoke-Api POST "/auth/sessions" @{ email = $account.email; password = $account.password }).accessToken
   $project = Invoke-Api POST "/projects" @{ name = "Reaccept check" }
   $meeting = Invoke-Api POST "/projects/$($project.id)/meetings" @{ title = "Reaccept"; startsAt = "2026-12-20T17:00:00Z" }
   # Only a leader starts a meeting (FIX-05): add one, start with its token, then switch back.
   $leader = @{ email = "reaccept-leader@example.test"; password = "Manual check password 1"; displayName = "Manual leader" }
   Invoke-Api POST "/auth/accounts" $leader | Out-Null
   Invoke-Api POST "/projects/$($project.id)/members" @{ email = $leader.email; roleKey = "leader" } | Out-Null
   $ownerToken = $token
   $token = (Invoke-Api POST "/auth/sessions" @{ email = $leader.email; password = $leader.password }).accessToken
   Invoke-Api PATCH "/meetings/$($meeting.id)" @{ status = "in_progress" } | Out-Null
   $token = $ownerToken
   $me = Invoke-Api PUT "/meetings/$($meeting.id)/participants/me" @{ conferenceApp = "teams" }
   $agree = @{ decision = "granted"; noticeVersion = "recording-v1" }
   $first = Invoke-Api POST "/participants/$($me.id)/consents" $agree
   $second = Invoke-Api POST "/participants/$($me.id)/consents" $agree
   $first.id -eq $second.id
   ```

   Expect `True`.

3. In window 2, add a recording under that grant, accept again, seal it, end the meeting and finalize:

   ```powershell
   $sessionId = [guid]::NewGuid().ToString()
   Invoke-Sql "INSERT INTO recording_sessions (id, participant_id, consent_id, started_at, clock_uncertainty_ms, mute_mode) VALUES ('$sessionId', '$($me.id)', '$($first.id)', now(), 40, 'default')"
   Invoke-Sql "INSERT INTO audio_chunks (session_id, sequence, start_offset_ms, duration_ms, byte_length, sha256, storage_key) VALUES ('$sessionId', 0, 0, 1000, 100, repeat('a', 64), gen_random_uuid())"
   $third = Invoke-Api POST "/participants/$($me.id)/consents" $agree
   (Invoke-Api PUT "/recording-sessions/$sessionId/finalization" @{ expectedChunkCount = 1; captureGaps = @(); clockSamples = @() }).session.status
   Invoke-Api PATCH "/meetings/$($meeting.id)" @{ status = "ended" } | Out-Null
   (Invoke-Api GET "/meetings/$($meeting.id)/recording-coverage").expectedParticipants.uploadStatus
   (Invoke-Api POST "/meetings/$($meeting.id)/processing-jobs" @{}).inputCoverage
   Invoke-Sql "SELECT count(*) FROM consent_records WHERE participant_id = '$($me.id)'"
   ```

   Expect `INSERT 0 1` twice, then `finalized`, `complete`, `complete` and `1`. Without the change, `$first.id -eq $second.id` is `False`, sealing fails with `403` and the count is `3`.

4. Cleanup. Stop the API in window 1 with Ctrl+C, then:

   ```powershell
   docker exec tracemate-postgres-1 psql -U tracemate -d postgres -c "DROP DATABASE tracemate_reaccept WITH (FORCE)"
   Remove-Item Env:DATABASE_URL, Env:JWT_SECRET, Env:API_PORT
   ```

## Leader Finalize & process screen (Task 3.21)

The desktop side of [FR-011](requirements/SRS.md#fr-011) and the progress display of [FR-012](requirements/SRS.md#fr-012), over the Task 3.2 and Task 3.4 routes ([ADR 030](decisions/030-processing-jobs.md#desktop-finalize-screen-task-321)). Status: **implemented, with automated checks.** The verification record for the candidate commit is in [PR #75](https://github.com/Meeting-Trace-b013/TraceMate/pull/75). No real worker has run, so progress was exercised only with fakes and the development fake worker. No two-laptop run exists.

### Automated checks

| File                                                                       | New tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [finalize-service.test.ts](../apps/desktop/tests/finalize-service.test.ts) | 13        | Main reads coverage, the names of expected participants only (a declined attendee on the list is never returned), and the latest job, with 404 `processing_job_not_found` as "no job". It follows participant pages and stops at a repeating cursor. It refuses coverage for another meeting, coverage with broken readiness rules, and duplicate or malformed entries. 403, a meeting 404 and 401 (the sign-in ends) pass through. Finalize sends `{}` or `omitParticipantIds` with the key and the token, and refuses a job that does not match the choice. Each refusal has its message (`recordings_incomplete`, `meeting_not_ended`, `processing_already_requested`, `invalid_omission`, `no_recordings_to_process`, `503 processing_busy`). Unknown omission reasons are accepted. |
| [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts)           | 3         | The three channels pass valid input. They refuse malformed meeting IDs and keys, extra fields, more than 50 omissions, and duplicates in any case, before the service is called. The preload sends each method on its own channel.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| [finalize-model.test.ts](../apps/desktop/tests/finalize-model.test.ts)     | 7         | The readiness order (not ended, nobody expected, no complete recording, ready, blocked, ready without N, unavailable). Nobody is left out unless chosen, and a choice for a participant who became complete is ignored. One key per choice. The session wording, including a sealed empty session and a session recorded under an earlier consent decision. Stage states and grouped omissions.                                                                                                                                                                                                                                                                                                                                                                                          |
| [finalize-page.test.tsx](../apps/desktop/tests/finalize-page.test.tsx)     | 12        | Rows from the server coverage, outstanding first. Partial finalize needs every outstanding participant chosen and then an acknowledgement, and starts on Cancel. Complete coverage has a lighter confirmation. Repeated clicks send one request, a network retry reuses the key, and a changed choice gets a new key after a refusal re-reads coverage. Not ended, nobody expected and no complete recording. A fallback name. Roles that cannot finalize. Load failure and retry. Progress with backoff while offline, through to completion. A failed stage. Polling stops on completion and on lost access.                                                                                                                                                                           |
| [workspace-shell.test.tsx](../apps/desktop/tests/workspace-shell.test.tsx) | 1         | Ended meetings offer the entry, in the row and in the meeting room header, to owners and leaders only. The breadcrumb, sidebar and title say **Finalize & process**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

A mutation check removed the submit re-entry guard. The duplicate-click test then failed with four requests instead of two, and the guard was restored.

### Manual and visual checks

With the development stack and synthetic accounts, end a meeting with one complete recording, one incomplete and one missing. Then:

1. As a member, confirm that the ended meeting offers no **Finalize & process**.
2. As the leader, open it from the meeting row. Expect the missing, incomplete and complete rows in that order, the blocking notice, and a disabled button with a hint.
3. Leave out the incomplete participant only. The button stays disabled. Leave out the missing one too. Expect **Process without 2 participants**.
4. Open the dialog. Focus is on **Cancel**, and confirming needs the acknowledgement. Confirm, and expect the progress view with both omissions and their reasons.
5. Drive the job with the development fake worker. Expect the stages, the percent bar and then **Processing complete**.
6. Repeat with keyboard only, at the 360 × 440 minimum window, and with a long Arabic name.

**Windows is Blocked:** no Windows machine is available. The change touches main, preload and the bridge, so the desktop tier is platform-sensitive. The original Windows result remains Blocked. See the [current development device deferral rules](development/GIT_WORKFLOW.md#development-platform-verification). Hosted CI is Deferred under the [temporary policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable).

## Meeting results schema (unassigned)

Migration 0010 stores a job's transcript lines and summary with their database rules ([ADR 033](decisions/033-results-persistence.md)), for [FR-013](requirements/SRS.md#fr-013), [FR-017](requirements/SRS.md#fr-017) and [FR-027](requirements/SRS.md#fr-027). Status: **implemented with automated PostgreSQL checks; no route uses it yet.** The verification record is in [PR #79](https://github.com/Meeting-Trace-b013/TraceMate/pull/79). All transcript and summary text in the tests is synthetic.

### Automated checks

| File                                                                             | New tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [results-schema.integration.ts](../apps/api/tests/results-schema.integration.ts) | 8         | A sealed transcript takes no line, loses none and changes only text and revision, and the seal cannot be undone or changed. A stale fencing token is refused on write and at the seal, and a new claim replaces staging lines. The seal checks the count, timeline order and suppressed-line links, and accepts gaps and an empty transcript. Line, flag, duplicate, timing, provenance and same-job session constraints. Summaries only over a sealed transcript, evidence only from the same job and never a suppressed line, every entry cited at the seal, fixed after it, replaceable before it, and empty summaries. Rerun copies must repeat a sealed line or summary of the replaced job, and cite their own lines. A seal and a line write in another transaction serialize in both orders. |
| [database.integration.ts](../apps/api/tests/database.integration.ts)             | 1         | Upgrading a 0009 database numbers existing lines per job in timeline order, copies their session's clock uncertainty, leaves them without a fencing token and creates the summary tables. The migration count is now 11.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [reviews.integration.ts](../apps/api/tests/reviews.integration.ts)               | 0         | The review fixtures write the two new required line columns. Review behavior is unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [processing.test.ts](../apps/api/tests/processing.test.ts)                       | 0         | The public job still leaves out internal columns, now including the transcript seal.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Run the PostgreSQL files against disposable PostgreSQL as in [development](development/README.md), for example `npx vitest run --config vitest.database.config.ts apps/api/tests/results-schema.integration.ts`. `drizzle-kit generate` reports no schema changes after the migration.

**Deferred.** Hosted CI (**TraceMate CI**), when the Actions quota returns, under the [temporary policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable). Nothing here needs a desktop platform check. Publishing, reads and the desktop path are separate pull requests and have no evidence here.

## Results schema hardening (unassigned)

Migration 0011 enforces R10 to R12 of [ADR 033](decisions/033-results-persistence.md#schema-hardening-migration-0011), for [FR-013](requirements/SRS.md#fr-013), [FR-014](requirements/SRS.md#fr-014) and [FR-027](requirements/SRS.md#fr-027) under the withdrawal rules of [FR-008](requirements/SRS.md#fr-008). Status: **implemented with automated PostgreSQL checks; no route writes transcript lines yet.** All transcript text in the tests is synthetic.

### Automated checks

| File                                                                             | New tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [results-schema.integration.ts](../apps/api/tests/results-schema.integration.ts) | 4         | R10: the seal refuses a chain (1 ← 2 ← 3) and a cycle (1 ↔ 2) and accepts two duplicates of one canonical line. R11: inserting or updating item evidence that cites a suppressed line is refused, and its canonical line is accepted. R12: after a withdrawal, or a quarantine alone, a new worker line is refused, while the line stored earlier stays, is sealed and corrected, and a rerun copies sealed lines of the replaced job. R12 concurrency: a line written in another transaction and a withdrawal serialize without a deadlock in both orders: a line committed first stays, and a line offered while the withdrawal is in flight waits and is then refused. |
| [reviews.integration.ts](../apps/api/tests/reviews.integration.ts)               | 1         | An edit citing a suppressed line, alone or with its canonical line, answers `422 invalid_evidence` and stores nothing. A direct insert hits the database backstop. Citing the canonical line succeeds. The existing review tests are unchanged and pass.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [database.integration.ts](../apps/api/tests/database.integration.ts)             | 1         | Upgrading a 0010 database that holds a chained suppressed line stops before 0011 is recorded. After that row is removed the upgrade succeeds and leaves lines and evidence unchanged. The full-migration counts move from 11 to 12, as [ADR 028](decisions/028-recorder-presence.md#implemented-choices-within-the-accepted-contract) did for its migration.                                                                                                                                                                                                                                                                                                              |
| [projects.integration.ts](../apps/api/tests/projects.integration.ts)             | 0         | The readiness check reports 12 migrations.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

Run them against disposable PostgreSQL as in [development](development/README.md), for example `npx vitest run --config vitest.database.config.ts apps/api/tests/results-schema.integration.ts apps/api/tests/reviews.integration.ts`.

**Deferred.** Hosted CI (**TraceMate CI**), when the Actions quota returns, under the [temporary policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable). R13, the summary policy after a withdrawal, has its evidence under [summary publishing](#summary-publishing-unassigned).

## Results read routes (unassigned)

`GET /api/v1/processing-jobs/{jobId}/transcript-segments` and `GET /api/v1/processing-jobs/{jobId}/summary` serve a job's sealed results to every project member ([ADR 033](decisions/033-results-persistence.md) R1, [ADR 014](decisions/014-project-authorization.md)), for [FR-013](requirements/SRS.md#fr-013) and [FR-017](requirements/SRS.md#fr-017). Status: **implemented with automated PostgreSQL checks.** [Summary publishing](#summary-publishing-unassigned) now writes the summary that this read serves. All text in the tests is synthetic.

### Automated checks

| File                                                                         | New tests | Covers                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [results-read.integration.ts](../apps/api/tests/results-read.integration.ts) | 7         | Sealed lines in line order without suppressed duplicates, with meeting, job and participant. 409 before the seal, 404 for an outsider, 400 for a bad cursor. 409 without a sealed summary, and a sealed summary with its topics, next steps and evidence. |
| [openapi.test.ts](../apps/api/tests/openapi.test.ts)                         | 0         | Both reads are marked implemented.                                                                                                                                                                                                                        |

Run it against disposable PostgreSQL as in [development](development/README.md): `npx vitest run --config vitest.database.config.ts apps/api/tests/results-read.integration.ts`.

**Deferred.** Hosted CI (**TraceMate CI**), under the [temporary policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable).

## Summary publishing (unassigned)

The worker route `PUT /jobs/{jobId}/stages/summarizing/summary`, the seal when the summarizing stage completes, `tm-extract summarize` and the speech worker's `summarizing` stage ([ADR 033](decisions/033-results-persistence.md#summary-publishing-unassigned), R3 and R13), for [FR-017](requirements/SRS.md#fr-017) and [FR-028](requirements/SRS.md#fr-028). Status: **implemented with automated checks.** All text in the tests is synthetic. No real meeting has been summarized through the pipeline yet.

### Automated checks

| File                                                                     | New tests | Covers                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts) | 6         | Stored summary with mapped evidence and a dropped unsupported entry; a retry replaces it; the seal on completion and 409 after it; an empty summary; R13 withholds it whole; 409 outside the stage or for an old token; 400 for a malformed body. |
| [test_pipeline.py](../services/extraction-worker/tests/test_pipeline.py) | 6         | The summarizing stage's calls in order with a fake worker API and scripted model; an empty transcript without a model call; a completed stage; `summary_unavailable`; a lost lease; the command needs a worker token.                             |
| [test_runner.py](../services/speech-worker/tests/test_runner.py)         | 3         | The `summarizing` stage runs `tm-extract summarize` with the claim; `summary_failed`; a lost lease stops quietly; the command line of both stages.                                                                                                |

Run them as in [development](development/README.md): `npx vitest run --config vitest.database.config.ts apps/api/tests/worker-api.integration.ts -t "summary publishing"` against disposable PostgreSQL, and `python -m pytest` in each worker.

**Deferred.** Hosted CI (**TraceMate CI**), under the [temporary policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable), and a run on a real meeting with a model key.

## Meeting results screen (unassigned)

The desktop side of [FR-013](requirements/SRS.md#fr-013) (transcript lines with speakers and timestamps) and [FR-017](requirements/SRS.md#fr-017) (meeting summary with coverage gaps). Status: **implemented against a proposed contract, with automated checks.** The verification record is in [PR #78](https://github.com/Meeting-Trace-b013/TraceMate/pull/78).

**Integration blocker.** The API implements only the latest-job read. `GET /api/v1/processing-jobs/{jobId}/transcript-segments` and `GET /api/v1/processing-jobs/{jobId}/summary` were proposed when this screen landed. They are now [implemented](#results-read-routes-unassigned), and the worker publishes the transcript (Task 3.11) and the [summary](#summary-publishing-unassigned). Against the real API a finished job shows **This server does not provide meeting results yet**. Main recognizes this from the unknown-route 404, which carries no API error code. All transcript and summary content in the tests is synthetic (`apps/desktop/tests/fakes/results.ts`). Testing against real results needs those reads, the worker handoff and a real processing run.

### Automated checks

| File                                                                       | New tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [results-service.test.ts](../apps/desktop/tests/results-service.test.ts)   | 15        | No job means no results reads, and a running job is read without them. A finished job reads the summary and first page in parallel with the token in main only. A 404 without a code is `unavailable`, never "not found". A coded 404, 403 and 409 stay separate per part, and a 401 in either read ends the session. Results for another job or meeting, segments with bad timing or text, and topics or next steps without evidence or with duplicate evidence are refused. Later pages encode the cursor, and a later page with a segment of another meeting or job is refused. Evidence and segment IDs must be entity IDs. |
| [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts)           | 2         | Both channels pass valid input and refuse malformed meeting IDs, job IDs, a page request without its meeting ID, empty, missing or oversized cursors and extra fields before the service. The preload sends each method on its own channel.                                                                                                                                                                                                                                                                                                                                                                                     |
| [results-model.test.ts](../apps/desktop/tests/results-model.test.ts)       | 6         | Offsets as `m:ss`, `h:mm:ss`, ISO durations and words. Page merging without repeats. Speaker turns. Language names. Partial coverage counts distinct people and reasons. Missing-part wording by job state.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [results-page.test.tsx](../apps/desktop/tests/results-page.test.tsx)       | 16        | Summary, topics, next steps (not tasks) and transcript. Direction and `lang` on Arabic, English and mixed lines and the summary. Repeated speakers hidden visually only. **Load more**, its failure and retry. Evidence on a later page is loaded, highlighted and focused. **Back to summary** returns focus, the same source opens again, and a missing source is announced. Unavailable server, failed job with partial coverage and partial results, empty parts, never processed (managers get Finalize, members do not), a running job that finishes, refused (no retry), transient (retry) and a refused part.           |
| [workspace-shell.test.tsx](../apps/desktop/tests/workspace-shell.test.tsx) | 1         | Ended meetings offer **Results** to members in the row and the meeting room, and live meetings do not. The breadcrumb, sidebar and title say **Results**.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| [finalize-page.test.tsx](../apps/desktop/tests/finalize-page.test.tsx)     | 1         | **View results** appears once the job has finished, not before.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [openapi.test.ts](../apps/api/tests/openapi.test.ts)                       | 1         | The proposed `MeetingSummary` and `TranscriptSegmentPage` examples match the shared types. A topic or next step without evidence, or a plain-string topic, is invalid.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

### Manual and visual checks

The ready states cannot be produced with the real API yet. Run the built app against a disposable fake API that serves the latest-job read plus the two proposed reads from synthetic data. Keep that fake outside the repository and label every capture as fixture-backed. Then:

1. As a member, confirm that **Results** appears on ended meetings only, and that a never-processed meeting names who processes it.
2. Open a finished meeting. Expect the summary with "AI-generated" and its language, key topics, next steps and the transcript with times and speakers.
3. Activate an evidence button whose segment is on a later page. Expect the pages to load and the segment to be highlighted and focused, then **Back to summary** to return focus to the button.
4. Open an Arabic and mixed-language meeting. Expect each line, the summary and speaker names to take their own direction.
5. Check a running job, a failed job with partial coverage, and a server that answers the two reads with a code-less 404.
6. Repeat with keyboard only, at the 360 × 440 minimum window, at a wide window (two columns) and at 200% zoom.
7. Against the real development API, finish a job with the development fake worker and open **Results**. Expect **This server does not provide meeting results yet**.

**Windows is Blocked:** no Windows machine is available. The change adds two preload methods and IPC channels, so the desktop tier is platform-sensitive, as for Task 3.21. Hosted CI is Deferred under the [temporary policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable). Screen readers (VoiceOver, NVDA) are outstanding.

## Extraction publishing and duplicate-task links (Tasks 3.15 and 3.17)

The worker transcript read, item publishing, the items seal, duplicate-task links and the reviewer's `link` or `separate` choice of [ADR 035](decisions/035-extraction-publishing-and-duplicates.md), for [FR-014](requirements/SRS.md#fr-014), [FR-016](requirements/SRS.md#fr-016) and [FR-029](requirements/SRS.md#fr-029). Status: **implemented with automated checks on synthetic data; no real meeting has run end to end**. Since [Task 3.11](#worker-job-loop-and-transcript-publishing-task-311) the stage runs inside a job. All transcript and item text in the tests is synthetic, and no test calls a model or a network.

### Automated checks

| File                                                                             | New tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [results-schema.integration.ts](../apps/api/tests/results-schema.integration.ts) | 5         | Migration 0012: a published item needs the current fencing token, a sealed transcript and a pending first revision; a position is unique per job; staging items can be replaced but not reviewed; sealed items are fixed and stay sealed; the items seal needs a sealed transcript and only current-claim items; a duplicate link names a task item's own-project task; a task source is an approved task item of the same project and is never changed or removed.      |
| [database.integration.ts](../apps/api/tests/database.integration.ts)             | 1         | Upgrading a 0011 database lists the source item of an existing approved task and adds the new columns. The full-migration counts move from 12 to 13.                                                                                                                                                                                                                                                                                                                     |
| [projects.integration.ts](../apps/api/tests/projects.integration.ts)             | 0         | The readiness check reports 13 migrations.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts)         | 8         | `GET /transcript`: 409 before the seal, a stale token and a missing worker token are refused, lines come in order without suppressed duplicates, and a participant who withdrew after the seal is withheld with only a count. `PUT .../items`: evidence, owner and warning mapping, duplicate links to an open task of the same owner only, replacement on a retry, a stale lease, the seal at stage completion (review sees the item only after it) and refused bodies. |
| [reviews.integration.ts](../apps/api/tests/reviews.integration.ts)               | 1         | Approval of a suggested duplicate needs a choice; `link` adds a source and creates no task or second notice and returns both meetings' evidence; `separate` creates a task; a closed task and an item with no suggestion are refused. The existing approval also lists its task source.                                                                                                                                                                                  |
| [duplicates.test.ts](../apps/api/tests/duplicates.test.ts)                       | 5         | Title normalization (case, punctuation, Arabic letter variants, diacritics, digits), overlap, the same-owner rule and the tie order.                                                                                                                                                                                                                                                                                                                                     |
| [test_pipeline.py](../services/extraction-worker/tests/test_pipeline.py)         | 9         | `tm-extract stage` against a fake worker API: call order, published items without the raw model answer, checkpoint reuse without a model call, an already complete stage, 429/503/connection retries with `Retry-After` and backoff, giving up after five tries, stopping on a lost lease or a refused token, failing with `extraction_unavailable`, and the missing-token check.                                                                                        |

**Progress status suggestions, 2026-12-25.** The same suites cover the match (same owner, open task, reported status, 0.5 overlap), the `apply` and `keep` choices with the task history, the refusals, the stored suggestion that cannot change and its copy in a rerun. The [Review page tests](../apps/desktop/tests/review-page.test.tsx) cover the question and both answers. No model or real meeting was used.

**Title language, 2026-12-24.** Two later tests in [test_pipeline.py](../services/extraction-worker/tests/test_pipeline.py) check that titles follow the meeting's main language, that an explicit choice wins and that the model is asked for English titles ([ADR 020](decisions/020-extraction-stage.md#title-language-2026-12-24)).

**Groq trial of the title language, 2026-12-24 (macOS, four synthetic transcripts of two to four lines).** `gpt-oss-120b` gave both English meetings Arabic or half-Arabic titles before the change and English titles after it, with the same items, owners and deadlines. `gpt-oss-20b` wrote English titles for them both times, and after the change it left out one question of one meeting. Arabic and mixed meetings get the same prompt as before. Real meetings were not tested, and the labelled-set evaluation was not rerun.

### Runs

| Date       | Platform                                   | Revision                                                     | Result                                                                                                                                                                                                                                                                                                                                                                        |
| ---------- | ------------------------------------------ | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-15 | Linux (cloud), Node 22.23.5, PostgreSQL 16 | Working tree of the Tasks 3.15 and 3.17 branch before commit | API typecheck, ESLint and Prettier pass. Database suites results-schema, reviews, worker-api, processing, database and projects pass (the latest run, after the review change: reviews and worker-api 62 of 62). API unit tests 173 of 173. Extraction worker `ruff check`, `ruff format --check` and `pytest` pass. The full `npm run test:db` was not run on this platform. |
| 2026-12-15 | Windows 11 (reported by the author)        | Same branch, steps applied locally                           | `npm test` and `npm run test:db` pass except the recordings, clock and worker-audio suites, which stop at the audio storage private-directory check on Windows. That failure is unrelated to this change.                                                                                                                                                                     |

**Deferred.** Hosted CI (**TraceMate CI**), when the Actions quota returns, under the [temporary policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable). A real-meeting run is still to do, and the 0.8 threshold is measured on real meetings in Task 4.23.

## Worker job loop and transcript publishing (Task 3.11)

The speech worker's claim loop, job runner and `tm-speech work`, and the worker transcript publishing route with its seal, of [ADR 036](decisions/036-worker-job-loop.md), for [FR-012](requirements/SRS.md#fr-012), [FR-013](requirements/SRS.md#fr-013), [FR-027](requirements/SRS.md#fr-027) and [NFR-005](requirements/SRS.md#nfr-005). Status: **implemented with automated checks and one manual run on synthetic audio; no real meeting recording has run through it**. The automated tests use synthetic lines, generated FLAC noise and fake HTTP sessions. No test calls a model or the network.

### Automated checks

| File                                                                     | New tests | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts) | 6         | `PUT .../synchronizing/lines`: lines stored with the participant's account name, flags, duplicate link, media offsets and the claim's token; the seal at stage completion, after which the analysis read serves them without the suppressed line and a later publish is `409 transcript_sealed`; a retry replaces the staging lines; an explicit empty transcript; a withdrawn participant's lines and a duplicate of them withheld with only a count, and the gap sealed; a later claim refused at the seal with `transcript_stale` until it publishes again, while the old claim is `lease_lost`; refusals before the stage, for a foreign session and for 15 malformed bodies. The extraction tests now seal their transcript through this route. |
| [test_worker_api.py](../services/speech-worker/tests/test_worker_api.py) | 16        | The client: the claim and an empty queue, lease headers and JSON bodies, 429/503/connection retries with `Retry-After` and backoff, giving up after five tries, `LeaseLost` and `Unauthorized`, the chunk download with length and SHA-256 checks, one re-read of a damaged copy, a withdrawn participant, the heartbeat thread, and the private scratch directory (mode 0700 outside Windows).                                                                                                                                                                                                                                                                                                                                                      |
| [test_runner.py](../services/speech-worker/tests/test_runner.py)         | 12        | The six stages in order with joined tracks, published lines with media offsets and counts-only checkpoints; a withdrawn participant skipped; resuming at a later stage; a job with every stage complete; `speech_unavailable`, `extraction_failed`, `audio_unavailable` and `worker_error`; a lost lease, also from `tm-extract`, stopping without a failure; the scratch directory removed in every case; a refused token raised; lines given a positive length.                                                                                                                                                                                                                                                                                    |
| [test_work.py](../services/speech-worker/tests/test_work.py)             | 7         | The loop: polling that doubles to 30 s and resets after a job, `--once`, an unreachable API, a refused token; the command's token check, the provider-consent guard that names no key, and one run against a patched claim.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [test_timeline.py](../services/speech-worker/tests/test_timeline.py)     | 0         | One added check: a line keeps its media offsets across a pause.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

### Runs

| Date       | Platform                                                                                                                                      | Revision                                   | Result                                                                                                                                                                                                                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-15 | Linux (cloud), Node 24.24.0, PostgreSQL 16, FFmpeg 6.1.1, Python 3.13                                                                         | Final working tree of the Task 3.11 branch | `npm run lint`, `format:check`, `typecheck` and `build` pass. `npm test` 1,920 passed, 11 skipped. `npm run test:db` 283 of 284: the one failure, the FLAC limits test in recordings, fails the same way on `origin/dev` on this platform and is unrelated. Speech worker `ruff check`, `ruff format --check` and `pytest` pass: 189 passed, 3 skipped. |
| 2026-12-15 | Windows 11, Python 3.14 (reported by the author)                                                                                              | Same branch, steps applied locally         | Speech worker `ruff` passes and `pytest` 192 passed. worker-api 59 passed, 1 skipped.                                                                                                                                                                                                                                                                   |
| 2026-12-15 | Windows 11, Docker development stack (`deploy:quick`), worker in a `python:3.12-slim` container on the stack network (reported by the author) | Same branch                                | `scripts/dev/seed-meeting.mjs` meeting with synthetic tones, one queued job. `tm-speech work --once --allow-providers` with the default Groq chain and the energy VAD claimed it, downloaded 6 chunks, transcribed 2 sessions (0 lines from tones), published and sealed an empty transcript, ran `tm-extract stage` (0 items) and completed the job.   |

**Deferred.** Hosted CI (**TraceMate CI**), when the Actions quota returns, under the [temporary policy](development/GIT_WORKFLOW.md#temporary-local-verification-while-hosted-ci-is-unavailable). A run on a real meeting recording with speech, the desktop Results screen with a transcript (needs the read routes), and two laptops (Task 3.18).

## Remote stop at meeting end (FIX-03)

[ADR 024](decisions/024-recording-lifecycle.md#meeting-end-and-the-final-chunk-fix-03) records the design. Status: **Implemented, not Verified on two physical devices.** The scripted real-API measurement below ran on macOS only.

### Root cause evidence (2026-12-15 cross-network run)

The staging API log and database were read only, and nothing was changed. Meeting `a4a0d667` ended at 13:05:24.504 (server time). The leader's last chunk ended 60 ms before that. The remote's poll at 24.499 still found the meeting live. Its next poll, at 25.537, reported the end, 1.03 s late. The remote's sequence 3 began at 13:05:18.185 with a 10 s chunk duration, so it ended after the meeting end. The API answered `422` five times, the queue's `timingAttempts` limit for `invalid_recording_timing`, and the queue then gave up on the chunk. The manifest sealed 4 chunks with sequence 3 missing. Meeting `a388e7fb` (12:47) shows the same pattern for sequence 12. The final chunk was rejected, not delayed or lost before upload. The desktop logged the refusals as `server_busy`, so the upload log now also carries the API's code label.

### Automated checks

| File                                                                                             | Covers                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [recorder-meeting-end.test.ts](../apps/desktop/tests/recorder-meeting-end.test.ts)               | A chunk is written only after a check that began after it. Cuts at an end seen 500 ms, 1 s or 2 s late in mid-chunk, at a chunk boundary, inside the bound and without a clock sample. Unknown or live ends, withdrawal, repeated ends, journaled end. |
| [recorder-meeting-end-source.test.ts](../apps/desktop/tests/recorder-meeting-end-source.test.ts) | Which losses count as a meeting end, the extra check after a network failure with one retry, and older servers without the field.                                                                                                                      |
| [upload-meeting-end.test.ts](../apps/desktop/tests/upload-meeting-end.test.ts)                   | The real recorder, journal and queue against a fake API that applies the end rule. It replays the field failure, has no missing sequence for ends seen 500 ms, 1 s or 2 s late or at a boundary, and covers a failed and a replayed final upload.      |
| [recording-authorization.test.ts](../apps/desktop/tests/recording-authorization.test.ts)         | The loss carries the reason and the end. Only a full successful check confirms audio. The leader's own End ends the lease at once.                                                                                                                     |
| [meetings.integration.ts](../apps/api/tests/meetings.integration.ts)                             | `meetingEndedAt` is null while the meeting is live and equals the meeting's `endedAt` after it ends (PostgreSQL).                                                                                                                                      |

### Real-API measurement (macOS, 2026-12-15)

This is not a physical two-device run. A disposable stack built from this branch (`scripts/acceptance/server.mjs`) ran on macOS 26.7.3 (arm64) with Docker 29.6.1 and Node 24.21. Two in-process desktops, the leader and the remote, used the real account service, HTTP transport, clock sync, authorization lease, recorder, SQLite journal and upload queue, wired as `index.ts` wires them. Audio was synthetic and fed in real time, with 10 s chunks. The leader ended the meeting about 25 s in (mid-chunk). The remote learned of the end from its own poll, with the first response that reported the end delayed or dropped where shown. The script and results stay outside Git. Coverage comes from the API's `recording-coverage`.

| Remote                      | End seen after (ms) | How                                     | Stop (ms) | Cut (ms)   | Remote chunks | Refusals | Coverage (leader, remote) |
| --------------------------- | ------------------- | --------------------------------------- | --------- | ---------- | ------------- | -------- | ------------------------- |
| Before the fix              | 992                 | poll                                    | 29        | 0          | 2 of 3        | 5        | complete, **incomplete**  |
| Fixed                       | 10 and 986          | poll (two runs)                         | 32, 28    | 0, 689     | 3 of 3        | 0        | complete, complete        |
| Fixed, end response +500 ms | 995 and 1,494       | poll (two runs)                         | 32, 24    | 794, 1,192 | 3 of 3        | 0        | complete, complete        |
| Fixed, end response +1 s    | 1,018 and 1,998     | poll (two runs)                         | 29, 32    | 799, 1,699 | 3 of 3        | 0        | complete, complete        |
| Fixed, end response +2 s    | lease expired       | the extra check (8 ms)                  | 35        | 1,201      | 3 of 3        | 0        | complete, complete        |
| Fixed, two reads dropped    | transport failure   | the extra check, after its 200 ms retry | 236       | 0          | 3 of 3        | 0        | complete, complete        |

"End seen after" is the remote's server-clock estimate minus `meetingEndedAt`. In the first run of each delayed trial, the harness's own attendance read absorbed the injected delay, so that run measured the plain poll. The second run measured the delay. "Stop" runs from the lost lease to the closed session. "Cut" is the audio removed: the post-end part plus the 55 to 57 ms clock margin. The leader's own End was observed within 1 to 5 ms and stopped within 25 to 52 ms, with nothing cut. Without injection, the remote's observation delay is one poll at most (10 to 1,018 ms here, 1.03 s in the field run).

### Manual acceptance on macOS and Windows

Prepare as in the [two-laptop run sheet](development/TWO_LAPTOP_ACCEPTANCE.md): use the same commit on both laptops, a disposable server, the relay, and `TRACEMATE_RECORDER_CHUNK_MS=10000`. The macOS owner leads. The Windows member is the remote. Save each laptop's terminal output, which holds the main-process log, to a private file.

1. Both join, grant consent and start recording. Speak continuously.
2. When the remote's recorded time is about 25 s (mid-chunk), the leader selects **End meeting**.
3. From the remote's log, record `[recording-end]` `meeting_end_observed.observationLatencyMs`, `capture_ended.stopLatencyMs`, `removedMs`, `trimmedChunks`, `droppedChunks` and `finalSequence`, and the `[upload]` `sealed` count. There must be no `code` of `invalid_recording_timing`.
4. The leader opens **Finalize**. Both participants show **Complete** with N of N chunks. Record both counts.
5. Repeat with the end near a 10 s boundary (about 30 s), and with the remote's network turned off just before the end and turned back on after 10 s. With the network off, the result is either a cut (the extra check reached the server) or **Incomplete** with refusals. Audio after the end is never accepted.
6. Withdraw on the remote while recording. `capture_ended.meetingEnd` is `not_checked`, nothing is cut, and the session is quarantined as before.

Pass when, at every end, all saved pre-end chunks upload, no chunk ends after the meeting end, and coverage matches the counts.

#### Deferred verification

- The manual acceptance above on a macOS leader and a Windows remote over LAN and Tailscale, when both laptops are available. The physical observation and stop latencies are still unmeasured.
- The platform-sensitive desktop checks on Windows (`npm test`, `npm run build`, `npm run test:package -w @tracemate/desktop`, the acceptance runner's Electron UI check), when a Windows machine is available.
- Hosted CI (TraceMate CI), when the Actions quota returns.

### Host stop and the final chunk (FR-040)

Status: **Implemented, not Verified on two physical devices.** The staging API log, read only, showed the cause in two meetings. In `395f154d` the Host stopped at 13:56:28.500 and the first `422 invalid_recording_timing` came at 13:56:29.15. In `e658e3b2` the times were 14:20:13.210 and 14:20:13.685. Each chunk was refused five times and dropped.

- [recordings.integration.ts](../apps/api/tests/recordings.integration.ts): a chunk that ends at `recordingStoppedAt` is stored and one that ends 2 ms later is refused. The field stays readable in a new window and equals the end after the meeting ends (PostgreSQL).
- [recorder-meeting-end-source.test.ts](../apps/desktop/tests/recorder-meeting-end-source.test.ts): the stop from a poll, after an uncertain loss, with a new window open, before a meeting end, from an earlier window and from an older server.
- [recording-authorization.test.ts](../apps/desktop/tests/recording-authorization.test.ts): the loss carries the stop when recording is off or on again.
- [upload-meeting-end.test.ts](../apps/desktop/tests/upload-meeting-end.test.ts): the real recorder and queue upload the audio before the stop, when the poll sees it first and when the meeting page does.

Manual check: with two laptops, stop the group recording in mid-sentence and leave the meeting open. Each participant's final chunk must upload, with no failed chunk in the upload status.

### Offline recording (FR-040)

Status: **Implemented, not Verified on two physical devices.** The staging data of 2026-12-25, read only, showed the cause: one chunk upload took 10.3 s, and the Host's recording has a gap from 183.3 s to 405.1 s. Another participant's has one from 343.3 s to 349.1 s.

- [recorder-service.test.ts](../apps/desktop/tests/recorder-service.test.ts) runs the real recorder, lease and API client: 12 seconds without a server leave no gap, nothing is written before the server confirms it, and audio is cut at the Host's stop or the meeting end after a reconnect. It also covers the kinds of failure, the 10-minute limit, mute and unmute offline, Privacy stop, withdrawal, a rejected sign-in, a sleeping computer and a refused start.
- [recording-panel.test.tsx](../apps/desktop/tests/recording-panel.test.tsx): the automatic tries, their waits, and none while Privacy stop holds.
- [upload-seal.test.ts](../apps/desktop/tests/upload-seal.test.ts): a recording closes as soon as its meeting is reported as ended.

### Offline chunks on disk (FR-040)

Status: **Implemented, not Verified on two physical devices.** [ADR 024](decisions/024-recording-lifecycle.md#offline-chunks-on-disk-fr-040-2026-12-25) has the rule.

- [recorder-service.test.ts](../apps/desktop/tests/recorder-service.test.ts), with the real journal, files, lease and API client and a stand-in for the system key: a second app instance restores every finished chunk after the first one stops responding offline, nothing is decided while still offline, a copy goes away once its chunk is confirmed, audio after a missed Host stop is deleted, waiting audio is settled before a new recording, and one unreadable copy loses only itself. Both limits and a network that returns in between are covered.
- [upload-journal.test.ts](../apps/desktop/tests/upload-journal.test.ts): no manifest is sealed while a chunk waits.

**Two-laptop check, not run.** In a live recording, turn Wi-Fi off on one laptop and say a different word every 10 seconds.

1. After 60 seconds, turn Wi-Fi on. Expect no gap.
2. Turn Wi-Fi off, wait 60 seconds, force the app to close, turn Wi-Fi on and open the app. Expect every word except those of the last 10 seconds.
3. Turn Wi-Fi off for 3 minutes. Expect recording to end after 2 minutes and to start again by itself on reconnection.
4. Turn Wi-Fi off, stop the recording as Host, wait 30 seconds and turn Wi-Fi on. Expect nothing from after the stop.

Compare the transcript and the stored chunks with the words. Repeat on Windows.

### Late-upload sessions (FR-010)

Status: **Implemented, not Verified on two physical devices.** [ADR 027](decisions/027-upload-queue.md#late-upload-sessions-fr-010-2026-12-25) has the rule.

- [recordings.integration.ts](../apps/api/tests/recordings.integration.ts) (PostgreSQL): a session opened after the end takes audio up to the end and counts as complete, a lost answer replays, and a start at or after the end, outside the Host's window, without consent or by another account is refused, as is any request 24 hours after the end.
- [upload-manager.test.ts](../apps/desktop/tests/upload-manager.test.ts): a first upload after the end is sent and sealed, a recording that an older server refused is asked for again after a restart with the same request, and a closed window is not. [upload-retry-policy.test.ts](../apps/desktop/tests/upload-retry-policy.test.ts) covers the class of the new answer.

**Two-laptop check, not run.** On the member's laptop, turn Wi-Fi off within 5 seconds of the Host's start, before the first chunk uploads, and speak for a minute. End the meeting as Host, then turn Wi-Fi on. Expect the member's words from before the end to upload, and the Host to see the recording as complete.

Manual check with two laptops: while both record, turn off Wi-Fi on one for 60 seconds and keep talking. It must show **Recording offline**, then upload everything, and the transcript must hold the words spoken offline. Repeat, and stop the recording from the Host while the other laptop is offline. Nothing said after the stop may appear.

## Acceptance fixes FIX-01, FIX-02 and FIX-04

Three issues from the 2026-12-15 cross-network acceptance run. Status: **Implemented, not Verified on two physical devices.**

### FIX-01 member display names

| File                                                                                                                                     | Covers                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [projects.integration.ts](../apps/api/tests/projects.integration.ts)                                                                     | Every role reads each member's display name, Arabic, 100-character and duplicate names, the exact member keys and no email, names after add and role change, outsiders 404. |
| [project-workspace.test.tsx](../apps/desktop/tests/project-workspace.test.tsx)                                                           | The Members page, role dialog and controls show names with `dir="auto"`, long names wrap, duplicate names get role and join date, and no account ID is rendered.            |
| [api-client.test.ts](../apps/desktop/tests/api-client.test.ts), [account-service.test.ts](../apps/desktop/tests/account-service.test.ts) | Main refuses a member without a display name.                                                                                                                               |

### FIX-02 recorder console during recording

The recording screen's sticky console used a `scroll-state(stuck: top)` container query to collapse. Collapsing shrank the console by 121 px, Chromium's scroll anchoring moved the page by that amount, the console unstuck and expanded, and the cycle repeated on every frame. Measured in Electron with Chrome DevTools Protocol metrics, a fake microphone and recording running (macOS 26.7.3, arm64, 900 × 640 window). The page was parked 5, 20, 40, 60, 90 and 140 px past the stick point for about 2 s each. The baseline is the FIX-01 commit (21e4531) without FIX-02, four runs. The fix had three runs; one window of the first was throttled by the OS and recorded no frames.

| Build  | Parked 5 px past                                                                                            | Parked 20 px past                  | Parked 40 to 140 px                     |
| ------ | ----------------------------------------------------------------------------------------------------------- | ---------------------------------- | --------------------------------------- |
| Before | Loop in 4 of 4 runs: 121 px drift, about 605 console resizes and 1,820 layouts, 0.82 to 0.96 s of task time | Loop in 2 of 4 runs                | No loop: 3 to 9 layouts, 0.10 to 0.20 s |
| After  | No loop: 0 drift, 0 resizes, 2 to 4 layouts                                                                 | No loop: 0 drift, at most 1 resize | No loop: 3 to 9 layouts, 0.16 to 0.22 s |

At the top of the page, over about 5 s, task time was 0.26 to 0.48 s before and 0.39 to 0.44 s after, so the fix adds no steady cost. The panel also re-rendered every child for each 100 ms audio snapshot, which `memo` now limits to the console.

| File                                                                       | Covers                                                                                                                                            |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| [sticky-console.test.tsx](../apps/desktop/tests/sticky-console.test.tsx)   | A scroll-anchoring model that reproduces the old loop and shows none with hysteresis at any scroll position, the rule itself, and the hook's DOM. |
| [recording-panel.test.tsx](../apps/desktop/tests/recording-panel.test.tsx) | 30 snapshots re-render only the console, and the recorded time stays exact. The count fails against the old panel.                                |

### FIX-04 processing the audio a participant has

| File                                                                                                             | Covers                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [partial-inputs.test.ts](../apps/api/tests/partial-inputs.test.ts)                                               | Missing ranges and intervals for a missing first, middle, final and several chunks, unsealed sessions, and the Finalize plan for mixed choices, a stale grant, an empty session and invalid choices.                                                                                                                                        |
| [processing.integration.ts](../apps/api/tests/processing.integration.ts)                                         | Over HTTP and PostgreSQL: the frozen chunks keep their sequence numbers and offsets for each gap case, an unsealed session, the three choices together, refused choices, withdrawn consent, a replayed and a changed request, late chunks that change nothing, the trigger on `partial_inputs`, and `include_late_audio` with its refusals. |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts)                                         | The manifest's missing ranges and intervals, and `line_spans_missing_audio` for a line across a gap, with the 20 ms tolerance.                                                                                                                                                                                                              |
| [test_runner.py](../services/speech-worker/tests/test_runner.py)                                                 | The speech worker never transcribes across a missing first, middle, final or several chunks, holds a segment inside its run, and still transcribes a complete session as one track.                                                                                                                                                         |
| [finalize-page.test.tsx](../apps/desktop/tests/finalize-page.test.tsx) and model, IPC, service and results tests | The three choices with waiting as the default, the counts and warnings in the confirmation, both lists in the request with one key per choice, main's checks of the response, and incomplete coverage in the job view and the results.                                                                                                      |

### Manual acceptance

Prepare as for [FIX-03](#manual-acceptance-on-macos-and-windows): one commit on both laptops, a disposable server and `TRACEMATE_RECORDER_CHUNK_MS=10000`.

1. FIX-01: open **Members** on both laptops with an Arabic name, a long name and two members with the same name. Names show, duplicates are told apart, and no account ID appears.
2. FIX-02: while both laptops record and upload, scroll the recording screen up and down slowly and stop just below the console. The page does not jump, the controls respond, and the recorded time keeps counting.
3. FIX-04: on the remote, turn the network off for one chunk mid-meeting and keep it off until the meeting ends. On the leader's **Finalize** screen, choose **Process available audio** for the remote, read the counts and the warning, confirm, and check that the job and the results say audio is missing. Then turn the remote's network on and check that the job did not change.

#### Deferred verification

- The manual acceptance above on a macOS leader and a Windows remote, over LAN and Tailscale, when both laptops are available.
- The FIX-02 profile on Windows and on lower-end hardware.
- The platform-sensitive desktop checks on Windows, when a Windows machine is available.
- A real speech run over a job with missing audio (it needs a provider key and the Task 3.11 worker setup).
- Hosted CI (TraceMate CI), when the Actions quota returns.

## Leader-only meeting start (FIX-05)

[ADR 014](decisions/014-project-authorization.md) records the `meetings.start` capability. Status: **Implemented, not Verified on physical devices.**

### Finding (December 2026 manual testing)

The team reported that a member could start a meeting. [FR-005](requirements/SRS.md#fr-005) says the leader starts meetings, but the API gave the start to every role holding `meetings.manage`, so the **owner** could start one. The member report did not reproduce. The API already returned 403 to a member, the existing role test asserted it, and the desktop hid the button. The fix closes the owner path and adds a direct-request test for the member.

### Automated checks

| File                                                                   | Covers                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [projects.test.ts](../apps/api/tests/projects.test.ts)                 | The capability matrix grants `meetings.start` to the leader only.                                                                                                                                                               |
| [meetings.integration.ts](../apps/api/tests/meetings.integration.ts)   | Every role and an outsider against a scheduled meeting: only the leader gets 200. The owner gets 403 with the leader-only message, also for a live meeting. A member's direct request, a demoted leader and a promoted member.  |
| [meeting-fields.test.ts](../apps/desktop/tests/meeting-fields.test.ts) | `canStartMeetings` is true for the leader only.                                                                                                                                                                                 |
| [meeting-room.test.tsx](../apps/desktop/tests/meeting-room.test.tsx)   | **Start meeting** for the leader only, **End meeting** for owners and leaders, and the explanation each role sees for a scheduled meeting and an empty project.                                                                 |
| Other PostgreSQL suites and scripts                                    | `clock`, `processing`, `recordings`, `worker-api` and `worker-audio` tests, the acceptance fixture, the backup smoke and the dev seed start meetings with a leader account. The acceptance fixture also checks the owner's 403. |

### Manual acceptance

Use a disposable stack and three accounts in one project: the owner (creator), a leader and a member.

1. Sign in as the owner. **New meeting** is still offered on the meetings list. Open a scheduled meeting: **Start meeting** is absent and the note says "Only the project leader starts meetings."
2. Sign in as the member. **Start meeting** is absent and the note says the leader starts the meeting. In PowerShell, send `PATCH /api/v1/meetings/<id>` with `@{ status = "in_progress" }` and the member's token. Expect `HTTP 403` with `forbidden`. Repeat with the owner's token and expect the same.
3. Sign in as the leader. **Start meeting** starts the meeting. The owner can still **End meeting**.

#### Deferred verification

- The Electron visual check of the changed meeting room and meetings list on macOS, when a macOS machine runs the branch (renderer visual tier, one platform required).
- The manual acceptance above on two physical laptops, with the next two-laptop run.
- Hosted CI (TraceMate CI), when the Actions quota returns.

## Live status for owners and leaders only (FIX-06)

[ADR 029](decisions/029-leader-live-status.md#role-changes-fix-06) records the change. Status: **Implemented, not Verified on physical devices.**

### Finding (December 2026 manual testing)

The team reported that a member could see Live status. The API already refused `GET /meetings/{id}/participants` to members and reviewers, and the desktop hid the entry points from those roles. The desktop kept the role it read with the project list, so a leader demoted to member while working still saw the Live status buttons, the page and the "Leader" label until they returned to the project list. New desktop tests failed on the unchanged code and pass with the fix.

### Automated checks

| File                                                                           | Covers                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [meetings.integration.ts](../apps/api/tests/meetings.integration.ts)           | The participant list for the owner and leader (200), a member's direct request (403 `forbidden`), the member's own attendance (200), a demoted leader (403) and a promoted member (200).                                                |
| [processing.integration.ts](../apps/api/tests/processing.integration.ts)       | A second member reading another member's recording session gets 403 `forbidden`.                                                                                                                                                        |
| [meeting-room.test.tsx](../apps/desktop/tests/meeting-room.test.tsx)           | A demoted leader loses the Live status buttons and the "Leader" label on the next project page. An open view refused by the server shows the not-available message, stops polling and keeps focus. A promoted member gains Live status. |
| [live-status-poller.test.ts](../apps/desktop/tests/live-status-poller.test.ts) | 401, 403 and 404 during the view stop polling and leave no rows. An ended meeting keeps its rows.                                                                                                                                       |
| [account-service.test.ts](../apps/desktop/tests/account-service.test.ts)       | `getProjectSummary` reads the project and the current role on every call, and reports a lost project and a missing session.                                                                                                             |
| [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts)               | The new channel takes exactly one project UUID, and the preload sends it on its own channel.                                                                                                                                            |

### Manual acceptance

Use a disposable stack and three accounts in one project: the owner, a leader and a member. Start a meeting as the leader and join it as the member.

1. Sign in as the member. The meetings list and the meeting room show no **Live status** button, and the sidebar says Member. In PowerShell, send `GET /api/v1/meetings/<id>/participants` with the member's token and expect `HTTP 403` with `forbidden`. `GET /api/v1/meetings/<id>/participants/me` with the same token returns the member's own attendance.
2. Sign in as the leader on a second laptop and open **Live status**. As the owner, change the leader's role to member. Within five seconds the leader's view says Live status is not available for the role, the table is gone and the sidebar says Member. Back on the meetings list, **Live status** is gone.
3. As the owner, make the member a leader. On their laptop, open any project page: the sidebar says Leader and **Live status** appears for the live meeting.

#### Deferred verification

- The manual acceptance above on two physical laptops, with the next two-laptop run.
- Hosted CI (TraceMate CI), when the Actions quota returns.

## Processing details for owners and leaders only (FIX-08)

[ADR 030](decisions/030-processing-jobs.md#who-can-see-the-omissions) records the change. Status: **Implemented, not Verified on physical devices.**

### Finding (December 2026 review after FIX-06)

ADR 030 had left open whether reviewers and members should see who was left out of a partial job. They could: the job reads and the summary read returned `omissions` (participant, session and reason) and the job returned `partialInputs` (whose audio has gaps) to every project role, and the transcript's speaker names identify each participant ID. The maintainer decided on 2026-12-16 that these details are for owners and leaders only. Four existing PostgreSQL tests asserted the old behavior by reading the lists as a member: the partial-finalize reads and the partial-audio reads in `processing.integration.ts`, the frozen-job check there, and the partial rerun in `worker-api.integration.ts`. They now read the lists per role, or as the owner where the test is about something else. The first full run found the last two.

### Automated checks

| File                                                                         | Covers                                                                                                                                                                                            |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [processing.integration.ts](../apps/api/tests/processing.integration.ts)     | The job read and `latest` give the owner and leader the full `omissions` (each left-out reason) and `partialInputs`, and give the reviewer and member empty lists with `inputCoverage` `partial`. |
| [results-read.integration.ts](../apps/api/tests/results-read.integration.ts) | The summary read gives the owner the omissions and a member an empty list, both with `inputCoverage` `partial`.                                                                                   |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts)     | Each rerun of a partial job gives the owner the omissions and a member an empty list.                                                                                                             |
| [processing.test.ts](../apps/api/tests/processing.test.ts)                   | The helper keeps the lists for owner and leader, empties them for reviewer, member and an unresolved role, and adds no `partialInputs` to a summary.                                              |
| [results-model.test.ts](../apps/desktop/tests/results-model.test.ts)         | A partial job with empty lists shows "Some audio is missing" without counts.                                                                                                                      |

### Manual acceptance

Use a disposable stack, an ended meeting processed with one participant left out, and accounts for the owner, a leader and a member.

1. As the owner or leader, open **Results**. The warning names how many participants were left out and why.
2. As the member, open **Results**. The warning says "Some audio is missing" and gives no count or reason. In PowerShell, `GET /api/v1/meetings/<id>/processing-jobs/latest` with the member's token returns `inputCoverage` `partial` and empty `omissions` and `partialInputs`.

#### Deferred verification

- The manual acceptance above on physical laptops, with the next two-laptop run.
- Hosted CI (TraceMate CI), when the Actions quota returns.

## Realtime updates (FIX-07)

[ADR 038](decisions/038-realtime-events.md) records the change. Status: **Implemented, not Verified on physical devices.**

### Finding (December 2026 manual testing)

Five screens showed old data until someone pressed Refresh or reopened the page: a meeting that started or ended while a member waited in the room, a project that was gained or lost, a member who was just added, the Members page on another device, and a role change. The API answered correctly each time it was asked, so request-level tests could not see the defect. The team asked that every change appear the moment it happens. The review of the code also found that the product has no endpoint to remove a member or leave a project ([ADR 014](decisions/014-project-authorization.md)), so the "removed member still sees the project" case cannot happen yet. The desktop now handles the loss of access, and removal is a decision for the maintainer.

### Automated checks

| File                                                                               | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [events-hub.test.ts](../apps/api/tests/events-hub.test.ts)                         | Delivery to the named users only and to every stream of one user; the first signal at once, a burst merged into one more, a quiet period not delayed; merged Host-only copies dropped for a former Host when hosting moves (ADR 040); separate keys not merged; the oldest stream closed past the cap; a slow stream closed; a throwing socket forgotten; timers cleared on close; shutdown.                                                                                                                                                                                                             |
| [events.integration.ts](../apps/api/tests/events.integration.ts)                   | Over real HTTP and PostgreSQL: 401 without a valid session; the ready frame and event-stream headers; a scheduled and a started meeting reach every member and no outsider, and a signal holds only topic and IDs; an added member hears `projects` and `members`, others hear `members`; a role change reaches the person and the project and no outsider; attendance reaches owners and leaders and not reviewers or members; sign-out ends the stream and a new one is refused; the stream stays open past heartbeats; the oldest stream ends past the cap; the server closes while a stream is open. |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts)           | A request, claim, stage start and lease sweep each reach a project member; a worker heartbeat sends nothing; an outsider hears nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| [recordings.integration.ts](../apps/api/tests/recordings.integration.ts)           | Opening a recording session reaches the owner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [openapi.test.ts](../apps/api/tests/openapi.test.ts)                               | The stream is documented as implemented and authenticated, with every topic.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [realtime-signal.test.ts](../apps/desktop/tests/realtime-signal.test.ts)           | The stream parser with frames split at every byte, CRLF and CR, comments, multi-line data and an over-long line; signal validation drops unknown topics and non-UUID IDs and copies no extra field; which signals concern which view.                                                                                                                                                                                                                                                                                                                                                                    |
| [realtime-client.test.ts](../apps/desktop/tests/realtime-client.test.ts)           | Connects with the token and the event-stream header, publishes a resync when ready and each valid signal; ends the sign-in on 401 and does not retry; backs off from 1 s to the 15 s cap and starts again after a success; drops a silent stream after 45 s and keeps a stream alive with comments; refuses a non-stream answer; waits while nobody is signed in; stops for good; restarts for a new account; skips the wait when the network returns.                                                                                                                                                   |
| [realtime-ipc.test.ts](../apps/desktop/tests/realtime-ipc.test.ts)                 | Signals reach only the trusted window; the preload gives the renderer the payload only and no way to start the stream.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [live-status-poller.test.ts](../apps/desktop/tests/live-status-poller.test.ts)     | A poke reads at once, a burst makes one read, the gap since the last read holds, a poke during a read makes one more, and a poke with nothing watched does nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [realtime-views.test.tsx](../apps/desktop/tests/realtime-views.test.tsx)           | In the app: a project list, a role, a meeting list and the Members page update without Refresh; a signal about another project is ignored; a role change updates the navigation and hides Settings; lost access returns to the project list with a notice; a failed signal read keeps the list and shows no error; signals during a read make one more read; a reconnect reads again; screens stop listening when they close.                                                                                                                                                                            |
| [processing-realtime.test.tsx](../apps/desktop/tests/processing-realtime.test.tsx) | The job is read at once for a signal about its meeting and not for another; a burst makes one read and one more; the timed read remains the fallback.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### Faster notice of lost connections (2026-12-25)

[ADR 038](decisions/038-realtime-events.md#faster-notice-of-lost-connections-2026-12-25). Status: **Implemented, not Verified** with two laptops.

| Suite                                                                                                                                           | What it checks                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [realtime-client.test.ts](../apps/desktop/tests/realtime-client.test.ts)                                                                        | A stream is dropped after 12.5 s of silence at the server's 5 s pace, and after 45 s when the pace is missing or unusable. An attempt without an answer ends after 5 s. The wait grows to 3 s and no further.                     |
| [presence-reporter.test.ts](../apps/desktop/tests/presence-reporter.test.ts)                                                                    | The last idle report is not sent over a recording that began again.                                                                                                                                                               |
| [roster.integration.ts](../apps/api/tests/roster.integration.ts), [events.integration.ts](../apps/api/tests/events.integration.ts) (PostgreSQL) | `connectionLost` one millisecond after 12 s and not at 12 s, not while another device reports, and not once the member is offline. The ready frame names the pace.                                                                |
| [meeting-panel.test.tsx](../apps/desktop/tests/meeting-panel.test.tsx)                                                                          | **Connection lost** and **TraceMate closed** never show together.                                                                                                                                                                 |
| [electron-smoke.mjs](../scripts/acceptance/electron-smoke.mjs)                                                                                  | In the real app, as a participant: another account becomes Host and stops the recording, and the panel shows this laptop as Idle within 10 s. It took 0.6 s on 2026-12-25; without the last report it had not changed after 15 s. |

With two laptops: while both record, press **Stop recording** on the Host. **Expect:** the other row shows Idle within about 2 s. Turn off the other laptop's Wi-Fi. **Expect:** Connection lost within about 17 s. Turn it on. **Expect:** the mark goes within a few seconds.

### FIX-07 evidence

**Baseline reproduction.** The new test files were copied onto a clean checkout of the previous `dev` (75db7be) and run there. All 10 stream tests over HTTP failed (the route does not exist). Of the desktop tests, 16 failed and the three files for the parser, the client and the hub could not load because the code they test does not exist. The documentation test was run with the updated OpenAPI file and passed, as it checks the document only.

**Two real desktops against one disposable stack.** One Electron app signed in as a member and another as the owner of one project, both on the Windows laptop, against one API with PostgreSQL in Docker. A script changed things through the API and waited, with no click and no Refresh, for the screen to show each change. The previous desktop and the new one ran the same steps against the same server.

| Change made through the API                                     | Previous desktop | New desktop        |
| --------------------------------------------------------------- | ---------------- | ------------------ |
| The member is added to a second project (member's project list) | not shown in 6 s | shown after 101 ms |
| The leader starts the meeting (member's meeting list)           | not shown in 6 s | shown after 49 ms  |
| A newcomer is added (owner's Members page)                      | not shown in 6 s | shown after 57 ms  |
| The member's role becomes Leader (member's sidebar)             | not shown in 6 s | shown after 56 ms  |
| The leader ends the meeting (member's meeting list)             | not shown in 6 s | shown after 52 ms  |

The times are from the API answering to the change in the page, on one machine over loopback, so they show that nothing waits for a poll and not what a real network adds. Screenshots of both runs show the same screen with the old desktop still on "Scheduled" and "Member" and the new desktop on "Live" and "Leader".

**Lost access.** The product cannot remove a member yet, so the membership row was deleted in the disposable database, as a removal feature would. The member's app then opened another page of the project and returned to the project list with "You no longer have access to that project." and no horizontal scroll at 900 by 640, 360 by 640 and 200% zoom.

### Manual acceptance

Use a disposable stack and two Windows or macOS laptops signed in as an owner and a member of one project.

1. On the member's laptop, stay on the project's meeting list. On the owner's, select **New meeting**, which starts it at once. The member's list shows it Live within a second, with no click. End it: the list shows Ended within a second.
2. On the member's laptop, stay on the project list. As the owner, add the member to another project. The project appears within a second.
3. On the owner's laptop, open **Members**. Add a person on another device. The row appears within a second. Change a role. The role shows on both laptops.
4. On the member's laptop, open any project page. As the owner, change the member's role to leader. The sidebar says Leader and **Live status** appears within a second. Change it back: they disappear.
5. Switch off the network on the member's laptop for a minute, make changes as the owner, switch it on. The screens catch up within a few seconds without a click.

#### Deferred verification

- The manual acceptance above on two physical laptops, with the next two-laptop run, including a macOS laptop.
- Several API instances ([ADR 038](decisions/038-realtime-events.md), E12).
- Hosted CI (TraceMate CI), when the Actions quota returns.

## Audio tests on a Windows machine (FIX-09)

[ADR 018](decisions/018-audio-chunk-intake.md#storage-and-crash-recovery) records the decision. Status: **Implemented.**

### Finding

Every run of the database suite on a Windows machine failed the same tests, 25 since FIX-07 added one (24 before), 4 in `clock` and 21 in `recordings`, with "Audio storage requires a private directory". The API's audio volume is a private POSIX directory, and its privacy check compares the directory's owner with the process user and requires that group and others have no access. Windows has no process user ID, and Node reports Windows permissions as mode bits that always look open, so the check could never pass. The failures were expected, but they were reported as failures in every pull request, so a real regression in those tests could not be seen on Windows. CI runs this suite on Linux only and was not affected.

A trial with the check relaxed (not kept) showed that only two Windows differences stand between the storage code and Windows: this check and flushing a directory to disk, which Windows does not allow and which the desktop already skips. The maintainer chose to keep the volume POSIX only rather than add a Windows access-list check.

### Changes

- The API refuses `API_AUDIO_STORAGE_DIRECTORY` on Windows when it reads its settings and says to run it in Docker. Before, it failed later, at start-up, with the misleading message above. The privacy check itself is unchanged.
- [platform.ts](../apps/api/tests/platform.ts) holds one flag for the suites that need the volume. `recordings`, `worker-audio`, the audio-lock test in `worker-api` and the two clock tests that upload audio skip on Windows. The two clock tests that only read the server's time no longer configure the volume and now run on Windows.
- On Windows the [acceptance runner](../scripts/acceptance/run.mjs) finds every file that uses the flag and runs those files in a `node:24-bookworm` container on the disposable stack's network, with FFmpeg and FLAC installed as CI does. The database URL is passed through the environment, so the disposable password is not written into the report.
- The runner allows the native PostgreSQL suite 25 minutes, as it already did for the Linux container step. See the verification below.

### Automated checks

| File                                                           | Covers                                                                                                                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [server.test.ts](../apps/api/tests/server.test.ts)             | The audio directory is refused on Windows with the Docker advice, the API still configures without it on Windows, and Linux and macOS keep the volume. |
| [clock.integration.ts](../apps/api/tests/clock.integration.ts) | The server-time tests run on every platform; the two upload tests run where the volume is supported.                                                   |

### Local verification (2026-12-16)

| Run                                        | Result                                                                                                                                                                                                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux `test:db` in `node:24-bookworm`      | 333 of 333 passed.                                                                                                                                                                                                                                      |
| Windows runner, first commit               | Exit 0, 45 checks: 43 passed and 2 skipped as on every Windows run (the encrypted backup prerequisite needs POSIX permissions; Silero VAD needs `--local`). Native PostgreSQL 288 passed and 45 skipped; the Linux container 109 of 109.                |
| Windows runner, after the plain-output fix | One failure: the Electron UI smoke stopped with "Runtime.evaluate failed" while other database tests ran on the same laptop. FIX-09 does not touch the desktop; the check passed alone in the run before and in both runs after.                        |
| Windows runner, rerun alone                | One failure: the native PostgreSQL suite was stopped at the runner's 600-second default before it printed results. It had taken 515 s and 567 s in the two runs before, so the limit, not a test, failed. The runner now allows it 1,500 s.             |
| Windows runner, final commit               | Exit 0, 45 checks: 43 passed, the same 2 skipped. Native PostgreSQL 288 passed and 45 skipped in 540 s; the Linux container 109 of 109; the Electron UI smoke and the PostgreSQL outage and recovery check passed. No known failures remain on Windows. |

### Deferred verification

- Hosted CI (TraceMate CI), when the Actions quota returns.
- macOS: Blocked, no Mac is available. The change refuses the volume only on Windows.

## Policy acceptance (FEAT-01)

[ADR 037](decisions/037-account-recording-consent.md#feat-01-as-delivered-2026-12-16) records the design. Status: **Implemented, not Verified on physical devices.**

### Finding and scope

The ADR moves recording consent to the account, and the first step is to ask for it. This step stores the versioned Terms of Service and Privacy Policy and the recording notice, records each account's answers in append-only tables, requires all three at registration, and asks an account that already exists once at its next sign-in. It does not change recording: the in-meeting consent card stays until FEAT-02 and FEAT-03.

### Automated checks

| File                                                                                                                                            | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [agreements.integration.ts](../apps/api/tests/agreements.integration.ts)                                                                        | Over real HTTP and PostgreSQL (9 tests): the public route serves the exact approved text, never cached; the earlier notice is kept and the three tables refuse an update or a delete; registration needs all three current versions and a refused one leaves no account; an old account is pending Terms, Privacy and recording in that order; an answer is recorded once and not asked again; a decline is kept and not asked again; stale and malformed answers are refused; accounts are isolated; the meeting grant returns 403 until the Terms and Privacy Policy are accepted, and declining is still allowed. |
| [database.integration.ts](../apps/api/tests/database.integration.ts)                                                                            | Upgrading a database at migration 0013 to 0014 keeps an existing account and its sessions, seeds the three texts and adds the three tables.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [openapi.test.ts](../apps/api/tests/openapi.test.ts)                                                                                            | The three new operations are documented as implemented, and only the text route is public.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [account-service.test.ts](../apps/desktop/tests/account-service.test.ts)                                                                        | Registration sends the three versions; a changed text is reported as such and not as an email already in use; the texts are read without a session; malformed answers are refused; the agreements are read and answered with the session.                                                                                                                                                                                                                                                                                                                                                                            |
| [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts)                                                                                | The three new channels are handled and used by the preload; a registration without all three versions, or with an extra field, never reaches the API; the answer to the prompt accepts only `granted` and `declined`.                                                                                                                                                                                                                                                                                                                                                                                                |
| [sign-in-page.test.tsx](../apps/desktop/tests/sign-in-page.test.tsx)                                                                            | Three separate un-ticked choices at registration and none at sign-in; submitting with one missing names it and focuses it; the shown versions are sent; the reader opens the exact text and a link to another document opens that document; a changed text reloads and asks again; a text that fails to load offers a retry and blocks submitting.                                                                                                                                                                                                                                                                   |
| [agreement-gate.test.tsx](../apps/desktop/tests/agreement-gate.test.tsx)                                                                        | The workspace is blocked until answered; nothing is ticked at first; Terms and Privacy are required and recording is not; an un-ticked recording is saved as declined and a ticked one as granted; only the changed text is asked about; a failed save keeps the prompt; a changed text starts again; a failed status read offers a retry and sign-out; an account with nothing to answer goes straight in and the text is not even fetched.                                                                                                                                                                         |
| [policy-markdown.test.ts](../apps/desktop/tests/policy-markdown.test.ts) and [policy-text.test.tsx](../apps/desktop/tests/policy-text.test.tsx) | The reader of the legal Markdown builds elements and never HTML, so markup in a text stays text; only links to the other two documents are followed; a wide table scrolls from the keyboard; and none of the three approved texts leaves a Markdown mark unread.                                                                                                                                                                                                                                                                                                                                                     |

### FEAT-01 evidence

**Real Electron app against a local API and a disposable database** (Windows, 2026-12-16, synthetic accounts, screenshots kept outside Git). Registration: nothing was ticked at first, the Tab order ran Terms, its Read button, Privacy, its Read button, recording, its Read button, then Create account. Submitting with only Terms ticked named the two missing agreements and moved focus to the first. The Privacy Policy opened in a reader whose focus started on Close, Escape closed it and focus returned to the Privacy tick. After ticking all three the account was created and the workspace shown with no further prompt, and the server reported all three as answered. An account created before the prompt (its acceptances removed in the disposable database) showed the prompt after sign-in, with the workspace hidden and focus on the heading; Continue with nothing ticked named the two required texts; ticking Terms and Privacy and leaving recording un-ticked opened the workspace, the server reported the recording as `declined`, and the next sign-in did not show the prompt again. No screen had horizontal overflow at 900 by 640, 360 by 640 and 200% zoom.

**A defect found while testing.** The desktop treated every HTTP 409 from registration as "an account with this email already exists", so a registration refused because a text had changed would have told the person to sign in. The new service test failed on exactly this, and the check now excludes `policy_version_stale`, which reloads the text and asks again.

**A claim removed.** The first version of two screens told the person they could change their recording choice in Settings. Settings does not exist until FEAT-02 and FEAT-03, so the sentences were removed until it does.

### Manual acceptance

Use a disposable stack and a Windows or macOS laptop.

1. Open the app signed out and choose **Create an account**. Nothing under Agreements is ticked. Fill the form, tick only the Terms and press **Create account**. The other two are named and nothing is created.
2. Press **Read** beside each agreement. The text opens, Escape closes it and the tick does not change. Tick all three and create the account. The projects page opens with no further prompt.
3. Sign out and sign in again. No prompt appears.
4. Sign in with an account that existed before this version. The Terms and Privacy Policy prompt appears before anything else. Press **Continue** with nothing ticked and both required texts are named. Tick them and continue without ticking recording. The projects page opens and the account is not asked again at the next sign-in.
5. Join a live meeting with that account and the in-meeting consent card appears exactly as before, since this step does not change recording.

#### Deferred verification

- Steps 1 to 5 on two physical laptops, including a macOS laptop (macOS is Blocked: no Mac is available).
- Hosted CI (TraceMate CI), when the Actions quota returns.

## Account consent in Settings, server part (FEAT-02 and FEAT-03)

[ADR 037](decisions/037-account-recording-consent.md#feat-02-and-feat-03-server-part-as-delivered-2026-12-16) records the design. Status: **Implemented for the server part, not Verified on physical devices.** The maintainer split the step in two PRs. This one changes only the server and only by adding, so the desktop of today keeps working: joining does not grant yet and the participant consent route still records and quarantines.

### Finding and scope

Manual testing showed that a withdrawal threw away audio the person had already agreed to give, and that it could not be undone. This step gives the account a consent that can be withdrawn and granted again, copies each change into the meeting record as the account, and judges every upload by the consent window of its session instead of by the consent that stands now. Migration 0015 adds `consent_records.source` and `recording_sessions.continues_session_id` and replaces the transcript rule of migration 0011 with "refuse a line whose session is quarantined" (approved by the maintainer on 2026-12-16).

### Automated checks

| File                                                                                                                        | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [account-consent.integration.ts](../apps/api/tests/account-consent.integration.ts)                                          | Over real HTTP and PostgreSQL (9 tests): the state of a registered and of an older account, never cached and only with a session; withdraw and grant again, with repeats appending nothing; a key replayed and a key reused with another body refused; a grant refused before the Terms and Privacy Policy and for a stale notice, a withdrawal never refused, malformed bodies, a missing key and a wrong media type refused with nothing stored; a grant copied as the account into a live meeting without one, once, and never into a meeting that is not live; a withdrawal closing every meeting live at the decision and leaving an ended one alone, then a grant again in each; the offline decision time used when earlier, clamped to the grant when before it and to the arrival when in the future, with both histories in order; three concurrent withdrawals with one record per meeting and no deadlock; another account untouched. |
| [recordings.integration.ts](../apps/api/tests/recordings.integration.ts)                                                    | (Linux, needs the audio volume) a chunk captured before a Settings withdrawal accepted after it, one inside the clock uncertainty and the 2-second tolerance accepted and one past it refused with nothing stored, nothing quarantined, a new session refused, the session sealed after the withdrawal and counted complete in the meeting's coverage; a grant again opening a session linked to the earlier one, refused when it starts before the new grant, and both sessions counted as one complete track. The older test of ownership and consent now expects the window rule: audio captured before a "no" sent through the old route is kept and audio after it refused.                                                                                                                                                                                                                                                                  |
| [events.integration.ts](../apps/api/tests/events.integration.ts)                                                            | A grant and a withdrawal send `consent`, naming nothing, to both devices of the account and to no one else, and `attendance` to the owner and the leader.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [results-schema.integration.ts](../apps/api/tests/results-schema.integration.ts)                                            | The amended R12: a line from audio recorded before a Settings withdrawal is accepted and sealed, a quarantined session is still refused, and a withdrawal made in the meeting still refuses new lines and stays ordered against a line in flight.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [processing.integration.ts](../apps/api/tests/processing.integration.ts)                                                    | A sealed session from an earlier grant finalizes complete with no omission and both sessions frozen; a session bound to an older notice still seals after a newer grant and counts complete; a participant who declined and accepted again keeps their recording and the meeting finalizes complete. Before ADR 037 each of these was left out or counted incomplete.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [worker-audio.integration.ts](../apps/api/tests/worker-audio.integration.ts)                                                | (Linux, needs the audio volume) a worker still reads the audio recorded before a Settings withdrawal, byte for byte, and the withdrawal list stays empty; the read that waits for a withdrawal now waits for one that quarantines.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [database.integration.ts](../apps/api/tests/database.integration.ts)                                                        | An existing database from FEAT-01 (migration 0014) upgrades to 0015 with its consent record marked `participant` and its session unlinked; a source other than `participant` or `account` and a session continuing itself are refused even with foreign keys and triggers set aside; the transcript rule no longer reads the consent state. Every other upgrade test now expects 16 migrations.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| [partial-inputs.test.ts](../apps/api/tests/partial-inputs.test.ts)                                                          | A session opened under an earlier grant is processed: whole when complete, with the audio it has when not. Before ADR 037 it was left out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [consent-inputs.test.ts](../apps/api/tests/consent-inputs.test.ts) and [openapi.test.ts](../apps/api/tests/openapi.test.ts) | Only a grant with a notice of up to 64 characters or a withdrawal with an optional UTC time is read; the two routes are documented as implemented and authenticated, the stream names the `consent` topic, and a recording session carries `continuesSessionId`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

**A defect found by the new tests.** The first version locked the account row `FOR UPDATE` after the idempotency key was written. The key references the account, so writing it takes a key-share lock on that row, and two concurrent withdrawals each held one and waited for the other: the concurrent withdrawal test returned a 500 (`deadlock detected`) in 4 of 6 runs. The lock is now taken first, as `FOR NO KEY UPDATE`, which also lets the key-share locks of the upload routes through; the same test then passed 8 of 8 runs.

**Found by the first Linux run of the whole suite.** 15 tests failed, all from this change and none in product code: 13 upgrade tests counted 15 migrations, and two recordings tests that build a Task 2.4 or 2.5 schema wrote a consent record through the current table definition, which now names `source`, a column that schema does not have. The counts are now 16, the two tests write the record with SQL that names only the older columns (as FEAT-01 did for its tables), and a new upgrade test covers migration 0015 itself. The native runs had not shown this because the database and projects suites were not among the files run while developing.

Tests that encoded the rules ADR 037 reverses were changed, not removed: the transcript rule's expected message, the earlier-grant session in the partial-finalization plan, the upload after a "no" in the recordings suite, and in the processing suite the earlier-grant omission case and the two Task 3.22 cases that stranded an earlier recording. Each now asserts the new rule.

### Local verification (2026-12-16)

| Run                                                             | Result                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux `test:db` in `node:24-bookworm`, first run                | 15 failed, 332 passed: the older tests described above. Fixed.                                                                                                                                                                                                                         |
| Linux `test:db` in `node:24-bookworm`, final commit             | 15 files, 348 of 348 passed.                                                                                                                                                                                                                                                           |
| Concurrent withdrawal test, with the final `NO KEY UPDATE` lock | 8 of 8 runs passed.                                                                                                                                                                                                                                                                    |
| Windows runner, final commit                                    | Exit 0, 45 checks: 43 passed and the 2 skipped on every Windows run. Unit tests 2,116 passed and 3 skipped; native PostgreSQL 300 passed and 48 skipped; the audio-volume suites in a Linux container 112 of 112; the Electron UI smoke, the deployment smokes and the workers passed. |

### Manual acceptance

Not run in this step, because the desktop has no Settings screen until the next PR. The routes can be called with any HTTP client against a disposable stack, as the account consent suite does.

#### Deferred verification

- The desktop flow (Settings, a withdrawal on another device stopping capture at once, a grant again during a live meeting) on two physical laptops, including a macOS laptop (macOS is Blocked: no Mac is available). It follows in the desktop PR.
- Hosted CI (TraceMate CI), when the Actions quota returns.

## Account consent on the desktop (FEAT-03)

[ADR 037](decisions/037-account-recording-consent.md#feat-03-desktop-part-as-delivered-2026-12-17) records the design and its [amendment](decisions/037-account-recording-consent.md#amendment-one-recording-across-consent-windows-2026-12-17). Status: **Implemented, not Verified on physical devices.** This PR finishes FEAT-03: the desktop part and the server work that goes with it (the grant at join, the retired participant routes, one recording across consent windows).

### Finding and scope

Manual testing showed a per-meeting consent card that had to be answered in every meeting, and a withdrawal that could not be undone. The maintainer asked that consent be given once for the account and that every change show at once, without a refresh. This step removes the per-meeting decision from the desktop, adds Settings → Privacy & recording and a consent step in the meeting room, makes joining copy the account's consent into the meeting, and keeps one recording per person and meeting across a withdrawal and a new grant. The speech worker now also splits a run where capture breaks for more than 500 ms, so no transcript line spans the time between two consent windows (commit `1eaaad4`).

### Automated checks

| File                                                                                                                                                                                                                                                                                                                                           | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [meetings.integration.ts](../apps/api/tests/meetings.integration.ts)                                                                                                                                                                                                                                                                           | Over real HTTP and PostgreSQL: the account grant copied into a meeting on joining, as the account; an account without consent joins as pending with no `consentId` and its later grant reaches the live meeting; `consentId` names the grant that opened the current window, also after a second grant from before FEAT-03; the retired notice and participant consent routes answer 404 for every role; an end racing a first join is serialized. |
| [recordings.integration.ts](../apps/api/tests/recordings.integration.ts)                                                                                                                                                                                                                                                                       | (Linux, needs the audio volume) the audio of a later consent window taken into the same session and the gap between refused, chunk by chunk; a session opened after a withdrawal for audio captured before it; an open session still usable after consent is given again.                                                                                                                                                                          |
| [legacy-consent.ts](../apps/api/tests/legacy-consent.ts) and the suites that use it                                                                                                                                                                                                                                                            | The older suites (agreements, presence, clock, processing, worker API, worker audio) wrote meeting consent through the retired route. They now write the same rows with SQL through one helper, so each keeps testing its own rule.                                                                                                                                                                                                                |
| [test_runner.py](../services/speech-worker/tests/test_runner.py)                                                                                                                                                                                                                                                                               | A run is split at a pause, at a withdrawal gap, and not in continuous audio; each part keeps its own media offsets.                                                                                                                                                                                                                                                                                                                                |
| [recording-authorization.test.ts](../apps/desktop/tests/recording-authorization.test.ts)                                                                                                                                                                                                                                                       | The lease names the grant it was verified under; consent withdrawn and given again between two checks stops recording; a grant the server does not name is refused; nothing records while a withdrawal made here waits for the server, or when that state cannot be read.                                                                                                                                                                          |
| [consent-outbox.test.ts](../apps/desktop/tests/consent-outbox.test.ts)                                                                                                                                                                                                                                                                         | 8 tests: a withdrawal sent with its decision time and cleared once the server has it; kept offline, recording blocked and retried with the same key; the first of two kept; one kept by an earlier run sent at start; each account's own withdrawal only, after it signs in again; flushed before a new grant; retried at once when the network returns; refused without a server address.                                                         |
| [upload-manager.test.ts](../apps/desktop/tests/upload-manager.test.ts)                                                                                                                                                                                                                                                                         | One API session opened with the grant the first local session began under, and the later window's audio sent into it; a session from before schema v8 uses the remembered grant; only a chunk refused as outside every window fails and the rest is sent; attendance (no longer consent) read again after a restart, after it goes stale and after a 429.                                                                                          |
| [upload-consent-reaccept.test.ts](../apps/desktop/tests/upload-consent-reaccept.test.ts) and [upload-seal.test.ts](../apps/desktop/tests/upload-seal.test.ts)                                                                                                                                                                                  | One sealed session holding both windows after a withdrawal and a new grant; the audio recorded before a withdrawal sealed; an open recording sealed after a restart; a 403 on a seal blocks the seal only.                                                                                                                                                                                                                                         |
| [upload-journal.test.ts](../apps/desktop/tests/upload-journal.test.ts), [recording-database.test.ts](../apps/desktop/tests/recording-database.test.ts) and [recording-store.test.ts](../apps/desktop/tests/recording-store.test.ts)                                                                                                            | Schema v8: the grant stored on each local session; withdrawals kept, replaced only by the first, cleared by request ID; the upgrade from v7 turning each account's earliest held decision into a withdrawal with no decision time, emptying the holds and releasing sessions and unsealed manifests blocked as `consent_not_current`, with every recording and chunk kept.                                                                         |
| [meeting-room.test.tsx](../apps/desktop/tests/meeting-room.test.tsx)                                                                                                                                                                                                                                                                           | Joining with account consent; an account without consent joins without recording and records once it agrees in the room; withdraw asked once, then agree again; a change made on another device shown at once; a failed withdrawal retried with the same key while the recorder hides at once; recording kept off while an offline withdrawal waits; a changed notice read again before agreeing; the Privacy page and opening it from the room.   |
| [live-status-model.test.ts](../apps/desktop/tests/live-status-model.test.ts), [live-status-panel.test.tsx](https://github.com/Meeting-Trace-b013/TraceMate/blob/0cc82f6687f168040b45a1694fa2f020346c5aa1/apps/desktop/tests/live-status-panel.test.tsx) and [upload-status-panel.test.tsx](../apps/desktop/tests/upload-status-panel.test.tsx) | The leader sees Consented, No consent and Withdrawn; the participant's panel explains `outside_consent_window`.                                                                                                                                                                                                                                                                                                                                    |
| [account-service.test.ts](../apps/desktop/tests/account-service.test.ts), [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts) and [api-client.test.ts](../apps/desktop/tests/api-client.test.ts)                                                                                                                                  | The join carries no decision; the own-attendance read with `consentId` is validated; the recording consent read and change, with the pending withdrawal, pass the IPC checks.                                                                                                                                                                                                                                                                      |

**Tests changed or removed with the behavior they tested.** Each one below tested a rule that ADR 037 and its amendment remove, and none was removed to make a test pass:

- `consent-choice.test.tsx` is deleted with the per-meeting `ConsentChoice` component.
- In the upload queue, the tests of consent checks before a send are rewritten as attendance checks (restart, staleness, 429). The tests of decline and withdrawal holds, of a newer grant clearing a decline, and of a grant that no longer matches the open session are removed with the holds. The offline withdrawal kept across a restart is now tested in the outbox. "Sends nothing when the server shows consent withdrawn" is replaced by the opposite rule: audio from before a withdrawal uploads, and only a chunk outside every window fails.
- The seven Task 3.22 re-accept tests about a repeated accept, a different grant before or after the seal, and a stored decline are replaced by three tests of one session across windows.
- In the account service, the tests of the per-meeting decision, its notice and its conflicts are removed with the route; the join and the attendance read are tested instead. In the IPC checks, "grant, decline and withdrawal from the join screen" becomes the recording consent change.
- In the meeting room, "retries a failed decision" becomes "retries a failed withdrawal", and "asks for a new choice when the notice changed" becomes "asks to read the notice again".
- In the upload journal, the hold test becomes the withdrawal tests.
- **Found by the first full Linux run.** The realtime test of who hears a consent change granted in Settings after joining and expected 201. Since joining now copies the grant, that request changes nothing and correctly answers 200. The test now checks the join's grant, then withdraws and grants again, and still asserts the same audiences: both of the account's devices hear `consent`, the owner and leader hear `attendance`, the leader hears no `consent` and an outsider hears nothing. 352 of 353 passed in that run; this was the only failure.
- **Found by the first Windows acceptance run.** Two checks that only the runner executes were out of date. The packaged-app check expected local journal schema 7; it now expects 8 and checks that `consent_withdrawals` exists and starts empty. The Electron UI smoke waited for the microphone panel to appear by itself after agreeing again; by design the person enables the microphone again (until the leader's Start Recording), so the smoke now presses **Enable microphone** and then waits for the panel. Neither was a product defect. The second Windows run passed both of those and every other check, but the Electron UI smoke failed once more with a bare `Runtime.evaluate failed` at an unnamed step. It did not happen in seven local runs of the smoke (four with the change below, three of the previous version) or in a real-app probe that sampled the **Enable microphone** button every 40 ms after agreeing again: the button went from absent to enabled once and stayed so. The likeliest cause is the smoke's own click, which checked for a control and clicked it in two separate calls, so a control re-rendered in between was missing. The smoke now finds and clicks in one call, retried until it succeeds, and a failure names the step and the page's exception. This was not proven to be the cause.
- **Found by the third Windows run: a flaky test added by this change.** The Electron smoke passed, and one native PostgreSQL test failed with "Compared values have no visual difference". The processing suite's test that replays a consent change under its Idempotency-Key compared the whole response, including its `Headers`, so the `Date` header differed whenever the replay fell in a later second. It passed on Linux and in the second Windows run. It now compares the status and the body, which is what a replay must keep; the other suites that compare replays return only status and body. The server was not at fault.

**Defects found while building it.**

- **The `consent` signal never reached the desktop.** The renderer's realtime parser accepted topics from a fixed list that did not include `consent`, so the signal the server part sent was dropped. Fixed and covered by the meeting room test of a change made on another device.
- **The grant was recorded at the wrong moment.** A first version remembered the grant when the microphone was enabled. If no audio followed before a withdrawal and a new grant, the API session would have opened with a grant whose window did not contain the audio, and been refused. Each local session now stores the grant its capture began under.
- **The v8 upgrade would have sent an old decision time.** A first version kept the laptop time of a held per-meeting decision as the withdrawal's decision time. The server closes the windows of every meeting that ended after a withdrawal's time, so a hold days old would have cut off audio the account recorded later with consent. Migrated withdrawals are now sent without a time.
- **Two grants in one window.** An older desktop could write a second grant inside an open window, and the server had named the latest grant as current while the windows opened at the first. Both now use the grant that opened the window.

### Local verification (2026-12-17)

| Run                                              | Result                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux `test:db` in `node:24-bookworm`, first run | 1 failed, 352 passed: the realtime test described above. Fixed.                                                                                                                                                                                                                                           |
| Linux `test:db`, after that fix                  | 15 files, 353 of 353 passed.                                                                                                                                                                                                                                                                              |
| Windows runner, first run                        | 2 failed: the packaged-app schema check and the smoke's re-grant step, described above. Fixed.                                                                                                                                                                                                            |
| Windows runner, second run                       | 1 failed: the Electron UI smoke, intermittent, described above.                                                                                                                                                                                                                                           |
| Windows runner, third run                        | 1 failed: the flaky replay test, described above. Fixed.                                                                                                                                                                                                                                                  |
| Windows runner, final commit `aeaa250`           | Exit 0, 45 checks: 43 passed and the 2 skipped on every Windows run. Unit tests 2,115 passed and 3 skipped; native PostgreSQL 303 passed and 50 skipped; the audio-volume suites in a Linux container 114 of 114; the packaged app, the Electron UI smoke, the deployment smokes and both workers passed. |
| Linux `test:db`, final commit `aeaa250`          | 15 files, 353 of 353 passed.                                                                                                                                                                                                                                                                              |
| Root lint, format check and typecheck            | Clean.                                                                                                                                                                                                                                                                                                    |
| Speech worker (Ruff, pytest)                     | Clean; 3 tests skipped as on every run.                                                                                                                                                                                                                                                                   |

### Manual acceptance

The Electron UI smoke in the acceptance runner now joins with account consent, records, withdraws in the meeting room (asked once), sees the recorder hidden, and agrees again.

**Real Electron run (2026-12-17, Windows 11, built app, local API on a disposable PostgreSQL database, synthetic accounts).** A member joined a live meeting with account consent and the room showed Consented. **Withdraw recording consent** opened "Withdraw recording consent?" with focus on **Keep consent**; after **Withdraw** the room showed Withdrawn, the recorder was hidden and focus moved to **Agree to recording**. A grant and then a withdrawal sent for the same account through the API, as another device would, showed in the room in 152 ms and 248 ms, and on the Privacy & recording page in 141 ms, with no refresh. The notice reader opened with focus on its close button and returned focus to **Read the recording notice** on Escape. An account without consent could join (attendance is separate from consent), the meeting showed No consent and the recorder stayed off. Each screen was captured at 900 × 640, 360 × 640 and 900 × 640 at 200 % with no horizontal overflow. Screenshots are kept outside the repository with the PR evidence.

#### Deferred verification

- A withdrawal made on one physical laptop stopping capture on another at once, and a new grant during a live meeting, on two physical laptops including a macOS laptop (macOS is Blocked: no Mac is available).
- A new notice version asked again at the next sign-in.
- Hosted CI (TraceMate CI), when the Actions quota returns.
- **Earlier manual recipes.** The PowerShell recipes of earlier tasks in this document call `GET /meetings/{id}/consent-notice` and `POST /participants/{id}/consents`, which now answer 404. To run one now, give the account recording consent first (`POST /api/v1/users/me/recording-consent` with `{"decision":"granted","noticeVersion":...}`) and join: the join grants the meeting. The recipes are kept as the record of those runs.

## Smart Mute platform verification

Use the [ADR 002 coverage matrix](decisions/002-mute-observations.md#required-platform-coverage) as the per-combination tracker. Run Zoom Desktop, Microsoft Teams Desktop and Discord Desktop on Windows and macOS. Run Google Meet, Microsoft Teams Web, Zoom Web and Discord Web on Chrome and Edge on each OS. The four Google Meet cells are **Implemented** since [Task 2.15](#browser-extension-task-215). Zoom Desktop on macOS and Windows is **Implemented (development only)**. The other 16 combinations are **Planned**.

For every cell, capture the OS and app or browser versions, extension version where applicable, TraceMate revision, input device and dated run evidence. Exercise known mute, automatic resume, unavailable detection, both interface languages, ignored host controls and **Privacy stop** with **Record again**. Verify the pause reason and compare recorded markers to the expected privacy boundary. With other checks passing, recording continues while conferencing detection is unavailable, and the notice names the check ([ADR 042](decisions/042-default-mute-only.md)). Check OS permission loss and digital hardware silence separately. Update that cell to **Implemented**, **Verified** or **Unsupported** only with the evidence required by the ADR. Mock tests and CI builds cover code paths and build compatibility.

### Zoom Desktop on Windows (development prototype)

[ADR 002](decisions/002-mute-observations.md#zoom-desktop-accessibility-prototype-windows) describes the helper, its selectors and its limits.

**Automated checks.** [`windows-zoom-mute.test.ts`](../apps/desktop/tests/windows-zoom-mute.test.ts) drives the detector with the fake helper and covers the following:

- the shared conformance suite, the verified labels and polling 150 ms after each reply
- each unknown code, and `disconnected` showing **Join audio**
- the 5-second first deadline, with `starting` accepted at 4,999 ms, and the 300 ms deadline after it
- a known reading held through failed reads for one second, or three while the window is being moved, and no longer, a late mute accepted and a late unmute discarded, an ended binding in a late reply, and a helper silent for five seconds being ended
- `binding-changed` and `app-terminated` ending the helper, a new one following with growing waits and reading later mutes, none after a stop or a lost permission, and `app-closed` polling on
- lost microphone permission, helper exit, stop cleanup and malformed replies
- the gate table: only `win32`, a development renderer, `TRACEMATE_DEV_ZOOM_MSAA=1` and Zoom register the check, in any session (ADR 042)

On Windows it also compiles [the C# selector test](../apps/desktop/tests/native/windows-zoom-mute.test.cs) with the helper. That test checks the exact labels, near-misses such as **Mute All**, **Ask All to Unmute**, case changes, Arabic and empty names, and every binding decision. [`windows-zoom-mute-helper.test.ts`](../apps/desktop/tests/windows-zoom-mute-helper.test.ts) builds the real helper into a folder whose path holds a space and an `&`. It checks that the first reply is `starting`, that every reply is allowlisted, that EOF exits with 0, an argument with 2 and a byte other than `r` with 1, and that a missing executable reports the stopped reason.

**Live helper trial.** Requires Windows 10 or 11 and Zoom Workplace signed in, in English, with a meeting the tester hosts alone.

1. Turn on Zoom's setting that keeps meeting controls visible.
2. Compile the helper with the command in `electron.vite.config.mts`.
3. Send `r` about every 150 ms from a small driver and log each reply with its time.
4. Mute and unmute by click and by Alt+A. Leave computer audio, then join it again. Minimize the meeting and restore it. Turn the controls setting off and let the toolbar hide. Open the participants panel. End the meeting.

**Expected.** Minimizing keeps the current mute state, and a mute or unmute while minimized is read. The other steps give `muted`, `unmuted`, `disconnected`, `missing-control` and finally `missing-window` and then `app-terminated`. **Mute All** never matches.

**Observed, 2026-12-22.** Windows 10 19045 en-US and Zoom Workplace 7.2.5 (51704), run with a helper build before the `starting` reply. Every expected reply appeared. Over 1,451 reads, the median was 9.5 ms, the p95 20.5 ms, the p99 26.5 ms and the maximum 127.2 ms. A few transient `read-failed` replies came at the 120 ms budget while Zoom rebuilt its toolbar.

**Dev app run.**

1. Run `npm run infra:up` and `npm run db:migrate`.
2. In PowerShell, set `$env:TRACEMATE_DEV_ZOOM_MSAA='1'`, then run `npm run dev`. (The run observed below also set the retired `TRACEMATE_RECORDER_MUTE_MODE='strict'`.)
3. Confirm that `apps/desktop/out/main/tracemate-windows-zoom-mute.exe` was built.
4. With a Zoom meeting running, join a TraceMate meeting with Zoom selected, start group recording as Host and enable the microphone.

**Expected.** The mute checks list shows **Zoom Desktop** with **Mute my audio**. A mute in Zoom pauses the recording with **Unmute my audio**, an unmute resumes it, and ending the Zoom meeting turns the check unknown; recording continues with the notice (ADR 042). In the Strict run observed below it paused.

**Join after recording started (Windows and macOS).** Start the recording first, then join the Zoom call. Mute, unmute, leave the call, join it again and mute once more. Each mute must pause the recording within about 2 seconds of the click and each unmute must resume it. On macOS repeat a mute of 30 seconds without moving the mouse, so that Zoom hides its toolbar, and once with the meeting window minimized: the recording must stay paused. On Windows do the same: a mute that was read once must keep the recording paused while the controls are hidden. Then unmute, and leave the call while muted: recording must resume within about 3 seconds of leaving.

**Observed, 2026-12-22.** Same machine, with the final helper and a single tester. The observed behavior matched the expected behavior. The run used the working tree of this change before it was committed. Its code matches the PR's first commit.

**Not covered:**

- Arabic or other Zoom UI languages
- other Zoom versions
- Windows 11
- a second participant
- timed mute latency in the app
- a screen reader running at the same time

Final verification also checks that a production build contains no Zoom helper, and the PR records the result. The macOS desktop checks for this change are **Blocked** because no Mac is available. Hosted CI is **Deferred** while the Actions quota is unavailable.

## Speech and extraction evaluation

- **Audio contract.** Decode each short FLAC chunk independently and confirm 16 kHz mono and hash equality with the local bytes. Reject WebM, malformed bytes and mismatched checksums. Exercise pauses, interruptions, source-to-speech-window timing, crosstalk and concurrent speakers. Verify the worker adapter and the later Opus archive independently. [Audio formats](architecture/SYSTEM_ARCHITECTURE.md#capture-and-audio-formats)
- **Speech recognition.** Preserve references in their original scripts. Predeclare Arabic diacritic/alef normalization, English case, punctuation and number rules, and retain an unnormalized score. Report substitutions + deletions + insertions divided by reference word count (WER) for Arabic, English and code-switched spans. Also report character error rate on Arabic and mixed spans. Report sample sizes and insertions separately for empty references. The [speech evaluation toolkit](../services/speech-worker/README.md) implements these rules as `tm-norm-1` with the [labelling rules](../services/speech-worker/LABELLING.md). CI runs its tests on the three operating systems and once without the optional aligner. The [speech stage](decisions/013-speech-stage.md) is tested with the scripted engine and synthetic audio, and CI runs Silero VAD on synthetic silence. The [benchmark runner](../services/speech-worker/README.md#benchmark-speech-models-task-217) runs each engine alone through the same stage and records a numbers-only run file with timing. Its first run on read recordings chose the default chain ([ADR 032](decisions/032-cohere-speech-engine.md#task-217-benchmark)).
- **Attribution and alignment.** Score reference utterances assigned to the correct source participant. Inspect overlap and non-overlap separately, including missing utterances and leakage from the other microphone. Report absolute inter-track cue skew at both ends, drift, and uncertainty alongside timing errors. The team will set an acceptable skew after hardware trials.
- **Extraction.** Before scoring, agree provisional labels and field matching rules for the fixture. Match a proposed item to at most one reference item. Report precision, recall and counts per approved type and language group. Check owner/deadline correctness, evidence support, unsupported claims, duplicate suggestions and whether unresolved fields stay unknown. Report edit, rejection and approval counts separately from model precision. The [extraction worker](../services/extraction-worker/README.md#evaluate-extraction) matches items of the same type that share an evidence line, reports precision, recall, F1 and a strict F1 that also requires the same owner and deadline, and records the prompt version and models. CI runs its tests with scripted model replies and checks the synthetic labels.
- **Chat.** Label which questions are answerable, the accepted facts and sources, and prompts needing abstention. Report supported answers, citation accuracy, abstention and cross-project exposure by language and retrieval mode. A source qualifies only when it actually supports the statement.
- **Mute latency.** Record detection latency, missed and false transitions, and observed unknowns by platform and policy. Compare to the Features expectations of roughly 0.5 seconds typically and up to roughly two seconds on macOS Teams/Discord. Attach environment and run evidence before claiming platform support.
- **Release evidence.** Zero unauthorized capture/upload and zero duplicate tasks for a replayed approval are functional acceptance conditions. Quality and timing targets require a labeled baseline and team approval. A small scripted run supports the demo decision. Record the fixture size and language mix with every reported quality score.

### Meeting timeline and cross-track guards (Tasks 3.13 and 3.14)

[`test_timeline.py`](../services/speech-worker/tests/test_timeline.py) runs in the speech worker suite with synthetic segments and needs no audio or model. It checks clock interpolation with the larger bound and 100 ppm outside the samples, the session start without samples, pauses through the chunk map, two laptops with different starts merged in server time with their participant, sessions without segments, manifest errors and impossible segment times. For the guards it checks that a quieter copy on another laptop becomes `echo` and leaves the extraction lines with the numbering kept, that an echo inside a 30 s text-only line is found, that wide clock bounds widen the window, and that genuine overlap, the same short answer from two people, the same words without a level difference and the same words at another time are all kept. It also checks same-speaker repeats, the rate flag and the `tm-speech timeline` command, which prints counts only. **Not covered:** two laptops in one room with real leakage, microphones with different gain, (Task 3.18). The timeline inside a processing job is covered by the [Task 3.11 runner tests](#worker-job-loop-and-transcript-publishing-task-311).

Run the current contract suite with `npm exec -- vitest run apps/api/tests/openapi.test.ts` after `npm run build:packages`. The baseline commands in the [README](../README.md) run it with all existing tests.

## Audio intake verification

Run the PostgreSQL suite with FFmpeg on the API host and a disposable database. The recording tests generate independent FLAC fixtures from synthetic tones. Socket HTTP covers ownership, consent, decoded format and duration limits, SHA-256 and FLAC corruption, upload conflicts, the server cutoff and simultaneous upload and withdrawal. The suite interrupts a client connection, forces storage and database failures, checks restart reconciliation and stored-file verification, and upgrades populated Task 2.4 and pre-binding Task 2.5 databases. Follow-up cases reject alternate volumes and missing markers, race startup and owner loss, and verify transaction-local synchronous withdrawal under asynchronous connection defaults. A controlled wrapper checks FFmpeg environment names without logging values. Socket tests exercise overload, a slow body, disconnection and slot recovery. A Task 2.9 case uploads contiguous chunks from the desktop encoder. Keep media fixtures and disposable storage out of Git. Real-user deployment awaits approval of permanent deletion and backup handling for quarantined audio. [ADR 018](decisions/018-audio-chunk-intake.md)

## Server deployment verification

The `Server deployment (Docker)` CI job builds the API image, starts the stack from a fresh checkout and runs `scripts/deploy/smoke.mjs` with disposable accounts: health, registration, sign-in, rejection without a token, project creation and outsider 404. It then restarts the API, runs `deploy:down` and `deploy:up`, stops PostgreSQL while checking that the API stays up, stops the API gracefully (exit code 0) and starts the image with an invalid `DATABASE_URL`. The same run scans the service logs for the test passwords and tokens, and an API unit test shows that production refuses to start without `DATABASE_URL` and the audio directory. The deployment job starts the isolated development stack alongside secure staging. It verifies the default staging command refuses Quick Tunnel, the development database starts empty, PostgreSQL and Redis are unpublished, and staging authentication still works. A best-effort step opens the development Quick Tunnel from the runner and checks HTTPS health. Unit tests cover the tunnel address parser, configuration validation and health check, and an API test shows that forwarded headers are ignored. If GitHub Actions is unavailable, `scripts/deploy/verify-local.ps1` runs the same checks locally and prints a PASS or FAIL table. The 2026-12-07 evidence was produced with that script and manual checks because GitHub Actions was unavailable. Run the [second-device check](development/DEPLOYMENT.md#manual-development-check-from-a-second-device) by hand. A stable named tunnel needs a Cloudflare account and domain and is not run in CI. [ADR 019](decisions/019-leader-hosted-deployment.md)

The Docker job also runs [the backup smoke check](../scripts/deploy/backup-smoke.mjs) from a disposable stack. It registers a test account and uploads a synthetic tone through the API, then withdraws consent. It checks that the encrypted pair restores into a network-disabled container with the matching account and quarantined receipt, rejects a wrong identity and damaged ciphertext, and resumes the source API after a failed backup. It also checks that the scheduled job skips a night that has its backup, waits while audio arrives and backs up afterwards. Unit tests cover the 02:30 rule and the 36-hour warning. On 2026-12-25 PostgreSQL, Redis and the API of a disposable stack were ended together on a Mac: all three restarted and the API answered database reads within 25 seconds. Run the Mac LaunchAgent manually once, confirm a complete bundle and healthy staging API, and verify the bundle with the private identity. Follow the [team-only named-host acceptance steps](development/DEPLOYMENT.md#stable-https-with-team-only-cloudflare-access) on a device outside the authorized team and on enrolled Windows and macOS devices. The unit tests simulate the gate's HTTP responses. The Cloudflare account, access policy, DNS and approved identities are external prerequisites.

### Acceptance runner backup isolation

The [local acceptance runner](development/TWO_LAPTOP_ACCEPTANCE.md#local-automated-runs) runs the same backup smoke in a separate disposable Compose project with fresh PostgreSQL and audio volumes. The smoke still requires exactly one restored audio receipt with a matching file. Electron's synthetic uploads stay in the deployment project, which avoids the failures recorded in [PR #78](https://github.com/Meeting-Trace-b013/TraceMate/pull/78) and [PR #81](https://github.com/Meeting-Trace-b013/TraceMate/pull/81). The runner records the smoke result separately from backup stack setup and cleanup.

[Stack regression tests](../scripts/acceptance/stack.test.mjs) cover separate project identity, loopback binding and volume cleanup after success, partial startup failure and smoke failure. [PR #82](https://github.com/Meeting-Trace-b013/TraceMate/pull/82) records the full acceptance verification. Hosted TraceMate CI is **Deferred** until Actions quota returns. The Windows runner skips the POSIX backup smoke and still requires a Windows host for the full runner matrix.

## Project leadership (ADR 039)

- `projects.integration.ts` checks creator assignment, Member-only invitations, project-specific permissions, appointment and demotion, concurrent transfers, database uniqueness and mandatory leadership, legacy conversion and rollback on ambiguous data.
- `meetings.integration.ts` checks independent leadership permissions, concurrent scheduling and transitions, attendance visibility and continued operation after the Leader signs out.
- `events.integration.ts` and `realtime-views.test.tsx` check scoped signals, current-role reads, and immediate changes to role labels and controls. Existing account-consent, recording and processing suites continue to exercise participant ownership, consent gating and single accepted recording or job operations.
- `database.integration.ts` verifies the ordered applied migration hashes and journal timestamps against the checked-in migrations. `account-consent.integration.ts` uses the PostgreSQL clock to place the offline decision before receipt and checks both clamping cases without relying on a millisecond gap between JavaScript calls.
- Compare the project list, role labels, Members roster and dialogs, project settings and meeting controls in Electron at default and compact sizes. Exercise invite, appointment, demotion, transfer and the deletion confirmation with keyboard navigation.

The desktop change touches main-process validation and IPC and uses the platform-sensitive verification tier. [PR #104](https://github.com/Meeting-Trace-b013/TraceMate/pull/104) records candidate evidence and any required platform blockers.

### Deferred verification

- Hosted TraceMate CI runs when GitHub Actions capacity returns.

## Meeting panel (FEAT-07)

[FR-039](requirements/SRS.md#fr-039) and [ADR 040](decisions/040-meeting-host-authorization.md#meeting-panel-as-delivered-feat-07-2026-12-22). Status: **Implemented, not Verified** with two laptops.

### Automated checks

| Suite                                                                                                                                                        | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [roster.integration.ts](../apps/api/tests/roster.integration.ts) (PostgreSQL, 5)                                                                             | The Host reads every active member, joined or not, with role, attendance, consent and presence; the Leader reads it without hosting; a Co-Leader and a Member get `403 meeting_panel_forbidden`, an outsider `404`, a bad cursor `400`; consent words for consented, never asked and withdrawn accounts; a microphone report is stored and one older than 45 s reads Unknown, and bad bodies, a member who has not joined and an ended meeting are refused; Host transfer, leadership transfer and removal move the panel with the role.                                                                                                                                                                                                                                  |
| [events.integration.ts](../apps/api/tests/events.integration.ts) (PostgreSQL)                                                                                | `attendance` and `meeting-consent` reach the Host and the project Leader and nobody else, after a Host transfer the previous Host who is not the Leader hears nothing more, and a consent change of a member who has not joined signals the panel.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [openapi.test.ts](../apps/api/tests/openapi.test.ts)                                                                                                         | Both routes are in the implemented set and the roster schemas match the contracts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [meeting-panel.test.tsx](../apps/desktop/tests/meeting-panel.test.tsx)                                                                                       | The group and note of each recorder, consent, microphone, connection and attendance state, including the silence after a normal stop and before the current recording; initials and search; groups with their counts and the total; members who have not joined, left or were disconnected left out; empty groups hidden; each group collapsing on its own; people moving between groups as snapshots arrive; search across collapsed groups; the empty state; 60 people; one live region; the stale, ended, forbidden, not found, signed out and failed states; logical CSS; watching and unwatching, a refused read asking for the role again, and the microphone readiness hook (at once, every 15 s, on device change, stopped on leave, after a failed device list). |
| [meeting-room.test.tsx](../apps/desktop/tests/meeting-room.test.tsx)                                                                                         | The panel beside the live room for the Host (as Leader or Member) and for the Leader who is not hosting, not for a Co-Leader or Member who is not the Host, none before the start or after the end, a Host transfer closing it, a refused panel reading the role again without moving focus, people regrouping when group recording stops, and the widened shell.                                                                                                                                                                                                                                                                                                                                                                                                         |
| [live-status-model.test.ts](../apps/desktop/tests/live-status-model.test.ts), [live-status-poller.test.ts](../apps/desktop/tests/live-status-poller.test.ts) | Roster rows, joined members first, row tones, roster validation, paging past 50 members, and no token, cursor or raw presence reaching the renderer. Each row now carries the member's user ID, which the Members page already shows the renderer, because a member who has not joined has no participant ID.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [microphone-readiness-ipc.test.ts](../apps/desktop/tests/microphone-readiness-ipc.test.ts)                                                                   | The word for each OS permission and device state, one `PUT` with a 3 s timeout, invalid arguments refused before any request, a sign-in that is no longer current, a 401 ending the sign-in, no server detail returned, and the preload passing only the meeting ID and a boolean.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

### Electron check of the first panel (2026-12-22)

This run covers the panel before the 2026-12-27 redesign.

One run of the built app on Windows 11 against a local API and PostgreSQL, with seven synthetic members (four joined, with microphone reports Ready, No permission and No microphone and one never reported; one withdrawn; the Host and the Leader not joined), driven through a local devtools session. Checked as the Host and as the Leader who is not hosting: the panel beside the room at 1400 × 900, below it in the default 900 × 640 window and at 360 × 440 and at 200% zoom (emulated viewports) with no sideways scroll, right to left, and **What these mean** opened from the keyboard with a visible focus ring. The app has one dark theme. A second run 50 s after the reports showed Unknown, as the 45 s limit requires. Not checked: a recording or paused row from a real recorder, two laptops, macOS, a screen reader.

### Electron check of In this meeting (2026-12-27)

The built renderer in Electron on macOS with a scripted preload bridge and synthetic people, no API: all five groups with Arabic and 90-character names, 60 people with a 100-character unbroken name, nobody joined, a search with and without a match, and stale data. Emulated viewports of 1280 × 800 and 1600 × 1000 (beside the room), 900 × 608, 360 × 408 and 200% zoom (below it): the list scrolls on its own and nothing scrolls sideways. From the keyboard, Tab reaches the search and then each group, Space and Enter collapse it, and the focus ring shows. Not checked: two laptops, Windows, right-to-left layout, a screen reader.

### Manual check with two laptops

1. Laptop A signs in as the Host, laptop B as a Member, and a third account is the project Leader. Start the meeting on A and join it. **Expect:** A shows **In this meeting** beside the room with 1 joined, and not the Member.
2. On B, join the meeting. **Expect:** within a second, A shows 2 joined with B under Ready (or No signal · Microphone not allowed before the OS allows TraceMate).
3. Select **Start recording** on A, then mute B in the meeting app. **Expect:** A moves B to Recording, then to Paused · Muted, without a refresh. Select **Stop recording**. **Expect:** both return to Ready and are still there after 30 seconds.
4. Unplug B's microphone (or turn off its input device). **Expect:** A shows B under No signal · No microphone within about 15 s. Plug it in again, then withdraw consent on B in Settings. **Expect:** A moves B to No consent · Withdrawn at once.
5. Sign in as the Leader on B instead. **Expect:** the panel shows although the Leader is not hosting. From FEAT-08 a Co-Leader sees it too; a Member who is not the Host sees no panel.
6. Transfer hosting from A to the Member. **Expect:** A's panel closes unless A is the Leader.

## Co-Leader panel and Host takeover (FEAT-08)

[FR-039](requirements/SRS.md#fr-039), [FR-045](requirements/SRS.md#fr-045) and [ADR 040](decisions/040-meeting-host-authorization.md#co-leader-meeting-powers-feat-08-2026-12-22). Status: **Implemented, not Verified** with two laptops.

### Automated checks

| Suite                                                                                                                           | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [roster.integration.ts](../apps/api/tests/roster.integration.ts) (PostgreSQL)                                                   | The Leader and the Co-Leader read the panel and a Member gets `403`. App presence: a report makes a member online without joining, a report exactly 45 s old still counts and one a millisecond older does not, signing out on one of two devices keeps the account online and on the last clears it, another account cannot clear it, a signed-out request is `401`, a body or a malformed device ID is `400`, every answer is `no-store`, and no roster field carries the time. Takeover: someone not joined gets `host_target_ineligible`, the Leader and the Co-Leader get `host_active` while the Host's app reports, a Member and a takeover naming someone else get `meeting_host_required`, an ended meeting gets `meeting_not_live`, and two concurrent takeovers by the Leader and the Co-Leader leave exactly one Host, the other told `host_active`; the former Host loses the panel and stays a participant. |
| [recordings.integration.ts](../apps/api/tests/recordings.integration.ts) (PostgreSQL and the audio volume, so it runs on Linux) | After a Co-Leader takes over from a Host who signed out with a recording session open: the recording windows, every recording session, every consent record and every attendance row are exactly as before, there is still one open window and one session for the Host's attendance, the Host's next chunk is accepted, the former Host can no longer stop group recording and the new Host can.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [events.integration.ts](../apps/api/tests/events.integration.ts) (PostgreSQL)                                                   | The Co-Leader keeps hearing `meeting-consent` after handing hosting on, and a Member who does not host never hears it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [projects.integration.ts](../apps/api/tests/projects.integration.ts), [openapi.test.ts](../apps/api/tests/openapi.test.ts)      | The upgrade check counts migration 0019. Both presence operations are implemented, bodiless and `no-store`, the roster entry requires a boolean `online` and refuses a report time, and the Host route documents `host_active`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [app-presence.test.ts](../apps/desktop/tests/app-presence.test.ts)                                                              | One `PUT` at once and then every 15 s with a 3 s timeout and no body, nothing for nobody, no overlapping reports, a 401 ending the sign-in, other failures waiting for the next report, leaving waits for a report on its way and then sends one `DELETE` and stops, a failed removal is quiet, and each launch picks a new random device ID.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| [meeting-panel.test.tsx](../apps/desktop/tests/meeting-panel.test.tsx)                                                          | **TraceMate closed** on joined and not-joined rows and in the key, the forbidden message naming the Co-Leader, and the Host reported to the room only from a current read, and forgotten on close.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [meeting-room.test.tsx](../apps/desktop/tests/meeting-room.test.tsx)                                                            | The panel for a Co-Leader who is not the Host. For a joined Leader and Co-Leader: no note while the Host's app runs; the note, the confirmation, one takeover request naming themselves, the success message, Meeting role: Host and the Host controls. Cancel sends nothing; someone not joined is asked to join; stale rows, the Host themselves and a Member are offered nothing; a Host who came back first is explained and the offer does not reopen by itself.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [live-status-model.test.ts](../apps/desktop/tests/live-status-model.test.ts)                                                    | `online` is carried into each row, and an entry without a boolean `online` is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### Electron check (2026-12-22)

One run of the built app on Windows 11 against a local API and PostgreSQL, driven through a local devtools session, with synthetic members: a Host who joined, started group recording and then signed out; a Co-Leader and two members who joined; one member whose app kept reporting; a Leader and a member who did not join. Signed in as the Co-Leader: the panel showed **TraceMate closed** for the Host and the others whose app was not running and not for the one that was; the note **The Host is disconnected** and **Take over hosting** showed at 1400 × 900, 900 × 640, 360 × 440, 200% zoom (emulated) and right to left, with the Host's name isolated; Tab reached the button with a visible focus ring, Enter opened the dialog with focus on its close button, and Escape closed it. Confirming made the Co-Leader Host (Meeting role: Host, with End meeting, Stop group recording and Transfer hosting), the note went away, the meeting's `recordingStartedAt` was unchanged, every member kept their consent and attendance, and the former Host stayed a participant. The API wrote one `meeting_host_takeover` line with IDs and no name or email. Not checked: two laptops, a Host whose laptop loses power or network (only a sign-out), macOS, a screen reader.

### Manual check with two laptops

1. Laptop A signs in as a Member who hosts, laptop B as the Co-Leader. Start the meeting and group recording on A and join on both. **Expect:** B shows the panel, with nobody marked TraceMate closed.
2. On B, try **Take over hosting** before anything else. **Expect:** no such button shows while A runs.
3. Quit TraceMate on A. **Expect:** within about 5 s B marks A TraceMate closed and offers **Take over hosting**.
4. On B, take over. **Expect:** B is Host and shows the Host controls; B's own recording never stopped.
5. Start TraceMate on A again and open the meeting. **Expect:** A is a participant, its recording continues under the same consent, and B is still the Host.
6. Repeat from step 1, but turn off A's network instead of quitting. **Expect:** B is offered the takeover only after about 45 s, and if A reconnects first, a takeover is refused with a message that the Host is connected again.

## Automatic Host change (FR-049)

[FR-049](requirements/SRS.md#fr-049) and [ADR 040](decisions/040-meeting-host-authorization.md#automatic-host-change-fr-049-2026-12-25). Status: **Implemented, not Verified** with two laptops.

| Suite                                                                                   | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [host-change.integration.ts](../apps/api/tests/host-change.integration.ts) (PostgreSQL) | One millisecond before 60 s the Host stays; at 60 s the Leader who joined last is Host, with the same recording windows and consent. The former Host returns as a participant and cannot stop recording. Co-Leader before Member, then the first Member who joined. A second device keeps the Host. Someone who left, never joined or stopped reporting is not chosen, and the change happens once an eligible person joins. Sign-out counts from its own time. No change after an outage, during one, or right after a restart. An ended meeting and a Host with no report stay as they are. Three checks at once change the Host once. |
| [meeting-room.test.tsx](../apps/desktop/tests/meeting-room.test.tsx)                    | A Member who becomes Host sees the notice, the panel and the Host controls. The previous Host is told and loses them. A change between two other people says nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### Manual check with two laptops

1. Laptop A hosts as a Member and laptop B joins as another Member. Start group recording on A. **Expect:** both record.
2. Turn off A's Wi-Fi. **Expect:** about a minute later B says "You are now the Meeting Host" and shows **End meeting**. B's recording never stopped.
3. Turn A's Wi-Fi on again. **Expect:** A says that it is no longer the Host, and its saved audio uploads.
4. Repeat, but turn A's Wi-Fi on again after 20 s. **Expect:** A is still the Host.

## Leave meeting (FEAT-09)

[FR-046](requirements/SRS.md#fr-046) and [ADR 040](decisions/040-meeting-host-authorization.md#leave-meeting-feat-09-2026-12-25). [FR-047](requirements/SRS.md#fr-047), the conference-app check, is postponed and has no tests. Status: **Implemented, not Verified** with two laptops.

### Automated checks

| Suite                                                                                                                                                                                                                                                              | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [attendance.integration.ts](../apps/api/tests/attendance.integration.ts) (PostgreSQL)                                                                                                                                                                              | Leave, join again and a repeated leave. Present, left and never-joined roster rows. The microphone report is forgotten after a leave. Refusals: the Host (`host_must_transfer`), someone who never joined (404) and an ended meeting. The meeting end closes every stay and keeps earlier leaves. A transfer goes only to someone present. A presence report after the 45 s limit closes the stay as `disconnected` at the last report time, and joining again opens a new one. The sweep timer closes stale stays and leaves people with no presence report alone. Signing out of the last device closes the stay. |
| [database.integration.ts](../apps/api/tests/database.integration.ts) (PostgreSQL)                                                                                                                                                                                  | Migration 0028 on 0027 data: one stay per participant, open for a live meeting and closed at the end of an ended one. The index refuses a second open stay.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [events.integration.ts](../apps/api/tests/events.integration.ts) (PostgreSQL)                                                                                                                                                                                      | The panel's readers hear `attendance` when someone leaves. A sign-out that ends a stay also reaches the person's own devices.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| [recordings.integration.ts](../apps/api/tests/recordings.integration.ts) (PostgreSQL and the audio volume, so it runs on Linux)                                                                                                                                    | After a leave, the open session still takes chunks and a new session is refused with `participant_left`. After a disconnect, or after the next join, that refusal is gone and the request reaches the usual open-session check.                                                                                                                                                                                                                                                                                                                                                                                     |
| [openapi.test.ts](../apps/api/tests/openapi.test.ts), [projects.integration.ts](../apps/api/tests/projects.integration.ts), [meetings.integration.ts](../apps/api/tests/meetings.integration.ts), [roster.integration.ts](../apps/api/tests/roster.integration.ts) | `leaveMeeting` is implemented, and the stays are required and checked (an unknown reason, an incomplete stay, a missing `present`). The upgrade check counts migration 0028. The meeting end and roster shapes carry the stays.                                                                                                                                                                                                                                                                                                                                                                                     |
| [meeting-room.test.tsx](../apps/desktop/tests/meeting-room.test.tsx)                                                                                                                                                                                               | Leave starts on **Stay in meeting**, closes the microphone with the normal stop before the request, writes no Privacy hold and goes back to the meetings. After a leave the recorder stays off and the room never joins by itself until **Join again**, with the same app. After a disconnect the room joins again once by itself. The Host's dialog offers only transfer-and-leave and end, transfers only to someone present, and leaves after the transfer. A failed leave after a transfer keeps the transfer and says so.                                                                                      |
| [meeting-panel.test.tsx](../apps/desktop/tests/meeting-panel.test.tsx), [live-status-model.test.ts](../apps/desktop/tests/live-status-model.test.ts), [live-status-poller.test.ts](../apps/desktop/tests/live-status-poller.test.ts)                               | "Left at" and "Disconnected at" with the time, the timeline, the count of people in the meeting, a left row greyed out while a disconnected one keeps its recorder state. Stays are validated, and an older server without them still reads.                                                                                                                                                                                                                                                                                                                                                                        |
| [results-page.test.tsx](../apps/desktop/tests/results-page.test.tsx)                                                                                                                                                                                               | The Leader and Co-Leader see everyone's timeline from the roster. A Member sees only their own, or that they did not join.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [recording-authorization.test.ts](../apps/desktop/tests/recording-authorization.test.ts)                                                                                                                                                                           | The consent gate refuses capture after a leave and allows it after the next join. A disconnect never stops it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts), [account-service.test.ts](../apps/desktop/tests/account-service.test.ts)                                                                                                                         | The leave and roster channels check their sender arguments. The leave sends `DELETE` and accepts no body. The roster page is validated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### Manual check with two laptops

1. Laptop A signs in as the Host, laptop B as a Member. Start the meeting and group recording, and join on both. **Expect:** both record, and A's panel shows B in the meeting.
2. On B, select **Leave meeting**, then **Stay in meeting**. **Expect:** nothing changes. Then leave. **Expect:** B goes back to the meetings and its recording stops. A's panel shows "Left at" with the time, and the count drops.
3. On B, open the meeting and select **Join again**. **Expect:** recording starts by itself, and A's panel shows the timeline "Joined · left · rejoined".
4. Quit TraceMate on B. **Expect:** after about 45 s A shows "Disconnected at". Start B and open the meeting. **Expect:** it joins again and records with no press.
5. On A, select **Leave meeting**. **Expect:** the choices are **Transfer hosting and leave** and **End meeting for everyone**. Transfer to B. **Expect:** B is the Host and A has left.
6. After the meeting ends, open Results as the Leader and as a Member. **Expect:** the Leader sees everyone's timeline, and the Member sees only their own.

## Delete meeting (FEAT-10)

[FR-048](requirements/SRS.md#fr-048) and [ADR 043](decisions/043-meeting-and-project-deletion.md). Status: **Implemented, not Verified** with two laptops.

### Automated checks

| Suite                                                                                                                                                                                                                                                                                                                    | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [meeting-deletion.integration.ts](../apps/api/tests/meeting-deletion.integration.ts) (PostgreSQL)                                                                                                                                                                                                                        | Only the Leader deletes; a Member and a Co-Leader get 403 and a live meeting `409 meeting_live`. An ended meeting with consent, stays, a session, chunks, a job, inputs, transcript, items, reviews, a summary, evidence and an approved task: every row of the meeting is gone, the task stays with its links cleared and `sourceMeetingDeletedAt` set, another meeting is untouched, the audio keys are queued and the log holds only counts. Members and the session owner get `410 meeting_deleted` from the meeting, job, review and chunk routes, an outsider and a removed Co-Leader get 404, and the list leaves the meeting out. A scheduled meeting deletes, and a second delete is 410. The guard triggers still refuse a plain delete and an update inside a purge, the log and tombstones are append-only and the purge setting does not outlive its transaction. The audio drain removes files, counts a missing file as removed and keeps a failed one. |
| [database.integration.ts](../apps/api/tests/database.integration.ts), [projects.integration.ts](../apps/api/tests/projects.integration.ts), [projects.test.ts](../apps/api/tests/projects.test.ts), [tasks.integration.ts](../apps/api/tests/tasks.integration.ts), [openapi.test.ts](../apps/api/tests/openapi.test.ts) | The split evidence trigger, migration 0029 in the upgrade count, `meetings.delete` for the Leader only, the new task field, and `deleteMeeting` implemented with its `410` shape.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Speech and extraction worker tests                                                                                                                                                                                                                                                                                       | `404 processing_job_not_found` stops the job like a lost lease.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [upload-journal.test.ts](../apps/desktop/tests/upload-journal.test.ts), [recording-database.test.ts](../apps/desktop/tests/recording-database.test.ts)                                                                                                                                                                   | Schemas v10 and v11. Removing a meeting deletes its rows, audio held offline and session folders and only them, keeps another meeting, and writes one notice, or none when asked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [local-purge.test.ts](../apps/desktop/tests/local-purge.test.ts)                                                                                                                                                                                                                                                         | Only meetings the server calls gone are removed; a network failure keeps everything. A recording of the deleted meeting stops first, one of another meeting does not. The deleting Leader's desktop gets no notice, even when the signal comes before the answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [upload-manager.test.ts](../apps/desktop/tests/upload-manager.test.ts)                                                                                                                                                                                                                                                   | The first `410` from an upload or a consent read stops the queue for that meeting for good and hands it over for removal.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [meeting-deletion.test.tsx](../apps/desktop/tests/meeting-deletion.test.tsx), [tasks-page.test.tsx](../apps/desktop/tests/tasks-page.test.tsx)                                                                                                                                                                           | Delete shows only to the Leader, on scheduled and ended rows. The dialog starts on **Keep meeting**, deletes, removes the row and says "Deleted"; a refusal stays in the dialog. A viewer returns to the meetings with the notice, and a signal about another meeting changes nothing. The local removal notice shows until dismissed. A task says its source meeting was deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts), [account-service.test.ts](../apps/desktop/tests/account-service.test.ts), [upload-ipc.test.ts](../apps/desktop/tests/upload-ipc.test.ts)                                                                                                               | The delete, list and dismiss channels check their sender and arguments. Delete sends `DELETE`, a `409` keeps its message and a `410` reads as gone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

### Manual check with two laptops

1. Laptop A signs in as the Leader, laptop B as a Member. Record a short meeting on both, end it and process it, and approve one task. Keep B offline before its last chunks upload.
2. On B, open the meeting's results. On A, delete the meeting, then select **Keep meeting** once. **Expect:** nothing changes. Delete it. **Expect:** A's list says "Deleted <title>." and the task says "Source meeting deleted".
3. **Expect on B:** it returns to the meetings with "<title> was deleted by the project Leader."
4. Bring B online. **Expect:** B shows that its recording on this computer was removed, the meeting's audio folder is gone and no upload is retried. Dismiss it. **Expect:** it does not come back after a restart.
5. Try to delete a live meeting as the Leader, and any meeting as a Member. **Expect:** the live one is refused, and the Member sees no Delete.

## Removed member's pending uploads (FIX-10)

[FR-044](requirements/SRS.md#fr-044) and [ADR 040](decisions/040-meeting-host-authorization.md#pending-uploads-after-removal-fix-10-2026-12-25). Status: **Implemented, not Verified** with two laptops.

### Automated checks

| Suite                                                                                             | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [recordings.integration.ts](../apps/api/tests/recordings.integration.ts) (PostgreSQL, Linux only) | A Member records, the meeting ends and the Leader removes them through the API (`204`). The meeting then answers `404` to them, but a chunk of their open session is taken and the session seals. A chunk from after the meeting's end is still refused. With no session yet, the removed member opens the late first session, uploads and seals it, while a start after the end is still refused. Another account still gets `404` for that attendance and session. Without the fix both tests fail with `404`. |

### Manual check with two laptops

1. Laptop A signs in as the Leader, laptop B as a Member. Start a meeting and its recording, and record a minute on both.
2. Take B offline, then end the meeting on A. On A, open **Members** and remove B.
3. Bring B online. **Expect:** B's upload finishes and its recording counts as complete on A's Finalize & process page. B no longer lists the project.

## Archive or delete a project (FEAT-11)

[FR-050](requirements/SRS.md#fr-050) and [ADR 043](decisions/043-meeting-and-project-deletion.md#project-archive-and-deletion-feat-11). Status: **Implemented, not Verified** with two laptops.

### Automated checks

| Suite                                                                                                                                      | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [meeting-deletion.integration.ts](../apps/api/tests/meeting-deletion.integration.ts) (PostgreSQL)                                          | Only the Leader archives; a Co-Leader and a Member get 403, an outsider 404 and a project with a live meeting `409 project_has_live_meeting`. Archiving twice keeps the first time. Members no longer list or read the project (`403 project_archived`); the Leader lists it only with `archived=true`, and `archived=maybe` is 400. The Leader reads the project, members, meetings, tasks, a meeting and its transcript, and every change is `409 project_archived`: a new meeting, a new task, a start, the AI settings, a meeting deletion and a review, while a Member's change is 403. A start that passed the route check is refused under the lock. Reopening lists it for members and allows changes. Deleting a project with two ended meetings, a scheduled one, a manual task and a once-live one: refused for a Co-Leader and a Member and while a meeting is live, allowed when archived, then every meeting, task, task change, notification, source link, job, session and membership is gone, the audio keys are queued, another project is untouched, the log holds counts only with one row per meeting and one for the project, and the three members are recorded. Former members get `410 project_deleted` and `410 meeting_deleted`, the recording owner gets 410 from its participant route, and an outsider gets 404. |
| [projects.integration.ts](../apps/api/tests/projects.integration.ts), [openapi.test.ts](../apps/api/tests/openapi.test.ts)                 | A project with meeting history is deleted and then answers `410 project_deleted`. A new project has `archivedAt: null`. Migration 0031 is in the upgrade count. The archive routes and `archivedAt` match the contract.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [account-service.test.ts](../apps/desktop/tests/account-service.test.ts), [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts) | Archive sends `POST` and reopen `DELETE` to the archive path, and an answer whose `archivedAt` does not match is refused. The archived list adds `archived=true` after any cursor. A project archived or deleted between the list and the role read is left out. `project_deleted`, `project_archived` and `project_has_live_meeting` read as gone, conflict and forbidden with their messages. The three channels check their sender and arguments.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| [local-purge.test.ts](../apps/desktop/tests/local-purge.test.ts)                                                                           | A quiet check removes every gone meeting without a notice, and while the Leader's project deletion runs no removal leaves one, even when a signal checks first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [project-workspace.test.tsx](../apps/desktop/tests/project-workspace.test.tsx)                                                             | The Archived projects link shows only when there is one. Archiving starts on **Keep open**, returns to the list with its notice, and the project is found, read-only, and reopened from Archived projects. An archived project shows the banner and no New meeting, Finalize & process or Delete on its ended meeting, Add member, Change role or Save settings, and Settings offers Reopen. Delete stays disabled until the exact name is typed, keeps a refusal in the dialog, then returns to the list with "Deleted <name>." A member viewing the project returns to the list with the archived or deleted notice.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### Manual check with two laptops

1. Laptop A signs in as the Leader, laptop B as a Member. Record a short meeting on both, end it, process it and approve one task. Keep B offline before its last chunks upload.
2. On B, open the project's Tasks. On A, open Settings and select **Archive project**, then **Keep open**. **Expect:** nothing changes. Archive it. **Expect:** A returns to the project list with "Archived <name>. Find it under Archived projects." and B returns to its list with "<name> was archived by the project Leader."
3. On A, open **Archived projects** and the project. **Expect:** the banner, the meeting, its results and the task are readable, and there is no New meeting or Save settings. Reopen it. **Expect:** it is back on B's list.
4. On A, start a meeting and try to archive or delete the project while it is live. **Expect:** both are refused. End it.
5. On A, select **Delete project**. **Expect:** the button stays disabled until the exact name is typed. Delete it. **Expect:** A shows "Deleted <name>." with no removal notice, B returns to the list with "<name> was deleted by the project Leader."
6. Bring B online. **Expect:** B shows that its recording on this computer was removed, the audio folder is gone and no upload is retried.

## Automatic start recording (FR-040)

[FR-040](requirements/SRS.md#fr-040), [FR-008](requirements/SRS.md#fr-008) (the privacy hold) and [ADR 040](decisions/040-meeting-host-authorization.md#start-recording-with-no-participant-action-fr-040-2026-12-22). Status: **Implemented, not Verified** with two laptops.

Since 0.23.0 the meeting room has no **Enable microphone**, **Start recording**, **Pause**, **Resume**, **Keep paused** or **Stay paused**. Older manual scripts in this document that use them describe the earlier controls. To rerun one, skip those steps: recording starts when the meeting room shows the recorder, and **Privacy stop** replaces Stop. A paused recording now pauses only for Smart Mute.

### Automated checks

| Suite                                                                                                                                                                                                                                                                                               | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [recording-panel.test.tsx](../apps/desktop/tests/recording-panel.test.tsx)                                                                                                                                                                                                                          | The panel asks main for the microphone at once with no click, and starts capture on the saved device once main allows it, with focus kept on one button. A refused check shows its reason and **Try again**, and the next realtime signal tries again; a bridge that throws counts as a refused check and leaves no unhandled rejection. Blocked, missing and failed microphones show why, with **Open Settings** or **Check Again**, and start nothing. **Privacy stop** closes the microphone, holds through realtime signals and offers **Record again**, which lifts it and records. A stop pressed while the consent check runs wins. A hold that main reports at mount offers Record again with no error. A lost authorization offers Try again. Choosing another microphone while recording saves this recording and starts a new one on the new device. |
| [recorder-controls.test.tsx](../apps/desktop/tests/recorder-controls.test.tsx)                                                                                                                                                                                                                      | Only Privacy stop while recording starts or runs, and no Enable, Start, Pause, Resume or Keep paused in any state. Record again after a Privacy stop and while main holds it; Try again after an interruption or a refused check, with each interruption's next step. One focused main button from Privacy stop to Record again and back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| [microphone-ipc.test.ts](../apps/desktop/tests/microphone-ipc.test.ts)                                                                                                                                                                                                                              | Main refuses the microphone for a held meeting before any consent check, through repeated automatic starts, a restart that reads the same journal and an upper-case meeting ID, and only for that meeting, account and server. Record again lifts it and enables; leaving the room does not. A lease granted while a stop arrived is closed again. A journal that cannot be read keeps the microphone closed, one that cannot be written still closes it and holds for the run, and a failed clear keeps the hold. Malformed scopes touch nothing, a subframe or another origin reaches no channel, and the preload sends only the two IDs.                                                                                                                                                                                                                     |
| [upload-journal.test.ts](../apps/desktop/tests/upload-journal.test.ts), [recording-database.test.ts](../apps/desktop/tests/recording-database.test.ts)                                                                                                                                              | Local journal schema 9 adds `privacy_holds` with IDs and a time only, one row per server, account and meeting, and every older schema upgrades with its rows unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| [meeting-room.test.tsx](../apps/desktop/tests/meeting-room.test.tsx)                                                                                                                                                                                                                                | Joining a live meeting with group recording on asks main for the microphone with no click, for the Leader, Co-Leader and Member, and agreeing again asks again. The room offers Privacy stop and no Enable microphone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [unknown-mute-notice.test.tsx](../apps/desktop/tests/unknown-mute-notice.test.tsx), [recorder-copy.test.ts](../apps/desktop/tests/recorder-copy.test.ts)                                                                                                                                            | The notice says recording continues while a check is unavailable, names each check, offers no button and shows nothing while a mute, missing consent or Stop holds (ADR 042). The console copy names the Host's start, Privacy stop and Record again, never Enable or Start.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Policy and recorder suites ([mute-policy](../apps/desktop/tests/mute-policy.test.ts), [mute-policy-ipc](../apps/desktop/tests/mute-policy-ipc.test.ts), [recorder-service](../apps/desktop/tests/recorder-service.test.ts), [recording-recovery](../apps/desktop/tests/recording-recovery.test.ts)) | No decision has a manual pause, the policy IPC and preload offer no Pause, Resume or Stop intent, and the pause, resume, stale-verification and crash-recovery cases that used a manual pause now use a detected mute.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

### Electron check (2026-12-22)

One run of the built app on Windows 11 with the laptop's two real microphones, against a local API and PostgreSQL, driven through a local devtools session. The Host was a synthetic account driven through the API; the app ran as a Member, then as a second Member, each in a throwaway profile deleted afterwards with its audio. All 17 checks passed:

- Joined before group recording: no recorder. One Host press: recording 1.3 s later with no click, Privacy stop as the only capture control and no Enable, Start, Pause, Resume, Keep paused or Stay paused anywhere. The Host's roster showed Recording.
- **Privacy stop**: Record again within a second, and the roster left Recording. Stopping and starting group recording again, and then quitting and reopening the app, each left it held, saying "Privacy stop is on", and the roster never showed Recording.
- **Record again**: recording within a second, and the roster showed Recording again.
- Choosing the other microphone while recording: Saving the last chunk, Starting recording, then Recording on the new input.
- A second Member who joined while group recording was on recorded with no click after joining. The Host's Stop group recording stopped it.

Not checked: two laptops, the Host offline, a blocked OS microphone permission (the automated tests cover the message), a screen reader, macOS.

### Manual check with two laptops

1. Laptop A signs in as the Host, laptop B as a Member with account consent. Start the meeting on A and join on both. **Expect:** neither records, and B's room says it is waiting for the Host.
2. On A, select **Start recording** once. **Expect:** both laptops start recording within a few seconds, B with no click, on the microphone it used last or the system default. A's panel shows both as Recording.
3. On B, select **Privacy stop** and speak a marker. **Expect:** B stops, shows **Record again**, and the marker is not in B's audio. A's panel shows B as Idle.
4. On A, stop and start group recording again. Quit and reopen TraceMate on B and open the meeting. **Expect:** B still does not record and offers **Record again**.
5. On B, select **Record again**. **Expect:** B records again within a few seconds.
6. On B, choose another microphone under **Microphone**. **Expect:** B goes on recording on the new one, and the saved audio of the first stays.
7. Laptop C, or B under another account, joins late while group recording is on. **Expect:** it starts with no click. Turn off its OS microphone permission first, and **Expect:** it says why with **Open Settings**, and A's panel shows No permission.

## Consent only in Settings (FR-008, 2026-12-22)

[FR-008](requirements/SRS.md#fr-008) and [ADR 037](decisions/037-account-recording-consent.md#decisions) decision C1: a meeting has no consent button. The meeting room had kept the full consent panel since FEAT-03; it now shows the state in words, **Read the recording notice** and **Privacy & recording settings**, which leads back with **Back to** the meeting. Privacy stop is the way to stop from inside a meeting. No requirement wording changes.

| Check                                                                              | What it shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [meeting-room.test.tsx](../apps/desktop/tests/meeting-room.test.tsx)               | Consented, Withdrawn and No consent each show in words with no Withdraw, Agree or Agree to the new notice button and no dialog. Withdrawing and agreeing again are done in Settings, opened from the room, and the room then hides the recorder and starts it again with no click. A withdrawal still being sent keeps the recorder off when the person returns. The notice-changed and offline cases go through Settings. Settings opened from the navigation offers no way back to a meeting. |
| [electron-smoke.mjs](../scripts/acceptance/electron-smoke.mjs) (acceptance runner) | Run on 2026-12-22 against a local API, with the synthetic microphone: the Host's start records with no click and no Enable, Start, Pause or Resume; Privacy stop offers Record again; withdrawing and agreeing again in Settings and back; a new group window stays held until Record again, which records. Two sealed sessions, journal schema 9.                                                                                                                                              |

**A check FR-040 missed.** The acceptance runner's Electron smoke still clicked **Enable microphone**, which [FR-040](#automatic-start-recording-fr-040) removed, and withdrew in the meeting room. The FR-040 PR ran the repository suites, the database suites and its own Electron run, but not the acceptance runner, so the smoke would have failed on `dev`. It is rewritten above for both changes.

## Several Co-Leaders (FR-043, 2026-12-22)

[FR-043](requirements/SRS.md#fr-043) and [ADR 039](decisions/039-project-leadership.md#several-co-leaders-2026-12-22): any number of Co-Leaders, exactly one Leader. Migration 0020 drops the Co-Leader unique index. Status: **Implemented**, not Verified on two laptops.

| Suite                                                                             | What it checks                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [projects.integration.ts](../apps/api/tests/projects.integration.ts) (PostgreSQL) | Two more Co-Leaders appointed at once beside an existing one, all three listed; a Co-Leader cannot appoint or demote; demoting one leaves the others. Three concurrent appointments all succeed and one concurrent transfer still wins. PostgreSQL accepts a second Co-Leader row and still refuses a second Leader. The upgrade check counts migration 0020. |
| [roster.integration.ts](../apps/api/tests/roster.integration.ts) (PostgreSQL)     | Both Co-Leaders read the meeting panel; two Co-Leaders taking over a gone Host at the same moment leave exactly one Host, the other told `host_active`, and the other keeps the panel.                                                                                                                                                                        |
| [events.integration.ts](../apps/api/tests/events.integration.ts) (PostgreSQL)     | Both Co-Leaders hear `meeting-consent` when a participant withdraws.                                                                                                                                                                                                                                                                                          |

**Tests changed with the rule.** Three tests asserted the old limit: a second appointment answering `409 co_leader_exists`, three concurrent appointments of which only one succeeded, and PostgreSQL refusing a second Co-Leader row. Each now asserts that the appointment succeeds, beside the unchanged checks that a project has exactly one Leader.

## Start a meeting at once (FR-005, 2026-12-22)

[FR-005](requirements/SRS.md#fr-005): any project member creates a meeting and becomes its Host. Since 2026-12-22 **New meeting** asks only for a title, then creates the meeting with the current time, starts it and opens its live room. Group recording stays a separate Host press ([ADR 040](decisions/040-meeting-host-authorization.md)); its buttons now read **Start recording** and **Stop recording**, which the maintainer chose on 2026-12-22 over Start and Stop group recording. No requirement wording changes and the API is unchanged.

| Check                                                                | What it shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [meeting-room.test.tsx](../apps/desktop/tests/meeting-room.test.tsx) | The dialog has only a Title field and refuses an empty or 201-character title without a request. A network failure and its retry send the same create, time and key, and presses while it is pending send nothing. The meeting is then started once and its room opens Live with the creator as Host and **Start recording** offered, the group window not started. A start that fails retries only the start. A start refused with a conflict or as forbidden opens the room, which still offers **Start meeting**. A changed title gets a new key, and a lost role says so. The room of a meeting started at once shows when it started and no Scheduled date; a meeting planned for another time keeps both. The confirmation for starting a scheduled meeting no longer says each person chooses whether to record. |

**Electron run (2026-12-22).** The built app on Windows against a local API and a throwaway PostgreSQL 17, two app instances signed in as two Members, synthetic accounts: 17 of 17 checks passed, rerun after the rename. The dialog has only a Title field. **Start meeting** on a mixed Arabic and English title opened the room Live with Meeting role: Host, **Start recording** offered, "Recording is off.", no mention of group recording and no Scheduled date. The server held exactly one new meeting, in progress, with no group window. The other Member's list showed it Live with no click when checked, 1.4 seconds after the press. The acceptance runner's Electron smoke, which now presses **Start recording** and **Stop recording**, passed with two closed sessions and journal schema 9. The room had no horizontal scroll at 360 × 440. An older scheduled meeting started from its room with the new confirmation text and kept its Scheduled date.

**Tests removed with the code.** The schedule helpers `defaultSchedule` and `scheduledStart` are gone, and so are their two unit tests in [meeting-fields.test.ts](../apps/desktop/tests/meeting-fields.test.ts). The [FE-06 run](#fe-06-meetings-and-consent) that schedules a meeting records the dialog as it was.

**Manual check on two laptops.** As a Member, select **New meeting**, enter a mixed Arabic and English title and select **Start meeting**. The room opens Live with Meeting role: Host, and nothing records until **Start recording**. The other laptop's meeting list shows the meeting Live within a second. A meeting scheduled before this change still starts from its room.

## Task API and review queue (FR-016, FR-030, 2026-12-23)

[FR-016](requirements/SRS.md#fr-016), [FR-030](requirements/SRS.md#fr-030) and the review queue of [FR-015](requirements/SRS.md#fr-015), with the Member rule of [ADR 039](decisions/039-project-leadership.md#task-management-2026-12-22). Migration 0021 adds `task_changes` and the task creation columns. Status: the API is **Implemented**; the desktop Tasks and Review pages follow in separate PRs.

| Suite                                                                                                                        | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [tasks.integration.ts](../apps/api/tests/tasks.integration.ts) (PostgreSQL)                                                  | The Leader and a Co-Leader create a task, an idempotent replay returns the same task, and a Member, a reviewing Member and an outsider are refused (403, 403, 404). Invalid input answers 400: no or blank title, a two-line or 201-character title, an unknown priority, a bad deadline, a source item, a control character or a lone surrogate; an owner from outside the project answers 422. A Member moves their own task and adds a note, and is refused cancelling it, changing its deadline, title, owner or priority, changing another member's task and reopening a cancelled one; a stale revision answers 409. A Co-Leader changes every field in one recorded change, a replay changes nothing more, and a change to nothing keeps the revision. Overdue covers an open and a completed task past their deadline; My tasks and Show cancelled filter as stated. Tasks, history and the review queue page across 50 with nothing repeated or skipped. The review queue answers the Leader, a Co-Leader and a reviewing Member, refuses other Members (403) and outsiders (404), lists only pending items newest job first, leaves out replaced and unsealed jobs, gives evidence lines in transcript order and none from a quarantined recording. Approval records a history entry with the review reason, refuses a priority other than Low, Medium or High, and the approved task leaves the queue and can be moved by its owner. The member list gives `canReview`. |
| [events.integration.ts](../apps/api/tests/events.integration.ts) (PostgreSQL)                                                | A task create and a Member's status change reach every member as `tasks`. A review write reaches the Leader and a reviewing Member as `reviews`, and no Member without a grant or outsider.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [projects.test.ts](../apps/api/tests/projects.test.ts), [projects.integration.ts](../apps/api/tests/projects.integration.ts) | The capability matrix gives `tasks.manage` to the Leader and Co-Leader only, member reads carry `canReview`, and the upgrade check counts migration 0021.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [openapi.test.ts](../apps/api/tests/openapi.test.ts)                                                                         | The five task and queue routes are marked implemented, their examples match the contract types, and priority and history field names match the code.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

**Found while testing.** The first cursor compared the anchor's time after reading it into a JavaScript `Date`, which drops PostgreSQL's microseconds, so the next page started with the anchor again. The cursors now compare in PostgreSQL, and the paging tests fail on the old code. Evidence cannot cite a suppressed duplicate line at all (a trigger since 0011), so the queue's own filter for one is a second guard, not something a test can reach.

**Manual check.** Comes with the desktop pages: a Member moves their task and sees Cancelled missing from its menu; the Leader sees the change on another laptop at once. The Tasks page part is [below](#tasks-page-fr-016-fr-030-2026-12-23).

## Tasks page (FR-016, FR-030, 2026-12-23)

The desktop side of [FR-016](requirements/SRS.md#fr-016) and [FR-030](requirements/SRS.md#fr-030). A **Tasks** entry in the project sidebar opens a board with one column per status: To do, In progress, Blocked and Completed, and Cancelled only with **Show cancelled**. Overdue tasks come first in each column, then the nearest deadline. The maintainer compared a list grouped by status with this board in the running app on 2026-12-23 and kept the board; the list and the temporary switch were removed before the PR. The API is unchanged. Status: **Implemented**, not Verified on two laptops.

| Suite                                                                                                                                    | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [tasks-page.test.tsx](../apps/desktop/tests/tasks-page.test.tsx)                                                                         | The model gives managers five statuses, the owning Member four and nobody else any, stores a deadline as the end of the chosen local day, orders overdue first and names a former member. Through the whole app: a Member sees every task, Arabic titles with `dir="auto"`, no **New task** and a status button only on their own task. The board has the four open columns in order with their counts, and Cancelled appears only with **Show cancelled**. A Member's status dialog has no Cancelled, sends the revision and the note, and announces the move. A stale revision refreshes the task and says so. The Leader creates a task once, with the same key on a retry, and an edit sends only the changed fields. The Overdue badge, **My tasks**, a task created on another device without Refresh and the history with who, what and the note. |
| [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts)                                                                         | The four task channels accept exact arguments only: a project or task id, a request id, a single-line title of up to 200 characters, a description of up to 4000, a note of up to 1000, a known status and priority, and an update that changes at least one field besides the note. Extra keys, blank or control-character text and a bad cursor are refused before any request.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [account-service.test.ts](../apps/desktop/tests/account-service.test.ts), [api-client.test.ts](../apps/desktop/tests/api-client.test.ts) | List, create, update and history requests use the right paths, query and idempotency key; a response for another project or task, or a member without `canReview`, is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

**Electron run (2026-12-23).** The built app on Windows against a local API and a throwaway PostgreSQL 17, synthetic accounts in a seeded project with 12 tasks (Arabic and English titles, two overdue, one cancelled): 13 of 13 checks passed after the list was removed. The Member saw 11 tasks with Cancelled hidden, no **New task**, status buttons on their own three tasks only and both overdue tasks flagged. The board had no sideways scroll at 900 × 640 or 360 × 440 and no layout switch was left. The Member's status choices left out Cancelled; the move and its note were saved, announced and shown in the history. A second app signed in as the Leader showed the move without Refresh and had a status button on all 11 tasks. Screenshots of both roles at both sizes and of the dialogs were checked for overlap and clipping.

**Manual check on two laptops.** As a Member, open **Tasks**, select **Change status** on your own task, choose In progress, add a note and save. The Leader's laptop shows the card in In progress within a second, and its details show the note in the history. As the Leader, create a task for that Member with a deadline in the past: it shows Overdue on both laptops.

## Summary language per reader (unassigned, 2026-12-23)

[FR-028](requirements/SRS.md#fr-028) and [FR-018](requirements/SRS.md#fr-018) with [ADR 041](decisions/041-summary-language.md): an Arabic and an English summary per job, and a language chosen by each account. Status: **Implemented** with automated checks on synthetic data.

| Suite                                                                                                                                                                                                            | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [results-schema.integration.ts](../apps/api/tests/results-schema.integration.ts) (PostgreSQL)                                                                                                                    | One summary per language and one main summary per job. A language other than Arabic or English is refused. Each language needs its own evidence and is sealed on its own.                                                                                                                                                                                                                                                                          |
| [database.integration.ts](../apps/api/tests/database.integration.ts) (PostgreSQL)                                                                                                                                | Upgrading a 0021 database keeps a sealed summary with its entries and evidence, marks it as the main one, and leaves the guards on.                                                                                                                                                                                                                                                                                                                |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts) (PostgreSQL)                                                                                                                            | The main summary comes first (`409 main_summary_missing`). A retry of either language adds nothing, a new main summary removes the old second one, and completing the stage seals both. A withdrawal between the uploads withholds both.                                                                                                                                                                                                           |
| [results-read.integration.ts](../apps/api/tests/results-read.integration.ts) (PostgreSQL)                                                                                                                        | The language asked for, then the reader's saved one, then the project's, then the main one. One member's choice changes nothing for another. A meeting with one language always returns it. Bad input answers 400 and a missing token 401.                                                                                                                                                                                                         |
| [test_pipeline.py](../services/extraction-worker/tests/test_pipeline.py)                                                                                                                                         | Both languages are written and published, main first, by the meeting's language, with the same entries, order and evidence. A translation that adds, loses or empties an entry is not published, and it cannot fill in what the main summary left empty. No model for the second language keeps the main summary. A withheld main summary skips the second. A second summary in the wrong language is not published, and a main one fails the job. |
| [test_summarize.py](../services/extraction-worker/tests/test_summarize.py)                                                                                                                                       | A reply in the wrong language is asked for once more, then the next model answers, and none is kept in the wrong language. English technical terms in an Arabic summary are accepted. The parts of a long meeting are combined, only lines the parts cited are kept, a lost topic or next step is asked for again, and a failed combining call keeps the joined parts.                                                                             |
| [results-page.test.tsx](../apps/desktop/tests/results-page.test.tsx), [results-service.test.ts](../apps/desktop/tests/results-service.test.ts), [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts) | The switch shows the other summary and keeps the transcript, a failed change keeps the summary on screen, and a meeting with one language has no switch. The choice is saved before the summary is read, and main refuses malformed input.                                                                                                                                                                                                         |

**Groq trial, 2026-12-24 (macOS, four synthetic transcripts of two to four lines, both languages).** With `tm-summary-1`, `gpt-oss-20b` wrote the Arabic summary of both English meetings in English. With the final `tm-summary-2` prompt and check, `gpt-oss-120b` answered 8 of 8 requests and `gpt-oss-20b` 11 of 16, and all 19 summaries were in the right language on the first request. The other five got no answer from the model, so they say nothing about language. Real meetings and longer transcripts were not tested.

**App check, 2026-12-24 (macOS, one synthetic English meeting with computer voices).** Groq Whisper and `gpt-oss-20b` processed the meeting. Results showed the overview, topics and next steps in Arabic under **Arabic** and in English under **English**. With a stand-in model that always answers in English, the job succeeded, only the English summary was stored, and Results showed no language switch.

**Manual check, not run yet.** Process a meeting with a real model. As one member, open Results and select **Arabic**, then **English**, and expect the summary, its direction and its evidence links to change while the transcript stays. Sign out and in, and expect the last choice. As a second member, expect the first member's choice to change nothing. Open a meeting processed before this change and expect its one summary without a switch.

## Review page (FR-015, 2026-12-23)

> **Moved (2026-12-27).** The queue is now the **Review Queue** tab of the [Insights page](#insights-silent-participants-and-moving-tasks-2026-12-27), and the sidebar entry is **Insights**. What it does is unchanged. The text below records the page as delivered.

The desktop side of [FR-015](requirements/SRS.md#fr-015), over the review queue and review routes of 0.25.0. A **Review** entry, with the number waiting, shows in the project sidebar to the Leader, Co-Leaders and Members whose queue read succeeds, so a grant made on the server is enough; the server still decides every request. The page groups pending suggestions by meeting, newest first. Each card shows the type, the **No evidence** and **Owner unclear** warnings, the title, a task's owner, deadline and priority, a possible repeat and its evidence lines with time and speaker. **Approve** is disabled without evidence. **Edit** changes the title, and for a task its description, owner, deadline and priority, and picks evidence from the same processing job's transcript. A possible repeat asks whether to add it to the open task or create a separate one. **Reject** takes an optional reason. A stale revision or a decision made elsewhere refreshes the list and says so. The page and the count follow the realtime `reviews` topic. The API is unchanged. Status: **Implemented**, not Verified on two laptops.

| Suite                                                                    | What it checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [review-page.test.tsx](../apps/desktop/tests/review-page.test.tsx)       | The model reads a task's owner, deadline, priority, the meeting's date and words, and requires evidence to approve. Through the whole app: a Member without a grant has no Review entry and reviewers see the count; cards are grouped by meeting with every badge, the repeat notice and the cited lines, and Approve is disabled without evidence. An approval is sent once with the revision and the same key on a retry and offers **Open Tasks**; an approval carries the meeting's day as the deadline, but not for a saved or cleared deadline, a linked repeat or another type (the API side is in [reviews.integration.ts](../apps/api/tests/reviews.integration.ts)); a possible repeat sends `link`; a rejection sends its reason; a task edit sends the exact owner, the deadline as the end of the local day and the chosen evidence; an edit of another type changes only the title. A stale revision and a decision made elsewhere refresh and say so, a realtime signal updates the list and count, and losing access leaves the page. |
| [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts)         | The two review channels accept exact arguments only: a project or item id, a cursor, a request id and one action with its own keys. An edit title is one line of up to 500 characters; details are JSON of at most 16 KiB and 16 levels whose task fields pass the Tasks page rules; evidence is at most 50 distinct ids; a reason is up to 1000 characters. Extra keys, an unknown action, NaN, deep or oversized details and repeated ids are refused before any request.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [account-service.test.ts](../apps/desktop/tests/account-service.test.ts) | The queue read and the review write use the right paths, cursor and idempotency key. A queue entry that is not pending, cites lines it does not own or repeats one, and a review result for another item, revision or action, are refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

**Electron run (2026-12-23).** The built app on Windows against the API built from this branch in a `node:24` Linux container with ffmpeg and FLAC (the audio store needs POSIX permissions), and a throwaway PostgreSQL 17. A script created synthetic accounts, one project and two meetings, uploaded generated FLAC chunks and published eight suggestions through the worker routes: every type, a task without an owner, a decision without evidence, a possible repeat of an open task and an Arabic speaker with an Arabic task and a spoken deadline. 21 of 21 checks passed. A Member without a grant saw no Review entry; one with a grant saw 8 waiting. The Leader saw both meetings in order with every badge, the repeat named and Approve blocked without evidence, with no sideways scroll at 900 × 640, at 360 × 440 or in the edit dialog. Choosing a transcript line let a decision be approved; the repeat was added to the open task; choosing an owner cleared **Owner unclear**; the deadline was filled from the meeting and the approved task appeared on the Tasks page with that date and **From a meeting**. The count followed every decision, and the granted Member's app showed them without Refresh. Screenshots of the page at both sizes and of the edit, repeat, reject and approval states were checked for overlap, clipping and quoting of mixed-direction titles.

**Deadline at approval (2026-12-24, FR-016).** The built app on macOS against an API and a throwaway PostgreSQL 17 from the same branch, with synthetic accounts and eight suggestions published through the worker routes. Approving "by Friday" directly saved the end of 26 December in the reviewer's time zone (`21:59:59.999Z` at UTC+2). A date cleared in **Edit** stayed cleared after approval, a separate repeat got its date, a linked repeat left the existing task without one, and a task with no spoken date and a decision were approved without a deadline. **Deferred:** the platform-sensitive desktop checks on Windows, because no Windows machine was available ([tracker](development/CROSS_PLATFORM_VERIFICATION.md#outstanding-checks)).

**Manual check on two laptops.** Process a meeting with a task suggestion. As the Leader, open **Review**, select **Edit**, choose an owner and a cited line and save, then **Approve**. The task appears on **Tasks** on both laptops and the Review count drops on a Co-Leader's laptop without Refresh. As a Member without a grant, check that **Review** is not in the sidebar.

## Titles in both languages (FR-028, 2026-12-27)

[ADR 041](decisions/041-summary-language.md#titles-in-both-languages-2026-12-27): AI item and task titles in Arabic and English, shown in each reader's saved language. Status: **Implemented** with automated checks on synthetic data.

| Suite                                                                                                                                                                                                                                                                            | What it checks                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [test_titles.py](../services/extraction-worker/tests/test_titles.py), [test_pipeline.py](../services/extraction-worker/tests/test_pipeline.py)                                                                                                                                   | Each item gets the other language and keeps its own title. A wrong, lost, repeated or empty title is refused. A failed batch loses only its own titles, and with no model the items are still published.   |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts) (PostgreSQL)                                                                                                                                                                                            | Both titles are stored, copied to the approved task and carried by a rerun. Saving either one unchanged changes nothing, and new words clear both. Malformed titles answer 400.                            |
| [duplicates.test.ts](../apps/api/tests/duplicates.test.ts)                                                                                                                                                                                                                       | The same task is found across an Arabic and an English meeting.                                                                                                                                            |
| [results-read.integration.ts](../apps/api/tests/results-read.integration.ts) (PostgreSQL)                                                                                                                                                                                        | The saved choice is read back per account, null before one is made, and 401 without a token.                                                                                                               |
| [tasks-page.test.tsx](../apps/desktop/tests/tasks-page.test.tsx), [review-page.test.tsx](../apps/desktop/tests/review-page.test.tsx), [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts), [results-service.test.ts](../apps/desktop/tests/results-service.test.ts) | The switch changes every title, a failed save keeps the shown language, no switch shows without a second title, and an edit that leaves the title alone does not send it. Main refuses any other language. |

**Not run yet.** A real model, two accounts on two laptops, and Electron.

## Direction of Arabic text that starts in English (FR-028, 2026-12-27)

An Arabic sentence that began with an English word was laid out left to right, so its words were in the wrong order. The summary now follows its language, and titles and transcript lines follow their text ([DESIGN_SYSTEM](design/DESIGN_SYSTEM.md)). Status: **Implemented** with automated checks on synthetic data.

[results-page.test.tsx](../apps/desktop/tests/results-page.test.tsx) checks the summary and the transcript lines, [tasks-page.test.tsx](../apps/desktop/tests/tasks-page.test.tsx) the task titles and [review-page.test.tsx](../apps/desktop/tests/review-page.test.tsx) the suggestion titles. **Not run yet:** Electron.

## English words in English letters (FR-013, FR-018, 2026-12-27)

The [English word tests](../services/extraction-worker/tests/test_english_words.py) correct invented lines with scripted model replies. They cover attached articles, refused translations, months and names, unusable replies, long transcripts and a model that does not answer. The [runner tests](../services/speech-worker/tests/test_runner.py) check that only the text of a line changes before publishing, and that a failed correction publishes the transcript as it was and logs no text. No test calls a model, so the share of words corrected in a real meeting is not measured ([ADR 044](decisions/044-english-words.md)).

## Clearer prompts (FR-014, FR-028, 2026-12-27)

[ADR 020](decisions/020-extraction-stage.md#clearer-prompts-2026-12-27) changes the extraction and summary prompts, and [ADR 044](decisions/044-english-words.md) accepts a word that the model names with another article than the line has. Status: **Implemented**.

[test_extract.py](../services/extraction-worker/tests/test_extract.py) and [test_summary.py](../services/extraction-worker/tests/test_summary.py) check that the rules are in every language's prompt, and that a title without its deadline still merges when the deadline changes. [test_english_words.py](../services/extraction-worker/tests/test_english_words.py) covers the article. These use scripted replies, so they do not show what a model does with a rule.

**Local model comparison, 2026-12-27.** The earlier and the new prompts ran on Gemma 4 E4B (Q4_K_M, llama.cpp, no reasoning) in a cloud container, on invented meetings and the text of two test meetings, which is not in the repository. It is a small open model outside the default chain, each case ran once, and the results were read by hand, so this is a trial and not a score.

- The earlier prompts repeated the reported faults: deadlines and owners in task titles, a missing owner as a problem, and a changed deadline as two tasks.
- With the new ones, no task title held its owner or deadline, and the changed deadline was one task with both lines. The missing owner was one task, also where someone asked who would do the work, but earlier versions of the new prompt gave a problem or a question there, so this can still happen.
- The summary of the longer test meeting, before a last change of line breaks in its prompt, had the right day for the next meeting and the last date for the changed task. One topic still told the change with both dates, and two pieces of work were in a topic but not in the next steps.
- The model named `الأندرويد أب` for `بالأندرويد أب`, which the earlier code refused and the new code accepts. "Launch" and "button", missed before, were named.

**Not run yet.** The models of the default chain, and a new meeting in the app.

## Transcript line order with noisy microphones (FR-013, FR-027, 2026-12-27)

The [detector tests](../services/speech-worker/tests/test_audio_vad.py) cover background after a mute, little speech, quiet words, changing noise and a missing Silero. The [stage](../services/speech-worker/tests/test_stage.py) and [timeline](../services/speech-worker/tests/test_timeline.py) tests cover gaps between words, an early first word and joining. The [meeting order tests](../services/speech-worker/tests/test_meeting_order.py) replay three noisy microphones through the energy detector, the stage and the timeline with a scripted engine, and fail on the earlier code. All sound is synthetic, and no test calls a model or the network. A real meeting is still to be run.

## Project speech settings in the worker (FR-018, 2026-12-23)

The speech worker transcribes each job with its project's speech language and vocabulary ([FR-018](requirements/SRS.md#fr-018), [ADR 036](decisions/036-worker-job-loop.md)). The same change corrects the worker's line after no model answered: it names the public failure code instead of a lost claim. Status: **Implemented** with automated checks on synthetic data.

| Suite                                                                                 | What it checks                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts) (PostgreSQL) | The manifest carries the project's language and vocabulary, and a change in the settings shows at the next read.                                                                                |
| [test_runner.py](../services/speech-worker/tests/test_runner.py)                      | Every track is transcribed with the manifest's settings, and a manifest without them still works. A job that `tm-extract` already failed is reported with its public code and not failed twice. |
| [test_work.py](../services/speech-worker/tests/test_work.py)                          | The order: this worker's flags, the project, then the environment. An empty project list stays empty. Two jobs of one worker get their own settings.                                            |
| [test_pipeline.py](../services/extraction-worker/tests/test_pipeline.py)              | `tm-extract stage` and `summarize` exit with code 4 after failing the job because no model answered.                                                                                            |

**Manual check, not run yet.** In a project's Settings choose **English** and add two words. Process a short English recording and expect an English transcript. Change the project to **Arabic**, process an Arabic recording with the same running worker and expect an Arabic transcript.

## Retrying a failed job (FR-012, 2026-12-24)

[ADR 033](decisions/033-results-persistence.md#rerun-carry-over-fr-012-unassigned) and [ADR 006](decisions/006-reviewer-permissions.md#items-of-a-resumed-job) record the rules.

| File                                                                                                                                         | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [worker-api.integration.ts](../apps/api/tests/worker-api.integration.ts) (`test:db`)                                                         | A job that failed at the summary resumes there: its worker reads the saved transcript, and a carried item cites the new job's lines and publishes one task. Suggestions approved, rejected, edited or left alone before two failures each publish at most one task, and the replaced copies refuse a decision through the API and in SQL. An item that may repeat an approval of a separate extraction stays held. A failure at the last stage carries both summaries. A failure at extraction and `analysis_only` carry the transcript only. A job without a sealed transcript goes back to that stage. A later withdrawal stays hidden in the copy. A rerun answers `503` without waiting while an item is being decided. |
| [results-schema.integration.ts](../apps/api/tests/results-schema.integration.ts) (`test:db`)                                                 | Migration 0027: only a sealed, pending, unchanged item of the replaced job can be copied, and the original can no longer change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| [processing-state.test.ts](../apps/api/tests/processing-state.test.ts)                                                                       | Carried stages stop at the first one with no stored result.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| [finalize-page.test.tsx](../apps/desktop/tests/finalize-page.test.tsx), [results-page.test.tsx](../apps/desktop/tests/results-page.test.tsx) | **Retry processing** sends one request, follows the new job, keeps its key while the outcome is unknown, reads again when the job was replaced, and shows for the Host only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| [finalize-service.test.ts](../apps/desktop/tests/finalize-service.test.ts), [account-ipc.test.ts](../apps/desktop/tests/account-ipc.test.ts) | The request, the check that the answer continues the failed job, and the input validation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

## Insights, silent participants and moving tasks (2026-12-27)

[FR-015](requirements/SRS.md#fr-015) and [FR-017](requirements/SRS.md#fr-017) (Insights page), [FR-011](requirements/SRS.md#fr-011) (participants with no recorded audio, [ADR 030](decisions/030-processing-jobs.md#participants-with-no-recorded-audio-2026-12-27)) and [FR-030](requirements/SRS.md#fr-030) (dragging a task). Status: **Implemented**, not Verified on two laptops.

| Suite                                                                                                                                              | What it checks                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [tasks.integration.ts](../apps/api/tests/tasks.integration.ts) (PostgreSQL)                                                                        | Rejected items reach reviewers only, with reason, reviewer and time. Approved items reach every member without warnings, AI original or reason. The type filter, paging, project scope and an item of a replaced job.                                                                                                |
| [processing.integration.ts](../apps/api/tests/processing.integration.ts) (PostgreSQL)                                                              | A confirmed participant is not expected, does not block Finalize and is no omission or job input. Without the confirmation they stay missing. Refused before the end, for another person, and when a session or a saved chunk is known. A repeat keeps the first time, and a later session wins.                     |
| [roster.integration.ts](../apps/api/tests/roster.integration.ts), [events.integration.ts](../apps/api/tests/events.integration.ts) (PostgreSQL)    | A muted participant stays in the live roster and in the attendance after the confirmation. An approval signals the whole project; an edit and a rejection signal reviewers only.                                                                                                                                     |
| [upload-no-audio.test.ts](../apps/desktop/tests/upload-no-audio.test.ts)                                                                           | A real journal and a fake API. Confirms once after the end when the microphone stayed muted, also after a restart and an outage. Never for a crash, a device or storage failure, a pause for another reason, a microphone open without audio, or any saved audio. Refusals, backoff, sign-out and a deleted meeting. |
| [finalize-page.test.tsx](../apps/desktop/tests/finalize-page.test.tsx), [finalize-service.test.ts](../apps/desktop/tests/finalize-service.test.ts) | **Joined without recorded audio** names the person apart from the expected recordings, and a missing recording still shows as missing.                                                                                                                                                                               |
| [review-page.test.tsx](../apps/desktop/tests/review-page.test.tsx)                                                                                 | The four tabs, their keys and focus, the count on the entry and the tab, a Member's two tabs, rejected items with and without a reason, and the review actions as before.                                                                                                                                            |
| [tasks-page.test.tsx](../apps/desktop/tests/tasks-page.test.tsx)                                                                                   | A drop moves the card at once and sends the revision and status only. A refusal, a stale revision and a lost answer put it back. A Member can drag only their own task and not to Cancelled. An archived project has no draggable card. The filters stay, and focus follows the task after **Change status**.        |

**Electron run (2026-12-27).** The built app on macOS against the API of the same branch and a throwaway PostgreSQL 17, with synthetic accounts and seeded results. A pointer drag from a card and from its title started and dropped, and the API kept the task's priority. A move by another account appeared without Refresh. A move with a stale revision returned the card and said why. The four tabs worked by pointer and arrow keys. Finalize named the silent participant apart and was ready to process. Tasks and Insights had no sideways scroll at 360 px or at 200% zoom of a 900 px window. The confirmation was seeded in this run; no recorder ran. **Deferred:** Windows and two laptops ([tracker](development/CROSS_PLATFORM_VERIFICATION.md#outstanding-checks)).

**Manual check on two laptops, not run yet.** Record a meeting in which the second participant stays muted from before the start to the end. During the meeting the Host's panel shows them as joined. After the end, **Finalize & process** lists them under **Joined without recorded audio**, with nothing to wait for, and the results show no partial notice and no lines from them. Repeat with the second laptop's TraceMate forced to quit before the end while unmuted: they stay **missing**.

## Internal beta installers (FR-036, 2026-12-27)

[ADR 045](decisions/045-internal-beta.md) and the [guide](development/INTERNAL_BETA.md). Status: **Implemented**, not Verified. The workflow builds, installs and starts the Windows app on a hosted runner, which has no microphone, Zoom or Tailscale.

| Check                                                                                                                                                  | What it covers                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [beta-build.test.ts](../apps/desktop/tests/beta-build.test.ts)                                                                                         | The profile exists only in the beta mode. No Reload or developer tools. Updates only over HTTPS from the team server, never on an unsigned macOS app, and never a restart. Windows installer starts. One Accessibility request, for Zoom only. |
| [backend-health.test.ts](../apps/desktop/tests/backend-health.test.ts)                                                                                 | A beta ignores the environment's server, and each connection failure names the step a teammate can take.                                                                                                                                       |
| [macos-zoom-mute.test.ts](../apps/desktop/tests/macos-zoom-mute.test.ts), [windows-zoom-mute.test.ts](../apps/desktop/tests/windows-zoom-mute.test.ts) | The Zoom check runs in a beta without a development setting, and only for Zoom on its own system.                                                                                                                                              |
| [orderly-quit.test.ts](../apps/desktop/tests/orderly-quit.test.ts)                                                                                     | Quitting waits for the open work and then always ends the app. Before, a quit with nothing to save could leave the app running without a window.                                                                                               |
| `npm run beta:check -w @tracemate/desktop`                                                                                                             | The packaged app: contents, no secret, one server, fuses, macOS signature and version, both architectures of each helper, a reply from each helper, and a start that opens the journal.                                                        |
| `node scripts/acceptance/electron-smoke.mjs <origin> <folder> <executable>`                                                                            | The Electron smoke against a packaged app that was built for a disposable server: sign-in, join, automatic start, Privacy stop, withdrawal, Record again and the Host's stop.                                                                  |

**Manual check on each system.** Install from the installer, never from a build folder, and start it from Applications or the Start menu, so that the operating system asks TraceMate Beta itself for its permissions.

1. Start with Tailscale off and expect the Tailscale message. Connect, choose **Check again** and sign in.
2. Join a meeting with **Zoom** chosen and allow the microphone and, on macOS, Accessibility. As Host, start recording and expect sound saved.
3. In a real Zoom call, mute for 10 seconds and unmute. Repeat with the Zoom window minimized. Expect a pause each time and no audio inside it.
4. Leave the Zoom call while TraceMate records. Expect **You are not in a Zoom meeting** and a recording that continues: leaving a call does not stop it ([FR-047](requirements/SRS.md#fr-047) is postponed).
5. End the meeting, wait for the upload, run **Finalize & process** and read the transcript and summary.
6. Quit from the menu, start again and expect to be signed in.
