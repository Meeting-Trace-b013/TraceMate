# ADR 028 · Live recorder presence: heartbeat and No signal after 20 seconds

> **Superseded in part (DOC-02, 2026-12-23).** Projects have three roles, Leader, Co-Leader and Member ([ADR 039](039-project-leadership.md)); owner and reviewer are gone. Presence is read in the meeting panel by the current Host, the Leader and every Co-Leader ([ADR 040](040-meeting-host-authorization.md), [FR-039](../requirements/SRS.md#fr-039)), and the mute mode is always `default` ([ADR 042](042-default-mute-only.md)). The text below records the decision as it was made.

**Status** Implemented for Task 3.3 on 2026-12-11. Automated checks pass and the PowerShell steps ran against a real API ([evidence](../TEST_STRATEGY.md#recorder-presence-task-33)). Nothing here is marked Verified: the leader panel now exists (Task 3.8, [ADR 029](029-leader-live-status.md)) but has run only on one Windows laptop against synthetic heartbeats, the maintainer ran the desktop table of step 6 on one Windows laptop and reported that every row matched, but the connection-loss check, two laptops, macOS and hosted CI have not run. The rules in [Implemented choices](#implemented-choices-within-the-accepted-contract) are choices within the draft contract. The rules in [Proposed details](#proposed-details-accepted-2026-12-23) were accepted as implemented on 2026-12-23. [FR-019](../requirements/SRS.md#fr-019), [FR-018](../requirements/SRS.md#fr-018), [NFR-003](../requirements/SRS.md#nfr-003), [ADR 005](005-upload-coverage.md), [ADR 014](014-project-authorization.md) and [ADR 015](015-meetings-and-consent.md) apply. [ADR 034](034-leader-orchestrated-recording.md) amends it on 2026-12-15 ([below](#amended-by-adr-034)).

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Behavior

While a participant has a verified microphone lease for a live meeting, Electron main sends one report every 5 seconds and one at once when the recorder's status or pause reason changes. The API stores only the latest report per participant. The owner and leader read it on the participant list. A participant reads their own on the own-attendance route. A report more than 20 seconds old reads as **No signal**. Presence is information for the leader. It never starts, pauses or stops capture, never changes consent, a recording session, a manifest or upload coverage, and a missing heartbeat never removes an expected recording ([ADR 005](005-upload-coverage.md)).

## Server

`PUT /api/v1/meetings/{meetingId}/participants/me/recording-presence` (operation `reportRecordingPresence`) takes exactly six fields: `status` (`idle`, `recording`, `paused`), `pauseReason`, `muteMode`, `chunksSaved`, `chunksUploaded` and `chunksWaiting`. Extra fields are rejected, so raw mute button text, device names and a client clock cannot arrive. The route has no participant ID: it can only write the caller's own attendance.

| Condition                                           | Response                               |
| --------------------------------------------------- | -------------------------------------- |
| No or invalid session                               | 401                                    |
| Malformed meeting ID, malformed or unsupported body | 400 `invalid_input`                    |
| Not JSON                                            | 415 `unsupported_media_type`           |
| Body over 4096 bytes                                | 413 `body_too_large`                   |
| Caller is not a member of the meeting's project     | 404 `meeting_not_found`                |
| Caller has not joined the meeting                   | 404 `participant_not_found`            |
| Consent is pending, declined or withdrawn           | 403 `recording_consent_required`       |
| Meeting is scheduled or ended                       | 409 `meeting_not_live`                 |
| Valid                                               | 200 with the stored `RecorderPresence` |

Authorization runs before the body is read, as for every scoped write ([ADR 014](014-project-authorization.md)). The capability is `presence.reportOwn` for all four roles, because every role can join and record. The 403 and 409 codes match the recording routes ([ADR 018](018-audio-chunk-intake.md)) and the meeting routes. The transaction locks the meeting row and then the attendance row, the same order as a consent decision, so a withdrawal and a report cannot cross.

**Storage.** Migration `0006_recorder_presence` adds `recorder_presence`: one row per participant with status, pause reason, mute mode, three chunk counts and `last_heartbeat_at`. Checks require a pause reason exactly when the status is `paused`, restrict the three enums and bound the counts. `no_signal` is never stored.

**Ordering.** `last_heartbeat_at` is the server's receive time, taken before authorization and the body. The write is an upsert that only replaces a row whose time is not later. A report received earlier than the stored one changes nothing and the answer is the stored presence. A repeat at the same instant replaces the row, so a replay is harmless. The client clock is never used.

**Deriving No signal.** On every read, if `now - last_heartbeat_at` is more than 20 000 ms the presence is returned with `status: no_signal`, `pauseReason: null` and the last known counts, mute mode and `lastHeartbeatAt`. Exactly 20 000 ms is still live. No job or write happens when time passes, so the next report recovers the state at once. A participant who never reported has `recorderPresence: null`. The clock is injected into `buildServer({ clock })`, and the interval and timeout are the named constants `recorderHeartbeatIntervalMs` and `recorderNoSignalAfterMs` in `@tracemate/contracts`, used by both the API and the desktop.

**Reads.** `GET /meetings/{id}/participants` (owner and leader, `attendance.read`) and `GET /meetings/{id}/participants/me` return `recorderPresence`. Joining again returns it too. A member or reviewer cannot list other participants (403).

## Desktop

The reporter ([presence-reporter.ts](../../apps/desktop/src/main/presence/presence-reporter.ts)) runs in Electron main and uses the existing authenticated API client. The renderer sends nothing.

- **Start.** After the microphone lease is verified (consent granted, meeting live), with an immediate first report.
- **Cadence.** Every 5 seconds, scheduled from the start of the previous report like the authorization poll ([ADR 024](024-recording-lifecycle.md)). A change of status or pause reason sends at once. One request is in flight at a time. A change during a request produces one follow-up with the state at that moment. A missed report is never queued or repeated.
- **Timeout.** 3 seconds per request, well under the interval.
- **State.** `recording` and `paused` come from the recorder's snapshot, `idle` from every other state including starting and stopping. The mute mode is always `default` ([ADR 042](042-default-mute-only.md) removed `TRACEMATE_RECORDER_MUTE_MODE`, and the API refuses `strict` in a heartbeat). The three counts are the upload queue's saved, uploaded and waiting counts for the meeting.
- **Pause reasons.** `mute_detected`, `mute_unavailable`, `manual`, `device_interrupted` and `permission_lost` map to themselves. The desktop-only `authorization_unavailable` (paused while recording authorization cannot be verified) is sent as `permission_lost`. No enum value was added.
- **Failure.** A network error, timeout, 429, 5xx or rejected body keeps the schedule and is logged once per outcome class. A 401 ends the sign-in as any rejected request does. A 403, 404 or 409 ends reporting, because consent or the meeting is gone and main's own authorization check handles the recorder. The reporter can only read the recorder and the queue, and a test runs the real recorder with the report failing five ways.
- **End.** Reporting stops on Stop, Disable microphone, sign-in, registration, sign-out, a lost authorization, window close and quit. A Stop the participant chose, and a device or storage failure, first send one last `idle` report with a 2-second timeout and no retry. Sign-out, quit, window close and lost authorization send nothing more, except the Host's stop of group recording: since 2026-12-25 it sends the same last `idle` report, so the panel does not keep Recording for 20 seconds.
- **Privacy.** Reports and logs carry the fixed fields above only. The token stays in main. Logs hold outcome classes, status codes and error codes.

## Implemented choices within the accepted contract

1. A heartbeat with a status other than `paused` must send `pauseReason: null`. The draft schema allows a reason with `idle` or `recording`, which has no meaning. The route returns 400, the table has a check, and the OpenAPI text says so. The JSON schema itself is unchanged.
2. `no_signal` carries a null pause reason and the last known counts and mute mode.
3. The write needs current granted consent and a live meeting. A declined, withdrawn or pending participant, and an ended meeting, are rejected.
4. The leader's view of a participant who never reported is `null`, not No signal.
5. The participant who stopped on purpose shows IDLE for up to 20 seconds and then No signal, because reporting ends with the lease.
6. `presence.reportOwn` is a separate capability, so presence can be restricted without touching recording writes.
7. Migration count assertions in the replay tests moved from six to seven. Nothing else in them changed.

## Proposed details (accepted 2026-12-23)

1. **Reason for a paused authorization check.** `authorization_unavailable` is reported as `permission_lost`. `device_interrupted` is the other candidate. Adding an enum value is a contract change and was not made. Since Task 3.9 the leader panel words `permission_lost` as "Recording permission lost or can’t be verified", so the label stays true for both meanings ([ADR 029](029-leader-live-status.md#pause-reason-task-39)). If the team adopts a separate code, only that label and its hint need to change.
2. **Stricter body rule.** Rejecting a pause reason on `idle` and `recording` (above) should be written into the JSON schema.
3. **No signal also means stopped.** After a Stop the participant is IDLE and then No signal. A leader panel (Task 3.8) may want a joined, consented, not-recording participant to stay IDLE. That needs reports to continue after Stop, which the task rules out. Task 3.8 shows the current behavior and explains No signal as "stopped, closed the app or lost connection" ([ADR 029](029-leader-live-status.md)). The proposal is still open.
4. **Last report on Stop.** The one idle report on a chosen Stop is an addition to "stop sending on Stop". Remove it if the team prefers a plain stop.
5. **Presence after the meeting ends or consent is withdrawn.** The last report stays readable and turns into No signal after 20 seconds. Clearing it is a policy choice.
6. **Rate.** A report on each change has no minimum spacing. One request is in flight at a time and changes are rare.
7. **Index for large meetings.** The participant list joins on the primary key and pages by 50, so no extra index was added.

## Limits and what is not claimed

- The leader panel is implemented in Task 3.8 ([ADR 029](029-leader-live-status.md)). It shows Paused without its reason, which is Task 3.9. The PowerShell steps in the [test strategy](../TEST_STRATEGY.md#recorder-presence-task-33) still show the API result directly.
- The recording-coverage and finalization routes are still planned ([ADR 005](005-upload-coverage.md)), so "presence does not change coverage" is checked through the recording, consent and meeting rows that coverage will read, not through those routes.
- An outage that makes the authorization check fail stops capture for the reason in [ADR 024](024-recording-lifecycle.md), not because of presence. The heartbeat and the lease share a network path, so a physical cut cannot isolate a heartbeat failure. The automated recorder test does.
- Two-laptop, macOS, hosted CI and connection-loss evidence are pending. The desktop table of step 6 ran once on one Windows laptop, as reported by the maintainer.

## Amended by ADR 034

Under [ADR 034](034-leader-orchestrated-recording.md), recording stops on its own when the meeting ends or after a privacy stop, so proposal 3 (No signal also means stopped) loses its manual-Stop case. A participant held by a privacy stop reports Idle and then No signal. The `manual` pause reason is no longer produced by the desktop after delivery step 8. `muteMode` gains `compatibility` (step 7, a contract change approved in that PR), and `default` stays readable from older desktops. Presence still never starts, pauses or stops capture.

[OpenAPI](../api/openapi.yaml), [contract notes](../api/CONTRACT_NOTES.md#recorder-presence), [live HTTP suite](../../apps/api/tests/presence.integration.ts), [desktop tests](../../apps/desktop/tests/presence-reporter.test.ts) and [recorder test](../../apps/desktop/tests/presence-recorder.test.ts)
