# ADR 036 · Worker job loop and transcript publishing

**Status** Proposed for Task 3.11 on 2026-12-15. Team approval was not recorded until the maintainer accepted it on 2026-12-23 (below). W1 to W9 are implemented in the Task 3.11 pull request with automated checks and one manual run on synthetic audio ([evidence](../TEST_STRATEGY.md#worker-job-loop-and-transcript-publishing-task-311)). No real meeting recording has run through it yet. It builds on [ADR 030](030-processing-jobs.md) (jobs, leases, fencing tokens, the checked audio read, D7 provider consent), [ADR 033](033-results-persistence.md) (sealed transcript lines, R2 to R5, R10 to R12), [ADR 013](013-speech-stage.md) (the speech stage and its fallback chain), [ADR 009](009-speaker-overlap.md) and [ADR 010](010-clock-alignment.md) (the timeline), and [ADR 035](035-extraction-publishing-and-duplicates.md) (the extracting stage). [FR-012](../requirements/SRS.md#fr-012), [FR-013](../requirements/SRS.md#fr-013), [FR-027](../requirements/SRS.md#fr-027) and [NFR-005](../requirements/SRS.md#nfr-005) apply.

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Context

Finalize & process queues a job, and the worker API (Task 3.2) lets a worker claim it, read its audio and move it through six stages. Before this task nothing claimed jobs, so every job stayed `queued` and the desktop showed "Waiting for a processing worker". The speech stage (Task 2.19), the timeline and guards (Tasks 3.13 and 3.14) and `tm-extract stage` (Tasks 3.15 and 3.17) existed as separate commands. The extracting stage needs a sealed transcript, and no route wrote transcript lines, since ADR 033 left worker publishing planned.

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                                                                                                                                                                        | Status   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| W1  | The claim loop lives in the speech worker as `tm-speech work`. It claims one job at a time with a worker ID made per process, runs every remaining stage from `nextStage`, and completes the job. An empty queue is polled after 5 s, doubling to at most 30 s.                                                                                                                                                                 | Proposed |
| W2  | The extracting stage runs `tm-extract stage` as a separate process with the same claim (`--worker-id`, `--fencing-token`). The token and model keys pass through the environment, never the command line. The two packages stay independent, and the extraction worker keeps its own keys and settings.                                                                                                                         | Proposed |
| W3  | `PUT /jobs/{jobId}/stages/synchronizing/lines` publishes the timeline's lines while the synchronizing stage runs. A call replaces the job's staging lines whole, so a retry is safe. Completing the synchronizing stage seals them. When nothing was published the seal records an explicit empty transcript (R3).                                                                                                              | Proposed |
| W4  | The publishing route withholds the lines of a participant whose consent is not granted now or whose session is quarantined, and any suppressed line whose canonical line was withheld. It answers only counts, never which participant (R2, R12, R10). The participants are read `FOR SHARE` after the job row lock, in the order the R12 trigger uses.                                                                         | Proposed |
| W5  | The speaker name of a line is the account name of the frozen session's participant, set by the API (R5). The worker sends only the session ID.                                                                                                                                                                                                                                                                                  | Proposed |
| W6  | A line written by an earlier claim cannot be sealed. A worker that resumes the synchronizing stage must publish again before it completes the stage (`409 transcript_stale`).                                                                                                                                                                                                                                                   | Proposed |
| W7  | Checkpoints hold counts only. Audio stays in the private scratch directory and transcript text in the worker's memory for the life of the job. A job resumed past `transcribing` by a new process downloads and transcribes its audio again.                                                                                                                                                                                    | Proposed |
| W8  | The speech chain is the FR-027 default: Cohere `cohere-transcribe-2.0` ([ADR 032](032-cohere-speech-engine.md), default since Task 2.17), Groq `whisper-large-v3-turbo`, Groq `whisper-large-v3`, then the best Faster-Whisper model already downloaded (large-v3-turbo, large-v3, medium), with `small` downloaded during a job if none is present. An engine without its key is skipped. `TM_SPEECH_ENGINES` can override it. | Proposed |
| W9  | Until the consent notice names third-party providers (ADR 030, D7), `tm-speech work` refuses a chain with Groq or Cohere unless `--allow-providers` or `TM_ALLOW_PROVIDERS=1` states that the recordings are of team members who know about it or are synthetic. This is an operator guard, not the API-side refusal the D7 ticket asks for.                                                                                    | Proposed |

## The transcript publishing route

The route lives on the private listener and sends the worker token and the lease headers like every job route ([worker API](../api/WORKER_API.md#publishing-transcript-lines)). The body is `{"lines": [...]}`, each line in the shape `tm-speech` writes: `line`, `sessionId`, `startMs`, `endMs`, `uncertaintyMs`, `mediaStartMs`, `mediaEndMs`, `language`, `text`, `flags` and `duplicateOf`. Other fields, such as `participantId` and `engine`, are ignored.

The route refuses with `400 invalid_input`, before it touches the database, a body that the seal would refuse: a repeated line number, lines whose start falls as the number rises, an end not after its start, a flag outside the five guard flags, a duplicate without `echo` or `repeat`, and a duplicate that points at a missing line or at another duplicate. A line from a session outside the job is `409 unknown_session`. It accepts at most 5,000 lines, each of 1 to 4,000 characters, in a body of at most 8 MiB. These limits are new and need approval (ADR 033 R8).

| Answer                                      | Meaning                                                                                   |
| ------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `200 {jobId, lineCount, withheldLineCount}` | The lines replace the job's staging lines. Only counts come back.                         |
| `409 stage_not_running`                     | The synchronizing stage is not running.                                                   |
| `409 transcript_sealed`                     | The transcript is sealed. Nothing changed.                                                |
| `409 transcript_line_taken`                 | A line number is held by a rerun copy. Rerun carry-over is not built, so this is a guard. |
| `409 transcript_stale` (stage complete)     | Lines of an earlier claim are staged. Publish again with this claim.                      |

## The job runner

| Stage           | What the worker does                                                                                                                                                                                                                     |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preparing`     | Reads the manifest and downloads every chunk through the checked audio route into the private scratch directory, checking each against the manifest's length and SHA-256. A participant who withdrew is dropped whole.                   |
| `transcribing`  | Joins each session's chunks in sequence order and runs the speech stage with the chain (W8) and the project's speech language and vocabulary from the manifest (FR-018, added 2026-12-23). Progress is reported per session.             |
| `synchronizing` | Builds the timeline with the guards from the manifest's clocks and chunk maps, publishes the lines with their media offsets and completes the stage, which seals them.                                                                   |
| `extracting`    | Runs `tm-extract stage` (W2). Exit code 3 means the lease was lost. Exit code 4 means no model answered and the command already failed the job with `extraction_unavailable`.                                                            |
| `summarizing`   | Runs `tm-extract summarize`, which publishes the summary and completes the stage (ADR 033). Exit code 3 means the lease was lost. Exit code 4 means no model answered and the command already failed the job with `summary_unavailable`. |
| `validating`    | Completes with the checkpoint `{"published": false}`.                                                                                                                                                                                    |

A lost lease, from any call or from the background heartbeat, stops the job quietly and discards its local work. Every other problem fails the job with a public code and a fixed message: `speech_unavailable` (no engine could answer), `audio_unavailable` (a chunk could not be read or verified), `timeline_invalid`, `extraction_failed`, `summary_failed` (added with summary publishing) and `worker_error`. No message carries transcript text, a name, a key or a path. The scratch directory is cleared when a job starts and when it ends, whatever the outcome.

## Consequences

- A queued job now runs end to end on a development stack: the desktop shows the stages and reaches "Processing complete". The Results screen still shows no transcript or summary, because the read routes and summary publishing of ADR 033 are not built. (Superseded: both were built later under [ADR 033](033-results-persistence.md), and the Results screen shows the transcript and summary.)
- A succeeded job always has a sealed transcript (R3 for the transcript). The summary half of R3 waits for summary publishing.
- A worker that dies after transcribing costs a second transcription when the job resumes (W7). Storing transcript text in checkpoints was rejected because checkpoints are small and must not hold text in bulk.
- Running the worker next to the Docker stack needs a container on the stack's network, because port 3001 is never published ([speech worker README](../../services/speech-worker/README.md#run-processing-jobs-task-311)).

## Not done here

- Rerun carry-over (ADR 033). Summary publishing and the read routes were delivered later.
- The consent notice that names providers, and the API-side refusal of the D7 ticket (ADR 030).
- A worker service in the Compose `workers` profile.
- A run on a real meeting recording with real speech, and on two laptops (Task 3.18).

## Open for the team

- Approve W1 to W9, the route limits and the new error codes.
- Approve where the speech language and vocabulary come from (2026-12-23): the job's manifest carries the project's current settings, read when the worker asks and not frozen at Finalize. `TM_SPEECH_LANGUAGE` and `TM_SPEECH_VOCABULARY` apply only when the API sends none.
