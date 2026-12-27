# ADR 035 · Extraction publishing and duplicate-task links

**Status** Proposed for Tasks 3.15 and 3.17 on 2026-12-15. Team approval was not recorded until the maintainer accepted it on 2026-12-23 (below). E1 to E8 are implemented in the Tasks 3.15 and 3.17 pull request with automated checks ([evidence](../TEST_STRATEGY.md#extraction-publishing-and-duplicate-task-links-tasks-315-and-317)). Task 3.11 adds the claim loop and transcript publishing ([ADR 036](036-worker-job-loop.md)), so the extracting stage now runs inside a job. No real meeting recording has run end to end yet. It builds on [ADR 020](020-extraction-stage.md) (the extraction stage), [ADR 030](030-processing-jobs.md) (jobs, leases, fencing tokens, withdrawals), [ADR 033](033-results-persistence.md) (sealed transcript lines, R2, R8, R11, R12) and [ADR 006](006-reviewer-permissions.md#task-35-implementation-and-follow-up) (the review handoff that Task 3.15 owes). [FR-014](../requirements/SRS.md#fr-014), [FR-016](../requirements/SRS.md#fr-016), [FR-029](../requirements/SRS.md#fr-029) and [NFR-005](../requirements/SRS.md#nfr-005) apply.

**Accepted as implemented on 2026-12-23 by the maintainer (DOC-15).** The behavior the code implements, including choices recorded below as proposed or needing team approval, is accepted. Anything below that the code does not implement is postponed beyond graduation with the [open decisions](README.md#open-decisions-and-implementation-follow-up).

## Context

`tm-extract` turns a meeting's `{line, speaker, text}` lines into checked items whose evidence is a list of line numbers ([extraction README](../../services/extraction-worker/README.md#output-item)). Migration 0009 has `extracted_items`, `item_evidence` and `tasks`, and the review API (Task 3.5) approves items into tasks, but only test fixtures write items. Migrations 0010 and 0011 store sealed transcript lines with stable segment IDs. No worker route reads those lines or writes items, so the extraction stage has nowhere to publish.

Task 3.15 connects the extraction stage to the pipeline. Task 3.17 handles the same task mentioned in different meetings. Within one meeting, `merge_duplicates` already merges repeats of the same type and owner ([FR-029](../requirements/SRS.md#fr-029)). Across meetings nothing links them, so each meeting would create its own task. FR-029 asks for duplicate-task **suggestions for review**, and the approval boundary (ADR 006) says AI output is a suggestion until a person approves it.

## Decisions

| ID  | Decision                                                                                                                                                                                                                                                                       | Status   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| E1  | The extraction worker reads the job's sealed transcript and publishes items only through the private worker API (ADR 030 D3). It never reads the database.                                                                                                                     | Proposed |
| E2  | Items are published for the current claim only. Every write checks the lease and the fencing token, and the job row is locked `FOR UPDATE` before any item row (ADR 033, Concurrency).                                                                                         | Proposed |
| E3  | A job's items are staging until the `extracting` stage completes. Until then a retry replaces them whole. After it they are sealed, review can see them, and a later publish is refused. Retries therefore never touch an original, a reviewer change or a decision (ADR 006). | Proposed |
| E4  | Evidence line numbers map to the segment IDs of the same job. A suppressed line, a missing line and a line that is no longer eligible (ADR 033 R2, R11, R12) is dropped, never cited. An item left with no evidence is stored `pending` with `missing_evidence`.               | Proposed |
| E5  | Two task items are the **same task** when they are in the same project, both have type `task`, both have the same resolved assignee, and their normalized titles are equal or have a token overlap of at least 0.8. An item with no resolved assignee is never linked.         | Proposed |
| E6  | A duplicate is **linked, never merged automatically**. The new item points at the existing task as a suggestion. A reviewer decides to add it to that task or to approve it as a separate task.                                                                                | Proposed |
| E7  | A task can have source items from several meetings. Each item keeps its own same-job evidence, so the task shows the evidence of every meeting that mentioned it. No evidence row ever crosses jobs.                                                                           | Proposed |
| E8  | The stage runner retries only transient failures, reuses its saved result instead of calling the model again, and fails the job with a bounded code when it gives up.                                                                                                          | Proposed |

## Publishing extracted items (Task 3.15)

### Worker routes

Both routes live on the private listener under `/internal/v1/processing`, send the worker token, `X-Worker-Id` and `X-Fencing-Token`, and reuse the error conventions of the [worker API](../api/WORKER_API.md#errors).

| Route                                      | Does                                                                                                                                                                                                            |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /jobs/:jobId/transcript`              | Answers the sealed transcript as `{line, speaker, text}` in line order, leaving out suppressed duplicates and withheld lines. `409 transcript_not_sealed` before the seal.                                      |
| `PUT /jobs/:jobId/stages/extracting/items` | Replaces the job's staging items with the body's items. Needs the `extracting` stage started by the current claim. `409 items_sealed` after the stage completed. The body is the `items` array of `tm-extract`. |

The item route accepts at most 200 items, each with at most 50 evidence lines and a title of at most 500 characters. These limits are new and need approval (ADR 033 R8).

### Field mapping

| `tm-extract` field                | Stored as                                                                                                                                                                                                                 |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`                            | `type_key` (the six SRS types; any other value refuses the request).                                                                                                                                                      |
| `title`                           | `title` and `original.title`.                                                                                                                                                                                             |
| `owner`                           | `details.assigneeId`: the project member whose participant name in this job's frozen sessions matches. No match keeps `details.ownerMention` and adds the warning `unclear_owner`.                                        |
| `deadline`, `deadlineText`        | `details.deadline` (the resolved `YYYY-MM-DD`) and `details.deadlineText`. `dueAt` stays unset until a reviewer edits or approves the item ([below](#the-deadline-at-approval)), so the server shifts no date by a guess. |
| `severity`, `confidence`, `flags` | `details.severity`, `details.confidence`, `details.checkFlags`. Only `unclear_owner` and `missing_evidence` become `warnings`, the two the schema allows.                                                                 |
| `evidenceLines`                   | `item_evidence` rows after E4, and `original.evidenceSegmentIds`.                                                                                                                                                         |
| position in the array             | `position`, 1-based and unique per job, so a replay replaces rather than adds.                                                                                                                                            |

`aiOriginal` (the raw model answer) is not stored, since it can quote text from withheld lines.

### Sealing items

The `extracting` stage completion seals the job's items in the same transaction (`processing_jobs.items_sealed_at`). Review routes treat an item of an unsealed job as not found. An empty item list is a valid, explicit result (ADR 033 R3).

### Stage runner and retries

`tm-extract stage` runs one claimed job: start the stage, read the transcript, run the extractor, save the result as the stage checkpoint, publish, then complete the stage. The claim loop stays with Task 3.11.

| Answer                                | The runner                                                                                         |
| ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `429`, `503`, connection error        | Waits for `Retry-After` or backs off (1, 2, 4, 8 s, at most 5 tries) and repeats the same request. |
| `401`, `409 lease_lost` / stale token | Stops at once and publishes nothing. Another claim owns the job.                                   |
| Model chain exhausted                 | Calls `/fail` with `extraction_unavailable`.                                                       |
| A checkpoint already holds a result   | Publishes it without calling the model again, so a retry costs no model call.                      |

### Migration 0012

Adds `extracted_items.position`, `extracted_items.published_epoch`, `processing_jobs.items_sealed_at`, `extracted_items.duplicate_of_task_id` and `task_source_items`. Guard triggers, in the style of migration 0010, refuse a published item with a stale fencing token, over an unsealed transcript or after the items seal, a review of an item before the seal, a change of an item's job, place, token or duplicate link, a duplicate link to another project's task, an items seal over an unsealed transcript or with items of an earlier claim, and a task source that is not an approved task item of the same project. Task sources are never changed or removed. The migration lists the source item of every task approved before it. It drops nothing, and rows written before it stay readable as fixtures.

## Duplicate-task links (Task 3.17)

### Finding a duplicate

In the publish transaction, each task item with a resolved assignee is compared with the project's tasks whose status is not `done` or `cancelled` and whose assignee is the same. Titles are normalized as `tm-extract` does (lower case, unified Arabic letter variants, no diacritics or punctuation). A match is equal normalized titles or a token overlap (shared tokens divided by the larger token count) of at least 0.8. An equal title wins, then the highest overlap, then the lowest task ID. The item gets `duplicate_of_task_id`. Nothing about the existing task changes.

The 0.8 threshold comes from the prototype, not from measurement. Task 4.23 verifies it on real meetings.

### Reviewing a linked item

Approving an item with `duplicate_of_task_id` needs `"duplicate": "link"` or `"duplicate": "separate"` in the approval body, or the API answers `422 duplicate_choice_required`. This is an additive contract change.

- `link` adds a `task_source_items` row for the existing task and creates no task and no second assignment notice.
- `separate` creates a new task as today.

Rejecting a linked item changes nothing on the task.

### Progress status suggestions (FR-029)

**Proposed**, 2026-12-25. FR-029 also asks for status-change suggestions from progress reports.

- **From the model.** Since prompt `tm-extract-4` a `progress` item carries `progressStatus`: `in_progress`, `blocked`, `done` or `null`. When a report is repeated, the status said last is kept.
- **Matching.** In the publish transaction, a progress item with a resolved owner and a status is compared with the project's open tasks of the same owner, with the same normalized titles as duplicates and a token overlap of at least 0.5. The threshold is lower than 0.8 because a report rarely repeats the task's words. A task already in that status is skipped. A match stores `progress_of_task_id` and `suggested_task_status` on the item (migration 0030). Publishing changes no task.
- **Review.** Approving an item with a suggestion needs `"taskStatus": "apply"` or `"taskStatus": "keep"`, or the API answers `422 task_status_choice_required`. The Review Queue names the task and asks. `apply` sets the status, raises the task's revision and adds a history entry with the reviewer as its actor ([FR-030](../requirements/SRS.md#fr-030)). A task closed since then answers `409 progress_task_closed`. `keep` leaves the task alone. `taskStatus` on any other item answers `422 no_task_status_suggestion`.
- **Who.** Everyone who may approve suggestions may apply one, also a Member with a review grant, who cannot otherwise change another person's task.
- **Older desktops** do not send the choice, so they cannot approve these items. They can still reject them.

### The deadline at approval

Added 2026-12-24 (FR-016). Approving a task whose meeting named a day used to create a task with no deadline unless the reviewer opened Edit first. The approval body now takes an optional `dueAt`, and the desktop sends the end of `details.deadline` in the reviewer's time zone, the rule Edit already used. The Review page shows that day before the reviewer approves. The server still derives no instant from the day. Clearing the date in Edit stores `dueAt: null`, and approving then sets no deadline. A `link` approval leaves the existing task's deadline alone.

### Evidence from both meetings

`tasks.source_item_id` stays the first source. `task_source_items(task_id, item_id)` lists every approved source, including the first. A task's evidence is the union of its source items' evidence, each pointing at a line of its own job, so ADR 033's same-job rule holds.

## Consequences

- The extraction stage runs inside a job since Task 3.11 claims jobs and seals transcript lines ([ADR 036](036-worker-job-loop.md)). The API tests now seal their transcript through the publishing route.
- Reviewers see one task per real piece of work across meetings, with all of its evidence, and AI output still changes no task without a person's approval.
- A duplicate is missed when the owner is unresolved or the wording differs a lot. A missed duplicate becomes a second task, which a leader can cancel. A wrong link is caught at review, because the reviewer chooses.

## Open for the team

- Approve E1 to E8, the item route limits and the 0.8 threshold.
- Approve the progress status suggestions and their 0.5 threshold. Neither threshold is measured on real meetings yet (Task 4.23).
- Whether `dueAt` uses the meeting's time zone, not the reviewer's, once one is stored.
- Whether earlier pending items (not only tasks) should be duplicate candidates.
- Rerun reconciliation stays as ADR 006 leaves it: approving a rerun item answers `409 rerun_publication_pending`, except for most items of a [resumed job](006-reviewer-permissions.md#items-of-a-resumed-job).
