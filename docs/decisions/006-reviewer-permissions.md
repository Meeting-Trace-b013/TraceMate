# Reviewer permissions and publication

**Status** Accepted for the functional baseline. Implementation details and results are tracked separately.

[Features, pp. 2–3 and 7](../requirements/TraceMate-Features-2026-11-30.pdf#page=2) names the four roles and allows an owner, leader or reviewer to make AI items official.

## Problem

AI suggestions can change a shared task board. Each action needs an identifiable person and appropriate project authority.

## Selected behavior

Check project scope, role and revision on the server. OWNER manages membership/settings and all capabilities, LEADER manages meetings/tasks and can review, REVIEWER reviews, MEMBER attends/records/reads/chats and updates own tasks. Keep original AI content, reviewer notes and action history. The draft uses edits that remain pending and explicit approval that publishes. Commit approval and any qualifying task together and notify its owner. Rejecting a suggestion creates no task.

## Risks and open details

Confirm self-review, edit-and-approve and reopening rules. Use the six named extraction types. Only TASK approval creates a new board task. PROGRESS can suggest an update for human confirmation.
