# ADR 027 · Upload queue with retry and resume after restart

**Status** Implemented for Task 3.6 on 2026-12-10. Manifest sealing was added on 2026-12-13 as desktop manifest sealing (unassigned), described under [Manifest sealing](#manifest-sealing-desktop-manifest-sealing-unassigned). Task 3.7 (2026-12-13) opens sessions with a start measured against the server clock and fills the manifest's clock samples ([ADR 010](010-clock-alignment.md)). Automated and local Windows checks pass ([upload queue](../TEST_STRATEGY.md#upload-queue-task-36), [sealing](../TEST_STRATEGY.md#desktop-manifest-sealing-unassigned)). Nothing here is marked Verified: macOS hardware, the two-laptop run (Task 3.18), a stable tunnel, a screen reader and hosted CI have not run. The rules in [Implemented choices](#implemented-choices-within-accepted-rules) are choices within the accepted [ADR 004](004-local-recovery.md), [ADR 005](005-upload-coverage.md) and [ADR 018](018-audio-chunk-intake.md) rules. The rules in [Proposed, needs team approval](#proposed-needs-team-approval) are not agreed. [FR-008](../requirements/SRS.md#fr-008), [FR-010](../requirements/SRS.md#fr-010), [FR-011](../requirements/SRS.md#fr-011), [FR-022](../requirements/SRS.md#fr-022), [NFR-001](../requirements/SRS.md#nfr-001), [NFR-002](../requirements/SRS.md#nfr-002) and [NFR-004](../requirements/SRS.md#nfr-004) apply. The functional source is Features section 4.5 (local persistence and upload). [ADR 034](034-leader-orchestrated-recording.md) amends it on 2026-12-15 ([below](#amended-by-adr-034)).

Neither change adds a server endpoint or changes a contract. Sealing calls the route that Task 3.2 implemented. Every server need that the work exposes is a proposal below.

## Behavior

Electron main uploads each saved FLAC chunk as soon as it is journaled. The recorder never waits for the network and never calls the queue: `notifyChunk` returns at once, and capture, Pause, Resume, Stop, Smart Mute and consent behave as before. Uploading never starts the microphone. After a restart, crash or sign-in the queue rebuilds itself from the SQLite journal and uploads the saved chunks of Interrupted sessions in recording order, without a recorder.

Before each send, in this order:

1. The signed-in account and the pinned API origin match the queue's scope.
2. No decline or withdrawal is waiting to reach the server.
3. The server still shows this participant's consent as granted (revalidated through the read-only attendance route after a restart, after a long pause and at least every 60 seconds).
4. An API recording session is open and mapped to the local session.
5. The chunk's file exists and its length and SHA-256 match the journal.

A failed check never sends. A missing or corrupt file is marked `failed` with `file_missing` or `file_corrupt`, reported and skipped, and the rest of the queue continues. The audio stays on this computer.

## Scope and ordering

A queue belongs to one API origin, account, meeting and participant. It sends one chunk at a time per participant, in API sequence order, so a chunk never overtakes one that is waiting to retry. At most two participants upload at once, which leaves room for the API's eight intake slots ([ADR 018](018-audio-chunk-intake.md)). The renderer sees counts and a reason code for its own meeting only. It never receives a token, header, path, hash or audio.

## Opening the API session

The API accepts one open recording session per participant and has no read route for it. Main opens it before the first chunk with the first local session's stored `startedAt` and `clockUncertaintyMs` (measured against the server clock since Task 3.7), the consent record ID, `audio/flac`, one channel, 16,000 Hz and the mute mode recorded with the local session. The Idempotency-Key and the request fields are persisted in `upload_sessions` **before** the POST, so a restart in the middle of opening replays the same request and gets the same session. The API session ID and its open time are stored together once the response arrives.

A later local session of the same participant and meeting (Stop, then Start again) maps onto the same API session with a continuing API sequence. Its start offset is shifted by the difference between the two sessions' `startedAt` values.

**Waiting for a measured start (Task 3.7).** While a local session is still recording and its start came from the laptop's own clock because no server sample existed yet, the queue neither opens the API session on it nor sends its chunks. It checks again every second for up to 60 seconds from the first audio sample. Nothing is sent that a measured start could still change. After 60 seconds, or for a session that is no longer recording, the stored start is used. [ADR 010](010-clock-alignment.md#use) A chunk whose mapped offset would fall before the API session start fails with `timing_rejected` and keeps its audio.

A failed open request blocks the participant's session and is reported once, with no retry, when it is permanent: 409 `meeting_not_live` gives `meeting_not_live`, any other 409 (including `recording_already_open`) gives `session_conflict`, 422 gives `invalid_audio` (unsupported format), or `timing_rejected` after the retries described under [Clock and timing rejections](#clock-and-timing-rejections-implemented-choice), and 400 or 415 gives `rejected`. A 403, 404 and 401 are handled as for a chunk. Transient failures (network, timeout, 408, 429, 5xx) retry with the same key. `consent_withdrawn` and `consent_reference_missing` come from the consent checks before any request, not from the open response.

## Response handling

| Response                                                        | Class                        | Result                                                                                                                                                                                     |
| --------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 201                                                             | Receipt                      | The journal marks the chunk uploaded and stores the receipt time. The legacy `upload_state` becomes `uploaded` in the same transaction.                                                    |
| 200                                                             | Replay receipt               | The same, once. A crash between the server commit and the journal update therefore ends with one stored chunk.                                                                             |
| 200 or 201 whose body names another session, sequence or digest | Not a receipt                | Treated as transient (`server_unavailable`). The chunk stays queued.                                                                                                                       |
| 408, 429, 503, other 5xx, timeout, reset, offline               | Transient                    | Retry with the same bytes and headers after backoff. 429 and 503 honour `Retry-After`.                                                                                                     |
| 401                                                             | Authentication               | Stop, keep the queue, end that sign-in and resume when the same account signs in again.                                                                                                    |
| 403                                                             | Session blocked              | Stop for that session. No retry. `consent_not_current` for `recording_consent_required`, otherwise `not_permitted`.                                                                        |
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

The API rejects a chunk with 422 `invalid_recording_timing` when it ends after the server's own clock (or the meeting's end), or starts before the allowed capture interval. Since Task 3.7 the session start is measured against that same server clock ([ADR 010](010-clock-alignment.md)), so a laptop whose own clock is minutes off opens its session and uploads normally. This is tested with a laptop two minutes ahead and two minutes behind against the real API. What remains is the measurement bound: a chunk uploaded within its uncertainty of capture can end a few milliseconds after the server's clock, and the same bytes pass once the server's time catches up. A timing rejection, for a chunk or for the open request, is therefore still retried with the normal backoff for up to five attempts in all (about 15 to 30 seconds), shown as `server_busy`. After the fifth, the chunk fails (or the session blocks) with `timing_rejected` and the audio stays. A start taken from the laptop's clock after an offline start that never got a server sample can still be refused this way.

