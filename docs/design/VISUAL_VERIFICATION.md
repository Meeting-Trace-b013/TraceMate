# Visual verification in Electron

Use this review for visible renderer changes. Existing automated tests cover contracts and behavior. Screenshots establish visual evidence, and keyboard or assistive technology checks establish interaction evidence.

## Capture the baseline and candidate

1. Run a local development stack. Follow [Install and run](../../README.md#install-and-run), ensure `.env` points to local services, and use `npm run infra:up` and `npm run db:migrate`. Run `npm run dev` for iteration. For comparable release-like captures, use `npm run build` and `npm run start:desktop` with a local API from `npm run dev:api`. Repeat on the base and candidate revisions with the same settings.
2. Use a disposable account, project and meetings with synthetic labels. To reproduce the baseline flow, sign in as a new user for the empty projects state, create **Fieldwork Studio** and **تجربة البحث الميداني**, then populate one project with scheduled, live and ended meetings using the [meeting API](../api/openapi.yaml). Open the live meeting with **Join** and capture the recording notice, conference app choice and action area. Follow the corresponding [desktop sign-in and join manual check](../TEST_STRATEGY.md#desktop-sign-in-and-join-manual-check) when verifying changes to those interactions.
3. Capture the actual running Electron window using your OS screenshot tool (macOS Shift–Command–4 then Space, Windows Snipping Tool window mode) or an Electron renderer capture through an isolated local devtools session. Use window captures when review includes title bars or OS chrome. Record outer window and viewport sizes separately. Capture the default 900 × 640 window, the 360 × 440 minimum or smallest supported viewport, and a larger workspace size when layout changes. Mark any viewport emulation as such. Use PNG. Keep full viewport captures and add a scrolled frame when the action or error is below the fold.
4. Compare before and after side by side using the same fixture and window size. Inspect typography, visual hierarchy, alignment, wrapping, contrast, focus and scroll reach. Exercise the changed flow with keyboard only and check 200% zoom and reduced motion. Capture relevant loading, empty, error, permission and decision states. For native window or platform changes, record macOS and Windows separately. Include a screen reader pass when focus, semantics or announcements change.
5. Attach the evidence in the PR. Record commit, OS, theme, Electron content viewport, window size if captured, scale or zoom, fixture and state. Link images beside the finding and note any blocked or omitted checks with the reason. Keep routine images in PR artifacts and use source control for stable design baselines such as this [baseline](AUDIT.md#baseline-evidence). Check the full image for real addresses, tokens, audio, transcript text and names before sharing.

## Review record

| Surface / state                           | Before / after PNG  | OS / viewport / scale          | Keyboard, accessibility and outcome                                 |
| ----------------------------------------- | ------------------- | ------------------------------ | ------------------------------------------------------------------- |
| Example: meeting list with a live meeting | PR attachment links | macOS, 900 × 608 content, 100% | Live meeting and Join visible, Tab reaches Join, Enter opens notice |

A screenshot review completes when a reviewer can trace each visible change to captured evidence and see what was exercised. Record an unavailable capture explicitly with the blocker and reproduction steps. Mockups or a standalone browser preview can support design exploration. Electron evidence is required to claim the application itself was visually verified.
