# TraceMate desktop design system

FE-02 implements the [semantic tokens](../../apps/desktop/src/renderer/styles/tokens.css), [component styles](../../apps/desktop/src/renderer/styles/primitives.css) and [React primitives](../../apps/desktop/src/renderer/ui/index.ts). FE-03 puts the signed-in pages inside the [application shell](FE-03-SHELL.md) and points every legacy color in [the application stylesheet](../../apps/desktop/src/renderer/styles/app.css) to these tokens. FE-04 rebuilds sign-in, registration and session restore from the primitives ([authentication record](FE-04-AUTHENTICATION.md)). The page contents still use that stylesheet's layout. Adopt the primitives inside the pages one flow at a time through the [redesign plan](AUDIT.md#redesign-order).

[FE-05](FE-05-PROJECTS-MEMBERS.md) applies this system to projects, meetings, the roster and the owner settings form. The vocabulary textarea shares the native field surface, focus ring and error treatment.

[FE-06](FE-06-MEETINGS-CONSENT.md) adds the meeting state line, the scheduling and lifecycle dialogs and the meeting room's numbered steps: Join, Recording consent and Local recording. A step marker is decorative. The ordered list gives the position, each step has its own heading, and `aria-current="step"` marks the next action. Focus moves to the following step's heading when a completing control unmounts. Live regions exist before their message and take no space while empty.

## Product direction

TraceMate should feel calm before a meeting, explicit during capture, and easy to read during review. Before a meeting, make the next action and its context easy to find. During capture, keep the local microphone state and the reason for any interruption visible. During review, give meeting evidence and its provenance a clear reading order.

