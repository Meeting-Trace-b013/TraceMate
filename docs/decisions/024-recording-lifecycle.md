# ADR 024 · Recording lifecycle and crash recovery

**Status** Proposed for Task 2.11 on 2026-12-09. [ADR 034](034-leader-orchestrated-recording.md) amends it on 2026-12-15 ([below](#amended-by-adr-034)). [FR-008](../requirements/SRS.md#fr-008), [FR-009](../requirements/SRS.md#fr-009), [FR-021](../requirements/SRS.md#fr-021), [FR-022](../requirements/SRS.md#fr-022), [FR-024](../requirements/SRS.md#fr-024) and [NFR-001](../requirements/SRS.md#nfr-001) apply. [ADR 003](003-unknown-mute.md) defines mute policy and [ADR 004](004-local-recovery.md) defines the recovery behavior.

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

> **Superseded in part (DOC-23, 2026-12-26).** Manual Start, Pause, Resume and Stop are removed: recording follows the Host's group recording, and the participant has only **Privacy stop** and **Record again** ([FR-040](../requirements/SRS.md#fr-040), [below](#amended-by-adr-034)). Strict is removed ([ADR 042](042-default-mute-only.md)), and there is no in-meeting decline; consent belongs to the account and withdrawal is not final ([ADR 037](037-account-recording-consent.md)). The text below records the decision as delivered.

## State and authority

| Current state            | Event                                                                          | Result                                                                                                                                                                                                                                     |
| ------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Idle                     | Start with verified own attendance, live meeting and granted consent           | Open a journal session and apply the policy. It can record with unavailable conferencing checks and discloses them. (Strict, which started paused until the applicable checks passed, was removed by [ADR 042](042-default-mute-only.md).) |
| Recording                | Manual Pause or a Smart Mute block                                             | Stop accepting PCM, invalidate the capture generation, seal accepted samples and journal Pause. The renderer releases the worklet, recording stream and preview.                                                                           |
| Paused                   | Manual Resume, or the policy settles on recording                              | Clear only manual inhibit for an explicit Resume. When the policy permits, revalidate the same authorization lease before journaling Resume and issuing a new capture generation in the same local session.                                |
| Recording or paused      | Stop, authorization loss, withdrawal, capture failure, leaving or orderly quit | Invalidate capture and pending resume, seal accepted samples, wait for queued writes and close the session. A new recording always requires a new explicit Start.                                                                          |
| Unclosed journal session | Startup after an unexpected exit                                               | Verify file and journal integrity, mark Interrupted and leave the microphone idle.                                                                                                                                                         |

**Workspace navigation (FE-03, proposed).** Leaving the meeting room still unmounts its recorder, which stops capture as in the table. The application shell therefore keeps a participant in the meeting room while the recorder is starting, recording, paused or stopping. Projects, Meetings and breadcrumbs explain that recording must be stopped first and offer only Stay in meeting. Sign-out is never blocked: during capture it asks for confirmation and then stops recording as before. Session expiry or revocation still signs out and stops capture without asking. [Shell record](../design/FE-03-SHELL.md#recording-protection)

The renderer carries the session ID on manual intents and adds the capture generation to PCM and capture failures. An old renderer capture callback, queued batch or in-flight batch delivered after Pause cannot cross into the new generation. Each Resume creates a fresh stream and worklet, which prevents filter state or buffered speech from crossing the boundary. A second Pause or Stop cancels a pending revalidation, including one whose response arrives after withdrawal. Task 2.11 mounts the Task 2.12 policy per recording session. There is one mode ([ADR 042](042-default-mute-only.md) removed `TRACEMATE_RECORDER_MUTE_MODE`, which selected `default` or `strict` at launch). On macOS and Windows, main starts the matching system microphone detector and waits for its bounded first reading before issuing a capture generation. The helper keeps reading while capture is paused or authorization is reconnecting. An initial known mute or exact zero input volume holds both modes. Production Strict stays paused when no conferencing detector is available. A fresh authorization result can resume only when the current mute and manual inputs permit it. Losing the device binding makes the check unknown for that session. An explicit Start creates a fresh binding with the normal authorization checks. The same sample, journal and lease rules apply on both platforms. [ADR 002](002-mute-observations.md#cross-platform-interpretation-task-2133) · [Recorder evidence](../TEST_STRATEGY.md#cross-platform-system-mute-acceptance-task-2133)

## Audio and timing

Each stretch uses the sample clock within its own offset. Sequence numbers stay zero-based and contiguous across stretches. Start offsets and durations are whole milliseconds. A partial chunk's duration is rounded up from its 16 kHz sample count. The first accepted batch anchors both the local monotonic timeline and an estimated UTC first-sample time using the existing nominal 100 ms delivery allowance and 50 ms uncertainty. Since Task 3.7 that UTC time comes from the measured server clock, and clock samples are journaled by media offset on the same monotonic timeline, so pauses and stretches keep their gaps ([ADR 010](010-clock-alignment.md#use)). The session-opening wall clock is paired with the monotonic clock so a later wall-clock adjustment cannot shift an offset, boundary timestamp or clean close timestamp. Since Task 3.7 the clean close timestamp is the session start plus the monotonic time since the first sample, so it is on the same clock as the start.

For the next stretch, main estimates the first sample from its first accepted batch's monotonic arrival and sample count, bounded by the resume grant and the previous chunk's rounded end. Since REC-01 (2026-12-26) the audio engine's processing time replaces the arrival when the page reports it ([ADR 010](010-clock-alignment.md#use)). Offsets reflect the pause and time to reacquire input. The estimated gap has the limits of local batch-delivery timing and millisecond quantization. Future clock synchronization and device alignment measurements are covered by [ADR 010](010-clock-alignment.md). The API's existing sequence, offset, duration, UTC anchor and uncertainty fields can represent these chunks. No wire or PostgreSQL schema change is needed. Captured time counts accepted samples. Elapsed time starts when the session opens, runs through pauses and freezes at Stop.

Pause and Stop seal the main-process buffer. Renderer buffers and unaccepted transfers are discarded at the boundary. A forced kill may lose queued or in-memory PCM that never reached a durable staged file.

## Persistence and recovery

The existing `recordings/v1` profile directory stays in place. SQLite schema v2 adds `recording_events` for Pause and Resume edges, an elapsed checkpoint and an interruption discovery time. The generated session status distinguishes open, closed and interrupted rows. A reason change during a single pause updates the current UI reason. The journal records only the pause and resume edges, with ordered event sequence, reason, elapsed and captured-sample checkpoints and estimated UTC timestamp.

Startup reconciles staged, final, missing, corrupt and orphaned files using the Task 2.10 checks before marking unclosed sessions Interrupted. Reconciliation can be repeated. The interrupt timestamp is the first discovery time. A crash has no reliable end time. The most recent durable elapsed checkpoint and valid saved sample count describe known progress. V1 rows keep their unknown elapsed values, original paths and audio bytes. Main returns recovery metadata to the authenticated account for its requested origin, meeting and participant. The system file browser opens only a verified session directory in the current account and API origin.

## Authorization renewal through a tunnel

Testers reported unexpected `authorization-lost` stops on the Cloudflare Quick Tunnel during Tasks 2.10 and 2.11. Health timings cover a public endpoint. The reports lack authenticated attendance outcomes and local lease timing from the stops, so their causes remain undetermined.

The old fixed polling timer coalesced a tick into an in-flight check. A second check could then wait a full tick, leaving little margin within the previous grant. Controlled delays of 1,005 ms and 1,475 ms with a 130 ms event-loop stall caused that deadline miss even though both attendance responses were within the 1,500 ms request timeout. Main now schedules the next poll from the previous request start. It polls as soon as an overdue check settles, with one request in flight and a nominal 1,000 ms start-to-start interval. Resume waits for any earlier check and requires a check that began after the resume decision.

The 2,500 ms lease and 1,500 ms request timeout apply to periodic checks. Main checks the hard lease deadline whenever validating a grant or accepting PCM. A response at or beyond expiry, a stale response, known withdrawal or meeting end cannot renew capture. At `6cb4510`, all failed checks caused a terminal stop. The approved recovery rule below applies to narrowly defined failures.

The Electron main log uses `[recording-authorization]` followed by structured fields. Terminal reasons distinguish attendance timeout, transport failure, HTTP rejection, malformed responses, local lease and account expiry, rejected authentication, withdrawal and ended meetings. A known HTTP response includes only its numeric status. Transport failures identify whether Fetch had returned headers and include allowlisted runtime error names and codes from the cause chain, including aggregate connection errors. Set `TRACEMATE_RECORDING_DIAGNOSTICS=1` to include successful and late checks for a test run. The timing fields show elapsed request time, remaining time on the prior lease, how overdue the poll was and delay after the timer was scheduled to run. Log entries omit request paths, origins, account and meeting identifiers, response bodies, raw exception text, socket details, credentials, tokens and PCM. [Authorization retest and evidence](../TEST_STRATEGY.md#quick-tunnel-authorization-retest)

### Transient verification recovery

> **Superseded on 2026-12-25 by [offline recording](#offline-recording-fr-040-2026-12-25).** A lost connection no longer pauses or ends an open recording. The text below records the earlier rule.

**Status** Approved for implementation by the Task 2.11 requester on 2026-12-09 in the review conversation for [PR #37](https://github.com/Meeting-Trace-b013/TraceMate/pull/37). FR-008, FR-009, FR-022 and FR-024 apply. See the test strategy for the verified scope and open platform checks.

1. Recover only for an established, still-valid lease attached to an open recording session, including a paused session. Eligible failures are the existing local request timeout or an explicitly recognized transient runtime code (`UND_ERR_SOCKET`, `ECONNRESET`, `ECONNABORTED`, `EPIPE`, `EAI_AGAIN`, `ETIMEDOUT`, `UND_ERR_CONNECT_TIMEOUT`, `UND_ERR_HEADERS_TIMEOUT`, `UND_ERR_BODY_TIMEOUT`). HTTP error statuses, permanent DNS and TLS failures, redirects, invalid responses and unclassified errors remain terminal. A mixed aggregate with an unknown or permanent cause stays terminal. Enabling the microphone and first Start continue to require a successful check.
2. On an eligible failure, main synchronously makes the grant unusable for audio and invalidates the capture generation. Close the worklet and microphone streams, discard buffered and queued unaccepted PCM, and seal only samples already accepted. Record a durable authorization Pause edge if the session was recording. An already paused session retains its existing edge and pause interval. Show **Reconnecting** in the local recording card with **Audio is paused while TraceMate verifies recording consent.** Announce the status once, retain access to manual Pause, Stop and withdrawal, and defer Resume while verification is pending.
3. Keep the original monotonic lease deadline. Send one immediate read-only attendance request, then one more after 200 ms if the first recovery attempt fails transiently and time remains. Keep one in-flight check, cap each retry at the lesser of the remaining lease and the current 1,500 ms request timeout, and independently enforce the original deadline, even with no PCM or a stalled response. If the retry budget is exhausted, end the session. Retry failure and backoff never renew authorization.
4. Renew only on a new full verification of the same account, meeting, participant and granted consent, completed strictly before the old deadline. Clear only the authorization inhibit. When current manual and Smart Mute policy permits capture, journal Resume and issue a new generation and fresh stream and worklet in the same session. Respect the policy's automatic-resume stability check and the existing fresh-check requirement for any later Resume decision. Preserve elapsed time and chunk offsets across the gap. Captured time stays frozen during recovery. Journal a Resume only when capture actually reopens.
5. Withdrawal, rejected or changed authentication, meeting termination, lease expiry, Stop and scope disposal are terminal. Invalidate in-flight work so a late response cannot reopen capture or overwrite a newer session. Treat local withdrawal and Stop as synchronous cancellation. A manual Pause during recovery sets the existing manual inhibit and leaves the session paused after re-verification until an explicit authorized Resume.

The desktop-only `authorization_unavailable` reason is stored by SQLite v3. The upgrade copies every existing event in the same transaction, with original session IDs and sequences. Cloudflare, pooling, API contracts, and chunk wire formats use their existing settings. [Verification cases](../TEST_STRATEGY.md#transient-recovery-acceptance)

### Meeting end and the final chunk (FIX-03)

**Status** Implemented for FIX-03 on 2026-12-15, not Verified on two physical devices. [FR-010](../requirements/SRS.md#fr-010), [FR-011](../requirements/SRS.md#fr-011), [FR-022](../requirements/SRS.md#fr-022) and [FR-026](../requirements/SRS.md#fr-026) apply. [Evidence](../TEST_STRATEGY.md#remote-stop-at-meeting-end-fix-03)

**Problem.** A remote desktop learns of the end from its 1 s attendance poll, so it records up to a poll past the server's `ended_at`. Its last chunk then ends after the meeting end. The API refuses that whole chunk with `422 invalid_recording_timing` ([ADR 018](018-audio-chunk-intake.md)), and the upload queue gives up after its five timing attempts ([ADR 027](027-upload-queue.md)). The chunk's pre-end audio is lost, and the participant's coverage is incomplete. The 2026-12-15 cross-network run measured this: the remote saw the end 1.03 s late and lost sequence 3 of 4.

**Decision.** The API rule is unchanged. The desktop stops producing chunks that cross the end:

1. The own-attendance read carries `meetingEndedAt`, so the poll that reports the end also reports its time ([contract notes](../api/CONTRACT_NOTES.md#meetings-and-consent)). The leader's own End uses the time from its `PATCH` response and stops its recorder at once.
2. A completed chunk stays in memory until an authorization check that began after its last sample finds the meeting live and consent granted. Main then writes it. This is normally about one poll, and never longer than the lease.
3. At a known end, the waiting chunks and the partial chunk are cut at the end minus the clock bound. The cut uses the current server-clock estimate when there is one, and otherwise the session start's own bound ([ADR 010](010-clock-alignment.md)). The widest delivery bound of the session's stretches is subtracted too (REC-04). A waiting chunk that starts after the cut is dropped. Sequences stay contiguous, and the journaled session ends at the cut.
4. If a loss says nothing about the meeting (a timeout, a transport or HTTP failure, an expired lease), main asks once more and retries once after 200 ms. If the end is still unknown, the audio is written as captured. The API still refuses any part that falls after an end it has, so coverage stays incomplete rather than wrong.
5. Withdrawal, a decline, a sign-in loss and an identity change are never treated as a meeting end. Nothing is cut, and the hold and quarantine paths are unchanged.

**Trade-offs.** A crash loses the waiting audio as well as the partial chunk, at most about one more poll interval. About one clock bound (typically 50 to 70 ms) of pre-end audio is cut, so nothing after the end can be admitted. Polling is kept rather than a push channel: the measured observation delay is one poll plus the round trip, and the cut makes that delay harmless.

### Host stop and the final chunk (FR-040, 2026-12-24)

**Status** Implemented, not Verified on two physical devices. [Evidence](../TEST_STRATEGY.md#host-stop-and-the-final-chunk-fr-040)

**Problem.** FIX-03 covered the meeting end only. When the Host stops the group recording and the meeting goes on ([ADR 040](040-meeting-host-authorization.md)), a desktop also records a little past the stop. The API accepts audio only inside a recording window, so it refused the whole final chunk, up to 10 seconds, five times and the queue gave up.

**Decision.** The Host's stop is handled like the meeting end:

1. The own-attendance read carries `recordingStoppedAt`, the stop of the latest closed window. It stays readable after a new window opens. A desktop uses it only when it is not before the start of the window it was recording in.
2. When the poll finds the window closed or replaced, the waiting audio is cut at that stop minus the clock bound. A meeting that ended after the Host's stop is cut at the stop.
3. The meeting page closes its recorder as soon as a realtime event tells it that recording stopped or the meeting ended, often before the poll. A stop from the app's window therefore asks the server once (at most 1.5 s) where recording ended. The microphone is already off while it waits. If the window is still open, as after a Privacy stop, everything is kept.
4. With an older server, or when the server cannot be reached, the audio is written as captured, as before.

Withdrawal, a decline, a sign-in loss and an identity change still cut nothing.

### Offline recording (FR-040, 2026-12-25)

**Status** Implemented, not Verified on two physical devices. The maintainer asked for it on 2026-12-25 with a limit of 10 minutes. [Evidence](../TEST_STRATEGY.md#offline-recording-fr-040)

**Problem.** In the team test of 2026-12-25 the Host's connection was slow for about 10 seconds. The 2.5 s lease ran out, the recording ended, and it started again only after 3 minutes 42 seconds. Another laptop lost 6 seconds. All of that speech was lost. The room tried again only on a realtime signal, and a short outage can leave the stream open, so no signal came.

**Decision.**

1. A recording that is already open goes on while the server cannot be reached, for at most 10 minutes after the last check that succeeded. Unreachable means a timeout, any transport failure, or a gateway's 502, 503 or 504. Every other answer comes from the server and is final, as before. Turning on the microphone and starting a recording still need a successful check.
2. Main keeps asking once a second. The recorder shows **Recording offline**. Smart Mute, Privacy stop and a withdrawal made on this computer work as usual and take effect at once.
3. Completed chunks wait in memory (and, since the [next section](#offline-chunks-on-disk-fr-040-2026-12-25), encrypted on disk) until a check that began after them succeeds, the FIX-03 rule. Nothing recorded offline is written or uploaded before that. If the Host stopped or the meeting ended meanwhile, the waiting audio is cut at the server's time.
4. After 10 minutes the recording ends and the waiting audio is written as captured. The API still refuses any part outside the recording and consent windows.
5. After any failed check the room tries again by itself after 1, 2, 4 and then every 5 seconds, and at once on a realtime signal. Privacy stop holds this off.
6. A computer that slept ends the recording and starts a new one, because no audio connects the two.

**Trade-offs.** The microphone can stay on for up to 10 minutes after the Host stopped, or after a withdrawal made on another device, because this laptop cannot know. Audio after the Host's stop is removed before it is saved. After a withdrawal made elsewhere the audio is saved on the person's own computer and the API refuses the part after it. If the app crashes while offline, the audio since the connection was lost is gone, at most 10 minutes (about 19 MB of memory).

### Offline chunks on disk (FR-040, 2026-12-25)

**Status** Implemented, not Verified on two physical devices. The maintainer approved the plan on 2026-12-25. It amends points 1, 3 and 4 and the crash trade-off above. [Evidence](../TEST_STRATEGY.md#offline-chunks-on-disk-fr-040)

**Problem.** Offline audio waited in memory only, so a crash lost all of it. At the 10-minute limit the audio was saved without knowing whether the Host had stopped. A person whose internet drops also leaves the online meeting, so nobody hears what a long offline recording keeps.

**Decision.**

1. While the server cannot be reached, each finished chunk is also stored in the local journal (`held_chunks`, schema v11), encrypted with the operating system's key as the sign-in is ([ADR 017](017-desktop-sessions.md)). It is not a saved chunk: it is never uploaded or shown as saved. The row is removed when the server confirms the chunk and it is saved.
2. When a recording ends offline and nobody can say where recording stopped, the chunks stay there. This covers a crash, a quit, a stop and the limit.
3. They are settled when the realtime stream reconnects or a meeting changes, when the app starts, and before the same participant's next recording opens, because chunks upload in the order they were recorded. The server is asked where recording stopped. Audio from after that is deleted. The rest is saved and uploaded. Without an answer they wait, except before a new recording, when they are saved as captured. The API still refuses what is outside the recording and consent windows.
4. The recording manifest is not sealed while a chunk waits.
5. An open recording ends after 2 minutes without any network connection, counted from when the operating system reports none. A connection that returns in between starts the count again. When the system reports a connection, as on Wi-Fi without internet, the 10-minute limit applies. A new recording starts by itself when the server answers.

**Trade-offs.** A crash still loses the unfinished chunk, up to 10 seconds. Where the system offers no real encryption, waiting audio stays in memory only, as before. If the system key changes, the waiting chunks cannot be read and are dropped. People who sit in one room can still hear someone whose internet dropped, and that speech is not recorded after 2 minutes. A computer whose first upload had not reached the server when the meeting ended can still register it for 24 hours ([ADR 027](027-upload-queue.md#late-upload-sessions-fr-010-2026-12-25)).

## Amended by ADR 034

[ADR 034](034-leader-orchestrated-recording.md#automatic-start-stop-and-recovery) changes the state table above, in delivery steps 1, 8 and 9:

- **Idle → Recording** follows server-confirmed acceptance automatically. "A new recording always requires a new explicit Start" no longer holds. A new session needs a fresh authorization check, current consent, a live meeting, microphone permission, a visible recording notice and no privacy hold.
- **Manual Pause, Resume and Stop are removed.** The privacy stop ends the session like Stop and sets a durable local hold. Only the participant's explicit release, followed by fresh authorization, lifts it. The main-process manual inhibit stays as the mechanism behind the hold.
- **Meeting end** stops with a non-error reason instead of `authorization-lost`.
- **After a terminal stop the participant did not choose** (device loss or change, lost authorization after the retry budget, a restart that left a session Interrupted), a new session starts automatically once the start conditions hold again. Recovery still marks the old session Interrupted, and no session is ever resumed.

The lease, the transient recovery rules (until [offline recording](#offline-recording-fr-040-2026-12-25)), capture generations, the journal and the timing rules are unchanged. The FE-03 rule that keeps a recording participant in the meeting room still applies.

[Manual acceptance](../TEST_STRATEGY.md#recording-lifecycle-manual-check), [macOS physical microphone results](../TEST_STRATEGY.md#macos-physical-microphone-acceptance) and [traceability](../requirements/TRACEABILITY.md#task-211--recording-lifecycle-and-crash-recovery)
