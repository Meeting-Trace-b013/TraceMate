# FE-03 · Application shell and navigation

**Branch** `feature/fe-03-application-shell` from `dev` at `3a0774e` · 13 December 2026 · Implemented. Electron visual verification is pending.

## Starting point

The local `origin/dev` ref contains the merge commit `3a0774e` for [PR #55](https://github.com/Meeting-Trace-b013/TraceMate/pull/55) (FE-02). This session could not fetch `origin` or reach the GitHub CLI, so the current remote state and any review or approval on PR #55 were not checked. This record makes no claim about approval.

## What changed

The signed-in workspace replaces the 576 px centered column. Sign-in and session restore keep the existing focused, centered form outside the shell.

| Region                 | Behavior                                                                                                                                                                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidebar                | A 240 px panel holds the TraceMate mark, the navigation and a footer for the account and connection. It stays visible from 720 CSS px upward.                                                                                                                                                             |
| Navigation             | **Projects** always. Inside a project: the project name and your role, **Meetings**, and the open meeting with Meeting room or Live status. The current item uses `aria-current="page"`. The project list is the only way to switch projects. No other destinations exist.                                |
| Breadcrumbs and header | Projects / project / meeting or Live status above a `PageHeader` with a single `h1`. The old **← back** links are removed. Each page keeps its existing Refresh action, now in the header.                                                                                                                |
| Content area           | Scrolls independently. Gutters are 24/32 px, or 16 px in a compact window. Content is left-aligned, with a 52 rem limit for lists and the meeting room and 80 rem for the Live status table.                                                                                                              |
| Account                | A disclosure shows the display name, email and **Sign out**. You switch accounts by signing out and signing in again, which mounts a new workspace keyed by session generation, as in [ADR 017](../decisions/017-desktop-sessions.md).                                                                    |
| Server connection      | A compact status reads Server reachable, Checking server… or Server unavailable. Its disclosure gives the server message or version and **Check again**. It re-checks every 60 seconds and when the OS reports a network change, keeping the last result visible meanwhile. It reports reachability only. |
| Compact windows        | Below 720 CSS px (for example 360 × 440, or 900 × 640 at 200% zoom) the sidebar becomes a top bar with a **Navigation** toggle that opens the same panel. While the server is unreachable the bar shows a warning, even with the panel closed.                                                            |

The page contents are the same components as before. Legacy colors in [the application stylesheet](../../apps/desktop/src/renderer/styles/app.css) now point to the [semantic tokens](DESIGN_SYSTEM.md#semantic-tokens). Panels lost their shadows and large radii, and badges use sentence case. Layout inside the pages is unchanged and is left to the later FE slices in the [redesign plan](FE-01-AUDIT.md#6-prioritized-implementation-plan).

## Recording protection

Leaving the meeting room unmounts the recorder, and the recorder stops capture when it unmounts. Before FE-03, the only exit was **← project name**. The shell adds sidebar items and breadcrumbs, so it now guards every exit:

- `RecordingPanel` reports the recorder phase to the shell through a React context. The shell does not read audio, consent or IPC.
- While the phase is starting, recording, paused or stopping, Projects, Meetings and the breadcrumbs open a dialog. It says that leaving stops recording and offers only **Stay in meeting**. The participant stops through the existing Stop control.
- The sidebar shows Recording, Recording paused, Starting recording… or Stopping recording… next to the open meeting. The recording tone appears only for the recording phase.
- Sign-out is never blocked. During capture it asks first and offers **Sign out and stop recording**. Session expiry and revocation still return to sign-in and stop capture immediately.

Consent, Smart Mute, manual Pause, Resume and Stop, the upload queue and IPC are unchanged. Upload continues in Electron main regardless of the page that is open.

## Keyboard and focus

- Each navigation moves focus to the new page's `h1` (`tabIndex=-1`, without a focus ring) and scrolls the content to the top.
- Escape closes the compact navigation and returns focus to its toggle. Pressing the pointer in the page content also closes it. In the account or connection disclosure, Escape closes it and returns focus to its trigger. Moving focus or the pointer outside a disclosure also closes it.
- The account trigger is named “Account: display name” for assistive technology. Server reachability changes are announced from a hidden status next to the connection disclosure, not from inside its trigger.
- The recording dialog focuses **Stay in meeting** and returns focus to the trigger when it closes.
- User-authored names use `<bdi dir="auto">`. The sidebar clamps them to two lines and the breadcrumbs truncate them, and both carry the full name in `title`. The page heading shows the full name and wraps.

## Verification

| Check                                                                                  | Result                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Shell regressions](../../apps/desktop/tests/workspace-shell.test.tsx)                 | 9 passed. They mount the real `App` with fake IPC and cover navigation, current state, breadcrumbs, focus, role-based Live status, long Arabic and English names, connection failure and Check again, the online re-check, compact navigation, Escape in the account menu, the navigation guard during recording and pause, and confirmed sign-out. With the guard disabled, the two capture tests failed. |
| Existing renderer regressions                                                          | [Account isolation](../../apps/desktop/tests/account-isolation.test.tsx), [live status](../../apps/desktop/tests/live-status-panel.test.tsx) and [design system](../../apps/desktop/tests/design-system.test.tsx) passed unchanged apart from removing the retired `onBack` prop from the live-status tests.                                                                                               |
| `npm test`                                                                             | 1,486 passed and 10 Windows-only tests skipped. 52 tests in four main-process files (`extension-link`, `upload-transport`, `browser-extension-e2e`, `api-client`) failed with `listen EPERM`, because the sandbox forbids loopback sockets. The same 52 failed on the unmodified base in the same sandbox.                                                                                                 |
| `npm run typecheck`, `npm run build`                                                   | Passed. The production renderer bundle excludes the showcase and loads the shell styles after the global styles.                                                                                                                                                                                                                                                                                           |
| `npm run lint`, `npm run format:check`                                                 | Both passed on all tracked and unignored files. In the sandbox working copy both commands also report two Git-ignored local tool files (`.github/modernize/.runtime/…` and `.claude/settings.local.json`) that a clean checkout does not contain.                                                                                                                                                          |
| Electron screenshots at 360 × 440, 900 × 640 and 1280 × 820, 200% zoom, reduced motion | **Not run.** Electron aborted at startup in the sandbox (`bootstrap_check_in … Permission denied`).                                                                                                                                                                                                                                                                                                        |
| Electron recording smoke, `npm run test:db`, live API                                  | **Not run.** Docker and loopback ports were unavailable in the sandbox. The smoke's selectors (`.item-title`, `[data-role="owner"]`, **Join**) are unchanged.                                                                                                                                                                                                                                              |
| Windows, VoiceOver, NVDA                                                               | **Not run.**                                                                                                                                                                                                                                                                                                                                                                                               |

**Before** captures are the FE-01.1 production baseline: [projects](baseline/fe-01-1/projects-after.png), [consent](baseline/fe-01-1/consent-after.png) and [second account](baseline/fe-01-1/second-account.png). **After** captures still need a run from the steps below. Save them under `baseline/fe-03/`.

### Implementation review (second pass)

A code review on 13 December 2026 traced every way out of the meeting room during capture: the sidebar's Projects and Meetings items, both breadcrumbs, the current-meeting item (no action), sign-out and account switching (confirmation), and session expiry or revocation (stops capture, unchanged). Each path goes through the shell's single guarded navigation or sign-out function. The shell adds no IPC and renders server and account text only as text. The ADR 024 note remains **proposed** and needs team approval. The review fixed three issues:

| Issue                                                                         | Fix                                                                                         |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| The connection's live status sat inside the disclosure's `summary` control.   | Moved to a hidden `role="status"` sibling that speaks only reachable or unavailable states. |
| The account trigger was named only by the user's display name.                | Added a hidden “Account:” prefix.                                                           |
| The compact navigation panel stayed open when you clicked the page behind it. | A pointer press in the content closes it.                                                   |

The shell regressions were extended for all three. Against the `eb3e6bc` shell, the extended assertions failed in 3 of 9 tests. With the fixes, all 9 passed. Lint, the format check, typecheck and build passed again. `npm test` again gave 1,486 passed, 10 skipped and the same 52 `listen EPERM` failures. The sandbox restrictions were unchanged, so the Electron, screenshot, socket-test, PostgreSQL and smoke checks below remain **not run**.

### Third session (verification only)

A third session on 13 December 2026 ran on macOS (Darwin 25.6.0) with Node 24 at `76f1dcb` and changed no code. Its sandbox still blocked every outstanding check, as each probe showed:

| Resource       | Probe result                                                                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loopback ports | `listen` on 127.0.0.1 failed with `EPERM`.                                                                                                                 |
| Docker         | The Docker socket refused the connection (`permission denied`), so no disposable PostgreSQL could start and `npm run test:db` did not run.                 |
| Electron       | The built app aborted at startup with `bootstrap_check_in … Permission denied` (SIGTRAP), so there are no screenshots, smoke run or recording guard check. |
| GitHub         | `git fetch` had no credentials and `gh` could not read its configuration, so `dev` was not re-synchronized and no push or PR was possible.                 |

Typecheck and build passed. `npm test` gave the same 1,486 passed, 10 skipped and 52 failures in the same four socket files. Lint and the format check passed on tracked files and failed only on the two Git-ignored local tool files named above.

## Reproduce in Electron

Follow the [visual verification workflow](VISUAL_VERIFICATION.md) with a local API (`npm run infra:up`, `npm run db:migrate`, `npm run dev:api`) and `npm run build && npm run start:desktop`. Use a disposable account, with an owner project **Fieldwork Studio** holding scheduled, live and ended meetings, and a second project named `تجربة البحث الميداني · ` followed by a 97-character unbroken Latin string.

1. At 1280 × 820, 900 × 640 and 360 × 440, capture Projects, Meetings and the meeting room. Confirm there is no horizontal document scroll, the long name is clamped in the sidebar, truncated in the breadcrumbs and wrapped in the heading, and the current item is highlighted.
2. Keyboard only: Tab from the sidebar to the content and open a project with Enter. Focus should land on the page title. Open Join, return with the project breadcrumb, then open and close the account and connection disclosures with Enter and Escape. At 360 × 440, open and close **Navigation** and confirm that focus returns to the toggle.
3. Grant consent, enable the microphone and start recording. Choose Projects, Meetings and a breadcrumb. Each should open the dialog and keep recording, with the sidebar reading Recording. Pause and repeat. Stop, then confirm that navigation works. Start again, choose Sign out, and confirm the dialog. Then run `node scripts/acceptance/electron-smoke.mjs` through the normal acceptance runner.
4. As a member, confirm that Live status is absent. As a leader, open it, and confirm the table scrolls inside its region at 360 × 440.
5. Stop the API and select **Check again**. The bar and footer should read Server unavailable, and recording that is already running should continue. Restart the API and check again.
6. Repeat steps 1 and 2 at 200% zoom on the 900 × 640 window, which yields the compact layout, and with reduced motion enabled, where the disclosure chevrons and hover changes do not animate.
7. Sign in as account A, open a project, sign out, sign in as account B, and confirm that only B's projects appear. Let a short session expire on the meeting room and confirm the return to sign-in.

## Remaining limitations

- Visual evidence, the Electron smoke, `npm run test:db`, Windows and screen-reader passes are outstanding. The shell must not be described as visually verified until they run.
- No URL routing or history: Back and Forward shortcuts are not implemented and are not advertised.
- The project switcher is the project list. A quick switcher needs a design decision and is not included.
- Returning to a list focuses the page title, not the row you opened.
