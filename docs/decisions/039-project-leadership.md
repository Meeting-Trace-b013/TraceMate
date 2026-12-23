# ADR 039 · Project leadership

**Status** Approved product scope supplied on 2026-12-20 in the Project Role Simplification and Co-Leader Support task. Delivery is tracked in [PR #104](https://github.com/Meeting-Trace-b013/TraceMate/pull/104). This decision supersedes the project role model in ADRs [006](006-reviewer-permissions.md) and [014](014-project-authorization.md) and amends the authorization rules in ADRs [034](034-leader-orchestrated-recording.md), [037](037-account-recording-consent.md) and [038](038-realtime-events.md).

## Capability matrix

| Capability                                                                   | Leader | Co-Leader | Member                         | Delivery                                                                              |
| ---------------------------------------------------------------------------- | ------ | --------- | ------------------------------ | ------------------------------------------------------------------------------------- |
| Change project settings                                                      | Yes    | No        | No                             | `settings.manage`                                                                     |
| Delete project                                                               | Yes    | No        | No                             | `project.delete` for projects without meeting or task history                         |
| Appoint or demote a Co-Leader and transfer leadership                        | Yes    | No        | No                             | `members.manageRoles`                                                                 |
| Invite by registered email                                                   | Yes    | Yes       | No                             | `members.invite`, creates a Member                                                    |
| Remove members                                                               | Yes    | No        | No                             | `members.remove`                                                                      |
| Create meetings                                                              | Yes    | Yes       | Yes                            | `meetings.create`                                                                     |
| Join a live meeting                                                          | Yes    | Yes       | Yes                            | `meetings.join`                                                                       |
| Read project, roster, meetings, transcripts, summaries and processing status | Yes    | Yes       | Yes                            | Project-scoped reads                                                                  |
| Manage own recording consent, capture, uploads and presence                  | Yes    | Yes       | Yes                            | Account and participant ownership checks, with the existing consent and privacy gates |
| Edit, approve or reject AI suggestions                                       | Yes    | Yes       | Existing project review grants | `reviews.read`, `reviews.write`                                                       |
| Manage project tasks                                                         | Yes    | Yes       | Own task status, not Cancelled | `tasks.manage`; a Member's own status change ([below](#task-management-2026-12-22))   |
| See the meeting panel of every live meeting                                  | Yes    | Yes       | No                             | Meeting panel gate of ADR 040 (FEAT-07, FEAT-08)                                      |
| Take over hosting from a Host whose TraceMate is gone                        | Yes    | Yes       | No                             | Host takeover of ADR 040 (FEAT-08)                                                    |

Role authority is scoped to the project. There is exactly one Leader and any number of Co-Leaders ([below](#several-co-leaders-2026-12-22)). The creator becomes Leader in the creation transaction. Meeting authority is assigned independently under [ADR 040](040-meeting-host-authorization.md). On 2026-12-22 the maintainer made the Co-Leader distinct from a Member in practice: the [last two rows](040-meeting-host-authorization.md#co-leader-meeting-powers-feat-08-2026-12-22) are delivered by FEAT-08, and the review and task rows get their desktop screens with the task board.

## Transfer and storage

Role changes apply only to existing members. Transferring leadership makes the caller a Member and promotes the target in one transaction; a target who was a Co-Leader stops being one, and the other Co-Leaders stay. Project management writes take a project row lock and read the actor's current capability again. Partial unique indexes constrain both leadership roles and deferred checks reject commits leaving a project without its Leader.

Migration 0016 keeps a sole existing Leader, or promotes the former Owner if no Leader existed. It makes a distinct former Owner and each former Reviewer a Member. The migration preserves their existing review grant separately from the active role. It retains the old Owner ID as historical metadata and keeps membership keys, timestamps and dependent history. The migration reports project IDs and counts when a project has multiple Leaders or lacks one unambiguous Owner, then rolls back. Resolve those rows with the project team before rollout. Apply the migration before starting the updated API and upgrade desktop clients with the API.

The former fixed-Owner model supported only one immutable administrator. A single transferable Leader and any number of Co-Leaders ([below](#several-co-leaders-2026-12-22)) give a project a clear administrator and allow meetings to proceed when that person is away. Deletion of projects with meeting or task history requires a separate retention decision.

## Membership removal and meeting authority

[ADR 040](040-meeting-host-authorization.md) supersedes this ADR’s original project-role requirements for meeting creation, lifecycle, recording, attendance and consent visibility, meeting notifications, and finalization and reruns. Project membership changes publish roster and project-list invalidations. The Leader can remove a Co-Leader or Member under the safety and retention rules in ADR 040.

## Several Co-Leaders (2026-12-22)

The maintainer decided on 2026-12-22 that a project may have any number of Co-Leaders, instead of at most one. Exactly one Leader stays, enforced by `project_members_one_leader_idx` and the deferred Leader check, and only the Leader appoints or demotes a Co-Leader or transfers leadership. Migration 0020 drops `project_members_one_co_leader_idx`, which changes no row, and the API no longer answers `409 co_leader_exists`. Every Co-Leader has every Co-Leader power: the meeting panel and its signals, the emergency Host takeover of [ADR 040](040-meeting-host-authorization.md#co-leader-meeting-powers-feat-08-2026-12-22), and the review and task rows when the task board lands. The realtime audience, the panel gate and the capability checks already looked up the role rather than one person, so they needed no change. Two Co-Leaders who take over at the same moment wait on the meeting lock, and the second finds the first as an active Host.

## Task management (2026-12-22)

The maintainer decided on 2026-12-22 what a Member may do to a task: change the status of a task assigned to them between To do, In progress, Blocked and Completed, with an optional note, and nothing else. A Member cannot cancel a task, reopen a cancelled one, or change its title, description, owner, deadline or priority, and cannot change another person's task. The Leader and every Co-Leader hold the new `tasks.manage` capability, which creates a task by hand and changes any field of any task of the project, including cancelling it. Every member keeps `tasks.read`. The task routes check the role under the member row's lock, then lock the task, so a demotion and a change cannot cross. Each change writes one append-only `task_changes` row with the actor, the time, the note and each field's old and new value (migration 0021, [FR-016](../requirements/SRS.md#fr-016), [FR-030](../requirements/SRS.md#fr-030)).
