# ADR 040 · Project membership and meeting hosting

**Status** Approved product model from Finalize Project and Meeting Roles & Permissions. [Delivery and verification in PR #106](https://github.com/Meeting-Trace-b013/TraceMate/pull/106).

This decision supersedes ADR 039’s project-role rules for meeting creation, lifecycle, recording control, consent visibility and notifications, live status, finalization and reruns. It also supersedes the meeting authorization portions of ADRs 014, 015, 034, 037 and 038. ADR 037 governs account consent, and the existing task, review-grant and results access policies still apply.

## Project permissions

| Permission                  | Leader | Co-Leader | Member | Enforcement                                                         |
| --------------------------- | ------ | --------- | ------ | ------------------------------------------------------------------- |
| Edit project settings       | Yes    | No        | No     | `settings.manage`                                                   |
| Delete project              | Yes    | No        | No     | `project.delete`, with history retention guard                      |
| Assign or remove Co-Leader  | Yes    | No        | No     | `members.manageRoles`                                               |
| Transfer project leadership | Yes    | No        | No     | `members.manageRoles`, serialized role change                       |
| Invite members              | Yes    | Yes       | No     | `members.invite`                                                    |
| Remove members              | Yes    | No        | No     | `members.remove`, serialized removal                                |
| Create meetings             | Yes    | Yes       | Yes    | `meetings.create`                                                   |
| Join meetings               | Yes    | Yes       | Yes    | `meetings.join`, lifecycle and own attendance                       |
| Become Host                 | Yes    | Yes       | Yes    | Creation or transfer to eligible attendance                         |
| See the meeting panel       | Yes    | Yes       | No     | Every live meeting, hosting or not (FEAT-07, FEAT-08)               |
| Take over from a gone Host  | Yes    | Yes       | No     | Only after joining, while no TraceMate of the Host runs (FEAT-08)   |
| View dashboard              | Yes    | Yes       | Yes    | `project.read`, scoped resources                                    |
| View tasks                  | Yes    | Yes       | Yes    | `tasks.read` contract, scoped task resources                        |
| View meeting results        | Yes    | Yes       | Yes    | Membership, job ownership scope and publication checks              |
| Use project AI chatbot      | Yes    | Yes       | Yes    | `chat.use` contract, authorized project evidence and approved items |

Task listing and project/meeting chatbot endpoints are future work. They must use the named membership capabilities and apply resource authorization to each data read. The meeting chat may draw only from the authorized meeting. Project and meeting hosts receive no additional task or AI review grant through hosting.

## Meeting permissions

| Permission                           | Host | Participant | Enforcement                                                               |
| ------------------------------------ | ---- | ----------- | ------------------------------------------------------------------------- |
| Start and end meeting                | Yes  | No          | Current Host under the meeting row lock                                   |
| Initiate recording request           | Yes  | No          | Starting the group window is the recording request                        |
| Manage own recording consent         | Yes  | Yes         | ADR 037 account endpoint                                                  |
| Start and stop group recording       | Yes  | No          | Current Host under the meeting row lock                                   |
| View consent panel                   | Yes  | No          | Host, project Leader and Co-Leader: the member roster (FEAT-07, FEAT-08)  |
| Receive meeting consent notification | Yes  | No          | Host, Leader and Co-Leader: `meeting-consent` invalidation                |
| View participants’ live status       | Yes  | No          | Host, project Leader and Co-Leader: the member roster (FEAT-07, FEAT-08)  |
| View own recording status            | Yes  | Yes         | Participant ownership or current Host                                     |
| Transfer hosting                     | Yes  | No          | Atomic update to eligible joined project member                           |
| Take over hosting                    | No   | No          | A joined Leader or Co-Leader, only from a Host whose TraceMate is gone    |
| Finalize or rerun processing         | Yes  | No          | Current Host under the meeting row lock, including key replay             |
| View authorized results              | Yes  | Yes         | Membership and job publication checks; per-person omissions are Host-only |
| Use authorized meeting chatbot       | Yes  | Yes         | Planned membership, meeting scope and evidence checks                     |

## Persistence and rollout

Migration 0017 adds a non-null Host user ID and a composite foreign key to the same project’s membership. Each existing meeting is assigned its project’s current Leader as the operational Host at migration time. Historical creator information is left unknown. The migration derives one group window from each existing live or ended meeting’s actual lifecycle so in-flight capture and eligible late uploads retain their historical bounds. Apply migrations before starting the API and upgrade the desktop with the API.

The creator is stored as Host in the creation transaction. A scheduled meeting has no joined participants to transfer to until it goes live. Hosts can also hand off an ended meeting to a current member who attended so that person can finalize or rerun processing. Transfer and Host-only writes serialize on the meeting row and recheck current authority. The commit changes one Host field. The project role, recording window, participant records, consent and recording ownership stay as they were. Leadership transfer changes project roles only. Disconnects leave hosting and the group window in place.

Member removal revokes access, ends a removed Co-Leader's role (a project may have any number of Co-Leaders), retaining the membership key referenced by attendance and tasks. The Leader must first transfer leadership before being removed. No one can leave a project on their own. Removal rejects a Host of a scheduled or live meeting and any attendee of a live meeting. An ended meeting retains the Host assignment as history. If that Host is removed, a transfer before removal is the way to keep management available to another current member. Reinvitation restores a Member role, with no automatic review grant. Existing active review grants retain their behavior.

## Consent and realtime

Host Start opens a time-bounded group permission to record. Since FR-040 (2026-12-22, [below](#start-recording-with-no-participant-action-fr-040-2026-12-22)) the joined meeting room starts the participant's microphone by itself; the participant presses nothing. Main confirms the group window and account consent before capture, pins both during the capture lease, and rechecks on signals and polling. The participant can use Privacy stop, which holds until they select Record again. Smart Mute, permission checks and local recording ownership still apply. The server checks capture timing against both consent and group windows. Stop or End closes the group window and eligible audio from before the stop remains uploadable under the existing admission rules.

The `meetings` signal invalidates the meeting list and open meeting surfaces when hosting, lifecycle or group recording changes. `attendance` and `meeting-consent` go to the meeting panel's readers: the current Host, the project Leader and every Co-Leader (FEAT-08, [below](#co-leader-meeting-powers-feat-08-2026-12-22)). They keep the ADR 038 merge window, and a Host transfer drops only the previous Host's merged copies. Consent-change notifications ([FR-042](../requirements/SRS.md#fr-042)) go to the same audience during a live meeting only (maintainer decision of 2026-12-23, DOC-02); they are Postponed. The account’s own `consent` event still goes to that account’s devices. Meeting notifications are live, payload-free invalidations; durable notification history remains a separate feature.

[Permission verification and remaining platform checks](../requirements/TRACEABILITY.md#project-and-meeting-authorization-adr-040).

## Maintainer review of 2026-12-22

A review of the code against the maintainer's plan (DOC-01) found that this ADR delivers part of the side panel and Start Recording steps of [ADR 037](037-account-recording-consent.md#delivery-plan), not all of them. The maintainer decided:

- **Every member may still create and host a meeting.** The maintainer kept this ADR's rule over the earlier "only the leader starts a meeting" decision ([FIX-05](../requirements/TRACEABILITY.md#fix-05--leader-only-meeting-start)), for now.
- **Project chat moves to phase 2.** The chat permissions above stay as a contract for later. No chat route is built before the graduation demo.
- **Host Stop stays.** Stop group recording remains, replacing the earlier rule that no one stops recording for everyone.
- **Start Recording needs no participant action.** Starting group recording must start every joined device that has account consent and a ready microphone, including late joiners and reconnects. Before FR-040's delivery each participant had to press Enable microphone first. [FR-040](../requirements/SRS.md#fr-040) is rewritten, and is implemented [below](#start-recording-with-no-participant-action-fr-040-2026-12-22).
- **The Leader sees the panel too.** The project Leader sees the panel in every live meeting, hosting or not. This changes "View consent panel" and "View participants’ live status" in the meeting permissions above from Host only to Host and Leader. The Leader gains no other Host permission.
- **The Host's panel lists every member.** It shows members who have not joined and microphone readiness, beside the meeting room. The Live status page of that time listed only joined participants; the panel has since replaced it. [FR-039](../requirements/SRS.md#fr-039) is rewritten, and the meeting panel of FEAT-07 implements it ([below](#meeting-panel-as-delivered-feat-07-2026-12-22)).

- **No one leaves a project.** Only the Leader removes members, and no one can leave a project on their own. The code already works this way. [FR-044](../requirements/SRS.md#fr-044) says so, and the leave-project part of FEAT-05 is dropped.

## Meeting panel as delivered (FEAT-07, 2026-12-22)

FEAT-07 delivers the panel the review above describes ([FR-039](../requirements/SRS.md#fr-039)). The project Leader reads the panel through the same gate as the current Host, and gains no other Host permission: a Leader who is not hosting still cannot start or end the meeting, control group recording, transfer hosting or finalize.

- **Roster.** `GET /meetings/{id}/roster` lists every active project member in user ID order, joined or not: display name, project role, whether they host, attendance and conference app when joined, account consent in the panel's words (Consented, No consent, Withdrawn), microphone readiness and recorder presence. It locks the meeting and the caller's membership for share, answers 404 to anyone outside the project and 403 `meeting_panel_forbidden` to a Co-Leader or Member who is not the Host. It pages 50 at a time with an opaque cursor scoped to the project and meeting.
- **Microphone readiness.** `PUT /meetings/{id}/participants/me/microphone` takes `ready`, `no_permission` or `no_device` from the caller's own desktop while the meeting is live. Migration 0018 stores the word and the server time it arrived on the attendance row, with a check that both are set or both are empty. A report older than 45 s (three missed 15 s reports) reads Unknown, and a late report never overwrites a newer one. The desktop derives the word from the OS permission and whether an input device exists. It never opens the microphone to find out, and no device name leaves the renderer.
- **Who hears it.** `attendance` and `meeting-consent` go to the current Host and the project Leader (FEAT-08 later added every Co-Leader). A Host transfer drops merged copies for everyone but the new Host and the Leader. A microphone report signals only when the word changes. An account consent change also signals the panel of every live meeting in the person's projects that they have not joined, because the panel lists them too.
- **Desktop.** The meeting room shows the panel beside the room for the whole live meeting, for the Host and the Leader (and, since FEAT-08, every Co-Leader), and the shell widens while it shows. In a narrow window it wraps below the room. The separate Live status page and its buttons are retired. A refused read closes the panel and reads the caller's role again.

The migration is additive and needs the maintainer's approval in the PR. Verification is in the [FR-039 row](../requirements/TRACEABILITY.md#account-recording-consent-adr-037).

### In this meeting (2026-12-27)

The maintainer approved the Grouped by Status design for the panel. It changes the desktop only. The roster route, its audience, the signals, consent and recording permissions stay as above.

- **Who is listed.** Only people whose stay is open now. The roster still returns every active member, and the desktop leaves out anyone who has not joined, left or was disconnected.
- **Groups.** Consent first, then the server's recorder status: Recording, Paused, No consent and No signal. Someone who is idle or has not reported is **Ready** when their TraceMate reaches the server and their microphone is not missing. Otherwise they are under No signal, with the reason under their name.
- **Silence after a stop.** A recorder sends one Idle report when it stops and then nothing, so the server reads No signal 20 seconds later ([ADR 028](028-recorder-presence.md), proposal 3). The panel shows No signal for that silence only while group recording is on and the last report came after it started. Both times are the server's. A participant held by a Privacy stop is therefore Ready, marked Not recording, and then No signal.
- **No longer shown.** The role, the meeting app, upload counts, the report age, joins and leaves, and the legend. Attendance is in the meeting's results, and the authoritative upload state is in **Finalize & process**.

## Co-Leader meeting powers (FEAT-08, 2026-12-22)

The maintainer noted that a Co-Leader could do almost nothing a Member could not, and on 2026-12-22 gave the role four powers: the meeting panel, an emergency Host takeover, reviewing AI suggestions and managing every task. FEAT-08 delivers the first two. Reviewing and task management come with the task board ([FR-015](../requirements/SRS.md#fr-015), [FR-016](../requirements/SRS.md#fr-016)). The maintainer's condition, in their words: "emergency hosting takeover must only be permitted when the current Host leaves or is confirmed disconnected. The Leader or Co-Leader must not be able to override an active Host. Hosting takeover must preserve recording continuity, existing participant consent, and meeting history without creating duplicate recording sessions."

- **The panel.** The Co-Leader reads the roster and hears its signals exactly as the Leader does ([FR-039](../requirements/SRS.md#fr-039)), and gains no other Host permission.
- **App presence.** A signed-in TraceMate reports every 5 s (15 s before 2026-12-25) that it is running, under a random device ID it picks at each launch (`PUT /users/me/presence/{deviceId}`). Signing out, switching account or quitting removes that device's report (`DELETE`). Migration 0019 keeps one row per account and device with the server's receipt time; the time is never returned. An account is online while any of its devices reported in the last 45 s. A stored report rather than the realtime stream decides this, because a laptop that loses power can leave a half-open stream that looks connected for minutes. One row per device rather than one per account means signing out on one computer never makes a Host who still runs TraceMate on another look gone. The roster shows the result as `online`, and the panel says "TraceMate closed".
- **Takeover.** `PUT /meetings/{id}/host` naming the caller's own user ID is a takeover when the caller is not the Host ([FR-045](../requirements/SRS.md#fr-045)). Under the project lock and the meeting row lock, it requires a live meeting (`409 meeting_not_live`), a current Leader or Co-Leader (`403 meeting_host_required`), the caller's attendance (`409 host_target_ineligible`), and no device of the Host reporting in the last 45 s (`409 host_active`). It changes only `meetings.host_user_id`. The group recording window, recording sessions, attendance and consent are untouched, so every device keeps recording into its open session and no session is created. A second takeover racing it waits on the meeting lock and then finds the winner, whose TraceMate is running, as an active Host.
- **History.** The API logs `meeting_host_takeover` with the meeting ID, the previous and new Host IDs and the previous Host's last report time (null after a sign-out), and no name or email. The `meetings` signal tells every desktop, and a returning former Host is a participant.
- **Desktop.** The meeting room of a Leader or Co-Leader who is not the Host shows "The Host is disconnected" with **Take over hosting** when the panel's last current read marks the Host offline. A confirmation says that recording continues and nobody's consent changes. Someone who has not joined is asked to join first. If the Host comes back first, the room says so and the offer goes.

Migration 0019 is additive and needs the maintainer's approval in the PR. Verification is in the [FR-045 row](../requirements/TRACEABILITY.md#project-leadership-adr-039).

## Start Recording with no participant action (FR-040, 2026-12-22)

This delivers the review's "Start Recording needs no participant action" ([FR-040](../requirements/SRS.md#fr-040)). The maintainer also decided that day that there is no manual Pause: "Paused" is only automatic. Two choices were confirmed in planning: after a Privacy stop the participant gets one **Record again** button, and the microphone is the one this computer used last, or the system default, and can be changed in the room.

- **Start.** The meeting room shows the recorder only while the meeting is live, a group window is open and the account consents. The recorder asks main for the microphone as soon as it appears, so the Host's press starts every such device, a late joiner and a reopened room. A new group window remounts it and starts again. Main still confirms the window and consent with the server before any capture, and capture runs only while the room is open.
- **Why it cannot start.** No consent shows the consent step. A refused OS permission or no microphone shows the reason in the console and **Open Settings** or **Check Again** in the Microphone section, and the panel reports No permission or No microphone to the Host (FEAT-07). A refused server check shows its message and **Try again**, and tries again on the next realtime signal, such as the resync after a reconnect.
- **Controls.** The only capture control is **Privacy stop**, available from the moment the room starts the microphone, and **Record again** after it, or **Try again** after an interruption or a refused check. Enable microphone, Start, Pause, Resume, Keep paused and Stay paused are removed, with the renderer's manual-intent IPC channel and the policy's manual Pause. The unknown-mute notice kept only "I'm unmuted, record anyway" until [ADR 042](042-default-mute-only.md) removed the override on 2026-12-23; the notice now only says recording continues.
- **Privacy hold.** Privacy stop closes the microphone and writes a hold for the meeting, the account and the server to the local journal (schema 9, as [ADR 034](034-leader-orchestrated-recording.md#privacy-stop-and-privacy-hold) and [FR-008](../requirements/SRS.md#fr-008) require). It applies in memory from the moment of the stop, before the write finishes. While it exists main refuses the microphone, whatever asks: the automatic start, a new group window, a reopened room, a microphone change or a restart. A consent check that was already running when the stop arrived has its lease closed again. Only Record again, a sender-validated preload method, removes it and then asks the server again. A hold that cannot be read keeps the microphone closed. Another account on the same computer is not affected.
- **Microphone change.** Choosing another microphone while recording ends the current recording, which keeps every saved chunk, and starts a new one on the new device at once. A capture generation cannot change device inside one session today, so a change makes one more session for that participant, as Record again does.
- **Kept for history.** The local journal's `manual` pause reason and `manual_pause` override end reason stay in its CHECK constraints for old rows, and the API keeps the `manual` pause reason and its panel label for older desktops. No API route or server migration changes.

Verification is in the [FR-040 row](../requirements/TRACEABILITY.md#account-recording-consent-adr-037).

## Leave meeting (FEAT-09, 2026-12-25)

On 2026-12-25 the maintainer asked that anyone can leave a meeting ([FR-046](../requirements/SRS.md#fr-046)). In planning they chose:

- the Host hands hosting on, or ends the meeting, before leaving;
- rejoining is allowed;
- closing TraceMate counts as leaving after the 45-second presence limit;
- every join and leave is kept as a timeline.

They postponed the check that the person also left the conference call ([FR-047](../requirements/SRS.md#fr-047)).

- **Stays.** Migration 0028 adds `attendance_intervals`. Each row is one stay of a participant: when it opened, when it closed and why (`left`, `disconnected` or `meeting_ended`). A partial unique index allows one open stay per participant. The migration fills one stay per existing participant: open while the meeting is live, otherwise closed at the meeting end. `participants.joined_at` still means the first join. The participant and roster responses add `present` (the latest stay is open) and `intervals` (at most 50, oldest first).
- **Leave.** `DELETE /meetings/{id}/participants/me` closes the caller's open stay as `left` and forgets their microphone report. It needs the same `meetings.join` capability as joining. A second call changes nothing. It is refused when the meeting is not live (`409 meeting_not_live`), when the caller never joined (`404 participant_not_found`) and when the caller is the current Host (`409 host_must_transfer`). Joining again opens a new stay on the same participant row and copies consent as joining does.
- **Recording after a leave.** The desktop closes the microphone first with the normal stop, never the Privacy stop, so no hold is written and saved audio keeps uploading. After an explicit leave, the server refuses a new recording session (`409 participant_left`), and the desktop's consent gate refuses capture with the same words. Chunks and the closing of a session that was already open are still accepted.
- **Disconnected, not left.** The server cannot tell a quit TraceMate from a lost network. The planned reason `app_closed` is therefore named `disconnected`. Every 5 s the API closes the open stays in live meetings of anyone none of whose TraceMates has reported for 45 s, at that last report time. A report that arrives after a longer gap first closes the reporter's own stays the same way. Signing out of the last device closes them at once. A disconnected stay never stops recording, because an open recording may go on offline for 10 minutes ([ADR 024](024-recording-lifecycle.md#offline-recording-fr-040-2026-12-25)). Whenever the meeting room of a live meeting is open, it joins again by itself. Someone with no presence report at all, such as an older desktop, is never closed by the sweep. A disconnected Host stays the Host until a [takeover](../requirements/SRS.md#fr-045) or, after 60 s, the [automatic change](#automatic-host-change-fr-049-2026-12-25).
- **Hosting.** A transfer during a live meeting goes only to someone in the meeting now (`409 host_target_ineligible`), and so does a takeover. The Host's Leave offers **Transfer hosting and leave**, which leaves only after the transfer succeeded, and **End meeting for everyone**, which uses the usual end confirmation. Every version starts on **Stay in meeting**.
- **Screens.** Moving to another screen in TraceMate is not leaving. The recorder pauses as before and the stay stays open. The panel reads "Left at 10:15" or "Disconnected at 10:15" and counts only people in the meeting now. Each row with more than one stay expands to "Joined 10:02 · left 10:15 · rejoined 10:20". Results shows everyone's timeline to the panel's readers from the roster, and every other member their own from their own attendance. A leave tells the panel's readers through the `attendance` signal, and a sign-out that ends a stay tells the person's own devices too.

Migration 0028 is additive and needs the maintainer's approval in the PR. Verification is in the [FR-046 row](../requirements/TRACEABILITY.md#project-leadership-adr-039).

## Automatic Host change (FR-049, 2026-12-25)

A takeover needs a Leader or Co-Leader who notices and presses a button. Until then nobody can stop recording or end the meeting. On 2026-12-25 the maintainer decided that hosting moves by itself after 60 seconds: to the Leader, then a Co-Leader, then a Member ([FR-049](../requirements/SRS.md#fr-049)). A Member can therefore become Host without anyone choosing them. The FEAT-08 condition still holds, because only a Host who is confirmed disconnected is replaced.

- **When.** The presence sweep now runs every 5 s instead of 15 s. It moves hosting in a live meeting once the Host's last report on any device, or the end of their stay after a sign-out, is 60 s old. Reports come every 5 s, so a lost Host is replaced about 55 to 65 s after the connection drops. A takeover stays possible from 45 s.
- **Who.** An active project member with an open stay in this meeting and a report in the last 45 s. The order is Leader, Co-Leader, Member, then the earliest current stay. With nobody eligible nothing changes, and the next sweep looks again.
- **What.** Only `meetings.host_user_id` changes, under the same project and meeting locks as a takeover, and the whole decision is made again under those locks. Recording windows, sessions, attendance and consent are untouched. The new Host gets every Host permission. The previous Host returns as a participant, and hosting is not handed back.
- **When silence proves nothing.** If the server restarts or loses its own connection, everyone looks gone. The API then waits 60 s from the restart, or from the first report after 30 s without any, and never changes a Host while no TraceMate at all is reporting. This is kept in memory for one API process.
- **Unknown Hosts.** A Host with no report and no disconnected stay is left alone. That covers an older desktop, and a Host who signed out without ever joining their own meeting. A takeover still works for both.
- **History and desktop.** The API logs `meeting_host_changed_automatically` with the meeting ID, both Host IDs and when the previous Host was last seen. The `meetings` signal updates every open room. The room tells the new Host that they are Host, and tells the previous one that hosting moved.

No migration and no new route. Verification is in the [FR-049 row](../requirements/TRACEABILITY.md#project-leadership-adr-039).

## Pending uploads after removal (FIX-10, 2026-12-25)

The maintainer decided on 2026-12-25, when planning FEAT-09 to FEAT-11, that a removed member's pending uploads still complete. Removal was already refused while the person hosts a scheduled or live meeting or has any attendance in a live meeting, so what remains are recordings of ended meetings that a desktop had not finished sending, or had not opened on the server yet because its connection dropped (the late first upload of [ADR 027](027-upload-queue.md#late-upload-sessions-fr-010-2026-12-25)).

- **Who.** Only the owner of the attendance, and only while the Leader has removed them. A reinvited member is a member again. Anyone else still gets `404`.
- **What.** Opening a session, uploading its chunks and sealing it, for that attendance. Reading the meeting, the project or a session's status stays refused.
- **Rules.** Unchanged: the consent windows, the Host's recording window, the meeting's end and the 24-hour late-upload limit still judge every session and chunk, and they all closed before the removal.
- **Locking.** The upload takes the membership row, active or removed, `FOR SHARE`, so it still serializes with a removal or a reinvitation.

No migration and no new route. Verification is in the [FR-044 row](../requirements/TRACEABILITY.md).
