# ADR 026 · Browser extension prototype and local link for Google Meet

**Status** Implemented for Task 2.15 on 2026-12-10 as a prototype for one web meeting app, Google Meet in Chrome and Edge. The transport, the link checks and the reading rules below are implementation choices within the accepted [ADR 002](002-mute-observations.md) and [ADR 003](003-unknown-mute.md). The rules under [Proposed details](#proposed-details-accepted-2026-12-23) were accepted as implemented on 2026-12-23. Production hardening is handed to Task 3.10. [FR-023](../requirements/SRS.md#fr-023), [FR-024](../requirements/SRS.md#fr-024), [FR-025](../requirements/SRS.md#fr-025), [NFR-001](../requirements/SRS.md#nfr-001) and [NFR-003](../requirements/SRS.md#nfr-003) apply. The functional source is [Features, pp. 4–6](../requirements/TraceMate-Features-2026-11-30.pdf#page=4) (Smart Mute, the Chrome and Edge extension and its local channel).

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

> **Superseded in part (DOC-23, 2026-12-26).** Strict, the Task 2.14 override and the mode choice are removed ([ADR 042](042-default-mute-only.md)): an unknown Meet check keeps recording and is disclosed. The pairing code is shown in the recording panel, not on the join screen. The text below records the decision as delivered.

## Context

A web call keeps its mute button in the browser, out of reach of the desktop app. Features asks for a Chrome and Edge extension that reads the participant's own button, recognizes Arabic and English labels, ignores host controls, shows the observed text locally, never takes screenshots and talks only to the local app over a trusted channel. The desktop already has the `MuteDetector` interface, the Default and Strict evaluator, the Task 2.14 notice and override and the SQLite pause journal. The extension has to become one more check without changing any of them.

## Decision

```
meet.google.com tab                  extension service worker            TraceMate main process
content script ── runtime message ──▶ forwarder ── POST 127.0.0.1 ──▶ ExtensionLink ─▶ tracker ─▶ detector ─▶ policy
(reads own mic toggle)               (holds the pairing token)            (checks every request)          (unchanged)
```

- **Extension** (`apps/browser-extension`). Manifest V3, Chrome and Edge 120 or later, strict TypeScript bundled to plain JavaScript with no remote code and no analytics. Permissions are `storage`, `alarms` and the host permission `http://127.0.0.1/*`. It has no `tabs`, `<all_urls>`, history, `webRequest`, `scripting` or `externally_connectable` entry and no web-accessible resources. The content script runs only on `https://meet.google.com/*` in the top frame. The service worker forwards readings. The toolbar popup shows the connection state and accepts the pairing code. The manifest `key` gives every unpacked build the ID `afjhkjapjeflbcfoeenlphbccleeloph`.
- **Desktop link** (`apps/desktop/src/main/mute/extension-link.ts`). A small `ExtensionLink` interface (`start`, `stop`, `state`, `subscribe`, `pairingCode`) hides the transport. The prototype implements it with a loopback HTTP server in Electron main.
- **Tracker and detector** (`browser-extension-detector.ts`). An app-wide tracker turns validated messages into one reading. A per-session `browser-meeting-app` detector registers next to the system microphone check, so Default, Strict, the 2.14 notice and override, the pause reason and the journal work unchanged.
- **Renderer.** The recording panel lists every check with its state, reason and, for this check, the exact button text. Meet participants also get a pairing section with the connection state and **Copy pairing code**. The token never reaches the renderer.

## Transport: loopback HTTP or Native Messaging

| Criterion                   | Loopback HTTP POST (chosen for the prototype)                                                                                    | Native Messaging                                                                                                                      |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Who can talk to it          | Any local process can connect. A browser page can send a request but is stopped by the Origin, preflight and token checks below. | Only extensions listed in the host manifest. The browser starts the host and passes the caller's origin.                              |
| Installation                | Nothing beyond the app. Works for an unpacked extension at once.                                                                 | A host manifest and registry key (Windows) or a JSON file in a browser-specific folder (macOS) per browser, written by the installer. |
| Process model               | Reaches the running app directly.                                                                                                | The browser starts a separate host process per connection. The host then still needs an IPC channel into the running Electron app.    |
| Pairing and secrets         | Needs a shared token and Origin allowlist.                                                                                       | The browser authenticates the extension ID, so no shared token is needed.                                                             |
| Failure modes               | Port conflicts, local firewalls, Private Network Access rules for web pages.                                                     | Manifest path and registry errors, browser-specific locations, antivirus blocking the host.                                           |
| Fit for a two-day prototype | Testable in Vitest over real HTTP and in a real browser without installer work.                                                  | Needs installer and packaging work that the desktop does not have yet.                                                                |

A WebSocket would add a long-lived connection without removing the token or origin checks. `externally_connectable` lets web pages message the extension, which FR-025 excludes. Loopback HTTP is the prototype choice. Native Messaging should be evaluated again in Task 3.10, when the desktop gains an installer, because it removes the shared token and the open local port. [Chrome Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) · [Edge Native Messaging](https://learn.microsoft.com/microsoft-edge/extensions/developer-guide/native-messaging)

## Link checks

The server binds `127.0.0.1` only, refuses to construct for any other host and checks each request in this order. A refusal answers with an empty body, `cache-control: no-store` and `nosniff`, closes the connection and never sends CORS headers.

| Check                                                                                         | Refusal                  |
| --------------------------------------------------------------------------------------------- | ------------------------ |
| Remote address is loopback                                                                    | 403 `remote-address`     |
| `Host` is exactly `127.0.0.1:<port>`, which stops DNS rebinding                               | 403 `host`               |
| Not a CORS preflight (`OPTIONS`), so a web page cannot get permission for a JSON request      | 403 `preflight`          |
| Path `/v1/messages`, method `POST`                                                            | 404 `path`, 405 `method` |
| `Origin` is an allowed `chrome-extension://<id>`                                              | 403 `origin`             |
| `Content-Type: application/json`                                                              | 415 `content-type`       |
| `Authorization: Bearer <token>`, compared as SHA-256 digests with `timingSafeEqual`           | 401 `token`              |
| Body at most 4,096 bytes by `Content-Length` and while streaming                              | 413 `too-large`          |
| Strict JSON schema: exact keys per kind, fixed patterns, state and detail agree, text bounded | 400 `malformed`          |
| `sentAt` within 10 s in the past and 2 s in the future, `observedAt` not after `sentAt`       | 409 `stale`              |
| Nonce not seen within the freshness window (up to 4,096 remembered)                           | 409 `replay`, 503 `busy` |

Headers are capped at 8 KiB, header and request timeouts are 5 s and at most 32 connections are open. The allowed IDs default to the development ID and can be replaced with `TRACEMATE_EXTENSION_IDS` (comma-separated). The port defaults to 47615 and can be changed with `TRACEMATE_EXTENSION_PORT` (1024–49151). Main logs only `listening`, `failed` with an error code and, when `TRACEMATE_EXTENSION_DIAGNOSTICS=1`, `rejected` with the reason and status. It never logs the token, the control text or a request body.

**Token.** Main creates 32 random bytes (43 base64url characters) on first start and keeps them in `extension-link.json` in the app's user data folder, written to a temporary file with mode 0600 and renamed into place. A missing or corrupt file is replaced. Any other read error stops the link, and the check stays unknown. The pairing code is `TM1.<port>.<token>`. **Copy pairing code** asks main to put it on the clipboard and main clears the clipboard after 60 s if the code is still there. The extension keeps it in `chrome.storage.local`, readable only by its own pages and service worker. Content scripts and web pages never see it.

**Extension side.** The service worker accepts content-script messages only from its own ID, the top frame of a tab whose origin is exactly `https://meet.google.com`, and popup messages only from its own `chrome-extension://<id>/` pages outside tabs. It sends with `credentials: 'omit'`, `cache: 'no-store'`, `redirect: 'error'` and no referrer, and reports 204 as connected, 401 as an unauthorized code, any other status as refused and a network error as unreachable. Web pages cannot message the extension at all.

## Reading Google Meet

The content script looks only at buttons. It skips hidden containers and anything inside a participant tile, dialog, menu or list, which covers other participants' controls, the People panel and host menus such as **Mute everyone**. It reads `aria-label`, then `data-tooltip`, then `title`. After normalization (Unicode NFKC, bidi marks, Arabic diacritics and tatweel removed, alef and yeh forms unified, case and spaces folded, the keyboard hint such as `(ctrl + d)` split off) a label must match the English or Arabic table exactly, and host markers are refused. Without a **Leave call** button the page is not in a call. A candidate counts only if its label names the microphone or it carries `data-is-muted`. Candidates that disagree make the reading `ambiguous`. A control without a readable state is `unreadable`. All of these are unknown, never unmuted. The selectors and labels live in one tested module, `src/meet/labels.ts`.

A `MutationObserver` limited to the relevant attributes, a 1 s poll and a 100 ms debounce produce readings. The script sends only on change, plus a 2 s heartbeat. It reads nothing else from the page and takes no screenshots. Leaving the page sends `closed`. An orphaned script (extension reloaded or removed) stops.

## Desktop semantics

| Situation                                    | Check reading and reason                                                         | Panel state                          |
| -------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------ |
| Link not running                             | Unknown: the link is not running                                                 | Browser link unavailable             |
| No valid message yet, or no message for 75 s | Unknown: the extension is not connected                                          | Extension not connected              |
| Extension says hello but no Meet tab reports | Unknown: no Google Meet tab is reporting                                         | Connected, no Meet tab               |
| Tab sends `closed` (tab closed, page left)   | Unknown: no Google Meet tab is reporting, at once                                | Connected, no Meet tab               |
| A tab is silent for 6 s without `closed`     | Unknown: Google Meet stopped reporting, the browser or extension may have closed | Not connected until the next message |
| Meet open, not in a call                     | Unknown: not in a call                                                           | Connected, not in a call             |
| Control not found, ambiguous or unreadable   | Unknown with that reason                                                         | Connected, in a call                 |
| Several tabs in calls that disagree          | Unknown: more than one call is open                                              | Connected, in a call                 |
| Own toggle read                              | Muted or unmuted, with the exact button text                                     | Connected, in a call                 |

The detector emits its current reading on start and then only changes. A reading older than the tab's previous one is dropped. The check is registered only for a participant who chose Google Meet when joining. Every other participant keeps the Task 2.14 behavior, where Strict pauses on the missing meeting-app check. For a Meet participant that missing-check blocker no longer applies, and Strict waits on this check instead.

**Measured on Windows 10 (2026-12-10, synthetic Meet page, real extension, real desktop app).** Over 22 mute transitions in Chrome 158 and Edge 158, in English and Arabic and in both modes, recording paused 26–136 ms after the toggle changed (median 123 ms). The fastest cases are the 1 s poll running just after the change. Resume took 443–504 ms, including the 250 ms settle. A closed tab paused Strict in 15–34 ms, and removing the extension paused it in 5.1–5.3 s. [Run details and the manual procedure](../TEST_STRATEGY.md#browser-extension-task-215)

## Alternatives considered

- **Accessibility tree or screenshots.** Rejected. Features forbids screenshots, and the accessibility tree needs extra permissions and exposes more of the page.
- **Reading the meeting's media state** (`getUserMedia` tracks). Rejected. It needs a script in the page's own world and shows the browser's capture state, not the participant's Meet toggle.
- **Inferring unmuted when the button is missing.** Rejected by ADR 002 and ADR 003. Every failure is unknown.

## Proposed details (accepted 2026-12-23)

1. **Timings.** The 6 s tab timeout (three heartbeats), the 75 s presence window over the 30 s service worker alarm and the 10 s freshness window are prototype values.
2. **Several Meet calls.** Disagreeing calls are unknown. Agreeing calls use the newest reading.
3. **Port and ID policy.** A fixed default port with an environment override, and a single allowed development ID until store IDs exist.
4. **App gating.** The browser check registers only for participants who selected Google Meet. Whether to register it for **Other** as well is open.
5. **Control text length.** The extension and main both cut control text at 200 characters.

## Known limitations

- The Meet labels and structure come from public observation and the synthetic fixtures. A live Google Meet call has not been run with this build. Meet can change its markup without notice.
- The popup is English only. The extension reads Arabic and English Meet labels.
- A Meet tab in a heavily throttled background state can miss heartbeats. The check then becomes unknown, which is the safe direction.
- After uninstalling or closing the browser, the panel says not connected within about 6 s if a Meet tab was reporting. With no Meet tab open it takes up to the 75 s presence window. The mute check is unknown in both cases.

## Task 3.10 hand-off

1. Evaluate and, if confirmed, move to Native Messaging with installer-written host manifests for Chrome and Edge on Windows and macOS.
2. Token rotation and revocation: a desktop control to forget a pairing, a new token on demand and expiry.
3. Chrome Web Store and Edge Add-ons publishing with stable store IDs, signing and packaged-app configuration of the allowed IDs.
4. Port conflict handling and discovery instead of a fixed default.
5. Adapters for Microsoft Teams Web, Zoom Web and Discord Web, using the `meetingApps` list, the per-app content script entry and the reading types prepared in the protocol.
6. Monitoring of live Meet markup changes and a documented process to update `labels.ts` and the fixtures.
7. Protocol version negotiation between extension and app releases.
8. Popup localization (Arabic and right-to-left) and an accessibility review of the popup.
9. A shorter presence window, which needs a faster service worker heartbeat than `chrome.alarms` allows.
10. An automated browser end-to-end job (for example Playwright with Chromium) once CI can run browsers.
11. Live Google Meet acceptance on Windows and macOS in Chrome and Edge (one mode since [ADR 042](042-default-mute-only.md)), to move the ADR 002 cells to Verified.
