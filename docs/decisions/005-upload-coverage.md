# Recording finalization and input coverage

**Status** Accepted for the functional baseline. Implementation details and results are tracked separately.

> **Amended (DOC-02, 2026-12-23).** Finalize & process belongs to the current Meeting Host ([ADR 040](040-meeting-host-authorization.md)), not the leader. It may run with missing or incomplete audio when the Host names the omissions ([ADR 030, Task 3.4](030-processing-jobs.md#partial-finalize-task-34)). The text below records the original decision.

[Features, pp. 3–5](../requirements/TraceMate-Features-2026-11-30.pdf#page=3) requires meeting end, complete uploads and a separate leader action to finalize and process.

## Problem

Ending a meeting, sealing a recording manifest and receiving every eligible chunk are distinct conditions.

## Selected behavior

Keep separate meeting, recording and job state. Each participant seals the expected chunk count and gaps. Exclude participants who declined from the expected recording set. Missing expected uploads keep processing blocked unless the owner or leader names those participants to leave out. Finalize & process freezes the eligible input set only after every expected participant is complete or named, with at least one complete. Nothing is dropped automatically, and the job records what was left out ([ADR 030](030-processing-jobs.md#partial-finalize-task-34), Task 3.4). Record a deliberate pause as a timeline gap. Check that the stored FLAC can be decoded.

The [proposed recording-coverage read](../api/CONTRACT_NOTES.md#meeting-recording-coverage) gives the owner or leader server-confirmed participant and session status before finalization. Recorder heartbeat expiry does not remove an expected recording. Task 3.3 implements the heartbeat as a separate presence read that touches no session, manifest or coverage row ([ADR 028](028-recorder-presence.md)). The processing write rechecks coverage and eligibility before freezing the manifest.

## Risks and open details

Decide offline stop propagation, how to handle abandoned or withdrawn tracks, and arrival handling for future sealed manifests. [ADR 018](018-audio-chunk-intake.md) sets the Task 2.5 upload window. Partial-input processing required a product decision: the team leader made it on 2026-12-12, and [ADR 030](030-processing-jobs.md#partial-finalize-task-34) records it. Recordings that arrive after Finalize are still not added to a job. A job failure after complete upload is a processing outcome. [ADR 030](030-processing-jobs.md) implements sealing, coverage and Finalize for Task 3.2 part 1 and proposes that a capture gap, paused or interrupted, does not make a sealed session incomplete.
