# ADR 029 · Leader live status panel and participant display names

## Replaced by the meeting panel (FEAT-07)

On 2026-12-22 the separate Live status page was retired. Its rows, labels and five-second read now drive the [meeting panel](040-meeting-host-authorization.md#meeting-panel-as-delivered-feat-07-2026-12-22) beside the live meeting room, for the meeting Host and the project Leader, and it lists every project member instead of the participants who joined ([FR-039](../requirements/SRS.md#fr-039)). The sections below record the page as it was built.

## Project leadership amendment

The Live status page this ADR describes is retired. Its successor is the meeting panel of [FR-039](../requirements/SRS.md#fr-039), which [ADR 040](040-meeting-host-authorization.md) gives to the current Meeting Host, the project Leader and every Co-Leader. Each participant retains their own status, and their only capture controls are Privacy stop and Record again ([FR-040](../requirements/SRS.md#fr-040)).

**Status** Implemented for Task 3.8 on 2026-12-11. Task 3.9 added the pause reason on 2026-12-11 ([below](#pause-reason-task-39)). FE-07 redesigned the presentation on 2026-12-13 with the same data ([below](#fe-07-presentation)). FIX-06 made the desktop read the caller's role again on 2026-12-16 ([below](#role-changes-fix-06)), and FIX-07 made the panel read at once when a signal says something changed ([below](#realtime-signals-fix-07)). Automated checks pass and the panel ran in the built Electron app on one Windows laptop against synthetic heartbeats ([evidence](../TEST_STRATEGY.md#leader-live-status-panel-task-38)). Nothing here is marked Verified: the two-laptop run, a screen reader and hosted CI have not run, and macOS ran only in the FE-07 pass. The `displayName` field below is a contract change, accepted on 2026-12-23. The rules in [Implemented choices](#implemented-choices) are choices within [ADR 028](028-recorder-presence.md), [ADR 027](027-upload-queue.md), [ADR 014](014-project-authorization.md) and [ADR 015](015-meetings-and-consent.md). [FR-019](../requirements/SRS.md#fr-019), [FR-010](../requirements/SRS.md#fr-010), [NFR-001](../requirements/SRS.md#nfr-001) and [NFR-003](../requirements/SRS.md#nfr-003) apply. The functional source is Features page 3 ("Live recording status") and page 5 ("Upload status"). [ADR 034](034-leader-orchestrated-recording.md) amends it on 2026-12-15 ([below](#amended-by-adr-034)).

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Behavior

An owner or leader opens **Live status** from a live meeting in the meeting list. The view shows one row per participant: display name, consent state, conference app, recorder status (Recording, Paused, Idle, No signal, or Not reported yet), mute mode, the latest saved, uploaded and waiting counts, and the time since the last report. A summary line above the table counts each status and sums the waiting uploads reported by laptops. The summary says that sum comes from heartbeats and is not a final count. Members and reviewers never see the entry point. If the server still answers 403, the view says the panel is not available for the role instead of showing an error. The desktop reads the caller's role again each time a project page opens and whenever the server refuses the view, so a role change hides the entry points without a return to the project list ([FIX-06](#role-changes-fix-06)).

Paused shows its reason, for example "Paused · Muted" (Task 3.9, [below](#pause-reason-task-39)).

## Pause reason (Task 3.9)

Features page 3 asks the leader to see why a participant is paused. The panel uses the `pauseReason` the participant list already returns. Task 3.9 changed no API, contract, migration or heartbeat.

| Code                 | Table, after "Paused · "                       | Summary bucket                | Hint (tooltip and legend)                                                                                                                                                                    |
| -------------------- | ---------------------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mute_detected`      | Muted                                          | muted                         | TraceMate found them muted and stopped recording until they unmute. Ask them to unmute if they should be heard.                                                                              |
| `mute_unavailable`   | Mute status unknown                            | mute status unknown           | Their TraceMate paused because it could not check whether they are muted. Ask them to update TraceMate. (Only an app from before [ADR 042](042-default-mute-only.md) sends this reason.)     |
| `manual`             | By participant                                 | by participant                | They paused recording themselves. Ask them to resume when they should be recorded.                                                                                                           |
| `device_interrupted` | Microphone disconnected                        | microphone disconnected       | Their microphone stopped sending audio. Ask them to check their microphone or headset.                                                                                                       |
| `permission_lost`    | Recording permission lost or can’t be verified | permission lost or unverified | TraceMate lost, or could not confirm, permission to record: microphone access, or a consent check that could not reach the server. Ask them to check their connection and microphone access. |
| Any other code       | Other reason                                   | other reason                  | Their app reported a reason this version of TraceMate does not know. Ask the participant.                                                                                                    |

- **Only when paused.** `RecorderStatus` adds the reason only to Paused. Recording, Idle, No signal and Not reported yet never show one, even if a stale reason is present. The row model also drops a reason from any status other than paused. Paused with no reason shows "Paused" alone.
- **Wording.** "Muted" does not name the mute check that fired, because the code does not carry it. The manual label is "By participant" so the cell does not read "Paused · Paused by participant". The `permission_lost` words cover both a real loss and the desktop's `authorization_unavailable`, which [ADR 028](028-recorder-presence.md) proposal 1 sends under this code. No hint names a button, device or detector.
- **Unknown codes.** The validator in main accepts a well-formed unknown code (lower case, digits and underscores, up to 64 characters), so a newer API does not turn the whole panel stale. Main maps it to `other` before it reaches the renderer, so the raw code is never shown. The words are a `Record<PauseReason, …>`, so a new contract value does not compile until it has words.
- **Summary.** The paused count is broken down by reason, for example "3 paused (2 muted, 1 by participant)". Empty reasons are left out, in a fixed order: muted, by participant, mute status unknown, microphone disconnected, permission lost, other.
- **Legend.** The legend under the table adds one line for each reason currently shown.
- **Layout.** The recorder cell wraps between 7 and 14 rem (8 and 16 rem since [FE-07](#fe-07-presentation)), so the longest reason takes two lines instead of widening the table. At 1280 × 720 with 24 rows the table has no horizontal scroll.
- **Today's desktop.** It sends `manual`, `mute_detected`, `mute_unavailable` and `permission_lost` (for `authorization_unavailable`). It never sends `device_interrupted`: a lost microphone ends the session (`device-lost`), the laptop sends one Idle report and the leader sees Idle, then No signal. The label exists for the contract and for other clients. `permission_lost` from this desktop lasts only while one consent check is retried, and a longer failure stops recording; in a Windows run the server held it for 100 to 200 ms and the leader's five-second poll did not see it ([run](../TEST_STRATEGY.md#pause-reasons-task-39)).

## Display names (contract change, accepted 2026-12-23)

The participant list returned only user IDs, and the project member list returns IDs, roles and join times only, a rule the team leader confirmed on 2026-12-06 ([ADR 014](014-project-authorization.md)). No route let a leader read another member's name, so the panel could not say _who_ is recording, which Features page 3 requires.

**Chosen.** `MeetingParticipant` gains a required `displayName`, read from `users.display_name` at response time. The participant list (owner and leader, `attendance.read`) returns every participant's name. The own-attendance and join routes return only the caller's own name. No table, migration or capability changed.

**Rejected.** Adding `displayName` to `ProjectMember` would show every member's name to every role and reverse the confirmed ADR 014 rule. Showing "Role · short ID" instead of a name does not meet page 3.

**Compatibility.** The desktop's join and attendance checks accept a participant without the field, so a newer desktop still joins through an older API. The live status panel requires it and treats a missing name as an unreadable response.

## Desktop

**Main.** A poller ([live-status-poller.ts](../../apps/desktop/src/main/live-status/live-status-poller.ts)) uses the existing API transport and the signed-in account in main. The token never leaves main.

- **Data.** Each cycle reads `GET /meetings/{id}` to learn whether the meeting has ended, then every page of `GET /meetings/{id}/participants` (pages of 50, at most 100 pages, a repeating cursor counts as a failed read). The rows come only from the participant list. A failed page fails the whole cycle, so the table is never half updated.
- **Cadence.** Every `recorderHeartbeatIntervalMs` (5 s) from the start of the previous cycle. One request is in flight at a time. A slow cycle delays the next one instead of overlapping it.
- **Timeout.** 3 seconds per request, enforced by the poller itself as well as passed to the transport.
- **Stops.** The view closes (unwatch), the window closes, crashes or navigates, sign-in, registration or sign-out, quit, 401 (which also ends the sign-in, as every rejected request does), 403, 404, 409 and a meeting read that says `ended`. A stop on 401, 403 or 404 also drops the rows ([FIX-06](#role-changes-fix-06)).
- **Stale.** A network error, timeout, 429, 5xx or unreadable body keeps the last rows, marks them stale with the last successful update time and tries again at the next cycle.
- **No signal.** The server decides it ([ADR 028](028-recorder-presence.md)). The poller passes the status through and never compares a server time with the laptop clock.
- **IPC.** `watchLiveStatus(meetingId)` and `unwatchLiveStatus()` go through `registerTrustedHandlers`, so an untrusted sender or a subframe is refused before the poller runs. The watch takes exactly one meeting UUID. Rows are pushed on `tracemate:live-status-changed` to trusted renderer windows only.
- **Renderer data.** Rows hold the participant ID, display name, consent state, conference app, status, pause reason, mute mode, three counts, a stale-counts flag and the server's last report time. No user ID, token, cursor or raw response reaches the renderer.
- **Logs.** `[live-status]` lines carry an outcome class and an HTTP status only, once per outcome class during an outage.

**Renderer.** [LiveStatusPage.tsx](https://github.com/Meeting-Trace-b013/TraceMate/blob/0cc82f6687f168040b45a1694fa2f020346c5aa1/apps/desktop/src/renderer/pages/LiveStatusPage.tsx) and [RecorderStatus.tsx](https://github.com/Meeting-Trace-b013/TraceMate/blob/26a745260a25e73088443c6959fde4faa92c567a/apps/desktop/src/renderer/components/RecorderStatus.tsx). The state line is the only live region, so the table does not flood a screen reader every five seconds. The table sits in a labelled, focusable region that scrolls sideways in narrow windows. The screen widens the app shell to 78 rem, so all seven columns fit at 1280 × 720. [FE-07](#fe-07-presentation) reduced them to five. "Time since last report" is display text only: a live status never reads older than 20 seconds, and No signal never reads newer, whatever the laptop clock says.

## FE-07 presentation

FE-07 keeps the rows, the poller and the single live region, and changes only how the page presents them ([FE-07 record](../design/FE-07-LIVE-RECORDING.md#leader-live-status)).

- **Summary.** An attendance and consent line comes first, followed by a strip that counts Recording, Paused, Idle, No signal and Not reported yet. A separate line breaks Paused down by reason. Together they replace the summary sentence.
- **Columns.** There are five columns. The conference app is shown under the name, and the mute mode under the recorder state. The stale flag reads **Last known** under the counts. The recorder cell wraps between 8 and 16 rem.
- **Row marks.** Each row has a leading bar and words for recording, paused, idle, stale, waiting or not recorded. Consent is checked first, so a declined or withdrawn participant reads **Not recorded**.
- **Fit.** The table fits a 900 × 640 window without horizontal scrolling, and the name column stays in view when a narrow window scrolls the table.

## Role changes (FIX-06)

Manual testing in December 2026 reported that a member could see Live status. The server already refused the participant list to members and reviewers (`attendance.read`, [ADR 014](014-project-authorization.md)), and the desktop hid the entry points from those roles. The gap was the desktop's copy of the role. It was read once with the project list and kept while the user moved around the project. A leader demoted to member kept the Live status buttons, the page and the "Leader" label until they went back to the project list. An open view learned only at its next five-second read, which showed the not-available message while the rest of the workspace still said Leader.

- **Role read again.** Main gains `getProjectSummary(projectId)`. It reads the project and the caller's own membership with the signed-in token, and its IPC handler takes exactly one project UUID. The workspace calls it each time a project page opens (meetings, members, settings, the meeting room, Live status, Finalize and results) and when the Live status view is refused. A changed role updates the sidebar and the open page in place, without moving focus or the scroll position. A failed read keeps the role the workspace has; the server still refuses whatever the role no longer allows.
- **Refused view.** On 401, 403 or 404 the poller stops and pushes the stop state with no rows, so a viewer who lost access keeps no one's data in the renderer. An ended meeting still keeps the last rows for a viewer who could see them.
- **Own status.** A member keeps their own recorder status in the meeting room and their own attendance read (`GET /meetings/{id}/participants/me`). Neither changed.
- **Not instant until FIX-07.** A demoted user's workspace changed at the next project page they opened, or within five seconds on an open Live status view. [FIX-07](#realtime-signals-fix-07) pushes role changes as they happen.

## Realtime signals (FIX-07)

[ADR 038](038-realtime-events.md) adds a server-sent-events stream. The five-second poll stays as the fallback and the only way the panel works when the stream is down, but the panel no longer waits for it.

- **Poke.** The poller gains `poke()`. Electron main calls it when an `attendance` or `meetings` signal arrives, or when the stream reconnects. It reads now instead of at the next tick, with at least 400 ms between two such reads, and a poke that arrives during a read causes one more read after it. A burst of signals makes one read, and the one-request-in-flight rule and the three-second timeout are unchanged.
- **Who hears it.** `attendance` reaches only owners and leaders, as `attendance.read` does ([ADR 014](014-project-authorization.md)). A member never receives a signal that something changed in the participant list.
- **What sends it.** A participant joining, a consent decision, a recorder opening or sealing a session, and a recorder's state changing (recording, paused with a reason or a mute mode, idle). A heartbeat that only moves the saved, uploaded and waiting counters sends nothing, so the counts and "time since last report" still come from the five-second read.
- **Role changes.** The workspace also hears `members` for the project, so a demotion hides the Live status entry points and a refused view closes straight away, not at the next page ([FIX-06](#role-changes-fix-06)).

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
7. Task 3.9 replaced the Task 3.8 test that the reason is never rendered with tests that it is rendered only when paused. The validator test that rejected an unknown pause reason now rejects only a malformed one and accepts a well-formed unknown code (shown as Other reason).

## Proposed details (accepted 2026-12-23)

1. **`displayName` on `MeetingParticipant`** (above).
2. **No signal also means stopped** (ADR 028 proposal 3). A leader cannot tell a deliberate Stop from a lost laptop after 20 seconds. Keeping Idle would need reports to continue after Stop.
3. **Ended meeting view.** The panel stops at the end and keeps the last rows. The authoritative "all recordings are in" view belongs to coverage and finalization. The server side is Task 3.2 (implemented, [ADR 030](030-processing-jobs.md)). The desktop seals recordings since desktop manifest sealing (unassigned, [ADR 027](027-upload-queue.md#manifest-sealing-desktop-manifest-sealing-unassigned)). The leader's [Finalize & process screen](030-processing-jobs.md#desktop-finalize-screen-task-321) shows coverage since Task 3.21.

## Limits and what is not claimed

- The waiting total is based on heartbeats. It is not coverage. Finalize & process and the recording-coverage route are Task 3.2. Task 3.2 implements them on the server ([ADR 030](030-processing-jobs.md)). The panel does not use them yet, and no desktop task is assigned to read coverage. The upload queue seals manifests and treats 409 `outside_recording_manifest` as non-retryable ([ADR 027](027-upload-queue.md)).
- The pause reason has no duration ("paused for 3 min"); that needs new data.
- `device_interrupted` is never produced by today's desktop (above).
- No meeting create, start or end screen exists in the desktop. Testers use the PowerShell steps in the [test strategy](../TEST_STRATEGY.md#recorder-presence-task-33).
- One meeting is watched at a time per app.
- The two-laptop run, a screen reader and hosted CI have not run. macOS ran only in the FE-07 Electron pass, against synthetic heartbeats from the real API.

## Amended by ADR 034

The panel will list every **current project member**, not only those who joined. Each member gets attendance (Not joined, Joined) and consent (Pending, Accepted, Declined, Withdrawn) in a column separate from recorder status, with counts per consent state. Declined and Withdrawn are distinct. The participant's recording mode is shown, and the leader cannot change it. Members who have not joined need display names for owners and leaders only. That widens the display-name rule above, and the roster capability needs approval in [ADR 034](034-leader-orchestrated-recording.md#planned-contract-and-storage-changes) delivery steps 4 and 5.

[OpenAPI](../api/openapi.yaml), [contract notes](../api/CONTRACT_NOTES.md#recorder-presence), [poller tests](../../apps/desktop/tests/live-status-poller.test.ts), [panel tests](https://github.com/Meeting-Trace-b013/TraceMate/blob/0cc82f6687f168040b45a1694fa2f020346c5aa1/apps/desktop/tests/live-status-panel.test.tsx), [model tests](../../apps/desktop/tests/live-status-model.test.ts), [IPC tests](../../apps/desktop/tests/live-status-ipc.test.ts) and [upload panel tests](../../apps/desktop/tests/upload-status-panel.test.tsx)