## Consent and withdrawal come first

Consent state changes block uploads synchronously, before any await:

- A local decline or withdrawal calls `holdConsentChange` before its request is sent. The meeting's queue stops, and an in-flight upload is aborted.
- The hold is persisted in `upload_holds` with the stored request ID. If the request cannot reach the server, the hold survives restarts and is delivered, through the normal consent path with the same Idempotency-Key, **before any further upload attempt**. Only the server's confirmation clears it.
- Sign-out, sign-in, account switch and a lost session call `suspend()`: every send is blocked and every request aborted until `accountChanged()` rebuilds the queue for whoever is signed in. One account never sees or sends another's chunks, and a chunk recorded for another origin is never sent to this one.
- A declined, pending or missing grant, an attendance record that belongs to another user, meeting or participant, and a consent record that no longer matches the open API session all block the queue.
- A newer confirmed grant clears an older decline hold.
- A failed consent read is temporary unless it is a definite answer about this participant. A 408 or 429 (which the desktop reports as `invalid-response`), a timeout and a 5xx retry with backoff. A 404 or 403 for the attendance read, or an unusable origin, blocks the queue as `consent_not_current`.
- A decline or withdrawal that fails for any reason except a sign-out (a network failure, a 408 or 429, another error or an exception) stays held and is retried with backoff until the server confirms it. A sign-out resumes it at the next sign-in.

If consent is withdrawn on another device, the server refuses the next chunk with 403 and the queue stops for that session (checked against the real API). The server is the enforcement point. The 60-second recheck shortens the window in which a request is attempted.

## Manifest sealing (desktop manifest sealing, unassigned)

