# ADR 033 · Meeting results persistence and publishing

**Status** The schema is implemented in [PR #79](https://github.com/Meeting-Trace-b013/TraceMate/pull/79) (migration 0010, task number unassigned) on 2026-12-15, with automated PostgreSQL checks ([evidence](../TEST_STRATEGY.md#meeting-results-schema-unassigned)). Worker publishing, the read routes and the desktop integration are **planned and not implemented**: no route writes or reads these tables yet. Decisions R1 to R9 (M1 to M8 and the pull request plan in the approved plan) were made by the maintainer on 2026-12-15 in the task request for PR #79. **The database rules under [Schema](#schema-migration-0010) that go beyond those decisions are proposed and need team approval.** This record builds on [ADR 030](030-processing-jobs.md) (jobs, leases, fencing tokens, D5 withdrawal), [ADR 006](006-reviewer-permissions.md) (evidence at review), [ADR 009](009-speaker-overlap.md) (attribution and overlap) and [ADR 010](010-clock-alignment.md) (clock uncertainty). [FR-013](../requirements/SRS.md#fr-013), [FR-017](../requirements/SRS.md#fr-017), [FR-027](../requirements/SRS.md#fr-027) and [NFR-005](../requirements/SRS.md#nfr-005) apply.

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
4. every suppressed line points to a stored line.

A sealed transcript takes no new line and loses none. Only `text` and `revision` change, for later corrections. The job, session, timing, media offsets, speaker, language, original text, flags, duplicate link, token and source never change. A line withheld at publication (R2) leaves a gap in the numbering, which the seal allows. An empty transcript can be sealed.

### Summaries

| Table               | Holds                                                                                                      |
| ------------------- | ---------------------------------------------------------------------------------------------------------- |
| `meeting_summaries` | One per job: overview, language tag, the fencing token **or** the source job of a rerun copy, `sealed_at`. |
| `summary_entries`   | Topics (title and text) and next steps (text only), each with a 1-based position.                          |
| `summary_evidence`  | The lines that support an entry. Composite foreign keys tie the entry and the line to the same job.        |

A summary is written only over a sealed transcript, by the current fencing token or as a rerun copy. Evidence never cites a suppressed line. At the seal every entry has at least one line of evidence, which matches the `minItems: 1` of PR #78's proposed contract. A sealed summary is fixed. Before the seal a worker can remove its summary and write it again. A summary with no entries is a valid, explicit result (R3).

### Reruns

A rerun line copy must name a **sealed** line of the job its job replaced (`previous_job_id`) and repeat its session, line number, timing, media offsets, speaker, language, original text, flags and duplicate link. A rerun summary copy must name the replaced job's sealed summary and repeat its overview and language. The copy's evidence cites the copy's own lines, never the earlier job's. The earlier job's rows are untouched, so its results stay readable by its job ID.

### Concurrency

Every write of a line takes the job row `FOR SHARE`, and every write of a summary entry or evidence takes the summary row `FOR SHARE`. A seal updates that row, so a seal waits for a writer in flight and then counts what it committed, and a writer that comes after a seal sees it and is refused. An automated test fixes both orders.

A publishing route must lock the job row `FOR UPDATE` (as the worker lease check already does) **before** it writes lines, so a writer never upgrades a share lock and two writers cannot deadlock. The lease sweep and claims use `SKIP LOCKED`, so they pass over a job while a publishing transaction holds it. That is harmless for a short transaction.

### Errors

Every guard raises SQLSTATE `23000` with a message that names the rule and no participant, text or token. A broken check raises `23514`, a foreign key `23503` and a duplicate line number `23505`. A route maps these to its own bounded API errors.

### Not changed

`item_evidence` keeps its 0009 rules. A suppressed-line guard there would turn a reviewer who cites such a line into a database error instead of `422 invalid_evidence`. The items-publishing follow-up adds that check to the review evidence check and to the table together.

## Planned, not implemented

- Worker transcript and summary publishing routes on the private listener: lease and fencing check, the withdrawal filter of R2 using `findWithdrawalsSinceFreeze`, idempotent replay by line number, and the R3 rule at stage completion.
- Rerun carry-over in [`rerun.ts`](../../apps/api/src/modules/processing/rerun.ts) for `analysis_only` and a `resume_from_checkpoint` past `synchronizing`.
- The two read routes, the `transcripts.read` and `summaries.read` capabilities in the [ADR 014](014-project-authorization.md) table, and their OpenAPI status.
- The desktop end-to-end test with synthetic data, then the reconciliation of PR #78's records.
- Real worker adapters and a real-meeting acceptance run.

## Open for the team

- Approve the proposed database rules: the seal conditions, timeline order at the seal, the flag vocabulary, that only `echo` and `repeat` lines can be suppressed, that a summary needs a sealed transcript, and that only `text` and `revision` of a sealed line change.
- Decide whether evidence for an extracted item may ever cite a suppressed line (today the review check allows it).
