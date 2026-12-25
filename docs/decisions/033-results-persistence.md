# ADR 033 · Meeting results persistence and publishing

> **Superseded in part (DOC-02, 2026-12-23).** Projects have three roles, Leader, Co-Leader and Member ([ADR 039](039-project-leadership.md)); owner and reviewer are gone. Every role still reads a job's transcript and summary. The text below records the decision as it was made.

**Status** The schema is implemented in [PR #79](https://github.com/Meeting-Trace-b013/TraceMate/pull/79) (migration 0010, task number unassigned) on 2026-12-15, with automated PostgreSQL checks ([evidence](../TEST_STRATEGY.md#meeting-results-schema-unassigned)). Transcript publishing is implemented by Task 3.11. The two read routes are implemented (task number unassigned), with automated PostgreSQL checks ([evidence](../TEST_STRATEGY.md#results-read-routes-unassigned)). Summary publishing is implemented (task number unassigned), with automated PostgreSQL checks ([evidence](../TEST_STRATEGY.md#summary-publishing-unassigned)). The desktop end-to-end test is **planned and not implemented**. Decisions R1 to R9 (M1 to M8 and the pull request plan in the approved plan) were made by the maintainer on 2026-12-15 in the task request for PR #79. The maintainer approved the database rules under [Schema](#schema-migration-0010) and added R10 to R12 on 2026-12-15, [after PR #79's verification](https://github.com/Meeting-Trace-b013/TraceMate/pull/79). The [schema hardening](#schema-hardening-migration-0011) implements R10 to R12 in migration 0011 (task number unassigned), with automated PostgreSQL checks ([evidence](../TEST_STRATEGY.md#results-schema-hardening-unassigned)). The maintainer decided R13, the summary policy after a withdrawal, on 2026-12-15 in the task request for the hardening. [Summary publishing](#summary-publishing-unassigned) enforces it. This record builds on [ADR 030](030-processing-jobs.md) (jobs, leases, fencing tokens, D5 withdrawal), [ADR 006](006-reviewer-permissions.md) (evidence at review), [ADR 009](009-speaker-overlap.md) (attribution and overlap) and [ADR 010](010-clock-alignment.md) (clock uncertainty). [FR-013](../requirements/SRS.md#fr-013), [FR-017](../requirements/SRS.md#fr-017), [FR-027](../requirements/SRS.md#fr-027) and [NFR-005](../requirements/SRS.md#nfr-005) apply.

## Context

[PR #78](https://github.com/Meeting-Trace-b013/TraceMate/pull/78) added the desktop results screen against two proposed read routes: the transcript lines and the summary of a job. The speech worker produces a numbered timeline with guard flags, and the extraction worker produces a summary whose topics and next steps cite line numbers. Nothing stores either. Migration 0009 already has `transcript_segments` and same-job `item_evidence` for the review API, written only by test fixtures. This record decides how results are stored and published, and the incremental pull requests that deliver it.

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                                                                                                                      | Status                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| R1  | All four project roles can read a job's transcript and summary. Every read checks current project membership, and a job outside the caller's projects is not found.                                                                                                                                                                                                           | Decided by the maintainer |
| R2  | ADR 030 D5 applies. Text that was demonstrably eligible and derived before a withdrawal stays. Text derived from withdrawn audio afterwards, or whose eligibility cannot be established, is never published. A withdrawal never fails a job.                                                                                                                                  | Decided by the maintainer |
| R3  | A succeeded job has a sealed transcript and a published, validated summary. Explicit empty results are allowed. The rule is enforced by the publishing pull requests, so no intermediate release breaks.                                                                                                                                                                      | Decided by the maintainer |
| R4  | Echo, repetition and overlap flags, clock uncertainty and source timing are kept. A suppressed duplicate is never shown as a normal transcript line.                                                                                                                                                                                                                          | Decided by the maintainer |
| R5  | A line stores the speaker's display name as published, next to the authoritative participant of its frozen input session.                                                                                                                                                                                                                                                     | Decided by the maintainer |
| R6  | This dedicated record covers results persistence and publishing, and references ADR 030.                                                                                                                                                                                                                                                                                      | Decided by the maintainer |
| R7  | Task numbers stay unassigned until the checklist is reconciled.                                                                                                                                                                                                                                                                                                               | Decided by the maintainer |
| R8  | Existing API error conventions and bounded request patterns are reused. A material new limit or an incompatible contract change is flagged for approval.                                                                                                                                                                                                                      | Decided by the maintainer |
| R9  | The work lands in small pull requests: schema; worker transcript publishing; worker summary publishing; rerun carry-over; read routes; desktop end-to-end test with synthetic data; reconciliation of PR #78's records. Real worker adapters and a real-meeting acceptance run follow as separate milestones. Synthetic integration is never reported as real AI integration. | Decided by the maintainer |
| R10 | A suppressed line points to a canonical, non-suppressed line of the same job. There are no self-references, chains or cycles.                                                                                                                                                                                                                                                 | Decided by the maintainer |
| R11 | A suppressed line is never accepted as extracted-item evidence. The API keeps answering with its normal validation error (`422 invalid_evidence`).                                                                                                                                                                                                                            | Decided by the maintainer |
| R12 | Withdrawal eligibility never rests only on worker-provided timestamps. When eligibility cannot be established, the line is withheld (fail closed).                                                                                                                                                                                                                            | Decided by the maintainer |
| R13 | A summary written after a withdrawal is withheld whole. A fresh summary is then generated only from eligible sealed lines, by an analysis-only rerun. Entries of such a summary are never kept in part, since its overview cannot be checked against R12.                                                                                                                     | Decided by the maintainer |

## Schema (migration 0010)

[`0010_results_publishing.sql`](../../apps/api/drizzle/0010_results_publishing.sql) only adds. It drops nothing, and existing jobs, recordings, items and reviews keep their values.

### Transcript lines

`transcript_segments` (from 0009) gains:

| Column                           | Meaning                                                                                                                                                                                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `line_number`                    | The worker's 1-based timeline line, unique per job. Later routes page by it, and summary evidence maps from it.                                                                             |
| `clock_uncertainty_ms`           | The line's timing bound (ADR 010).                                                                                                                                                          |
| `media_start_ms`, `media_end_ms` | The line's position in its session's own audio. They tie a line to the chunks it came from, which is how a publishing route can show the line's eligibility against a withdrawal time (R2). |
| `quality_flags`                  | `echo`, `possible_echo`, `repeat`, `implausible_rate` and `overlap`, the guard flags of the speech timeline. Any other value is refused.                                                    |
| `duplicate_of_line`              | Set on a suppressed echo or repeat: the line it duplicates. Only a line flagged `echo` or `repeat` can be suppressed (R4).                                                                  |
| `published_epoch`                | The fencing token of the worker claim that wrote the line.                                                                                                                                  |
| `source_segment_id`              | The line of the replaced job that a rerun copied.                                                                                                                                           |

The participant is not a column. It comes from the frozen `job_input_sessions` row through the existing composite foreign key, so no writer can attribute a line to someone outside the job (R5). `speaker_name` stays as the snapshot.

A line written by a worker carries its fencing token and its media offsets. A copy carries neither token nor new data: it repeats its source. A line with neither, such as the rows that existed before 0010, can never be sealed and so can never be read.

**Backfill.** Existing lines are numbered per job by `(start_ms, id)` and take the clock uncertainty of their frozen session. An upgrade test shows it.

### The transcript seal

`processing_jobs.transcript_sealed_at` and `transcript_line_count` are set together, once. Until then a job's lines are staging: they can be added and removed, and no read shows them. The seal is refused unless:

1. the number of stored lines equals the count;
2. every line carries the job's **current** fencing token or is a rerun copy, so lines of an earlier claim must be removed first;
3. start times never decrease along the line numbers (timeline order, so paging by line number is chronological);
4. every suppressed line points to a stored line that is not itself suppressed (R10, from migration 0011).

A sealed transcript takes no new line and loses none. Only `text` and `revision` change, for later corrections. The job, session, timing, media offsets, speaker, language, original text, flags, duplicate link, token and source never change. A line withheld at publication (R2) leaves a gap in the numbering, which the seal allows. An empty transcript can be sealed.

### Summaries

| Table               | Holds                                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `meeting_summaries` | One per job and language since [ADR 041](041-summary-language.md) (one per job before): overview, language tag, the fencing token **or** the source job of a rerun copy, `sealed_at`. |
| `summary_entries`   | Topics (title and text) and next steps (text only), each with a 1-based position.                                                                                                     |
| `summary_evidence`  | The lines that support an entry. Composite foreign keys tie the entry and the line to the same job.                                                                                   |

A summary is written only over a sealed transcript, by the current fencing token or as a rerun copy. Evidence never cites a suppressed line. At the seal every entry has at least one line of evidence, which matches the `minItems: 1` of PR #78's proposed contract. A sealed summary is fixed. Before the seal a worker can remove its summary and write it again. A summary with no entries is a valid, explicit result (R3).

### Reruns

A rerun line copy must name a **sealed** line of the job its job replaced (`previous_job_id`) and repeat its session, line number, timing, media offsets, speaker, language, original text, flags and duplicate link. A rerun summary copy must name the replaced job's sealed summary and repeat its overview and language. The copy's evidence cites the copy's own lines, never the earlier job's. The earlier job's rows are untouched, so its results stay readable by its job ID.

### Concurrency

Every write of a line takes the job row `FOR SHARE`, and every write of a summary entry or evidence takes the summary row `FOR SHARE`. A seal updates that row, so a seal waits for a writer in flight and then counts what it committed, and a writer that comes after a seal sees it and is refused. An automated test fixes both orders.

A publishing route must lock the job row `FOR UPDATE` (as the worker lease check already does) **before** it writes lines, so a writer never upgrades a share lock and two writers cannot deadlock. The lease sweep and claims use `SKIP LOCKED`, so they pass over a job while a publishing transaction holds it. That is harmless for a short transaction.

### Errors

Every guard raises SQLSTATE `23000` with a message that names the rule and no participant, text or token. A broken check raises `23514`, a foreign key `23503` and a duplicate line number `23505`. A route maps these to its own bounded API errors.

## Schema hardening (migration 0011)

[`0011_results_schema_hardening.sql`](../../apps/api/drizzle/0011_results_schema_hardening.sql) replaces two trigger functions and adds one trigger. It drops nothing and rewrites no row.

| Rule | Where                                                                                        | What it refuses                                                                                                                                                                                                                                  |
| ---- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R10  | The transcript seal                                                                          | A suppressed line whose target is itself suppressed. Every target is then canonical, which rules out chains and so cycles. The 0010 CHECK still refuses a self-reference.                                                                        |
| R11  | The review evidence check (`checkEvidence`) and a new `item_evidence_canonical_line` trigger | Citing a suppressed line as item evidence. The API answers `422 invalid_evidence`, as for any line that is not valid evidence. The trigger is a backstop the API never reaches.                                                                  |
| R12  | Inserting a line that is not a rerun copy                                                    | A line whose participant's current consent is not `granted`, or whose session is missing or `quarantined`: the same predicate as the checked audio read. The participant comes from the frozen `job_input_sessions` row and is read `FOR SHARE`. |

**R12 and concurrency.** A line insert holds the job row (`FOR SHARE` from the trigger, `FOR UPDATE` from a publishing route) and then reads the participant `FOR SHARE`. A withdrawal takes the meeting `FOR SHARE` and the participant `FOR UPDATE`, quarantines the sessions and never locks a job. No path locks a participant and then a job, so the two cannot deadlock. They serialize on the participant row: a line stored before the withdrawal commits is demonstrably earlier and stays (ADR 030 D5); a line offered after it is refused. The rule uses no worker timestamp and needs no record of audio reads. Rerun copies of lines sealed earlier stay allowed, and so do corrections of `text` and `revision`. The publishing route of PR 2 filters such lines first and reports only withheld counts, so the trigger is a backstop. An automated test fixes both orders.

**Upgrade.** Before it changes anything, the migration stops with `23000` if a stored suppressed line points to another suppressed line or if stored item evidence cites a suppressed line. Nothing in a release writes such rows outside test fixtures, so a real database upgrades unchanged. An upgrade test shows both the stop and the clean upgrade.

## Amended by ADR 037

[ADR 037](037-account-recording-consent.md) (accepted for its decided points on 2026-12-16) keeps and processes audio recorded before a withdrawal. Migration 0015, in the [server part of FEAT-02 and FEAT-03](037-account-recording-consent.md#feat-02-and-feat-03-server-part-as-delivered-2026-12-16) (2026-12-16), replaces the migration 0011 rule that refuses a line whose participant has withdrawn with a rule that refuses a line whose session is quarantined, and R13 no longer withholds a summary for a withdrawal that came after the audio was recorded, because the job's withdrawal list now names only participants with a quarantined session.

## Planned, not implemented

- The analysis-only rerun that generates a fresh summary after one was withheld under R13.
- The desktop end-to-end test with synthetic data, then the reconciliation of PR #78's records.
- Real worker adapters and a real-meeting acceptance run.

Extracted items over a sealed transcript are published by the routes of [ADR 035](035-extraction-publishing-and-duplicates.md) (Tasks 3.15 and 3.17), which read lines with the same eligibility rule as R11 and R12.

## Rerun carry-over (FR-012, unassigned)

**Proposed**, 2026-12-24. Until now a rerun copied the stage checkpoints and no results. A worker that resumed at `extracting` or later therefore got `409 transcript_not_sealed` and failed again. [`rerun-carry.ts`](../../apps/api/src/modules/processing/rerun-carry.ts) now copies the stored results of the carried stages in the transaction that creates the job:

| Carried stage   | Copied                                                                                                         |
| --------------- | -------------------------------------------------------------------------------------------------------------- |
| `synchronizing` | Every transcript line, with corrections, and the transcript seal                                               |
| `extracting`    | Every **pending** item with the reviewer's edits so far, its evidence mapped to the copied lines, and the seal |
| `summarizing`   | The sealed summaries with their entries and evidence. None exists when the summary was withheld (R13)          |

- A stage counts as carried only when its result was sealed. A job without a sealed transcript starts again at `synchronizing`, so a job that an earlier release resumed and that failed for this reason can be retried.
- `analysis_only` carries the transcript only. It answers `409 rerun_requires_transcript` when none was sealed.
- Lines of a session quarantined later are copied and stay hidden, because every read applies the withdrawal rules. Nothing new is derived from them.
- **A suggestion is decided once.** An approved or rejected item stays in the replaced job with its task. A pending item moves on: the copy names it in `extracted_items.source_item_id` (unique, migration 0027), and the original can no longer change. Any review of an item in a replaced job answers `409 job_superseded`.
- The rerun locks the pending items without waiting. While one is being decided it answers `503 processing_busy`, and the same key can be sent again.
- Approval of a resumed job's items follows [ADR 006](006-reviewer-permissions.md#items-of-a-resumed-job).

The desktop offers **Retry processing** on a failed job, on Finalize & process and on Meeting results, to the current Meeting Host only. It always sends `resume_from_checkpoint`.

## Transcript publishing (Task 3.11)

[ADR 036](036-worker-job-loop.md) implements the worker transcript route `PUT /jobs/{jobId}/stages/synchronizing/lines` on the private listener. It checks the lease and fencing token and locks the job row `FOR UPDATE` before any line. A call replaces the claim's staging lines whole, which is safe to repeat (NFR-005). It withholds the lines of a participant whose consent is not granted now or whose session is quarantined, and a duplicate of a withheld line, reading the participants `FOR SHARE` after the job row as the R12 trigger does (R2, R12, R10). It sets the speaker name from the frozen session's participant (R5). Completing the synchronizing stage seals the lines, or an explicit empty transcript, so every succeeded job has a sealed transcript (R3 for the transcript). The route does not use `findWithdrawalsSinceFreeze`: the current consent and quarantine state decide, which is the R12 predicate and fails closed.

## Summary publishing (unassigned)

The worker route `PUT /jobs/{jobId}/stages/summarizing/summary` ([WORKER_API](../api/WORKER_API.md#publishing-the-summary)) stores the summary that `tm-extract summarize` writes. It checks the lease and locks the job row `FOR UPDATE`, like the transcript and item routes, and refuses unless the summarizing stage is running over a sealed transcript. A call removes the job's unsealed summary, entries and evidence and writes them again, so a retry is safe (NFR-005). Evidence line numbers map to the lines the worker can read (R2, R10 to R12). An entry with no such line is dropped, since the seal refuses an entry without evidence. Completing the summarizing stage seals the summary, so the summary read serves it.

R13: when `findWithdrawalsSinceFreeze` lists anyone, the route stores nothing and answers `withheld: true`. No entry of that summary is kept. The stage still completes, and the job succeeds without a summary, so the summary half of R3 holds only for jobs with no withdrawal. The analysis-only rerun that writes a fresh summary is still planned (above).

In the speech worker, the `summarizing` stage runs `tm-extract summarize` with the same claim, as `extracting` runs `tm-extract stage` ([ADR 036](036-worker-job-loop.md)). An exit code of 3 means the lease was lost. When no model answers, `tm-extract summarize` fails the job with `summary_unavailable` and exits with code 4. Any other failure fails the job with `summary_failed`. Since [ADR 041](041-summary-language.md) the worker publishes an Arabic and an English summary, the one in the meeting's main language first, and the project's summary language setting ([FR-018](../requirements/SRS.md#fr-018)) applies when a summary is read.

## Open for the team

Nothing is open. The maintainer approved the database rules and decided whether item evidence may cite a suppressed line (R11).
