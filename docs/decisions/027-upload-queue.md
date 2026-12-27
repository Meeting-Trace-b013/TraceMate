# ADR 027 · Upload queue with retry and resume after restart

**Status** Implemented for Task 3.6 on 2026-12-10. Manifest sealing was added on 2026-12-13 as desktop manifest sealing (unassigned), described under [Manifest sealing](#manifest-sealing-desktop-manifest-sealing-unassigned). Task 3.7 (2026-12-13) opens sessions with a start measured against the server clock and fills the manifest's clock samples ([ADR 010](010-clock-alignment.md)). Automated and local Windows checks pass ([upload queue](../TEST_STRATEGY.md#upload-queue-task-36), [sealing](../TEST_STRATEGY.md#desktop-manifest-sealing-unassigned)). Nothing here is marked Verified: macOS hardware, the two-laptop run (Task 3.18), a stable tunnel, a screen reader and hosted CI have not run. The rules in [Implemented choices](#implemented-choices-within-accepted-rules) are choices within the accepted [ADR 004](004-local-recovery.md), [ADR 005](005-upload-coverage.md) and [ADR 018](018-audio-chunk-intake.md) rules. The rules in [Proposed details](#proposed-details-accepted-2026-12-23) were accepted as implemented on 2026-12-23. [FR-008](../requirements/SRS.md#fr-008), [FR-010](../requirements/SRS.md#fr-010), [FR-011](../requirements/SRS.md#fr-011), [FR-022](../requirements/SRS.md#fr-022), [NFR-001](../requirements/SRS.md#nfr-001), [NFR-002](../requirements/SRS.md#nfr-002) and [NFR-004](../requirements/SRS.md#nfr-004) apply. The functional source is Features section 4.5 (local persistence and upload). [ADR 034](034-leader-orchestrated-recording.md) amends it on 2026-12-15 ([below](#amended-by-adr-034)). FEAT-03 (2026-12-17) implements the [ADR 037](037-account-recording-consent.md) amendment: the queue no longer checks consent, a withdrawal no longer holds uploads, and the consent rules below are rewritten ([below](#amended-by-adr-037)).

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

Neither change adds a server endpoint or changes a contract. Sealing calls the route that Task 3.2 implemented. Every server need that the work exposes is a proposal below.

## Behavior

Electron main uploads each saved FLAC chunk as soon as it is journaled. The recorder never waits for the network and never calls the queue: `notifyChunk` returns at once, and capture, Pause, Resume, Stop, Smart Mute and consent behave as before. Uploading never starts the microphone. After a restart, crash or sign-in the queue rebuilds itself from the SQLite journal and uploads the saved chunks of Interrupted sessions in recording order, without a recorder.

Before each send, in this order:

1. The signed-in account and the pinned API origin match the queue's scope.
2. The server still shows this participant in the meeting (revalidated through the read-only attendance route after a restart, after a long pause and at least every 60 seconds).
3. An API recording session is open and mapped to the local session.
4. The chunk's file exists and its length and SHA-256 match the journal.

Consent is not one of the checks since FEAT-03 ([ADR 037](037-account-recording-consent.md#amendment-one-recording-across-consent-windows-2026-12-17)). The recorder writes a chunk only while consent is granted, and the server judges each chunk by the consent window it was captured in. Until FEAT-03 the list also held "no decline or withdrawal is waiting to reach the server" and "the server still shows this participant's consent as granted".

A failed check never sends. A missing or corrupt file is marked `failed` with `file_missing` or `file_corrupt`, reported and skipped, and the rest of the queue continues. The audio stays on this computer.

## Scope and ordering

A queue belongs to one API origin, account, meeting and participant. It sends one chunk at a time per participant, in API sequence order, so a chunk never overtakes one that is waiting to retry. At most two participants upload at once, which leaves room for the API's eight intake slots ([ADR 018](018-audio-chunk-intake.md)). The renderer sees counts and a reason code for its own meeting only. It never receives a token, header, path, hash or audio.

## Opening the API session

The API accepts one open recording session per participant and has no read route for it. Main opens it before the first chunk with the first local session's stored `startedAt` and `clockUncertaintyMs` (measured against the server clock since Task 3.7), the consent record ID, `audio/flac`, one channel, 16,000 Hz and the mute mode recorded with the local session. Since FEAT-03 the consent record ID is the grant stored on that first local session (`recording_sessions.consent_id`, the grant whose window the capture began in). A session recorded before schema v8 has none and uses the grant remembered in `upload_grants`. The Idempotency-Key and the request fields are persisted in `upload_sessions` **before** the POST, so a restart in the middle of opening replays the same request and gets the same session. The API session ID and its open time are stored together once the response arrives.

A later local session of the same participant and meeting (Stop, then Start again) maps onto the same API session with a continuing API sequence. Its start offset is shifted by the difference between the two sessions' `startedAt` values.

**Waiting for a measured start (Task 3.7).** While a local session is still recording and its start came from the laptop's own clock because no server sample existed yet, the queue neither opens the API session on it nor sends its chunks. It checks again every second for up to 60 seconds from the first audio sample. Nothing is sent that a measured start could still change. After 60 seconds, or for a session that is no longer recording, the stored start is used. [ADR 010](010-clock-alignment.md#use) A chunk whose mapped offset would fall before the API session start fails with `timing_rejected` and keeps its audio.

A failed open request blocks the participant's session and is reported once, with no retry, when it is permanent: 409 `meeting_not_live` gives `meeting_not_live`, 409 `upload_window_closed` gives `window_closed`, 409 `participant_left` gives `left_meeting`, 409 `project_archived` gives `project_archived`, any other 409 (including `recording_already_open`) gives `session_conflict`, 422 gives `invalid_audio` (unsupported format), or `timing_rejected` after the retries described under [Clock and timing rejections](#clock-and-timing-rejections-implemented-choice), and 400 or 415 gives `rejected`. A 404 and 401 are handled as for a chunk. A 403 is named by its code (REC-05): `group_recording_inactive` (the start is outside every Host recording window) gives `recording_window_mismatch`, `recording_consent_required` (the start is outside the grant's window) gives `consent_not_covered`, `forbidden` gives `not_permitted`, and any other gives `refused`. Until REC-05 every 403 but the consent one was `not_permitted`, so a timing problem was shown as a missing project role. **Retry now** checks these refusals with the server ([Recovery](#recovery-of-refused-recordings-rec-05-to-rec-07-2026-12-26)). Transient failures (network, timeout, 408, 429, 5xx) retry with the same key. `consent_reference_missing` comes from the local check before any request (no stored grant for the session), not from the open response.

## Response handling

| Response                                                        | Class                        | Result                                                                                                                                                                                     |
| --------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 201                                                             | Receipt                      | The journal marks the chunk uploaded and stores the receipt time. The legacy `upload_state` becomes `uploaded` in the same transaction.                                                    |
| 200                                                             | Replay receipt               | The same, once. A crash between the server commit and the journal update therefore ends with one stored chunk.                                                                             |
| 200 or 201 whose body names another session, sequence or digest | Not a receipt                | Treated as transient (`server_unavailable`). The chunk stays queued.                                                                                                                       |
| 408, 429, 503, other 5xx, timeout, reset, offline               | Transient                    | Retry with the same bytes and headers after backoff. 429 and 503 honour `Retry-After`.                                                                                                     |
| 401                                                             | Authentication               | Stop, keep the queue, end that sign-in and resume when the same account signs in again.                                                                                                    |
| 403 `recording_consent_required`                                | Chunk failed                 | `outside_consent_window` (FEAT-03): the chunk was captured outside every consent window. Never retried. Audio stays. The session is **not** blocked and the next chunk goes on.            |
| 403 `forbidden`                                                 | Session blocked              | `not_permitted`, the project role. Stop for that session. No automatic retry.                                                                                                              |
| 403 or 409 `project_archived`                                   | Session blocked              | `project_archived`. No automatic retry.                                                                                                                                                    |
| Any other 403                                                   | Session blocked              | `refused`, which names no cause it does not know. No automatic retry.                                                                                                                      |
| 404                                                             | Session blocked              | `session_unknown`. No retry.                                                                                                                                                               |
| 409 `upload_window_closed`                                      | Session blocked              | `window_closed`, reported once, never retried.                                                                                                                                             |
| 409 `chunk_conflict`                                            | Chunk failed                 | `chunk_conflict`. The stored chunk has other bytes. Audio stays. The next chunk goes on.                                                                                                   |
| 409 `outside_recording_manifest`                                | Chunk failed                 | `outside_recording_manifest`: the chunk is at or beyond the sealed count and can never be accepted. Never retried. Audio stays. The session is **not** blocked and the next chunk goes on. |
| Any other 409                                                   | Session blocked              | `session_conflict`.                                                                                                                                                                        |
| 413                                                             | Chunk failed                 | `invalid_audio`. Audio stays. The next chunk goes on.                                                                                                                                      |
| 422 `invalid_recording_timing`                                  | Transient, then chunk failed | Retried up to five attempts in all (see below). Then `timing_rejected`. Audio stays. The next chunk goes on.                                                                               |
| Any other 422                                                   | Chunk failed                 | `invalid_audio`. Audio stays. The next chunk goes on.                                                                                                                                      |
| Any other 4xx                                                   | Chunk failed                 | `rejected`.                                                                                                                                                                                |

A blocked session sends nothing more, so its unsent chunks are counted as not sent (failed) instead of waiting, and their audio stays on this computer.

Every retry sends identical bytes and identical `x-chunk-sha256`, `x-chunk-start-ms` and `x-chunk-duration-ms` headers. The bytes are re-read and re-verified against the journal before each attempt.

## Backoff (implemented choice)

Equal-jitter exponential backoff: base 1 s, factor 2, cap 60 s. The delay falls in `[step / 2, step]`, so retries from several laptops spread out. A `Retry-After` header wins, capped at 300 s, plus up to 500 ms of jitter. A seconds value and an HTTP date are both read. After 10 consecutive failures the chunk is reported as stalled, but it stays queued and keeps retrying at the cap. **Retry now** and a network-online hint retry at once, at most once every two seconds.

## Clock and timing rejections (implemented choice)

The API rejects a chunk with 422 `invalid_recording_timing` when it ends after the server's own clock (or the meeting's end), or starts before the allowed capture interval. Since Task 3.7 the session start is measured against that same server clock ([ADR 010](010-clock-alignment.md)), so a laptop whose own clock is minutes off opens its session and uploads normally. This is tested with a laptop two minutes ahead and two minutes behind against the real API. What remains is the measurement bound: a chunk uploaded within its uncertainty of capture can end a few milliseconds after the server's clock, and the same bytes pass once the server's time catches up. A timing rejection, for a chunk or for the open request, is therefore still retried with the normal backoff for up to five attempts in all (about 15 to 30 seconds), shown as `timing_check`, which says that the server has not accepted the time yet. After the fifth, the chunk fails (or the session blocks) with `timing_rejected` and the audio stays. A start taken from the laptop's clock after an offline start that never got a server sample can still be refused this way.

## Consent and withdrawal come first

Rewritten for FEAT-03 (2026-12-17, [ADR 037](037-account-recording-consent.md#feat-03-desktop-part-as-delivered-2026-12-17)). Consent decides what is captured, not what is uploaded:

- A withdrawal stops capture before anything is sent: the consent lease is revoked, the recorder stops and the microphone closes. The withdrawal is saved in `consent_withdrawals` with its request ID and the person's own decision time, measured against the server clock (with no server sample yet it carries no time and the server uses the time it receives it), and the consent outbox delivers it with the same Idempotency-Key until the server confirms it. It survives restarts. Until it is confirmed the recorder refuses to start for that account.
- Uploads do not wait for it. A chunk captured before the withdrawal keeps uploading after it, because the server keeps audio from inside a consent window ([ADR 037](037-account-recording-consent.md#audio-before-a-withdrawal-kept-and-processed)). A chunk captured after it is refused by the server with 403 `recording_consent_required` and fails alone as `outside_consent_window`.
- A new grant in the same meeting reuses the open API session. Its chunks continue the API sequence, and the server accepts them because they fall inside the new window.
- Sign-out, sign-in, account switch and a lost session call `suspend()`: every send is blocked and every request aborted until `accountChanged()` rebuilds the queue for whoever is signed in. One account never sees or sends another's chunks, and a chunk recorded for another origin is never sent to this one. The outbox follows the same account changes.
- An attendance record that belongs to another user, meeting or participant blocks the queue (`consent_not_current`, kept as the code for "this attendance is no longer yours").
- A failed attendance read is temporary unless it is a definite answer about this participant. A 408 or 429 (which the desktop reports as `invalid-response`), a timeout and a 5xx retry with backoff. A 404 or 403 for the attendance read, or an unusable origin, blocks the queue as `consent_not_current`.

If consent is withdrawn on another device, the server sends a `consent` realtime signal to the account's devices. This device rechecks its consent lease at once and stops capture. The server is still the enforcement point: a chunk captured after the withdrawal is refused.

**Before FEAT-03.** A decline or withdrawal created a hold in `upload_holds` that stopped the meeting's queue until the server confirmed it, the queue revalidated consent before each send, and a 403 `recording_consent_required` blocked the whole session as `consent_not_current`. Schema v8 converts any hold still waiting into a withdrawal in the outbox and releases sessions and unsealed manifests blocked as `consent_not_current`, so their audio is judged again by the server.

## Manifest sealing (desktop manifest sealing, unassigned)

Coverage calls a recording complete only when its API session is sealed with the number of chunks to expect ([ADR 030](030-processing-jobs.md#sealing-a-manifest)). The queue calls `PUT /api/v1/recording-sessions/{sessionId}/finalization` itself. One manifest belongs to one API session, so several local sessions of one participant (Stop, then Start again) are sealed together.

### When

All of these must hold:

1. The server says the meeting has ended. It is never sealed while the meeting is in progress, because the participant may Start again and a sealed session refuses every chunk at or beyond its count.
2. The participant has no local recording session still open or awaiting crash recovery in that meeting.
3. Every local chunk of the participant has left `staged`.
4. The API session is open and not blocked, apart from `window_closed`. A sign-out or another account stops it as it stops an upload. Since FEAT-03 consent is not a condition: the manifest describes what was recorded, including audio from before a withdrawal, and the server keeps only what lies inside a consent window.

The meeting status comes from the own-attendance read that the queue already makes (`meetingStatus` in `GET /api/v1/meetings/{meetingId}/participants/me`), so sealing adds no endpoint and no timer. A recording that stops asks again at once. Otherwise the queue asks at most once per 60-second recheck period, and it looks again after a sign-in, an app restart, crash recovery, **Retry now** and a network-online hint. Since 2026-12-25 it also asks at once when a realtime signal says the meeting changed, or after the realtime stream reconnects, so a recording closes within seconds of the meeting end. In the team test that day it took 35 to 46 seconds. If the status cannot be read, sealing waits. A participant who was offline for the whole meeting never opened an API session, so nothing is sealed and the leader sees them as `missing` and can leave them out ([partial finalize](030-processing-jobs.md#partial-finalize-task-34)).

### What is sent

- `expectedChunkCount` is the number of API sequences given to the session. It includes chunks that failed or whose file is missing or corrupt, so the manifest says what was recorded and the leader can leave that participant out. API sequences are assigned as the highest plus one and are never deleted, so they are contiguous from 0. A hole is refused locally and nothing is sent.
- `captureGaps` are the holes between the audio spans on the API session's timeline, after the offset shift. Only the offsets and the two contract kinds leave the laptop. A hole inside one local session comes from a journaled pause and is `paused`. A hole between two local sessions is `paused` when the earlier one ended with the participant's own Stop and `interrupted` otherwise. A pause that was still open when a session closed adds a trailing `paused` gap. A crash with no later audio adds no trailing gap, because no end was measured.
- `clockSamples` (Task 3.7) are the journaled server clock samples on the API session's timeline: for each local session, the estimate at its first audio sample, each later sample and, when another session follows, the estimate at its last audio (REC-03), with strictly increasing offsets, at most 240 ([ADR 010](010-clock-alignment.md#use)). Each holds an offset, a UTC time and a bound.

Pause reasons, mute observations, control labels, device details and override details stay in the journal.

The request body is computed once, stored in `upload_manifests` and resent unchanged. The server answers 200 to an identical manifest, so a crash between its commit and the journal update ends with one sealed session.

### Responses

| Response                                                | Result                                                                                         |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 200 naming this session, `finalized` and the sent count | Sealed.                                                                                        |
| 408, 429, 503, other 5xx, timeout, reset, offline       | The same body again after backoff. `Retry-After` is honoured.                                  |
| 200 naming anything else                                | Treated as temporary.                                                                          |
| 401                                                     | Stop, keep the manifest, end that sign-in and resume when the same account signs in.           |
| 403 `recording_consent_required` (FEAT-03)              | Seal blocked: `rejected`. No retry. Queued chunks keep uploading. Audio stays.                 |
| Any other 403 (quarantined or not permitted)            | Seal and upload session blocked: `not_permitted`. No retry. Queued chunks stop. Audio stays.   |
| 404                                                     | Seal and upload session blocked: `session_unknown`. No retry. Queued chunks stop. Audio stays. |
| 409 `recording_manifest_conflict`                       | Seal blocked: `manifest_conflict`. No retry. Queued chunks keep uploading. Audio stays.        |
| Any other 409 or 4xx (400, 413, 415, 422 and the rest)  | Seal blocked: `rejected`. No retry. Queued chunks keep uploading. Audio stays.                 |

A 403 or 404 would refuse the chunks too, so it ends the upload session. Every other permanent refusal concerns only the manifest: the status shows the seal as blocked with its own reason, the upload is not shown as blocked and the queued chunks keep their normal retries.

The server checks the meeting status and the 24-hour upload window when it accepts chunks, **not** when it seals. A manifest can therefore be sealed while chunks are still queued, and they upload afterwards if the window is open. It also means a session blocked only by `window_closed` is still sealed, so its coverage shows which chunks are missing instead of an unsealed session.

### After sealing

No new local chunk is mapped onto a sealed (or refused) manifest. Starting the recorder for such a participant is refused before the microphone is used, with a message that the recording is already closed. The server's own refusal of a chunk at or beyond the count stays the last guard (`409 outside_recording_manifest`, above).

### Sealing rules proposed here

These need team approval:

- The mapping of a user's Stop to `paused` and every other boundary to `interrupted`, and no trailing gap after a crash.
- Sealing a session that only the upload window has closed.
- After a permanent refusal other than 403 or 404, only the seal is blocked. Queued chunks keep uploading, the manifest is never sent again and the recorder still refuses to start for that participant.

### Limits

- The app must be running, signed in and online after the meeting ends. Until then the recording shows as `incomplete` and the leader can leave that participant out.
- The panel that says a recording is waiting to be closed is on the meeting's join screen. An ended meeting cannot be opened from the list, so a participant who restarts the app after the meeting does not see the state, although the queue still seals.
- A manifest with several thousand gaps would exceed the server's 256 KiB body limit and be refused (`rejected`).

## Local journal (schemas v5, v6 and v8)

Schema v7 (Task 3.7) adds the clock tables ([ADR 010](010-clock-alignment.md#local-journal)). The queue reads them only to build the manifest.

Additive migration. It preserves every row. The v4 `recording_chunks.upload_state` column stays and is written together with the receipt. The migration was upgraded and checked from v4 and from the Task 2.10 v1 fixture.

| Change                                  | Contents                                                                                                                                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recording_sessions.mute_mode` (column) | The mode in force when the session started, so the API session opens with the mode that recorded the audio. Older rows use the launch default.                                                    |
| `upload_grants`                         | The consent record ID returned when the grant was confirmed, per origin, account and participant. Since FEAT-03 only a fallback for sessions recorded before schema v8 (first grant kept).        |
| `upload_holds`                          | A decline or withdrawal waiting for the server: decision, notice version, request ID, conference app and time. Emptied by schema v8 (FEAT-03), which moves waiting rows to `consent_withdrawals`. |
| `upload_sessions`                       | Per origin, account and participant: consent ID, Idempotency-Key, anchor local session, `startedAt`, uncertainty, mute mode, API session ID and open time (both or neither), blocked reason.      |
| `upload_chunks`                         | Per local chunk: API sequence (unique per participant), `queued`, `uploaded` or `failed`, attempts, next attempt, last error code, failed reason, uploaded time and receipt time.                 |

Schema v8 (FEAT-03, 2026-12-17) adds `recording_sessions.consent_id`, the grant whose consent window the local session began in (read from the consent lease when the session opens), and `consent_withdrawals`, one withdrawal per origin and account waiting for the server: request ID, decision time and request time. The upgrade moves every waiting `upload_holds` row to `consent_withdrawals` (the earliest per account, with a new key and no decision time, so the server uses its receipt time instead of a laptop time that may be days old; a waiting decline becomes a withdrawal because a per-meeting decline no longer exists), deletes the holds, and clears `consent_not_current` from `upload_sessions` and from unsealed `upload_manifests`, so audio held back by the old rule is uploaded and judged by the server. It was upgraded from v7 with every other row kept.

Schema v6 adds `upload_manifests` and changes no earlier table: one row per API session with the expected count, the exact request body, the attempts, next attempt and last error code, and either the sealed time or a blocked reason. It is `STRICT`, unique per API session and was upgraded from v5 with every row kept.

The tables hold IDs, counts, codes and times. They never hold a token, header, raw response, audio or meeting content. The receipt time and uploaded time are recorded so that the cleanup task can apply the ADR 004 and ADR 007 rules later.

Schema v12 (REC-06, 2026-12-26) adds `recording_original_starts`: for a recording that a recovery corrected, the start, bound and source as first journaled, how far its clock samples were shifted, and when. It also renames two reasons of recordings that were refused before their API session opened, because older versions did not keep why: `not_permitted` becomes `refused`, and `outside_consent_window` becomes `consent_not_covered`. An older build cannot open a v12 journal.

Schema v13 (2026-12-27) adds `silent_attendances`: per origin, account and participant, when the server took the confirmation that [nothing was recorded](#nothing-was-recorded-2026-12-27). An older build cannot open a v13 journal.

## Renderer

The recording panel shows saved, uploaded and waiting counts and, when uploads are not moving, a short reason with the next step (`UploadStatusPanel`). The status is a single IPC read plus a push subscription. It uses logical CSS properties, `role="status"`, text and a left-edge bar so meaning does not depend on colour. Task 3.8 adds the richer panel ([ADR 029](029-leader-live-status.md)): the not-uploaded count at zero too, the last successful upload time, the next automatic try, a plain next step for every reason code, and **All uploaded** when every chunk saved for the meeting has a receipt. `UploadStatus` gained `lastUploadedAt`, read from the journal's `uploaded_at`. The renderer still receives counts, times and reason codes only.

Sealing adds `seal` (`none`, `waiting`, `sealed` or `blocked`) and `sealReason` to `UploadStatus`. The same panel shows **Waiting to close**, **Recording closed** or **Could not close** with a next step, and it is also shown on the join screen of a meeting that has ended.

## Logging

Events carry IDs, sequence numbers, status classes, attempt counts, delays and reason codes only. The `sealed`, `seal_retry` and `seal_blocked` events add the API session ID, the expected count and the number of gaps. Tests search the log for the token, a `Bearer` header, file paths and audio.

## Implemented choices within accepted rules

- Head-of-line ordering and one chunk in flight per participant.
- At most two participants at once.
- The backoff numbers, the 300 s `Retry-After` cap and the 10-failure stall mark.
- A 60-second attendance recheck, plus a recheck after every restart (a consent recheck until FEAT-03).
- A persisted withdrawal delivered on its own by the consent outbox (FEAT-03). Until FEAT-03: persisted consent holds and delivery before any upload.
- Persisting the Idempotency-Key and open-session request before sending it.
- Mapping a second local session onto the open API session by offset shift.
- Failed chunks are skipped and reported; the audio is never deleted by the queue.

## Known risks

- **Clock skew. Mitigated by Task 3.7.** The session start is measured against the server clock ([ADR 010](010-clock-alignment.md)), so the laptop's own clock no longer decides admission. Two cases remain. A session that started offline and never got a server sample within 60 seconds keeps the laptop's start and can still be refused (`timing_rejected` after the bounded retries). Until REC-02 (2026-12-26) a start within its uncertainty of the consent grant was refused because the API admits only bounds after the grant; the desktop now leaves that impossible part out ([ADR 010](010-clock-alignment.md#use)). The queue reports the reason and keeps the audio.
- **No session after the meeting ends. Resolved on 2026-12-25** by [late-upload sessions](#late-upload-sessions-fr-010-2026-12-25), up to 24 hours after the end.
- **An unknown open session.** If the open response is lost and the local key is also lost, the API has no read route for the open session and a second open returns `recording_already_open`. The queue reports `session_conflict` and keeps the audio.
- **Receipt without journal update.** Covered by the 200 replay rule above.

## Proposed details (accepted 2026-12-23)

1. **Expose the current consent record. Implemented by FEAT-02 and FEAT-03.** The own-attendance read returns the current grant ID (`consentId`), the consent lease pins it, and each local session stores it. `upload_grants` remains only for sessions recorded before schema v8.
2. **Late-upload sessions. Implemented on 2026-12-25** ([below](#late-upload-sessions-fr-010-2026-12-25)). Allow opening a session during the 24-hour window after a meeting ends, so a long outage does not lose the track.
3. **Find or replace an open session.** A read for the participant's open session, or an explicit close, would let a reinstalled client recover instead of reporting `session_conflict`.
4. **Session finalization and manifest sealing. Implemented on 2026-12-13** as desktop manifest sealing (unassigned). The server side is Task 3.2 ([ADR 030](030-processing-jobs.md)). The queue seals each API session after the meeting ends and gives `409 outside_recording_manifest` its own non-retryable chunk outcome ([Manifest sealing](#manifest-sealing-desktop-manifest-sealing-unassigned)). The choices that still need approval are listed there.
5. **Re-grant after withdrawal. Resolved by the [ADR 037 amendment](037-account-recording-consent.md#amendment-one-recording-across-consent-windows-2026-12-17) and implemented by FEAT-03.** A new grant reuses the open API session: the server accepts a chunk inside any consent window, so audio recorded after a withdrawal and a new grant uploads into the same recording. Until FEAT-03 it stayed on the computer as `consent_withdrawn`.
6. **Clock skew handling. Revisited by Task 3.7.** Measured starts remove the skew cause. The bounded five-attempt retry stays for the remaining edge cases above, and a timing response after it is permanent for that chunk. Proposed, needs approval: an API allowance of the declared uncertainty on the chunk-end check, which would remove the edge case instead of retrying through it.
7. **Cleanup after confirmed upload.** The receipt time is stored. Deletion needs the ADR 007 retention rules, local encryption and quotas, and stays a follow-up.

## Hand-offs

- Task 3.3 and 3.4: no change. The queue reads the journal; it writes only the upload tables and `upload_state`.
- Task 3.7: clock alignment replaces the stored first-sample estimate and uncertainty used to open the session. **Implemented** ([ADR 010](010-clock-alignment.md#use)).
- Task 3.8: the richer upload panel reads the same `UploadStatus` (implemented, [ADR 029](029-leader-live-status.md)).
- Task 3.9: the pause reason only (ADR 029). Manifest sealing on the desktop is **not** Task 3.9. It is desktop manifest sealing (unassigned), above ([ADR 030](030-processing-jobs.md#sealing-ownership-adr-027-adr-029)).
- Task 3.7 also fills the manifest's `clockSamples`. **Implemented** ([ADR 010](010-clock-alignment.md#use)).
- Task 3.10: production hardening of the extension link is separate.
- Task 3.18: the two-laptop run exercises outage, restart and withdrawal on both operating systems.

## Amended by ADR 037

[ADR 037](037-account-recording-consent.md) (accepted 2026-12-16) removes the per-meeting decline, so the decline hold goes away. FEAT-03 (2026-12-17) implements it with the [amendment](037-account-recording-consent.md#amendment-one-recording-across-consent-windows-2026-12-17) of one recording across consent windows. The withdrawal hold on uploads goes too: capture stops before the request is sent, the consent outbox delivers the withdrawal with the person's own decision time, and uploads go on. A chunk captured before the withdrawal keeps uploading after it. A chunk captured after it, offline for example, is refused by the server and fails alone as `outside_consent_window`. The rules above are rewritten accordingly ([Consent and withdrawal come first](#consent-and-withdrawal-come-first)).

## Amended by ADR 034

The queue does not change. Withdrawal keeps its synchronous, durable hold and is delivered before any further upload (until FEAT-03, which replaces the hold with the consent outbox, [above](#amended-by-adr-037)). The new privacy stop is not a consent change: it creates no upload hold, and chunks saved before it keep uploading. A participant who wants their recording excluded withdraws ([ADR 034](034-leader-orchestrated-recording.md#privacy-stop-and-privacy-hold)).

## Late-upload sessions (FR-010, 2026-12-25)

**Status** Implemented, not Verified on two physical devices. The maintainer approved it on 2026-12-25 as a step of the plan that no recorded chunk is lost. [Evidence](../TEST_STRATEGY.md#late-upload-sessions-fr-010)

**Problem.** The API opened a session only while the meeting was live. Someone whose connection dropped before their first upload, and came back after the end, got `409 meeting_not_live`. The desktop then blocked that recording for good, although the audio was safe on the computer and the API takes chunks for 24 hours.

**Decision.**

1. The API also opens a session in the 24 hours after the meeting ended, by the same server clock as the chunks. After that it answers `409 upload_window_closed`. A meeting that has not started still answers `409 meeting_not_live`.
2. The recording must have begun before the end (`422 invalid_recording_timing` otherwise). Ownership, project membership, the consent window, the Host's recording window and the Leave rule ([ADR 040](040-meeting-host-authorization.md#leave-meeting-feat-09-2026-12-25)) are checked as in a live meeting, and each chunk as before.
3. A desktop that an older server refused asks again once each time the app starts, with the saved request and key. No journal change is needed.

**Limits.** The Host sees the person as missing until the recording arrives. If the Host has already chosen to process the meeting without them, the late audio is stored and changes no job, and no rerun adds a participant who was left out ([ADR 030](030-processing-jobs.md#late-audio-only-through-a-rerun)). A person who chose Leave before their first upload still cannot register that recording. Update the server before the desktops.

## Recovery of refused recordings (REC-05 to REC-07, 2026-12-26)

**Status** Implemented, not Verified on physical devices. Requested by the maintainer on 2026-12-26. [Evidence](../TEST_STRATEGY.md#refused-uploads-and-their-recovery-rec-05-to-rec-07)

**Problem.** Before REC-01 and REC-02 the desktop dated a recording's first sample up to 50 ms too early. A start just before the Host's press was refused with `403 group_recording_inactive`, and one whose bound reached back before the consent with `422 invalid_recording_timing`. Both blocked the recording for good, the first with the text "Your project role does not allow this upload". **Retry now** could not help, because it cleared delays but not the block. The journal holds the measured start, its bound, the clock samples and the grant, but not when the server recorded the consent and the press.

**Decision.** `GET /api/v1/participants/{participantId}/recording-evidence` returns the consent windows of the caller's own attendance, the Host's recording windows, the meeting's start and end and whether uploads are still taken. It has the owner check of the upload routes and decides nothing. **Retry now** on refused audio reads it once and applies the rules below. Nothing is recovered without the person's request.

**Eligibility.** The server's rules are unchanged, and it judges the corrected session and every chunk by them again. A recording is sent again only when all of this holds:

1. The server still takes this meeting's recordings (`window_closed` otherwise).
2. The grant journaled when the capture began is one the server has, and the recording did not begin after that grant's window closed (`consent_not_covered` otherwise).
3. The start was measured against the server's clock, or server clock samples were journaled within two minutes of it. Together they give the range in which the first sample was heard. The laptop's own clock alone proves nothing, and measurements that contradict each other prove nothing (`timing_unverified`).
4. That range meets exactly one Host recording window, after the consent and the meeting's start. None or two is `timing_unverified`.
5. None of the recording's audio has a place on the server yet, and the recorder no longer writes it.

A start that already satisfies the rules stays. Otherwise the new start is the middle of what is left of the range after the consent and the press, with half its width as the bound, as for a new recording ([ADR 010](010-clock-alignment.md#use)). The microphone opens only after the server has recorded both ([ADR 024](024-recording-lifecycle.md)), so nothing true is cut from the range. The correction never exceeds what was measured, and no recording is moved over the next. A refusal about the role, an archived project or a left meeting changes no time: once the evidence can be read again, the same request is repeated and the server decides.

**What a correction changes.** The start, its bound, each chunk's `captured_at` and the offsets of the recording's clock samples, which are measured from its first sample and place the audio in the manifest. Audio files, digests, sample counts, durations, chunk offsets and order stay as recorded. The first journaled start and the shift are kept in `recording_original_starts`.

**No duplicates (REC-07).**

- The check runs inside the participant's single queue pass. Several presses share one check.
- Until the server answers, nothing in the journal changes. Then all changes are written in one transaction. After a crash the recording is either still blocked or ready to send.
- The Idempotency-Key never changes. A refused open request left nothing under it, so the corrected request can use it, and a key that opened a session refuses any other body with 409. With the rule of one open session per participant, at most one session can exist.
- An uploaded chunk is never queued again. A recording with audio on the server, and one already sealed, keeps its start, and only its refused chunks that fit where they are go again.
- When closing was refused for the same reason, its stored manifest is sent again unchanged.
- A request without an answer (network, timeout, 408, 429 or 5xx) leaves the recording blocked and is repeated with the backoff above, or when the network returns. Any other refusal ends the check.
- Late audio starts and changes no processing job ([ADR 030](030-processing-jobs.md#late-audio-only-through-a-rerun)).

**Limits.** Update the server before the desktops: against an older server the check ends without a change. Recordings of meetings that ended more than 24 hours ago stay on the computer. If only the first chunk of a recording was refused and later ones were taken, it is not recovered, because moving it would lay it over the next chunk. If the Host already processed the meeting without this person, the recovered audio is stored and not processed.

## Nothing was recorded (2026-12-27)

**Status** Implemented, not Verified on physical devices. [Evidence](../TEST_STRATEGY.md#insights-silent-participants-and-moving-tasks-2026-12-27)

A recording without a first chunk has no API session to seal. After the server says the meeting has ended, the queue sends the confirmation of [ADR 030](030-processing-jobs.md#participants-with-no-recorded-audio-2026-12-27) for a participant only when the journal shows all of this:

1. Every local session closed normally: the person or the Host's window ended it, the authorization or sign-in ended, or the app quit. A crash, a device failure or a storage failure never qualifies.
2. No session captured a sample, holds a chunk or has an API session.
3. Every pause was a detected mute or the person's own pause, and each session ended paused. Any other pause may have hidden speech.
4. The microphone was never open for more than 5 s without a sample, because that means it failed.

The request follows the queue's account, origin and backoff rules. A refusal is logged and not repeated until the app starts again, and the person stays missing. Recordings opened more than 7 days ago are not looked through.

**Limits.** The app must run, signed in and online, after the meeting. Someone who lost their authorization while muted and spoke later is not noticed, as for any recording that ended that way.
