# FE-08 · One-line sign-in

**Branch** `feature/fe-08-sign-in-one-line` from `dev` at `9a2dea4` · 24 December 2026 · Implemented and verified in Electron on Windows 11. **Desktop tier: renderer visual.** macOS Electron verification is **Deferred**. Screen-reader passes have not run.

> **Superseded in part ([FE-09](FE-09-WORKSPACE.md), 2026-12-24).** The sign-in screens keep this design. What no longer holds is every statement that the workspace stays dark with the system typeface. FE-09 makes this light mapping and Figtree the default for the whole app, in `tokens.css`, so `:root:has(.auth-screen)` is gone, the workspace stays light after sign-in, and the policy reader opens on the canvas surface with restyled tables. The line's geometry moved to `ui/voice-path.ts`. The Electron results below describe the app before FE-09.

## Scope

FE-08 restyles the screens a person sees before the workspace, which [FE-04](FE-04-AUTHENTICATION.md) built: sign-in, registration, session restore, sign-out and the agreement prompt. The maintainer chose the "one line" design on 24 December 2026, from design options reviewed as standalone mockups. The mockups are not part of the repository.

The change is visual only. The fields, labels, help, messages, buttons, focus moves, validation and the order of controls stay as FE-04 and FEAT-01 left them. The [auth controller](../../apps/desktop/src/renderer/auth/auth-controller.ts), the preload bridge, IPC, the main-process account service and session vault, and the API contracts are unchanged. The renderer still never receives the session token ([ADR 017](../decisions/017-desktop-sessions.md)). The signed-in workspace keeps the dark palette and the system typeface.

## What changed

