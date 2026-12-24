# FE-09 · Light workspace

**Branch** `feature/fe-09-light-workspace` from `dev` at `52d4acf` · 24 December 2026 · Implemented and checked in Chromium with synthetic data. **Desktop tier: renderer visual. The built Electron app has not been checked on Windows or macOS.** Screen-reader passes have not run.

## Scope

FE-09 carries the [FE-08](FE-08-SIGN-IN.md) look into every signed-in page and restyles the sidebar and the tables in the policy reader. The change is visual. The pages keep their content, copy, validation, roles, requests, focus moves and recording behavior. Main, preload, IPC, the contracts, the API and the [legal texts](../legal/README.md) are unchanged, and no package was added.

The design came from standalone mockups, which are not part of the repository. They showed a **Pause** button on the recorder. It was not built: a participant has only **Privacy stop**, **Record again** and **Try again** ([FR-040](../requirements/SRS.md#fr-040)).

## What changed

| Area                       | Before                                                                               | FE-09                                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Palette and typeface       | Dark tokens and the system typeface after sign-in.                                   | The FE-08 light mapping and Figtree for the whole app, in [`tokens.css`](../../apps/desktop/src/renderer/styles/tokens.css). `:root:has(.auth-screen)` is removed.                                |
| Sidebar                    | A 240 px panel with a filled current item.                                           | A dark floating panel, 276 px wide (252 px up to a 1024 px window). A white tab slides to the open page and joins a white strip through two inward curves.                                        |
| Closed sidebar             | None.                                                                                | A button closes the sidebar to a 68 px column of icons. The icon nearest the pointer grows and shows its name. Names stay in the accessibility tree. The choice lasts until sign-out.             |
| Page strip                 | None.                                                                                | The page's main actions as icons, a way back, and the page's name. It repeats what the page header and breadcrumbs offer, so it is hidden when the sidebar is closed and in a compact window.     |
| Page header                | A title and actions.                                                                 | The same, with a flat line below that ripples once when the page opens.                                                                                                                           |
| Controls                   | 36 px, 6 px radii.                                                                   | 40 px, with 12 px radii on buttons and 14 px on fields. Neutral buttons are filled rather than outlined.                                                                                          |
| Notices, console and cards | A colored bar on the leading edge.                                                   | A tint for notices and no bar on the recorder console, review cards or overdue tasks. The words, badges and dots that carried the state are unchanged.                                            |
| Recorder                   | The input level meter.                                                               | The same meter, with a line above it while capture is verified.                                                                                                                                   |
| Policy tables              | A border around every cell, in a 448 px reader. The font size used an invalid value. | One rounded table with a quiet heading row and a rule between rows, at 13 px. The reader widens to 736 px when its text has a table. A narrow window still scrolls the table, which is focusable. |

## The sliding tab

[`NavSlider`](../../apps/desktop/src/renderer/shell/NavSlider.tsx) draws the rows twice. The first copy is the real navigation. The second is dark text inside the tab, hidden from assistive technology and without any control. The tab covers the first copy and moves over a still second copy, so each label changes color exactly at its edge. The leading edge takes 320 ms and the other 500 ms, so the tab stretches on its way.

The tab follows the row marked `aria-current="page"`. It never decides what is open, and it covers no pointer target. In a short window the navigation scrolls to keep the open row in view. In forced colors the tab is removed and the open row is outlined.

The strip is filled by [`PageStrip`](../../apps/desktop/src/renderer/shell/PageStrip.tsx) through a portal, so its buttons call the same functions as the page's own. Its way back goes through the shell's guarded navigation, so it cannot stop a recording.

## The line

[`WaveLine`](../../apps/desktop/src/renderer/ui/WaveLine.tsx) shares its geometry with the sign-in line through [`voice-path.ts`](../../apps/desktop/src/renderer/ui/voice-path.ts). It is decoration, with `aria-hidden="true"`.

- **Under a page title** it ripples for about a second when the page opens, then rests and requests no more frames. It means nothing about recording.
- **In the recorder** it shows only while main reports capture, the microphone is live and no device change is running. Its height is the reading of the input level meter below it, so silence is flat. It opens no microphone and reads no audio of its own.
- **Reduced motion** keeps both flat.

## Contrast

The light mapping's ratios are in [FE-08](FE-08-SIGN-IN.md#light-mapping-and-contrast). The new pairs, computed from the tokens:

| Pair                                                | Ratio                  |
| --------------------------------------------------- | ---------------------- |
| Sidebar text on the sidebar, and on its hovered row | 11.95:1, 9.71:1        |
| Sidebar supporting text on the sidebar              | 8.49:1                 |
| Ink on the review count                             | 6.78:1                 |
| Secondary text on the warning tint                  | 6.57:1                 |
| Warning, danger and success text on their tints     | 5.75:1, 6.06:1, 5.44:1 |
| Link color on the raised surface                    | 5.81:1                 |

[A test](../../apps/desktop/tests/design-contrast.test.ts) checks them against the WCAG 2.2 AA minimums.

## Verification

Environment: Linux, Node 24, Chromium through Playwright. The production renderer bundle ran against a fake preload bridge with invented data and Chromium's fake microphone. This shows the real renderer code and styles. It does not show Electron, main, the API or a real recording.

| Check                                                                  | Result                                                                                                                                                                                     |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Scripted Chromium pass                                                 | 31 of 31 passed. See below.                                                                                                                                                                |
| [Shell regressions](../../apps/desktop/tests/workspace-shell.test.tsx) | Passed, with three FE-09 tests.                                                                                                                                                            |
| [Line tests](../../apps/desktop/tests/wave-line.test.tsx) (new)        | 3 passed.                                                                                                                                                                                  |
| Baseline                                                               | On Linux, `npm test` gave 2,213 passed and 20 skipped with no failures. Type checking, lint and the format check passed. `test:package`, `test:db` and the acceptance runner were not run. |
| Electron on Windows and macOS                                          | **Not run.**                                                                                                                                                                               |
| VoiceOver, NVDA                                                        | **Not run.**                                                                                                                                                                               |

One assertion changed. The [upload status test](../../apps/desktop/tests/upload-status-panel.test.tsx) looked for `border-inline-start` as proof of logical CSS. That bar is gone, so it now looks for `margin-block`. Its check that no physical direction appears is unchanged.

The Chromium pass covered:

- **Sizes.** 1280 × 760, 900 × 608, 887 × 578, 720 × 578, 719 × 578, 450 × 304 (the 200% zoom viewport) and 360 × 408. Meetings, Tasks, Review, Members, Settings and the live meeting room had no sideways scroll at any of them. The tab lined up with its row within one pixel.
- **Keyboard.** Tab reaches each row, Enter opens it with focus on the page title, and nothing in the hidden copy takes focus.
- **Recording.** The line appears during capture and goes after **Privacy stop**, which offers **Record again**. The strip's way back opens "Recording is still on".
- **Reduced motion.** The tab is in place at once and the line is flat.
- **Console.** No page errors or content policy errors.

**Captures**, from Chromium with invented data, in [`baseline/fe-09/`](baseline/fe-09/): [projects](baseline/fe-09/projects-1280x760.png), [tasks](baseline/fe-09/tasks-1280x760.png), [review](baseline/fe-09/review-1280x760.png), [closed sidebar](baseline/fe-09/sidebar-closed-1280x760.png), [recording, default window](baseline/fe-09/meeting-room-recording-887x578.png), [meeting room, compact](baseline/fe-09/meeting-room-360x408.png), [navigation, compact](baseline/fe-09/navigation-360x408.png) and [policy table](baseline/fe-09/policy-table-1280x760.png).

## Reproduce in Electron

Follow the [visual verification workflow](VISUAL_VERIFICATION.md) and the [FE-03 steps](FE-03-SHELL.md#reproduce-in-electron), then also:

1. Sign in. The workspace is light with the Figtree typeface, and stays light after sign-out.
2. Open each page from the sidebar. The tab slides, and the strip shows that page's actions. Close and open the sidebar.
3. Record in a live meeting. The line follows your voice and is flat when you are silent. Mute, and confirm the pause removes it. Choose the strip's **All meetings**, and confirm the dialog keeps recording.
4. In **Create an account**, choose **Read** beside the Privacy Policy, and scroll its table at 360 × 440.
5. Turn reduced motion on and repeat step 2.

## Remaining limitations

- Electron evidence on Windows and macOS and screen-reader passes are outstanding.
- The sidebar's open or closed state is not saved between sessions.
- Page strip buttons repeat header buttons, so a keyboard user passes both. The strip comes after the navigation in the Tab order.
- The legacy hover rule named in [FE-08](FE-08-SIGN-IN.md#remaining-limitations) still applies to busy and disabled buttons.
