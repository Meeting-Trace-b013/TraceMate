# ADR 022 · Desktop recorder core

**Status** Proposed for Task 2.9 on 2026-12-08. The Task 2.9 brief specifies the behavior here. Team acceptance follows review of the Task 2.9 PR. [FR-009](../requirements/SRS.md#fr-009), [FR-021](../requirements/SRS.md#fr-021) and [NFR-001](../requirements/SRS.md#nfr-001) apply. [ADR 001](001-participant-recording.md) limits capture to the participant's own microphone, [ADR 016](016-microphone-access.md) grants audio-only access, and [ADR 018](018-audio-chunk-intake.md) sets the API's chunk checks.

## Problem

The desktop could meter the chosen microphone, but it could not record. The recorder must turn that input into short, independent 16 kHz mono FLAC files that the API intake accepts. It must also keep the timing that later alignment needs. It must never capture or save audio before the participant agrees to recording for the meeting.

## Capture constraints

The renderer opens the picker's device with `getUserMedia`: audio only, `deviceId: { exact }`, echo cancellation, noise suppression and automatic gain control off, and one channel requested as `ideal`. The constraints keep the participant's raw voice for transcription and avoid processing that differs between operating systems. A device that ignores the channel request is downmixed by averaging its channels. The level meter from ADR 016 keeps its separate stream.

## Resampling and transfer

An AudioWorklet (`tracemate-capture`) receives the device stream at the AudioContext rate. It downmixes, resamples to 16 kHz with a Kaiser-windowed sinc filter (24 zero crossings, β = 8, cutoff 0.9 × the lower Nyquist rate), converts to signed 16-bit and posts 100 ms batches (1,600 samples) to the page. The resampler tracks its position with integers, so output length equals `ceil(input × 16000 / inputRate)` with no drift. Equal rates pass samples through. A silent or empty render quantum counts as silence, so the sample clock stays contiguous. The worklet has no outputs and writes nothing to the speakers.

The page sends each batch to main through a typed, sender-validated preload method. A batch holds 1 to 16,000 samples. Main copies it before use. The renderer never receives a file path or filesystem access.

## Encoding

Main encodes each chunk with the in-house native FLAC encoder in `@tracemate/shared` (RFC 9639). It writes a STREAMINFO block with the exact sample count and the MD5 of the PCM, then fixed 4,096-sample frames. Each subframe is CONSTANT, the best FIXED predictor of order 0–4 with partitioned Rice residuals, or VERBATIM when that is smaller. Each chunk is a complete stream that decodes alone. FFmpeg with `-err_detect crccheck+explode` and the API validator accept it. A 10-second chunk encodes in about 36 ms on the development machine. Speech-like input is about 37% of raw PCM. White noise stays near raw size, about 320 KB per 10 seconds.

## Chunking and timing

- **Length.** Chunks last 10 seconds by default. `TRACEMATE_RECORDER_CHUNK_MS` accepts whole milliseconds from 1,000 to 25,000. An invalid value disables recording with a clear message. The upper bound keeps every chunk well below the API's 30-second and 2 MiB limits, even for full-scale noise.
- **Offsets.** The sample clock is the monotonic clock. A chunk's start offset is its first sample index divided by 16, and its duration is `ceil(samples / 16)` milliseconds, which matches the API rule. Chunks are contiguous: each starts where the previous one ended. Sequence numbers start at zero.
- **Wall-clock estimate.** When the first batch arrives, main estimates the UTC time of the first sample as arrival time minus the batch length minus half of an assumed 100 ms delivery latency. The uncertainty is half that latency, 50 ms. The session summary keeps both values for the API's recording-session request. Task 3.7 replaces this estimate with measured clock synchronization.
- **Metadata.** Each saved chunk reports session, sequence, start offset, duration, sample count, byte length and the SHA-256 of the exact bytes on disk.

## Local storage

Main writes chunks under `userData/recordings/<account-id>/<session-id>/` as `000000.flac`, `000001.flac` and so on. Account and session IDs must be lowercase canonical UUIDs. Folders are created with mode 0700 and files with mode 0600 on POSIX systems. Each write goes to `<name>.partial`, is flushed with `fsync`, renamed atomically, and the directory is synced where the platform supports it. Windows skips the directory sync. An existing chunk is never overwritten. A failed write removes its temporary file.

## Consent gate

Main records the participant from each successful `joinMeeting` result in that run. `start` succeeds only when that participant's consent is `granted` and belongs to the signed-in user. Sign-out stops the recorder, then clears the gate. The join screen shows the picker and recorder only after the participant agrees, and main ignores audio for any session it did not start. No capture, encoding or file write happens for a participant who declined or has not decided.

## Stopping and failure

`stop` seals the partial chunk, waits for queued writes and returns to idle. Main stops with a reason when the user selects Stop, the device disappears, the worklet fails, a write fails, the user signs out, the window closes or navigates, the renderer process exits, or the app quits. An orderly quit waits for the last chunk. A disconnected device stops recording with "The microphone was disconnected, so recording stopped. Audio saved before then is kept." After a storage failure, main skips later chunks and keeps those already saved. State and chunk-saved events reach only the trusted renderer and omit file paths.

## Alternatives

- **MediaRecorder.** Chromium records WebM or Ogg Opus, not FLAC, and its timing is less precise than a sample count.
- **A WebAssembly or native FLAC library.** It would add a dependency and a build step for each platform. A focused encoder for one format (16-bit, mono, 16 kHz) is small and fully tested.
- **Encoding in the renderer.** That would keep the bytes in the sandboxed page and still need main to write them. Encoding in main keeps the renderer simple and allows sealing on quit.
- **ScriptProcessorNode.** It is deprecated and runs on the main renderer thread.

## Risks and open details

- Tasks 2.10 and 2.11 add the SQLite journal, Pause and Resume, crash recovery and unplug recovery. Until then a crash can leave a `.partial` file or lose the open chunk, and saved chunks are not yet journaled.
- Task 3.6 uploads saved chunks. Local session IDs are not API recording-session IDs, so the upload step must open an API session with the stored estimate and map the sequences.
- Local encryption, storage quotas and deletion after upload remain open.
- Smart Mute (Task 3.9) does not yet pause this recorder.
- macOS capture has not been verified on hardware.
