# ADR 022 · Desktop recorder core

> **Superseded in part (DOC-02, 2026-12-23).** Withdrawal is no longer terminal ([ADR 037](037-account-recording-consent.md)), consent belongs to the account, and the manual recorder controls are replaced by Privacy stop and Record again ([FR-040](../requirements/SRS.md#fr-040)). The text below records the decision as it was made.

**Status** Proposed for Task 2.9 on 2026-12-08. The Task 2.9 brief specifies the behavior here. Team acceptance follows review of the Task 2.9 PR. [FR-009](../requirements/SRS.md#fr-009), [FR-021](../requirements/SRS.md#fr-021) and [NFR-001](../requirements/SRS.md#nfr-001) apply. [ADR 001](001-participant-recording.md) limits capture to the participant's own microphone, [ADR 016](016-microphone-access.md) grants audio-only access, and [ADR 018](018-audio-chunk-intake.md) sets the API's chunk checks.

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Problem

The desktop could meter the chosen microphone, but it could not record. The recorder must turn that input into short, independent 16 kHz mono FLAC files that the API intake accepts. It must also keep the timing that later alignment needs. It must never capture or save audio before the participant agrees to recording for the meeting.

## Capture constraints

The renderer opens the picker's device with `getUserMedia`: audio only, `deviceId: { exact }`, echo cancellation, noise suppression and automatic gain control off, and one channel requested as `ideal`. The constraints keep the participant's raw voice for transcription and avoid processing that differs between operating systems. A device that ignores the channel request is downmixed by averaging its channels. The level meter from ADR 016 keeps its separate stream.

## Resampling and transfer

An AudioWorklet (`tracemate-capture`) receives the device stream at the AudioContext rate. It downmixes, resamples to 16 kHz with a Kaiser-windowed sinc filter (24 zero crossings, β = 8, cutoff 0.9 × the lower Nyquist rate), converts to signed 16-bit and posts 100 ms batches (1,600 samples) to the page. The resampler tracks its position with integers, so output length equals `ceil(input × 16000 / inputRate)` with no drift. Equal rates pass samples through. Captured silence stays in the recording. A quantum with no input contributes no accepted samples. The worklet has no outputs and writes nothing to the speakers.

The page sends each batch to main through a typed, sender-validated preload method. A batch holds 1 to 16,000 samples. Main copies it before use. The renderer never receives a file path or filesystem access.

## Encoding

Main encodes each chunk with the in-house native FLAC encoder in `@tracemate/shared` (RFC 9639). It writes a STREAMINFO block with the exact sample count and the MD5 of the PCM, then fixed 4,096-sample frames. Each subframe is CONSTANT, the best FIXED predictor of order 0–4 with partitioned Rice residuals, or VERBATIM when that is smaller. Each chunk is a complete stream that decodes alone. FFmpeg with `-err_detect crccheck+explode` and the API validator accept it. A 10-second chunk encodes in about 36 ms on the development machine. Speech-like input is about 37% of raw PCM. White noise stays near raw size, about 320 KB per 10 seconds.

## Chunking and timing

- **Length.** Chunks last 10 seconds by default. `TRACEMATE_RECORDER_CHUNK_MS` accepts whole milliseconds from 1,000 to 25,000. An invalid value disables recording with a clear message. The upper bound keeps every chunk well below the API's 30-second and 2 MiB limits, even for full-scale noise.
- **Offsets.** The sample clock is the monotonic clock. A chunk's start offset is its first sample index divided by 16, and its duration is `ceil(samples / 16)` milliseconds, which matches the API rule. Chunks are contiguous within each uninterrupted stretch. Sequence numbers start at zero and continue across pauses. Task 2.11 places each resumed stretch on the session timeline with a new monotonic offset. [ADR 024](024-recording-lifecycle.md)
- **Wall-clock estimate.** When the first batch arrives, main estimates the UTC time of the first sample as arrival time minus the batch length minus half of an assumed 100 ms delivery latency. The uncertainty is half that latency, 50 ms. The session summary keeps both values for the API's recording-session request. **Replaced by Task 3.7** ([ADR 010](010-clock-alignment.md#use)): the first sample's monotonic reading is now mapped to the server clock measured through `GET /api/v1/time`, and the uncertainty is the measured clock bound plus this 50 ms delivery bound. The laptop's wall clock is used only when no server sample exists yet. Its clock bound is then an assumed 1,000 ms (1,050 ms in all), and a measured start replaces it before anything is sent with it. Since REC-01 (2026-12-26) the first sample is dated from when the audio engine processed it and never before the capture was enabled, so 50 ms is the most that bound can be.
- **Metadata.** Each saved chunk reports session, sequence, start offset, duration, sample count, byte length and the SHA-256 of the exact bytes on disk.

## Local storage

In Task 2.9, main writes chunks under `userData/recordings/<account-id>/<session-id>/` as `000000.flac`, `000001.flac` and so on. Account and session IDs must be lowercase canonical UUIDs. Folders are created with mode 0700 and files with mode 0600 on POSIX systems. Each write goes to `<name>.partial`, is flushed with `fsync`, renamed atomically, and the directory is synced where the platform supports it. Windows skips the directory sync. An existing chunk is never overwritten. A failed write removes its temporary file. Task 2.10 changes the layout and retains interrupted writes for verification. [ADR 023](023-recording-persistence.md)

## Consent gate

The desktop reads the caller's own attendance and current meeting status together. An existing decision appears on reopening. An explicit decline reaches the consent API even if an older grant exists. A withdrawal remains terminal under ADR 015. The desktop can withdraw an existing grant, including after the meeting ends. It reads current attendance after writing so a replayed event cannot provide authorization.

After the user chooses Enable microphone (since [FR-040](../requirements/SRS.md#fr-040), 2026-12-22, the meeting room asks by itself while group recording is on), main verifies the account, participant, granted consent and live meeting with the API before opening the preview. It rechecks before recording and schedules an attendance poll 1,000 ms from the last check's start, as soon as a longer check settles. Only one request runs at a time, with a 1,500 ms attendance timeout. Authorization expires 2,500 ms after the last successful check. A read failure, revoked session, changed consent or ended meeting disables microphone access and stops capture. Preview and recording stop on lost authorization, leaving the window, or signing out. Restarting is deliberate. Offline authorization, renewal receipts and per-sample server validation are outside this scope. [Authorization renewal and diagnostics](024-recording-lifecycle.md#authorization-renewal-through-a-tunnel)

## Stopping and failure

`stop` seals the partial chunk, waits for queued writes and returns to idle. Main stops with a reason when the user selects Stop, the device disappears, the worklet fails, a write fails, the user signs out, the window closes or navigates, the renderer process exits, or the app quits. An orderly quit waits for the last chunk. A disconnected device stops recording with "The microphone was disconnected, so recording stopped. Audio saved before then is kept." After a storage failure, main skips later chunks and keeps those already saved. State and chunk-saved events reach only the trusted renderer and omit file paths.

Stop closes the preview and capture streams. Rejected, failed, or stalled PCM delivery terminates the recording and surfaces an error. The main process also checks for capture gaps. A missing first batch gets up to four seconds after each capture generation is enabled. The audio-gap watchdog is suspended while paused. After the first batch, a 1.5-second delivery gap or elapsed-versus-sample deficit stops the session rather than joining across a known gap. Valid data already accepted can seal; the recorder does not request unaccepted audio on a privacy stop. Captured time uses accepted sample count. Elapsed time is a separate monotonic display.

## Alternatives

- **MediaRecorder.** Chromium records WebM or Ogg Opus, not FLAC, and its timing is less precise than a sample count.
- **A WebAssembly or native FLAC library.** It would add a dependency and a build step for each platform. A focused encoder for one format (16-bit, mono, 16 kHz) is small and fully tested.
- **Encoding in the renderer.** That would keep the bytes in the sandboxed page and still need main to write them. Encoding in main keeps the renderer simple and allows sealing on quit.
- **ScriptProcessorNode.** It is deprecated and runs on the main renderer thread.

## Risks and open details

- Task 2.10 adds the SQLite journal and file reconciliation. Task 2.11 adds Pause, Resume and interrupted-session handling. Samples buffered only in memory may be lost on a forced exit. [ADR 024](024-recording-lifecycle.md)
- Task 3.6 uploads saved chunks ([ADR 027](027-upload-queue.md)). Local session IDs are not API recording-session IDs, so main opens an API session with the stored estimate and maps the sequences. Since Task 3.7 that estimate is measured against the server clock ([ADR 010](010-clock-alignment.md)).
- Local encryption, storage quotas and deletion after upload remain open.
- The recorder is connected to the Smart Mute policy. Native detector and cross-platform hardware acceptance are tracked separately. [Manual acceptance](../TEST_STRATEGY.md#recording-lifecycle-manual-check)
