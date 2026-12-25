# ADR 034 · Leader-orchestrated distributed recording

> **Superseded in part by [ADR 042](042-default-mute-only.md) (2026-12-23).** D7 (Strict and Compatibility), the mode choice when joining, delivery step 7 and proposed details 1 to 3 are withdrawn: Smart Mute has only the Default behaviour, where an unknown check keeps recording and is disclosed. The deviation row for Features p. 4 below is replaced by ADR 042's. The text below records the decision as it was made.

> [ADR 040](040-meeting-host-authorization.md) supersedes this decision where it assigns meeting powers or meeting consent notifications by project role. ADR 037 continues to govern account consent and consent windows.

## Project leadership amendment

[ADR 040](040-meeting-host-authorization.md) gives the start and stop of the group recording to the current Meeting Host, as a separate **Start recording** action after the meeting starts, and gives the member panel to the Host, the Leader and every Co-Leader. [ADR 037](037-account-recording-consent.md) replaces the per-meeting recording request with account consent (D2 below), and a withdrawal there is no longer final (D9 below). [ADR 042](042-default-mute-only.md) replaces D7. Capture still requires the participant’s account consent and local privacy checks. The rules below record the original decision.

**Status** Accepted on 2026-12-15. The maintainer approved decisions D1 to D9 in the planning review for this redesign and settled three follow-up questions the same day ([below](#decisions)). The decisions are recorded in [PR #80](https://github.com/Meeting-Trace-b013/TraceMate/pull/80). This ADR is a requirements and design record only: **nothing in it was implemented when it was accepted**. Each [delivery step](#delivery-plan) is a separate PR. Since then, step 1 (a clean stop when the meeting ends), steps 2 and 3 ([ADR 037](037-account-recording-consent.md) FEAT-01), steps 4 and 5 (the [FR-039](../requirements/SRS.md#fr-039) meeting panel, [ADR 040](040-meeting-host-authorization.md)) and step 8 ([FR-040](../requirements/SRS.md#fr-040), below) are delivered; step 6's request card was replaced by account consent (ADR 037) and step 7 was withdrawn ([ADR 042](042-default-mute-only.md)). [Traceability](../requirements/TRACEABILITY.md#leader-orchestrated-recording-adr-034) records each requirement's current status. The rules under [Proposed details](#proposed-details-confirm-in-the-implementing-pr) are design choices within the approved decisions and are confirmed in the PR that implements them.

[FR-003](../requirements/SRS.md#fr-003), [FR-005](../requirements/SRS.md#fr-005) to [FR-009](../requirements/SRS.md#fr-009), [FR-019](../requirements/SRS.md#fr-019), [FR-023](../requirements/SRS.md#fr-023), [FR-024](../requirements/SRS.md#fr-024), [FR-039](../requirements/SRS.md#fr-039), [FR-040](../requirements/SRS.md#fr-040) and [NFR-004](../requirements/SRS.md#nfr-004) apply. The design keeps [ADR 001](001-participant-recording.md): each consenting desktop records only its own participant's microphone as a separate track, with no meeting bot.

## Context

Until now each participant joined a live meeting, chose to agree or decline, enabled the microphone and pressed **Start recording**. They could also **Pause**, **Resume** and **Stop**. A participant who agreed but never pressed Start was not recorded, and the leader could not tell agreement from capture without reading two columns. The team wants the leader to run the meeting and each participant to answer one recording request, with capture following that answer automatically.

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                                                                                                                                                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Update the authoritative requirements and record each approved deviation from the Features PDF ([below](#approved-deviations-from-the-features-specification)).                                                                                                                                                                                                                                                        |
| D2  | Starting a meeting issues the recording request. There is no separate request action. _(Replaced: the Host starts the group recording separately with **Start recording**, [ADR 040](040-meeting-host-authorization.md); consent is the account's, [ADR 037](037-account-recording-consent.md).)_                                                                                                                      |
| D3  | Pending includes intended participants who have not joined. The intended participants are the project's **current members**, in every role, while the meeting is live. Attendance and consent are shown separately.                                                                                                                                                                                                    |
| D4  | Withdrawn is shown separately from Declined.                                                                                                                                                                                                                                                                                                                                                                           |
| D5  | Recording recovers automatically after an application restart only with fresh server authorization, current consent, a visible recording notice and no unresolved local privacy hold. The microphone is never activated silently in the background.                                                                                                                                                                    |
| D6  | A microphone change closes the current recording session and opens a new one automatically after fresh authorization.                                                                                                                                                                                                                                                                                                  |
| D7  | Two participant-selectable recording modes, [Strict (default) and Compatibility](#recording-modes). A detected or unknown mute pauses recording in both. The normal participant recording controls are removed. An accessible [privacy stop](#privacy-stop-and-privacy-hold) and consent withdrawal remain. A privacy hold is released only by the participant's own explicit action, followed by fresh authorization. |
| D8  | Registration requires explicit acceptance of a versioned recording and AI processing policy. Existing accounts accept it too. Account acceptance does not replace meeting-specific consent.                                                                                                                                                                                                                            |
| D9  | Withdrawal remains terminal for the current meeting. _(Replaced by [ADR 037](037-account-recording-consent.md): withdrawal is not final, and agreeing again continues the same recording.)_                                                                                                                                                                                                                            |

Consent and actual recording status stay separate everywhere. Every existing security, upload, recovery and privacy guarantee is preserved ([Invariants](#invariants)).

## Approved deviations from the Features specification

The [Features PDF](../requirements/TraceMate-Features-2026-11-30.pdf) cannot be edited, so the SRS and this table record where the approved behavior differs from it.

| Features text                                                                                                                 | Page                                                             | Approved behavior                                                                                                                                                                                                           | Decision |
| ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| "Accounts: register and sign in with email and password."                                                                     | [p. 2](../requirements/TraceMate-Features-2026-11-30.pdf#page=2) | Registration also requires explicit acceptance of the current recording and AI processing policy. Existing accounts accept it before granting meeting consent.                                                              | D8       |
| "Manual control: Pause, Resume and Stop buttons, plus an 'Open folder' button for the local files."                           | [p. 3](../requirements/TraceMate-Features-2026-11-30.pdf#page=3) | No manual Start, Pause, Resume or Stop. Recording starts after acceptance and stops when the meeting ends. An accessible privacy stop and consent withdrawal remain. **Open folder** stays, because it controls no capture. | D7       |
| Check "Paused by the user · Pause button"                                                                                     | [p. 4](../requirements/TraceMate-Features-2026-11-30.pdf#page=4) | Replaced by the privacy stop, which ends the session and holds the device until the participant releases it.                                                                                                                | D7       |
| "Not detected (app closed, unsupported app): recording continues on the other checks by default; Strict mode pauses instead." | [p. 4](../requirements/TraceMate-Features-2026-11-30.pdf#page=4) | Unknown mute pauses in both modes. Strict is the default and has no override. Compatibility allows the participant's explicit, session-scoped override after a warning. The continue-on-unknown "Default" mode is retired.  | D7       |
| "Join with consent: each member confirms recording consent, picks their microphone and names the meeting app."                | [p. 3](../requirements/TraceMate-Features-2026-11-30.pdf#page=3) | Unchanged in substance. The member also chooses the recording mode, and the confirmation answers the recording request that starting the meeting issued.                                                                    | D2, D7   |
| "Live recording status … the leader sees who is RECORDING, PAUSED … or IDLE."                                                 | [p. 3](../requirements/TraceMate-Features-2026-11-30.pdf#page=3) | Extended: the leader also sees each current member's attendance and consent (Pending, Accepted, Declined, Withdrawn), apart from recorder status.                                                                           | D3, D4   |

Pages 1 and 4 support the redesign as written. "The leader creates and starts a meeting; members get a notification and join" (p. 1) matches D2. "Recording runs only while every check passes, so speech the meeting did not hear is never recorded" (p. 4) matches Strict as the default. This also resolves the mode-name difference that [ADR 025](025-unknown-mute-notice.md#proposed-details-accepted-2026-12-23) proposal 6 flagged.

## Three separate states

| State                                      | Owner                           | Values                                                             | Source of truth                                              |
| ------------------------------------------ | ------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------ |
| **Attendance**                             | Server                          | Not joined, Joined                                                 | `participants` row for the meeting and user                  |
| **Consent** (answer to the request)        | Server                          | Pending, Accepted (`granted` on the wire), Declined, Withdrawn     | `participants.consent_state` and `consent_records` (ADR 015) |
| **Recording** (what the recorder is doing) | Participant's desktop, reported | Recording, Paused with a reason, Idle, No signal, Not reported yet | Local recorder; heartbeat to the leader (ADR 028)            |

A member who has not joined has attendance Not joined and consent Pending. Accepted never implies Recording: microphone permission, the device, Smart Mute, a privacy hold or the connection can keep an accepted participant from recording, and the leader sees that in the recording column. Declined and Withdrawn always read **Not recorded**, whatever a stale heartbeat says.

## Participant flow

1. **Request.** When the leader starts the meeting, every current member sees a recording request for it in the app: a prompt in the workspace and a request card in the meeting room. A member who opens the meeting later, or reconnects, sees the same request while the meeting is live and their consent is Pending.
2. **Answer.** The card shows the exact versioned notice, the conference app choice, a microphone check with the remembered device, the [recording mode](#recording-modes) with Strict preselected, and equally weighted **Accept recording** and **Decline recording**. Accepting or declining joins the meeting and records the decision in one request, through the existing join-and-decide path. A decline keeps the member in the meeting with capture disabled.
3. **Start.** After the server confirms the acceptance, recording starts automatically when the [start conditions](#automatic-start-stop-and-recovery) hold. If one does not hold, for example microphone permission is denied, the recorder shows why and what to do, and starts on its own once the condition clears.
4. **During the meeting.** The participant sees microphone availability, recording state, the pause reason, the connection, upload progress, recorded time and level. The only participant controls that affect capture are the privacy stop, its release, consent withdrawal and, in Compatibility, the ADR 025 override.
5. **End.** When the leader ends the meeting, recording stops with a normal **Meeting ended** state, not an error. Saved audio keeps uploading and the manifest is sealed as before (ADR 027).

## Leader flow

The leader starts the meeting, which issues the request (D2). Since FIX-05 the owner can no longer start one ([ADR 014](014-project-authorization.md) `meetings.start`). The live status view lists every current project member with attendance, consent and recorder status in separate columns, plus counts of Accepted, Declined, Pending and Withdrawn (D3, D4). The view also shows each participant's selected recording mode, but the leader cannot change a participant's mode, privacy hold or consent. Ending the meeting stops every recorder.

## Recording modes

| Behavior              | Strict (default)                         | Compatibility                                                                                                                                                 |
| --------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A check reports muted | Pauses (`mute_detected`)                 | Pauses (`mute_detected`)                                                                                                                                      |
| A check is unknown    | Pauses (`mute_unavailable`), no override | Pauses (`mute_unavailable`). After a clear warning the participant may authorize the existing [ADR 025](025-unknown-mute-notice.md) override.                 |
| Every check unmuted   | Records                                  | Records                                                                                                                                                       |
| Override available    | Never                                    | Only for checks unknown at that moment, for the current session, journaled locally, ended by any detected mute or new unknown check (ADR 025 rules unchanged) |

An override never bypasses consent, microphone permission, a privacy hold, a detected mute or an authorization check. The participant chooses the mode before accepting the request. The mode is a local privacy setting of the participant, reported in the heartbeat for the leader to see, and the leader has no way to change it. The existing mode infrastructure is reused: the policy evaluator, the override controller and the `muteMode` heartbeat field.

With today's detectors Strict records only when every check is known. The only conferencing detector is the Google Meet browser extension ([ADR 026](026-browser-extension-link.md)), so in Strict a Zoom, Teams, Discord or Other participant stays paused with `mute_unavailable` until a desktop conferencing detector exists or they choose Compatibility. The request card and the paused state say so.

## Privacy stop and privacy hold

- **Privacy stop.** An accessible control in the recorder, reachable by keyboard and labelled for screen readers, that stops capture at once, seals accepted samples and closes the session. It sets a **privacy hold** for this meeting, participant, account and server on this device.
- **Privacy hold.** It is stored durably in the local journal and survives a restart. While it exists, nothing starts, resumes or recovers capture for that meeting: not acceptance, Smart Mute, reconnection, a restart or a microphone change.
- **Release.** Only the participant's own deliberate **Allow recording again** action releases the hold. It appears only while a hold exists. Release is followed by a fresh server authorization of current consent and a live meeting, then a new recording session. It is not a Start control, and the leader cannot release it.
- **Consent and uploads.** A privacy stop does not change consent. Audio saved before it was captured under valid consent and keeps uploading. A participant who wants their recording excluded withdraws consent instead.
- **Withdrawal.** It stays as it is today (ADR 015, ADR 027): terminal for the meeting (D9), it stops capture, blocks the meeting's uploads synchronously and is delivered before any further upload, even offline.

## Automatic start, stop and recovery

The renderer orchestrates the steps, and Electron main still authorizes every one of them. Main's existing lease means a renderer fault cannot record without a verified grant.

**Start conditions, all required:**

1. The server has confirmed this participant's acceptance, and consent is currently Accepted. Acceptance is never queued offline.
2. The meeting is live.
3. A fresh server authorization check passed: the existing attendance check behind the microphone lease (ADR 024).
4. Operating-system microphone permission is granted and an input device is available.
5. No privacy hold exists, consent is not Declined or Withdrawn, and the account is signed in.
6. A TraceMate window is open on the meeting and shows the recording notice. The microphone is never opened by a hidden, minimized-to-tray or login-started app.

| Event                                                                                                                           | Result                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Acceptance confirmed                                                                                                            | Start when the conditions hold.                                                                                                                                                                   |
| Late join or reopening a live meeting                                                                                           | Same as acceptance: an answered request is not asked again, a Pending one is.                                                                                                                     |
| Microphone permission denied                                                                                                    | No capture. Show the state with **Open settings**. Start when permission is granted.                                                                                                              |
| Microphone change or device loss (D6)                                                                                           | Close the session as today. Open a new session automatically after fresh authorization once a device is available.                                                                                |
| Transient authorization failure within the lease                                                                                | The same session goes on ([offline recording](024-recording-lifecycle.md#offline-recording-fr-040-2026-12-25)).                                                                                   |
| Authorization lost at the [offline limit](024-recording-lifecycle.md#offline-chunks-on-disk-fr-040-2026-12-25), or reconnection | The session ends as today. When the server is reachable again, start a new session after a fresh check, with bounded backoff.                                                                     |
| Application restart or crash (D5)                                                                                               | Startup marks the unclosed session Interrupted as today. When the meeting is opened and the notice is visible, start a new session only after a fresh check, current consent and no privacy hold. |
| Leader ends the meeting                                                                                                         | Stop with a **Meeting ended** reason that is not an error. No restart.                                                                                                                            |
| Privacy stop                                                                                                                    | Stop and hold until released.                                                                                                                                                                     |
| Decline, withdrawal, sign-out or session expiry                                                                                 | Stop. No restart.                                                                                                                                                                                 |

Every automatic start creates a new local session with a fresh capture generation. Sessions never resume across a restart. Coverage already handles several sessions per participant (ADR 005, ADR 030).

## Policy acceptance

A versioned **recording and AI processing policy** is stored like the consent notice, with immutable versions and an append-only acceptance history per account. Registration requires the current version to be accepted explicitly, with nothing pre-ticked. Existing accounts have no acceptance after the migration. At their next sign-in they are asked to accept, and until they do the server refuses a recording-consent grant. Other account and project use is unaffected. A new policy version needs a new acceptance before the next grant. Grants made earlier stay valid for their meeting, as notice versions do today.

Account acceptance never replaces the meeting's recording request. Recording still needs the explicit per-meeting acceptance of the versioned meeting notice (ADR 015). The policy is checked **only when consent is granted**. It is not a new input to processing eligibility, so the audio read and the transcript-publishing consent predicate stay unchanged. [ADR 030 D7](030-processing-jobs.md#provider-consent-d7) still applies: the active meeting notice must name third-party processing before real audio or transcripts go to a provider, whatever the account policy says.

## Invariants

- No capture before server-confirmed acceptance. Main's lease, PCM refusal after expiry and per-generation capture are unchanged (ADR 024).
- Consent semantics are unchanged: append-only events, no re-grant after withdrawal, a repeated acceptance of the same notice keeps the grant (Task 3.22). [ADR 030 D5](030-processing-jobs.md#withdrawals-during-a-job-d5), the checked audio read and the ADR 033 results rules and planned hardening keep their consent predicate.
- Upload guarantees are unchanged: SHA-256 idempotent receipts, offline retry and resume, synchronous withdrawal holds, manifest sealing and server quarantine (ADR 018, ADR 027).
- Recovery guarantees are unchanged: the SQLite journal, Interrupted marking, preserved chunks and the transient-recovery rules. Recovery never resumes an old session.
- Electron security is unchanged: context isolation, sandbox, typed and sender-validated IPC, the token kept in main, audio-only permission grants (NFR-001, ADR 016).
- Logs and reports carry no audio, transcript, control text, raw observation or credential (NFR-003).
- Presence stays information only and never starts, pauses or stops capture (ADR 028).

## Planned contract and storage changes

Each change below lands in its own PR and needs approval there, under the same rule as decision M8 of the results work.

- **API migration** (after the planned results hardening migration): a policy version table and an append-only policy acceptance table. No change to the consent, attendance or meeting tables.
- **Account contract:** the registration body names the accepted policy version, plus a current-policy read and an acceptance write. A grant without current acceptance is refused with a new error code.
- **Consent roster:** an owner and leader read of current members with display name, attendance and consent, under a new capability in the ADR 014 table. It widens the [ADR 029](029-leader-live-status.md#display-names-contract-change-accepted-2026-12-23) display-name rule to members who have not joined, and only for those two roles.
- **Pending requests:** a read of the caller's live meetings whose request is still Pending.
- **Mute mode vocabulary:** `MuteMode` gains `compatibility`. `default` stays readable for older desktops and is shown as the retired continue-on-unknown mode.
- **Desktop journal:** a privacy hold table, and a non-error `meeting-ended` stop reason if stop reasons are stored.

## Delivery plan

| Step | Scope                                                                                         | Areas                     |
| ---- | --------------------------------------------------------------------------------------------- | ------------------------- |
| 0    | This ADR and the requirement, traceability and instruction updates                            | Documentation             |
| 1    | Clean, non-error stop when the meeting ends; distinct withdrawal stop reason                  | Desktop main              |
| 2    | Policy versions and acceptance; grant refusal                                                 | API, contracts, migration |
| 3    | Policy acceptance at registration and for existing accounts                                   | Desktop                   |
| 4    | Consent roster and pending-request reads                                                      | API, contracts            |
| 5    | Leader consent panel                                                                          | Desktop                   |
| 6    | Recording request prompt and request card with mode choice                                    | Desktop                   |
| 7    | Strict default and Compatibility mode                                                         | Desktop, contracts        |
| 8    | Automatic start after acceptance; manual controls removed; privacy stop and hold; status card | Desktop                   |
| 9    | Automatic new session after device change, reconnection and restart                           | Desktop                   |
| 10   | Acceptance evidence and remaining documentation                                               | Documentation             |

Step 8 is delivered by [FR-040](../requirements/SRS.md#fr-040) on 2026-12-22 ([ADR 040](040-meeting-host-authorization.md#start-recording-with-no-participant-action-fr-040-2026-12-22)), with the Host's group window of ADR 037 in place of acceptance: the manual controls are removed, and the privacy stop and its durable hold (local journal schema 9) work as described above. The release is labelled **Record again**, the maintainer's choice, rather than Allow recording again. Of step 9, a microphone change and a reopened room or reconnect start a new session by themselves; a recovery after a restart starts again when the participant opens the meeting room, because capture never runs with the room closed. Before step 8 landed, the desktop kept the manual controls and the old requirement evidence described them. The schema-hardening migration of the results work lands before step 2. The results publishing and read PRs touch other modules and can proceed in parallel. Real-meeting end-to-end acceptance runs on the new flow.

## Proposed details (confirm in the implementing PR)

1. **Mode changes during a meeting.** A change to Strict applies at any time. A change to Compatibility after acceptance shows the same warning. Any change ends an active override (ADR 025 `mode_switch`).
2. **Mode preselection.** Each request card preselects Strict. Choosing Compatibility is an explicit choice for that attendance and is not carried over silently.
3. **Unknown mute notice.** In Strict it explains the pause and what makes recording possible, with no override. In Compatibility it keeps **I'm unmuted, record anyway**. Its **Stay paused** leaves recording paused without creating a manual pause.
4. **Removed members.** A member removed during a live meeting disappears from the Pending roster unless they already have attendance. Attendance rows stay.
5. **Reconnection backoff** for a new session after a lost authorization uses the shape of the upload retry schedule (ADR 027), with each delay capped at the five-second heartbeat interval. Every attempt still needs a fresh check.
6. **Developer override.** `TRACEMATE_RECORDER_MUTE_MODE` stays available for tests and development only. Production uses the participant's choice.

## Amended by ADR 037

[ADR 037](037-account-recording-consent.md) (accepted 2026-12-16) amends D2, D3, D4, D8 and D9 and the invariant "no re-grant after withdrawal". Consent moves to the account and is given at registration and in Settings. Starting a meeting no longer issues a recording request, the leader starts recording with a separate action, and the per-meeting Accept and Decline card is removed. Withdrawal is not terminal and audio recorded before it is kept. Delivery steps 2 and 3 become FEAT-01, steps 4 and 5 become the leader side panel, step 6 is cancelled, and step 8's start after acceptance becomes the leader's Start Recording. The rest of this ADR stands. **FEAT-03 (2026-12-17)** removes the per-meeting Accept and Decline from the desktop ([desktop part](037-account-recording-consent.md#feat-03-desktop-part-as-delivered-2026-12-17)). The leader and live status show Consented, No consent and Withdrawn. Until the leader's Start Recording lands, a person who agrees again during a live meeting enables the microphone again in the meeting room.

## Amended records

[ADR 003](003-unknown-mute.md), [ADR 012](012-account-sessions.md), [ADR 015](015-meetings-and-consent.md), [ADR 016](016-microphone-access.md), [ADR 024](024-recording-lifecycle.md), [ADR 025](025-unknown-mute-notice.md), [ADR 027](027-upload-queue.md), [ADR 028](028-recorder-presence.md) and [ADR 029](029-leader-live-status.md) carry a short note pointing here. Their implemented behavior stays accurate for the code until the delivery step that changes it.

[SRS](../requirements/SRS.md#approved-deviations-from-features), [traceability](../requirements/TRACEABILITY.md#leader-orchestrated-recording-adr-034) and the [decision register](README.md)