Borrow Linear's disciplined alignment and useful density, Raycast's keyboard ergonomics and predictable focus, and Granola's quiet meeting context and readable notes. Use TraceMate's own palette, typography, layouts, wording and assets. A recurring TraceMate pattern is a compact meeting-state line with a plain-language state, an associated time and, where applicable, its next action. It should read consistently in a meeting row and in its detail view. [Linear](https://linear.app/), [Raycast](https://www.raycast.com/) and [Granola](https://www.granola.ai/)

## Semantic tokens

The renderer loads the dark semantic palette. Component styles map tokens to interactive states. Use text and, where helpful, an icon alongside state color. A future light theme needs its own complete token mapping and contrast review.

| Token                | Value     | Use                                          |
| -------------------- | --------- | -------------------------------------------- |
| `--surface-canvas`   | `#151817` | Main work area                               |
| `--surface-panel`    | `#1C211F` | Navigation and grouped regions               |
| `--surface-inset`    | `#131614` | Input and inset reading areas                |
| `--surface-raised`   | `#252B28` | Popovers and hovered neutral controls        |
| `--surface-selected` | `#263D35` | Selected rows and controls                   |
| `--text-primary`     | `#F1F3EC` | Titles and body content                      |
| `--text-secondary`   | `#BAC4BC` | Supporting copy and values                   |
| `--text-muted`       | `#98A69D` | Timestamps and supporting metadata           |
| `--border-subtle`    | `#343E38` | Dividers and decorative boundaries           |
| `--border-control`   | `#69796F` | Boundaries needed to identify controls       |
| `--action-primary`   | `#93D8C3` | Primary fill, links and selection emphasis   |
| `--action-hover`     | `#AFE8D6` | Primary hover                                |
| `--action-pressed`   | `#79C9B1` | Primary pressed                              |
| `--text-on-action`   | `#10211B` | Text on primary fills                        |
| `--focus-ring`       | `#BAE8DC` | Keyboard focus, with a 2 px gap where needed |
| `--status-success`   | `#A7CE86` | Confirmed success                            |
| `--status-warning`   | `#E8BD79` | Attention, degraded service or interruption  |
| `--status-danger`    | `#F2A9A0` | Failure and destructive actions              |
| `--status-recording` | `#FF9386` | Verified active local capture only           |

Reference contrast ratios for opaque pairs are 14.59:1 for primary text on panel, 5.69:1 for muted text on raised, 3.14:1 for control border on raised, and 10.24:1 for text on the primary fill. Check the actual composited colors for each component, including overlays and alternate states. Give controls a border or fill with sufficient contrast when their boundary conveys meaning.

Controls use `--control-height` (36 px) and `--control-compact` (32 px). Focus uses `--focus-width` and `--focus-offset` (2 px each). Disabled controls use the inset surface and muted text. `--surface-scrim` and `--shadow-overlay` are reserved for floating UI. State changes use `--motion-fast` (120 ms) and `--motion-ease`. The busy spinner uses `--motion-spin` and remains visible without animation under reduced motion.

## Type, spacing and density

Use `system-ui, "Segoe UI", sans-serif` with platform fallback for Arabic. The native text feel and glyph coverage are intentional. Verify Arabic and English titles in the same list. Use logical CSS properties, consider `dir="auto"` for user-authored titles and isolate embedded timestamps or Latin identifiers where needed. When a single line of user-authored text is truncated with an ellipsis, put `dir="auto"` on the truncating element itself and keep the text directly inside it. `dir="auto"` skips text in a nested `<bdi>` or `[dir]` element, so the box would stay LTR and clip the beginning of an Arabic-first title ([FE-03](FE-03-SHELL.md#fourth-session-electron-verification)). Set text in `rem`, preserve zoom, and use tabular numerals for timers and aligned time columns.

| Role                           | Size / line height | Weight  |
| ------------------------------ | ------------------ | ------- |
| Window or page title           | 24 / 30 px         | 650–700 |
| Section title                  | 18 / 24 px         | 600–650 |
| Body and fields                | 14 / 21 px         | 400     |
| Control labels and item titles | 14 / 20 px         | 600     |
| Supporting metadata            | 12 / 16 px         | 400–500 |

Use sentence case for headings, metadata and state labels. Use a 4, 8, 12, 16, 24, 32 and 48 px spacing scale (`--space-1` through `--space-7`). Start with 8 px within a control group, 12–16 px inside rows and forms, 24 px between sections and 24–32 px around a workspace at normal width. Use 16 px minimum outer gutters at compact widths. For long reading areas, aim for roughly 60–72 characters per line where the window permits.

Use 6 px radii on controls, 10 px on grouped surfaces and 12 px on overlays. Prefer one clear divider or a surface change at a boundary. Reserve subtle shadows for floating layers. Keep editable and scrollable content usable at the current 360 × 440 window minimum as well as the default 900 × 640 outer window. Measure content bounds separately because the native title bar varies. Collapse secondary regions before compressing the main task or introducing sideways scrolling.

## Components and interactions

| Pattern                | Standard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shell and navigation   | Retain native window controls. Keep project scope and the current screen discoverable. Use left-aligned workspace content and a stable place for account actions. Keep sign-in focused on one readable form outside the shell ([FE-04](FE-04-AUTHENTICATION.md)). The [FE-03 shell](FE-03-SHELL.md) uses a 240 px sidebar that becomes a top bar with a Navigation disclosure below 720 CSS px. It marks the current item with `aria-current="page"`, shows breadcrumbs above one `PageHeader` per page, and moves focus to the page title on navigation. List only destinations that work. Leaving an active recording needs the guard described in that record.                                                                   |
| Buttons and links      | Use native buttons for actions and links for navigation to a destination. Choose one normal primary action per task group. Use action verbs. Derive hover, focus, pressed, busy and disabled states from the same component. Give pointer targets a minimum 24 × 24 CSS px or WCAG-compliant spacing. Aim for 32–36 px controls and 40 px decision actions where space permits.                                                                                                                                                                                                                                                                                                                                                     |
| Forms                  | Use persistent labels and the correct input type and autocomplete. Associate specific help and errors with their fields. Keep values on recoverable failures where safe. Give a local retry or next step and keep form submission predictable with Enter.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Lists and empty states | Establish a shared alignment for name, metadata, state and action. Use rows for peers and cards for independent groups. Keep the selected row identifiable. Pair empty copy with the action appropriate to the user's capability or a clear way forward.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Status and feedback    | Distinguish loading, empty, unavailable, access denied, stale and success states. Put blocking errors next to the affected action. Health reachability and availability of a specific task are separate claims. Announce actionable async changes once and avoid flooding assistive technology with timer ticks.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Consent and capture    | Show the exact recording notice and preserve access to the complete wording. Present grant and decline as equally legible, unselected choices. Keep meeting live, recording consent, local capture and upload separate. A live badge alone cannot imply capture. Show explicit text for recording, paused and unavailable when those behaviors exist. Preserve consent, manual inhibit and Smart Mute semantics in any redesign. List each mute check with its state in words and a short reason. Wrap observed button text in `<bdi dir="auto">` so Arabic and English labels keep their own direction, keep a trailing shortcut hint on one line, and say the text stays on this computer. Pairing actions never display a token. |
| Dialogs and overlays   | Use dialogs for work that needs a local context or confirmation. Give them accessible names, deliberate initial focus and return focus to the trigger. Esc dismisses where safe. Avoid global shortcuts for irreversible or consent actions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Use purposeful transitions of roughly 100–180 ms for state or layout feedback. Honor `prefers-reduced-motion` and keep state apparent with motion disabled. Show shortcut hints only where the shortcut is implemented. Respect macOS and Windows conventions and preserve editable text shortcuts and IME composition.

## React primitives

| Components                                               | Use                                                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Button`, `IconButton`                                   | Native controls with primary, secondary, ghost and danger variants. Set `type="submit"` for forms. A loading button keeps focus and suppresses activation while exposing busy and disabled states. Set native `disabled` for unavailable controls. Give every `IconButton` a visible-context-appropriate `label`.                                                 |
| `Input`, `Select`, `Label`, `FormField`, `Checkbox`      | Native form controls. Pass the props supplied by `FormField` to its input or select to associate the label, required flag, help and error. `Checkbox` makes its visible label clickable. Validate values and guard repeated form submissions in the owning form.                                                                                                  |
| `StatusIndicator`, `Badge`                               | Both show the state in words. Use `announce` on a status that changes and needs to be spoken. A badge labels static content. Reserve the recording tone for verified capture, with a synthetic example in the showcase.                                                                                                                                           |
| `Dialog`, `Tooltip`                                      | `Dialog` synchronizes React state with the native modal. It focuses the close button by default, accepts an initial-focus ref, and returns focus after dismissal. `Tooltip` provides supplementary text on hover and focus, dismisses with Escape, and supplies `aria-describedby` to the trigger. Keep actions and essential instructions in the page or dialog. |
| `PageHeader`, `EmptyState`, `ErrorState`, `LoadingState` | Page-level heading and actions, empty guidance, error announcement with separate recovery action, and polite loading feedback. Keep titles and messages specific to the current task. The `PageHeader` heading has `tabIndex=-1`, so the shell can move focus to it.                                                                                              |

The [local icon set](../../apps/desktop/src/renderer/ui/Icon.tsx) uses 24-unit line glyphs with a consistent stroke, sized at 16 px and drawn in `currentColor`. The small set covers the implemented controls without an icon library. FE-03 adds `menu`, `projects`, `calendar`, `user` and `chevron-down` for the shell. FE-04 adds `alert`, `eye` and `eye-off` for sign-in. Icons are decorative to assistive technology. Buttons supply names through text or an accessible label.

## Development showcase

Run the desktop in development with `VITE_TRACEMATE_SHOWCASE=1`:

```sh
VITE_TRACEMATE_SHOWCASE=1 npm run dev -w @tracemate/desktop
```

```powershell
$env:VITE_TRACEMATE_SHOWCASE = '1'
npm run dev -w @tracemate/desktop
Remove-Item Env:VITE_TRACEMATE_SHOWCASE
```

The showcase uses synthetic meeting data and local component state. It needs no account or server connection. The normal dev command opens TraceMate. Vite excludes the showcase module from production builds. [Verification and captures](FE-02-VERIFICATION.md)

## Accessibility acceptance

Target applicable WCAG 2.2 AA criteria for the Electron renderer. Check at least 4.5:1 for normal text and 3:1 for large text and meaningful non-text boundaries. Use visible focus, keyboard-operable controls, meaningful labels and status text, a sensible heading and focus order, and recovery when content changes. Verify keyboard-only use, long labels, 200% zoom and reduced motion. Exercise the affected flow with VoiceOver or NVDA when semantics, focus, or announcements change. Record which checks and OS actually ran. [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
