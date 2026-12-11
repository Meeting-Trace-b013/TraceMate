# ADR 027 · Upload queue with retry and resume after restart

**Status** Implemented for Task 3.6 on 2026-12-10. Automated and local Windows checks pass ([evidence](../TEST_STRATEGY.md#upload-queue-task-36)). Nothing here is marked Verified: macOS hardware, the two-laptop run (Task 3.18), a stable tunnel, a screen reader and hosted CI have not run. The rules in [Implemented choices](#implemented-choices-within-accepted-rules) are choices within the accepted [ADR 004](004-local-recovery.md), [ADR 005](005-upload-coverage.md) and [ADR 018](018-audio-chunk-intake.md) rules. The rules in [Proposed, needs team approval](#proposed-needs-team-approval) are not agreed. [FR-008](../requirements/SRS.md#fr-008), [FR-010](../requirements/SRS.md#fr-010), [FR-022](../requirements/SRS.md#fr-022), [NFR-001](../requirements/SRS.md#nfr-001), [NFR-002](../requirements/SRS.md#nfr-002) and [NFR-004](../requirements/SRS.md#nfr-004) apply. The functional source is Features section 4.5 (local persistence and upload).

This task adds no server endpoint and changes no contract. Every server need that the work exposes is a proposal below.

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

The API accepts one open recording session per participant and has no read route for it. Main opens it before the first chunk with the first local session's stored `startedAt` and `clockUncertaintyMs`, the consent record ID, `audio/flac`, one channel, 16,000 Hz and the mute mode recorded with the local session. The Idempotency-Key and the request fields are persisted in `upload_sessions` **before** the POST, so a restart in the middle of opening replays the same request and gets the same session. The API session ID and its open time are stored together once the response arrives.

A later local session of the same participant and meeting (Stop, then Start again) maps onto the same API session with a continuing API sequence. Its start offset is shifted by the difference between the two sessions' `startedAt` values. A chunk whose mapped offset would fall before the API session start fails with `timing_rejected` and keeps its audio.

A failed open request blocks the participant's session and is reported once, with no retry, when it is permanent: 409 `meeting_not_live` gives `meeting_not_live`, any other 409 (including `recording_already_open`) gives `session_conflict`, 422 gives `invalid_audio` (unsupported format), or `timing_rejected` after the retries described under [Clock and timing rejections](#clock-and-timing-rejections-implemented-choice), and 400 or 415 gives `rejected`. A 403, 404 and 401 are handled as for a chunk. Transient failures (network, timeout, 408, 429, 5xx) retry with the same key. `consent_withdrawn` and `consent_reference_missing` come from the consent checks before any request, not from the open response.

## Response handling

| Response                                                        | Class                        | Result                                                                                                                                  |
| --------------------------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 201                                                             | Receipt                      | The journal marks the chunk uploaded and stores the receipt time. The legacy `upload_state` becomes `uploaded` in the same transaction. |
| 200                                                             | Replay receipt               | The same, once. A crash between the server commit and the journal update therefore ends with one stored chunk.                          |
| 200 or 201 whose body names another session, sequence or digest | Not a receipt                | Treated as transient (`server_unavailable`). The chunk stays queued.                                                                    |
| 408, 429, 503, other 5xx, timeout, reset, offline               | Transient                    | Retry with the same bytes and headers after backoff. 429 and 503 honour `Retry-After`.                                                  |
| 401                                                             | Authentication               | Stop, keep the queue, end that sign-in and resume when the same account signs in again.                                                 |
| 403                                                             | Session blocked              | Stop for that session. No retry. `consent_not_current` for `recording_consent_required`, otherwise `not_permitted`.                     |
| 404                                                             | Session blocked              | `session_unknown`. No retry.                                                                                                            |
| 409 `upload_window_closed`                                      | Session blocked              | `window_closed`, reported once, never retried.                                                                                          |
| 409 `chunk_conflict`                                            | Chunk failed                 | `chunk_conflict`. The stored chunk has other bytes. Audio stays. The next chunk goes on.                                                |
| Any other 409                                                   | Session blocked              | `session_conflict`.                                                                                                                     |
| 413                                                             | Chunk failed                 | `invalid_audio`. Audio stays. The next chunk goes on.                                                                                   |
| 422 `invalid_recording_timing`                                  | Transient, then chunk failed | Retried up to five attempts in all (see below). Then `timing_rejected`. Audio stays. The next chunk goes on.                            |
| Any other 422                                                   | Chunk failed                 | `invalid_audio`. Audio stays. The next chunk goes on.                                                                                   |
| Any other 4xx                                                   | Chunk failed                 | `rejected`.                                                                                                                             |

A blocked session sends nothing more, so its unsent chunks are counted as not sent (failed) instead of waiting, and their audio stays on this computer.

Every retry sends identical bytes and identical `x-chunk-sha256`, `x-chunk-start-ms` and `x-chunk-duration-ms` headers. The bytes are re-read and re-verified against the journal before each attempt.

## Backoff (implemented choice)

Equal-jitter exponential backoff: base 1 s, factor 2, cap 60 s. The delay falls in `[step / 2, step]`, so retries from several laptops spread out. A `Retry-After` header wins, capped at 300 s, plus up to 500 ms of jitter. A seconds value and an HTTP date are both read. After 10 consecutive failures the chunk is reported as stalled, but it stays queued and keeps retrying at the cap. **Retry now** and a network-online hint retry at once, at most once every two seconds.

## Clock and timing rejections (implemented choice)

The API rejects a chunk with 422 `invalid_recording_timing` when it ends after the server's own clock (or the meeting's end), or starts before the allowed capture interval. A chunk uploaded right after capture can end a moment after the server's clock when the two clocks differ slightly, and the same bytes pass once the server's time catches up. A timing rejection, for a chunk or for the open request, is therefore retried with the normal backoff for up to five attempts in all (about 15 to 30 seconds), shown as `server_busy`. After the fifth, the chunk fails (or the session blocks) with `timing_rejected` and the audio stays. This bounded retry does not fix a clock that is off by more than a few seconds. That is Task 3.7.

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

## Local journal (schema v5)

Additive migration. It preserves every row. The v4 `recording_chunks.upload_state` column stays and is written together with the receipt. The migration was upgraded and checked from v4 and from the Task 2.10 v1 fixture.

| Change                                  | Contents                                                                                                                                                                                     |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `recording_sessions.mute_mode` (column) | The mode in force when the session started, so the API session opens with the mode that recorded the audio. Older rows use the launch default.                                               |
| `upload_grants`                         | The consent record ID returned when the grant was confirmed, per origin, account and participant. The API has no read for it later.                                                          |
| `upload_holds`                          | A decline or withdrawal waiting for the server: decision, notice version, request ID, conference app and time.                                                                               |
| `upload_sessions`                       | Per origin, account and participant: consent ID, Idempotency-Key, anchor local session, `startedAt`, uncertainty, mute mode, API session ID and open time (both or neither), blocked reason. |
| `upload_chunks`                         | Per local chunk: API sequence (unique per participant), `queued`, `uploaded` or `failed`, attempts, next attempt, last error code, failed reason, uploaded time and receipt time.            |

The tables hold IDs, counts, codes and times. They never hold a token, header, raw response, audio or meeting content. The receipt time and uploaded time are recorded so that the cleanup task can apply the ADR 004 and ADR 007 rules later.

## Renderer

The recording panel shows saved, uploaded and waiting counts and, when uploads are not moving, a short reason with the next step (`UploadStatusPanel`). The status is a single IPC read plus a push subscription. It uses logical CSS properties, `role="status"`, text and a left-edge bar so meaning does not depend on colour. Task 3.8 adds the richer panel ([ADR 029](029-leader-live-status.md)): the not-uploaded count at zero too, the last successful upload time, the next automatic try, a plain next step for every reason code, and **All uploaded** when every chunk saved for the meeting has a receipt. `UploadStatus` gained `lastUploadedAt`, read from the journal's `uploaded_at`. The renderer still receives counts, times and reason codes only.

## Logging

Events carry IDs, sequence numbers, status classes, attempt counts, delays and reason codes only. Tests search the log for the token, a `Bearer` header, file paths and audio.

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

- **Clock skew.** The API checks the session start against the meeting start and the grant time. A laptop whose clock runs more than a few seconds ahead gets `timing_rejected` (422) after the bounded retries above, and a start estimate that is ahead of the server blocks the session. Task 3.7 (clock alignment, [ADR 010](010-clock-alignment.md)) owns the fix. The queue reports the reason and keeps the audio.
- **No session after the meeting ends.** The API opens a session only while the meeting is in progress. Audio recorded before a long outage cannot start a session afterwards.
- **An unknown open session.** If the open response is lost and the local key is also lost, the API has no read route for the open session and a second open returns `recording_already_open`. The queue reports `session_conflict` and keeps the audio.
- **Receipt without journal update.** Covered by the 200 replay rule above.

## Proposed, needs team approval

1. **Expose the current consent record.** An attendance field (or route) with the current grant ID would remove the local `upload_grants` memory and the `consent_reference_missing` state after a reinstall.
2. **Late-upload sessions.** Allow opening a session during the 24-hour window after a meeting ends, so a long outage does not lose the track.
3. **Find or replace an open session.** A read for the participant's open session, or an explicit close, would let a reinstalled client recover instead of reporting `session_conflict`.
4. **Session finalization and manifest sealing.** Out of scope here. The queue only uploads chunks. The server side is **Task 3.2** (the sealing route, coverage and Finalize, [ADR 030](030-processing-jobs.md)) and is implemented. The desktop side, calling the sealing route when a recording ends, belongs to a **desktop task that is not assigned yet** (this ADR earlier named Task 3.9, which did not take it). Until that task exists, Finalize cannot become eligible for recordings made on real laptops. **That task must make the upload queue treat `409 outside_recording_manifest` (a chunk at or beyond the sealed count) as non-retryable.** Today's response table sends "any other 409" to _session blocked_ with no retry, which would also block the participant's remaining chunks. The queue should give this response its own non-retryable chunk outcome and keep the audio.
5. **Re-grant after withdrawal.** Decide whether a new grant starts a new API session or reuses the quarantined one. The queue currently stops at `consent_withdrawn` for the old session, so **audio recorded after a withdrawal and a new grant in the same meeting stays on this computer and is not uploaded** until this is decided. The local files are kept and the status keeps showing the blocked reason.
6. **Clock skew handling.** Until Task 3.7, a 422 timing response is permanent for that chunk.
7. **Cleanup after confirmed upload.** The receipt time is stored. Deletion needs the ADR 007 retention rules, local encryption and quotas, and stays a follow-up.

## Hand-offs

- Task 3.3 and 3.4: no change. The queue reads the journal; it writes only the upload tables and `upload_state`.
- Task 3.7: clock alignment replaces the stored first-sample estimate and uncertainty used to open the session.
- Task 3.8: the richer upload panel reads the same `UploadStatus` (implemented, [ADR 029](029-leader-live-status.md)).
- Task 3.9: the pause reason only (ADR 029). Manifest sealing on the desktop is **not** Task 3.9: it belongs to a desktop task that is not assigned yet and builds on `upload_sessions` and the receipts ([ADR 030](030-processing-jobs.md#sealing-ownership-adr-027-adr-029)).
- Task 3.10: production hardening of the extension link is separate.
- Task 3.18: the two-laptop run exercises outage, restart and withdrawal on both operating systems.