Coverage calls a recording complete only when its API session is sealed with the number of chunks to expect ([ADR 030](030-processing-jobs.md#sealing-a-manifest)). The queue calls `PUT /api/v1/recording-sessions/{sessionId}/finalization` itself. One manifest belongs to one API session, so several local sessions of one participant (Stop, then Start again) are sealed together.

### When

All of these must hold:

1. The server says the meeting has ended. It is never sealed while the meeting is in progress, because the participant may Start again and a sealed session refuses every chunk at or beyond its count.
2. The participant has no local recording session still open or awaiting crash recovery in that meeting.
3. Every local chunk of the participant has left `staged`.
4. The API session is open and not blocked, apart from `window_closed`, and consent is still granted. A decline, withdrawal, consent hold, sign-out or another account stops it as it stops an upload.

The meeting status comes from the own-attendance read that the queue already makes for consent (`meetingStatus` in `GET /api/v1/meetings/{meetingId}/participants/me`), so sealing adds no endpoint and no timer. A recording that stops asks again at once. Otherwise the queue asks at most once per 60-second recheck period, and it looks again after a sign-in, an app restart, crash recovery, **Retry now** and a network-online hint. If the status cannot be read, sealing waits. A participant who was offline for the whole meeting never opened an API session, so nothing is sealed and the leader sees them as `missing` and can leave them out ([partial finalize](030-processing-jobs.md#partial-finalize-task-34)).

### What is sent

- `expectedChunkCount` is the number of API sequences given to the session. It includes chunks that failed or whose file is missing or corrupt, so the manifest says what was recorded and the leader can leave that participant out. API sequences are assigned as the highest plus one and are never deleted, so they are contiguous from 0. A hole is refused locally and nothing is sent.
- `captureGaps` are the holes between the audio spans on the API session's timeline, after the offset shift. Only the offsets and the two contract kinds leave the laptop. A hole inside one local session comes from a journaled pause and is `paused`. A hole between two local sessions is `paused` when the earlier one ended with the participant's own Stop and `interrupted` otherwise. A pause that was still open when a session closed adds a trailing `paused` gap. A crash with no later audio adds no trailing gap, because no end was measured.
- `clockSamples` (Task 3.7) are the journaled server clock samples on the API session's timeline: for each local session, the estimate at its first audio sample and each later sample, with strictly increasing offsets, at most 240 ([ADR 010](010-clock-alignment.md#use)). Each holds an offset, a UTC time and a bound.

Pause reasons, mute observations, control labels, device details and override details stay in the journal.

The request body is computed once, stored in `upload_manifests` and resent unchanged. The server answers 200 to an identical manifest, so a crash between its commit and the journal update ends with one sealed session.

### Responses

| Response                                                 | Result                                                                                                                |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 200 naming this session, `finalized` and the sent count  | Sealed.                                                                                                               |
| 408, 429, 503, other 5xx, timeout, reset, offline        | The same body again after backoff. `Retry-After` is honoured.                                                         |
| 200 naming anything else                                 | Treated as temporary.                                                                                                 |
| 401                                                      | Stop, keep the manifest, end that sign-in and resume when the same account signs in.                                  |
| 403 (`recording_consent_required`, quarantined or grant) | Seal and upload session blocked: `consent_not_current` or `not_permitted`. No retry. Queued chunks stop. Audio stays. |
| 404                                                      | Seal and upload session blocked: `session_unknown`. No retry. Queued chunks stop. Audio stays.                        |
| 409 `recording_manifest_conflict`                        | Seal blocked: `manifest_conflict`. No retry. Queued chunks keep uploading. Audio stays.                               |
| Any other 409 or 4xx (400, 413, 415, 422 and the rest)   | Seal blocked: `rejected`. No retry. Queued chunks keep uploading. Audio stays.                                        |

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

## Local journal (schemas v5 and v6)

Schema v7 (Task 3.7) adds the clock tables ([ADR 010](010-clock-alignment.md#local-journal)). The queue reads them only to build the manifest.

Additive migration. It preserves every row. The v4 `recording_chunks.upload_state` column stays and is written together with the receipt. The migration was upgraded and checked from v4 and from the Task 2.10 v1 fixture.

| Change                                  | Contents                                                                                                                                                                                     |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recording_sessions.mute_mode` (column) | The mode in force when the session started, so the API session opens with the mode that recorded the audio. Older rows use the launch default.                                               |
| `upload_grants`                         | The consent record ID returned when the grant was confirmed, per origin, account and participant. The API has no read for it later.                                                          |
| `upload_holds`                          | A decline or withdrawal waiting for the server: decision, notice version, request ID, conference app and time.                                                                               |
| `upload_sessions`                       | Per origin, account and participant: consent ID, Idempotency-Key, anchor local session, `startedAt`, uncertainty, mute mode, API session ID and open time (both or neither), blocked reason. |
| `upload_chunks`                         | Per local chunk: API sequence (unique per participant), `queued`, `uploaded` or `failed`, attempts, next attempt, last error code, failed reason, uploaded time and receipt time.            |

Schema v6 adds `upload_manifests` and changes no earlier table: one row per API session with the expected count, the exact request body, the attempts, next attempt and last error code, and either the sealed time or a blocked reason. It is `STRICT`, unique per API session and was upgraded from v5 with every row kept.

The tables hold IDs, counts, codes and times. They never hold a token, header, raw response, audio or meeting content. The receipt time and uploaded time are recorded so that the cleanup task can apply the ADR 004 and ADR 007 rules later.

## Renderer

The recording panel shows saved, uploaded and waiting counts and, when uploads are not moving, a short reason with the next step (`UploadStatusPanel`). The status is a single IPC read plus a push subscription. It uses logical CSS properties, `role="status"`, text and a left-edge bar so meaning does not depend on colour. Task 3.8 adds the richer panel ([ADR 029](029-leader-live-status.md)): the not-uploaded count at zero too, the last successful upload time, the next automatic try, a plain next step for every reason code, and **All uploaded** when every chunk saved for the meeting has a receipt. `UploadStatus` gained `lastUploadedAt`, read from the journal's `uploaded_at`. The renderer still receives counts, times and reason codes only.

Sealing adds `seal` (`none`, `waiting`, `sealed` or `blocked`) and `sealReason` to `UploadStatus`. The same panel shows **Waiting to close**, **Recording closed** or **Could not close** with a next step, and it is also shown on the join screen of a meeting that has ended.

## Logging

Events carry IDs, sequence numbers, status classes, attempt counts, delays and reason codes only. The `sealed`, `seal_retry` and `seal_blocked` events add the API session ID, the expected count and the number of gaps. Tests search the log for the token, a `Bearer` header, file paths and audio.

## Implemented choices within accepted rules

- Head-of-line ordering and one chunk in flight per participant.
- At most two participants at once.
- The backoff numbers, the 300 s `Retry-After` cap and the 10-failure stall mark.
- A 60-second consent recheck, plus a recheck after every restart.
- Persisted consent holds and delivery before any upload.
- Persisting the Idempotency-Key and open-session request before sending it.
- Mapping a second local session onto the open API session by offset shift.
- Failed chunks are skipped and reported; the audio is never deleted by the queue.

## Known risks

- **Clock skew. Mitigated by Task 3.7.** The session start is measured against the server clock ([ADR 010](010-clock-alignment.md)), so the laptop's own clock no longer decides admission. Two cases remain. A session that started offline and never got a server sample within 60 seconds keeps the laptop's start and can still be refused (`timing_rejected` after the bounded retries). A start within its uncertainty of the consent grant is refused because the API admits only bounds after the grant. The queue reports the reason and keeps the audio.
- **No session after the meeting ends.** The API opens a session only while the meeting is in progress. Audio recorded before a long outage cannot start a session afterwards.
- **An unknown open session.** If the open response is lost and the local key is also lost, the API has no read route for the open session and a second open returns `recording_already_open`. The queue reports `session_conflict` and keeps the audio.
- **Receipt without journal update.** Covered by the 200 replay rule above.

## Proposed, needs team approval

1. **Expose the current consent record.** An attendance field (or route) with the current grant ID would remove the local `upload_grants` memory and the `consent_reference_missing` state after a reinstall.
2. **Late-upload sessions.** Allow opening a session during the 24-hour window after a meeting ends, so a long outage does not lose the track.
3. **Find or replace an open session.** A read for the participant's open session, or an explicit close, would let a reinstalled client recover instead of reporting `session_conflict`.
4. **Session finalization and manifest sealing. Implemented on 2026-12-13** as desktop manifest sealing (unassigned). The server side is Task 3.2 ([ADR 030](030-processing-jobs.md)). The queue seals each API session after the meeting ends and gives `409 outside_recording_manifest` its own non-retryable chunk outcome ([Manifest sealing](#manifest-sealing-desktop-manifest-sealing-unassigned)). The choices that still need approval are listed there.
5. **Re-grant after withdrawal.** Decide whether a new grant starts a new API session or reuses the quarantined one. The queue currently stops at `consent_withdrawn` for the old session, so **audio recorded after a withdrawal and a new grant in the same meeting stays on this computer and is not uploaded** until this is decided. The local files are kept and the status keeps showing the blocked reason.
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

[ADR 037](037-account-recording-consent.md) (proposed 2026-12-16, not implemented) removes the per-meeting decline, so the decline hold goes away. The withdrawal hold stays: capture stops before the request is sent, uploads wait for the server's confirmation, and the request will carry the person's own decision time so audio captured offline after it is refused. A chunk captured before the withdrawal keeps uploading after it. A chunk captured after it is refused.

## Amended by ADR 034

The queue does not change. Withdrawal keeps its synchronous, durable hold and is delivered before any further upload. The new privacy stop is not a consent change: it creates no upload hold, and chunks saved before it keep uploading. A participant who wants their recording excluded withdraws ([ADR 034](034-leader-orchestrated-recording.md#privacy-stop-and-privacy-hold)).
