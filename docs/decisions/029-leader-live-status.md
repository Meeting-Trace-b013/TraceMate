# ADR 029 · Leader live status panel and participant display names

**Status** Implemented for Task 3.8 on 2026-12-11. Automated checks pass and the panel ran in the built Electron app on one Windows laptop against synthetic heartbeats ([evidence](../TEST_STRATEGY.md#leader-live-status-panel-task-38)). Nothing here is marked Verified: the two-laptop run, macOS, a screen reader and hosted CI have not run. The `displayName` field below is a **contract change that needs team approval**. The rules in [Implemented choices](#implemented-choices) are choices within [ADR 028](028-recorder-presence.md), [ADR 027](027-upload-queue.md), [ADR 014](014-project-authorization.md) and [ADR 015](015-meetings-and-consent.md). [FR-019](../requirements/SRS.md#fr-019), [FR-010](../requirements/SRS.md#fr-010), [NFR-001](../requirements/SRS.md#nfr-001) and [NFR-003](../requirements/SRS.md#nfr-003) apply. The functional source is Features page 3 ("Live recording status") and page 5 ("Upload status").

## Behavior

An owner or leader opens **Live status** from a live meeting in the meeting list. The view shows one row per participant: display name, consent state, conference app, recorder status (Recording, Paused, Idle, No signal, or Not reported yet), mute mode, the latest saved, uploaded and waiting counts, and the time since the last report. A summary line above the table counts each status and sums the waiting uploads reported by laptops. The summary says that sum comes from heartbeats and is not a final count. Members and reviewers never see the entry point. If the server still answers 403, the view says the panel is not available for the role instead of showing an error.

Paused is shown **without** its reason. The reason stays in the typed row model and in one small component (`RecorderStatus`) so Task 3.9 only has to render it there.

## Display names (contract change, needs team approval)

The participant list returned only user IDs, and the project member list returns IDs, roles and join times only, a rule the team leader confirmed on 2026-12-06 ([ADR 014](014-project-authorization.md)). No route let a leader read another member's name, so the panel could not say _who_ is recording, which Features page 3 requires.

**Chosen.** `MeetingParticipant` gains a required `displayName`, read from `users.display_name` at response time. The participant list (owner and leader, `attendance.read`) returns every participant's name. The own-attendance and join routes return only the caller's own name. No table, migration or capability changed.

**Rejected.** Adding `displayName` to `ProjectMember` would show every member's name to every role and reverse the confirmed ADR 014 rule. Showing "Role · short ID" instead of a name does not meet page 3.

**Compatibility.** The desktop's join and attendance checks accept a participant without the field, so a newer desktop still joins through an older API. The live status panel requires it and treats a missing name as an unreadable response.

## Desktop

**Main.** A poller ([live-status-poller.ts](../../apps/desktop/src/main/live-status/live-status-poller.ts)) uses the existing API transport and the signed-in account in main. The token never leaves main.

- **Data.** Each cycle reads `GET /meetings/{id}` to learn whether the meeting has ended, then every page of `GET /meetings/{id}/participants` (pages of 50, at most 100 pages, a repeating cursor counts as a failed read). The rows come only from the participant list. A failed page fails the whole cycle, so the table is never half updated.
- **Cadence.** Every `recorderHeartbeatIntervalMs` (5 s) from the start of the previous cycle. One request is in flight at a time. A slow cycle delays the next one instead of overlapping it.
- **Timeout.** 3 seconds per request, enforced by the poller itself as well as passed to the transport.
- **Stops.** The view closes (unwatch), the window closes, crashes or navigates, sign-in, registration or sign-out, quit, 401 (which also ends the sign-in, as every rejected request does), 403, 404, 409 and a meeting read that says `ended`.
- **Stale.** A network error, timeout, 429, 5xx or unreadable body keeps the last rows, marks them stale with the last successful update time and tries again at the next cycle.
- **No signal.** The server decides it ([ADR 028](028-recorder-presence.md)). The poller passes the status through and never compares a server time with the laptop clock.
- **IPC.** `watchLiveStatus(meetingId)` and `unwatchLiveStatus()` go through `registerTrustedHandlers`, so an untrusted sender or a subframe is refused before the poller runs. The watch takes exactly one meeting UUID. Rows are pushed on `tracemate:live-status-changed` to trusted renderer windows only.
- **Renderer data.** Rows hold the participant ID, display name, consent state, conference app, status, pause reason, mute mode, three counts, a stale-counts flag and the server's last report time. No user ID, token, cursor or raw response reaches the renderer.
- **Logs.** `[live-status]` lines carry an outcome class and an HTTP status only, once per outcome class during an outage.

**Renderer.** [LiveStatusPage.tsx](../../apps/desktop/src/renderer/pages/LiveStatusPage.tsx) and [RecorderStatus.tsx](../../apps/desktop/src/renderer/components/RecorderStatus.tsx). The state line is the only live region, so the table does not flood a screen reader every five seconds. The table sits in a labelled, focusable region that scrolls sideways in narrow windows. The screen widens the app shell to 78 rem, so all seven columns fit at 1280 × 720. "Time since last report" is display text only: a live status never reads older than 20 seconds, and No signal never reads newer, whatever the laptop clock says.

## Richer upload status for the participant

The recording panel's upload section ([UploadStatusPanel.tsx](../../apps/desktop/src/renderer/components/UploadStatusPanel.tsx)) reads the same `UploadStatus` read and push subscription as before ([ADR 027](027-upload-queue.md)) and now shows:

- saved, uploaded, waiting and not-uploaded (failed) counts, including a zero failed count;
- the time of the last successful upload, or "None yet", and the next automatic try while chunks wait;
- for every ADR 027 reason code, what happened and a plain next step;
- **All uploaded** when everything recorded on this computer for the meeting has a server receipt.

`UploadStatus` gained one field, `lastUploadedAt`, read as the latest `uploaded_at` in the journal. The next try time is the arrival time of the status plus `retryInMs`. The renderer still receives only counts, times and reason codes. Times sit outside the live regions, so neither a count nor a time is announced.

## Implemented choices

1. The meeting read in each cycle exists only to stop polling when the meeting ends. The participant list stays readable after the end, so without it the poller would run forever on an ended meeting.
2. Rows are sorted by display name, then participant ID, so the order does not jump between cycles.
3. "Not reported yet" means the participant has joined but this laptop has never reported. It includes participants who declined or withdrew before recording.
4. The waiting total includes the last known counts of laptops showing No signal, because their audio may still be waiting.
5. A participant who pressed Stop shows Idle and then No signal about 20 seconds later, as ADR 028 specifies. The No signal tooltip and the legend say "No report in 20 s: stopped, closed the app or lost connection."
6. The UploadStatusPanel copy was split into what happened and a next step. Retired assertions: an idle queue with every chunk uploaded used to show nothing and now shows **All uploaded**, and the not-uploaded count used to appear only above zero.

## Proposed, needs team approval

1. **`displayName` on `MeetingParticipant`** (above).
2. **No signal also means stopped** (ADR 028 proposal 3). A leader cannot tell a deliberate Stop from a lost laptop after 20 seconds. Keeping Idle would need reports to continue after Stop.
3. **Ended meeting view.** The panel stops at the end and keeps the last rows. The authoritative "all recordings are in" view belongs to coverage and finalization (Task 3.2).

## Limits and what is not claimed

- The waiting total is based on heartbeats. It is not coverage. Finalize & process and the recording-coverage route are Task 3.2 and were not built.
- The pause reason is not shown to the leader (Task 3.9).
- No meeting create, start or end screen exists in the desktop. Testers use the PowerShell steps in the [test strategy](../TEST_STRATEGY.md#recorder-presence-task-33).
- One meeting is watched at a time per app.
- The two-laptop run, macOS, a screen reader and hosted CI have not run.

[OpenAPI](../api/openapi.yaml), [contract notes](../api/CONTRACT_NOTES.md#recorder-presence), [poller tests](../../apps/desktop/tests/live-status-poller.test.ts), [panel tests](../../apps/desktop/tests/live-status-panel.test.tsx), [model tests](../../apps/desktop/tests/live-status-model.test.ts), [IPC tests](../../apps/desktop/tests/live-status-ipc.test.ts) and [upload panel tests](../../apps/desktop/tests/upload-status-panel.test.tsx)
