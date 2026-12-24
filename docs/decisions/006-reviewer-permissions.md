# Reviewer permissions and publication

## Project leadership amendment

[ADR 039](039-project-leadership.md) defines the current roles. Leaders and Co-Leaders retain review authority. Migrated Owners and Reviewers retain a project-specific review grant, and the original decisions and audit history below describe the previous model.

**Status** Accepted for the functional baseline. Implementation details and results are tracked separately.

[Features, pp. 2–3 and 7](../requirements/TraceMate-Features-2026-11-30.pdf#page=2) names the four roles and allows an owner, leader or reviewer to make AI items official.

## Problem

AI suggestions can change a shared task board. Each action needs an identifiable person and appropriate project authority.

## Selected behavior

Check project scope, role and revision on the server. OWNER manages membership/settings and all capabilities, LEADER manages meetings/tasks and can review, REVIEWER reviews, MEMBER attends/records/reads/chats and updates own tasks. Keep original AI content, reviewer notes and action history. The draft uses edits that remain pending and explicit approval that publishes. Commit approval and any qualifying task together and notify its owner. Rejecting a suggestion creates no task.

## Risks and open details

Confirm self-review, edit-and-approve and reopening rules. Use the six named extraction types. Only TASK approval creates a new board task. PROGRESS can suggest an update for human confirmation.

## Task 3.5 implementation and follow-up

[PR #69](https://github.com/Meeting-Trace-b013/TraceMate/pull/69) implements review with fixture-backed persistence. Edit keeps the item pending and revalidates its evidence. Approval or rejection closes the current revision. The API preserves the AI original and appends the actor, UTC time, optional reason and protected snapshot. Only TASK approval creates a task. A resolved assignee gets a durable assignment record for later delivery. PROGRESS approval leaves existing tasks intact.

Task 3.15 must use API-owned persistence from [migration 0009](../architecture/DATABASE_DESIGN.md#review-migration-and-deployment). Use stable segment IDs for the exact processing job and its frozen source sessions. Map validated line citations to those IDs. Persist pending items with the immutable original, current details, initial revision and warnings, together with their valid evidence links, before exposing them to review. Mark an evidence-free pending item with `missing_evidence`. Prototype line numbers and opaque job checkpoints are inputs to this handoff. Worker retries must preserve existing originals, reviewer changes and decisions. A replacement job uses its own job-scoped segments and items.

The fixture-backed TASK mapping reads `description`, `assigneeId`, `dueAt` and `priority`. Confirm how model owner names and deadlines become project member IDs and UTC instants, along with type-specific field mappings and the priority and severity vocabularies. Approval requires valid evidence. The draft mapping retains `unclear_owner` for a missing assignee and can publish an unassigned task. Confirm which other warnings should block approval before accepting real extraction outputs.

Rerun items can be edited or rejected. Approval returns `409 rerun_publication_pending` until replacement-run reconciliation is agreed, except for a [resumed job](#items-of-a-resumed-job). Earlier decisions and tasks remain intact. Self-review, reopening and combined edit-and-approve remain open.

### Items of a resumed job

**Proposed**, 2026-12-24. A job that continues a failed one (`resume_from_checkpoint`) is usually the meeting's only complete run, so holding its items would leave the meeting without tasks. Its items can be approved unless a **separate** earlier extraction of the meeting already had an item approved. Then approval still returns `409 rerun_publication_pending`, because the new item may repeat that work. Items that a rerun [carried over](033-results-persistence.md#rerun-carry-over-fr-012-unassigned) belong to the extraction that first wrote them, so approving some before a retry does not hold the rest. `from_start`, `analysis_only` and `include_late_audio` items stay held.

Tasks 3.15 and 3.17 deliver the persistence handoff above and add the reviewer's `link` or `separate` choice for a suggested duplicate task ([ADR 035](035-extraction-publishing-and-duplicates.md), Proposed). Retries replace only staging items, which review never sees, so originals, reviewer changes and decisions are kept.

The [test strategy](../TEST_STRATEGY.md#review-api-task-35) links the fixture results and outstanding production acceptance.