| Area                    | FE-04                                                                                                       | FE-08                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Palette                 | The dark semantic tokens.                                                                                   | A light mapping of the same tokens, applied with `:root:has(.auth-screen)` while an account screen shows. The window background, scrollbars, the policy reader dialog and every primitive follow it. The workspace keeps the dark mapping in [`tokens.css`](../../apps/desktop/src/renderer/styles/tokens.css).                                                                                                  |
| Typeface                | `system-ui`.                                                                                                | [Figtree](https://github.com/erikdkennedy/figtree) 5.3.1, bundled with the app: the upright variable font (weights 300 to 900) in its Latin and Latin Extended subsets, 30 KB together, under the SIL Open Font License 1.1 ([licence](../../apps/desktop/src/renderer/assets/fonts/OFL.txt)). Arabic and any other script fall back to `system-ui`. A subset loads only when a character in its range is shown. |
| Layout                  | A 28 px brand mark and wordmark above a 360 px column. A divider separates the form from the server footer. | The wordmark alone at the top left, with the DEV badge in development builds. A decorative line runs across the whole window under it. Below it, one centred column, at most 360 px wide, with no card and no divider. The server footer sits at the bottom of the column.                                                                                                                                       |
| Hierarchy               | A 24 / 30 px title, aligned to the start.                                                                   | A centred 34 / 42 px title at weight 600 and a 16 / 22 px lead.                                                                                                                                                                                                                                                                                                                                                  |
| Fields and buttons      | 36 px controls with 6 px radii.                                                                             | 52 px fields with 16 px text, a 54 px submit button and 14 px radii. The password toggle is centred inside its field, with a 20 px eye.                                                                                                                                                                                                                                                                          |
| Primary action          | The action fill.                                                                                            | An ink fill (`--text-primary`) with white text. Hover turns it to the action blue and pressing to a darker blue. The busy, disabled and focus states are the shared `Button` states.                                                                                                                                                                                                                             |
| Form errors             | A tinted alert with an icon above the button.                                                               | Centred danger text directly under the button, with no box or icon. It is still one `role="alert"` with the same `id`, and the form still names it in `aria-describedby`.                                                                                                                                                                                                                                        |
| Short and narrow window | The same sizes.                                                                                             | Under 736 px of height (46 rem) the line band shrinks from 160 to 60 px, fields to 48 px, the button to 50 px and the title to 30 px, so the default window fits without scrolling. Under 544 px of height (34 rem) or 480 px of width (30 rem) the band is 48 px, fields 44 px, the button 46 px and the title 28 px.                                                                                           |
| Restore and signing out | A `LoadingState` under the brand.                                                                           | The same status, centred in the column under the line.                                                                                                                                                                                                                                                                                                                                                           |
| Agreement prompt        | The FE-04 frame.                                                                                            | The light page and wordmark, without the line.                                                                                                                                                                                                                                                                                                                                                                   |

The renderer content security policy gains `font-src 'self'` for the bundled files. Everything else in it is unchanged, including `default-src 'none'` and `connect-src 'none'`. No package was added.

### The line

[`AuthLine`](../../apps/desktop/src/renderer/auth/AuthLine.tsx) draws four blue voices and one rose voice as SVG paths that swing around the middle of the window and run flat to both edges. It is decoration only: `aria-hidden="true"`, `focusable="false"`, no text and `pointer-events: none`.

- **It is not a level meter.** It never touches the microphone or any audio. It has no media access and is computed only from time, the window width and two input events. A test asserts that `getUserMedia` is never called. The line shows only on account screens, where no session exists and capture cannot run, so it cannot be mistaken for the recording state.
- **It reacts to typing.** Text entered in any field makes it livelier for a moment. While a password field has focus, it quietens to about 30% of its swing.
- **Motion.** It redraws through `requestAnimationFrame`, at most about 30 times a second, and stops when the account screen unmounts. With `prefers-reduced-motion: reduce` it is drawn once and only changes, without animation, when focus enters or leaves a password field.

### Light mapping and contrast

| Token                | Value     |
| -------------------- | --------- |
| `--surface-canvas`   | `#FFFFFF` |
| `--surface-panel`    | `#F6F8FA` |
| `--surface-inset`    | `#FFFFFF` |
| `--surface-raised`   | `#EEF1F5` |
| `--surface-selected` | `#E1E9F3` |
| `--text-primary`     | `#1F2733` |
| `--text-secondary`   | `#4D5866` |
| `--text-muted`       | `#5B6573` |
| `--border-subtle`    | `#DDE2E8` |
| `--border-control`   | `#7F8895` |
| `--action-primary`   | `#2F5F95` |
| `--action-hover`     | `#1B3D63` |
| `--action-pressed`   | `#173352` |
| `--text-on-action`   | `#FFFFFF` |
| `--focus-ring`       | `#2F5F95` |
| `--status-success`   | `#26704A` |
| `--status-warning`   | `#8A5300` |
| `--status-danger`    | `#A33327` |
| `--status-recording` | `#B3261E` |

Ratios computed from the tokens:

- **Text.** Primary text is 15.04:1 on the canvas and 13.28:1 on the raised surface. Secondary text is 7.23:1 on the canvas. Muted text is 5.91:1 on the canvas and 5.22:1 on the raised surface. The link and focus ring are 6.58:1 on the canvas.
- **Status.** Success is 6.00:1, warning 6.33:1 and danger 6.86:1 on the canvas. Each is at least 4.90:1 on every light surface.
- **Buttons.** White on the ink submit fill is 15.04:1, on its hover fill 6.58:1 and on its pressed fill 11.09:1.
- **Boundaries.** The control border is 3.58:1 on the canvas and 3.37:1 on the panel, where controls sit.

The Electron pass measured the same values on the composited page.

## Guarantees kept

- **Behavior.** The [sign-in regressions](../../apps/desktop/tests/sign-in-page.test.tsx) and the other renderer suites pass with no assertion removed or weakened. FE-08 adds checks that the form error follows the submit button and that the auth header shows no brand mark.
- **Privacy and security.** Credentials still go only through `window.traceMate.signIn` and `register`. The line has no access to audio. The content security policy only gains a font source for the app's own files ([policy test](../../apps/desktop/tests/renderer-csp.test.ts)).
- **Session isolation.** The workspace is still keyed by session generation, and the light mapping applies only while `.auth-screen` is in the document. The Electron pass confirmed the workspace is dark with the system typeface after registration, and light again after sign-out.

## Verification

Environment: Windows 11 Home (build 26300), 125% display scale, Node 24.22.3, npm 11.19.1, Docker 29.10.1, Electron 45.6.0. The window sizes below are content sizes. The default 900 × 640 window has 887 × 578 of content on this machine.

| Check                                                                  | Result                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Line tests](../../apps/desktop/tests/auth-line.test.tsx) (new)        | 8 passed: the path, span and loudness functions, hidden from assistive technology, placement between the brand and the form, reduced motion with the password hush, the animation stopping when the workspace opens, restore, and no microphone access. |
| [Policy test](../../apps/desktop/tests/renderer-csp.test.ts) (new)     | Passed: `font-src 'self'` with `default-src 'none'`, `connect-src 'none'` and `form-action 'none'`.                                                                                                                                                     |
| [Sign-in regressions](../../apps/desktop/tests/sign-in-page.test.tsx)  | 19 passed, with the two FE-08 assertions.                                                                                                                                                                                                               |
| Electron visual and interaction pass                                   | **Passed**, 32 of 32 scripted checks, and 15 of 15 with reduced motion. See below.                                                                                                                                                                      |
| Baseline, `test:package` and the acceptance runner's Electron UI check | Recorded in the pull request's **Local verification** comment for its head commit.                                                                                                                                                                      |
| macOS Electron checks                                                  | **Deferred.** See [Deferred verification](#deferred-verification).                                                                                                                                                                                      |
| VoiceOver, NVDA                                                        | **Not run.**                                                                                                                                                                                                                                            |

### Electron pass

A script drove the built app through its loopback-only DevTools ports against a disposable stack from `scripts/acceptance/server.mjs`, with synthetic `example.test` accounts and an isolated profile. It resized the real `BrowserWindow` and set zoom with `webContents.setZoomFactor`. It made the server unavailable by pausing the API container, and revoked a session with `npm run auth:reset-password`.

| State                      | Result                                                                                                                                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typeface and policy        | Chromium reports the title drawn with the bundled Figtree. The log has no content-policy or font errors.                                                                                                                   |
| Default, 887 × 578         | No scroll. Sign in ends at 406 px, the footer at 562 px. With both field errors shown, everything still fits.                                                                                                              |
| 1280 × 760 and 900 × 608   | No scroll. Sign in ends at 596 px and 406 px.                                                                                                                                                                              |
| 360 × 408                  | Sign in ends at 386 px, inside the window. The server footer needs one vertical scroll. No sideways scroll.                                                                                                                |
| Contrast                   | Composited values match the ratios above: title 15.04:1, lead 7.23:1, link 6.58:1, status 6.00:1, field border 3.58:1, submit text 15.04:1.                                                                                |
| The line                   | It moves in a visible window. A focused password field quietens it from a swing of 29.6 to 8.9 px.                                                                                                                         |
| Empty submit               | Focus on Email, both errors shown. Typing an email clears only its error.                                                                                                                                                  |
| Keyboard order             | Email, Password, Show password, Sign in, Create an account, Check again. Space on Show password shows the text with `aria-pressed="true"`. Enter in the password field signs in.                                           |
| Invalid credentials        | The message appears under Sign in. The email is kept, and the password is cleared, hidden and focused.                                                                                                                     |
| Loading                    | "Signing in…", `aria-busy="true"`, `aria-disabled="true"`, focus kept on the button, fields read-only.                                                                                                                     |
| Server unavailable         | The message appears under Sign in, the footer reads **Server unavailable**, and focus returns to Sign in. No sideways scroll at 360 × 408.                                                                                 |
| Registration               | Focus moves to "Create your account". The three agreements are unticked, and the policy reader opens on the light panel surface. No sideways scroll at 360 × 408. A new account opens the dark workspace without the line. |
| Sign-out and session ended | Sign-out returns to the light screen. After a revocation, Refresh returns to sign-in with "Your session has ended. Sign in again.", which fits at 900 × 608 without scrolling.                                             |
| 200% zoom                  | 450 × 304 CSS viewport, no sideways scroll, one vertical scroll.                                                                                                                                                           |
| Reduced motion (DevTools)  | The line stays still, a focused password quietens it at once (14.3 to 4.0 px), and control transitions are 0 s.                                                                                                            |
| Session restore            | With a remembered session and the API paused, "Checking your session…" shows under the line with no form. The workspace opens after the API resumes.                                                                       |

**Captures**, from `ed96965` (the renderer is unchanged after it), in [`baseline/fe-08/`](baseline/fe-08/): [default](baseline/fe-08/normal-887x578.png), [wide](baseline/fe-08/normal-1280x760.png), [compact](baseline/fe-08/normal-360x408.png), [validation](baseline/fe-08/validation-887x578.png), [invalid credentials](baseline/fe-08/invalid-credentials-900x608.png), [loading](baseline/fe-08/loading-900x608.png), [server unavailable](baseline/fe-08/server-unavailable-900x608.png), [registration, compact](baseline/fe-08/create-account-360x408.png), [restoring](baseline/fe-08/restoring-900x608.png), [session ended](baseline/fe-08/session-ended-900x608.png), [200% zoom](baseline/fe-08/zoom-200-900x608.png) and [reduced motion](baseline/fe-08/reduced-motion-887x578.png). They are renderer captures at 125% scale, without the window frame. The pointer rests on the last control the script clicked, so Sign in shows its hover fill in the invalid-credentials and server-unavailable captures. The [FE-04 captures](FE-04-AUTHENTICATION.md#electron-pass) show the previous design.

### Deferred verification

- macOS: the Electron steps under [Reproduce in Electron](#reproduce-in-electron), on macOS. They check that Figtree renders under the macOS font stack and that the default window, 900 × 608 of content there, fits.
- Hosted CI (**TraceMate CI**) on the merged commit, when the Actions quota returns.
- VoiceOver and NVDA passes over sign-in, an error and registration. The announcements and focus moves are unchanged from FE-04, but the error now follows the button.

## Reproduce in Electron

Follow the [visual verification workflow](VISUAL_VERIFICATION.md) and the [FE-04 steps](FE-04-AUTHENTICATION.md#reproduce-in-electron), then also:

1. Confirm the sign-in screen is light with the Figtree title, and that the workspace is dark with the system typeface after signing in.
2. In the default window, submit the empty form. Both errors and Sign in fit without scrolling.
3. Focus the password field. The line quietens. Type in Email, and it becomes livelier.
4. With reduced motion on, the line is still and only changes when the password field gains or loses focus.
5. Open **Create an account**, then **Read** on an agreement. The reader uses the light surfaces.

## Remaining limitations

- The bundled typeface covers Latin scripts only. Arabic text on these screens uses the system typeface. All the copy on these screens is English today.
- A hovered busy or disabled button takes the raised surface from a legacy rule in `app.css`, `button:hover:not(:disabled)`, in both the light and dark mappings. This predates FE-08 and is left for a separate fix.
- Reduced motion was emulated through DevTools, not set in Windows settings.
- macOS evidence and screen-reader passes are outstanding (see [Deferred verification](#deferred-verification)).
