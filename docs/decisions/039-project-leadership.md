# ADR 039 · Project leadership

**Status** Approved product scope supplied on 2026-12-20 in the Project Role Simplification and Co-Leader Support task. Delivery is tracked in [PR #104](https://github.com/Meeting-Trace-b013/TraceMate/pull/104). This decision supersedes the project role model in ADRs [006](006-reviewer-permissions.md) and [014](014-project-authorization.md) and amends the authorization rules in ADRs [034](034-leader-orchestrated-recording.md), [037](037-account-recording-consent.md) and [038](038-realtime-events.md).

## Capability matrix

| Capability                                                                   | Leader | Co-Leader | Member                         | Delivery                                                                              |
| ---------------------------------------------------------------------------- | ------ | --------- | ------------------------------ | ------------------------------------------------------------------------------------- |
| Change project settings                                                      | Yes    | No        | No                             | `settings.manage`                                                                     |
| Delete project                                                               | Yes    | No        | No                             | `project.delete` for projects without meeting or task history                         |
| Appoint or demote a Co-Leader and transfer leadership                        | Yes    | No        | No                             | `members.manageRoles`                                                                 |
| Invite by registered email                                                   | Yes    | Yes       | No                             | `members.invite`, creates a Member                                                    |
| Remove members                                                               | Yes    | No        | No                             | FEAT-05, planned                                                                      |
| Schedule, start and end meetings                                             | Yes    | Yes       | No                             | `meetings.manage`                                                                     |
| Start or stop orchestrated recording                                         | Yes    | Yes       | No                             | Planned                                                                               |
| View full project consent roster                                             | Yes    | Yes       | No                             | Planned                                                                               |
| Receive project consent-change notifications                                 | Yes    | Yes       | No                             | FEAT-04, planned                                                                      |
| View live recording status                                                   | Yes    | Yes       | No                             | `attendance.read`, `recordings.readCoverage`                                          |
| Join a live meeting                                                          | Yes    | Yes       | Yes                            | `meetings.join`                                                                       |
| Read project, roster, meetings, transcripts, summaries and processing status | Yes    | Yes       | Yes                            | Project-scoped reads                                                                  |
| Manage own recording consent, capture, uploads and presence                  | Yes    | Yes       | Yes                            | Account and participant ownership checks, with the existing consent and privacy gates |
| Request processing and reruns                                                | Yes    | Yes       | No                             | `processing.request`, `processing.rerun`                                              |
| Edit, approve or reject AI suggestions                                       | Yes    | Yes       | Existing project review grants | `reviews.read`, `reviews.write`                                                       |
| Manage project tasks                                                         | Yes    | Yes       | Own task status                | Existing task policy                                                                  |

Role authority is scoped to the project. There is exactly one Leader and at most one Co-Leader. The creator becomes Leader in the creation transaction. The Co-Leader has independent meeting authority while the Leader is absent or offline.

## Transfer and storage

Role changes apply only to existing members. Appointing a second Co-Leader returns a conflict. Transferring leadership makes the caller a Member, promotes the target in one transaction, and vacates the Co-Leader slot if the target held it. Project management writes take a project row lock and read the actor's current capability again. Partial unique indexes constrain both leadership roles and deferred checks reject commits leaving a project without its Leader.

Migration 0016 keeps a sole existing Leader, or promotes the former Owner if no Leader existed. It makes a distinct former Owner and each former Reviewer a Member. The migration preserves their existing review grant separately from the active role. It retains the old Owner ID as historical metadata and keeps membership keys, timestamps and dependent history. The migration reports project IDs and counts when a project has multiple Leaders or lacks one unambiguous Owner, then rolls back. Resolve those rows with the project team before rollout. Apply the migration before starting the updated API and upgrade desktop clients with the API.

The former fixed-Owner model supported only one immutable administrator. A single transferable Leader and an optional Co-Leader give a project a clear administrator and allow meetings to proceed when that person is away. Deletion of projects with meeting or task history requires a separate retention decision.

## Meeting concurrency and realtime

Both managers share the lifecycle transition for a meeting. The project lock coalesces scheduling requests for the same title and time while the meeting is scheduled or live. The meeting row lock makes repeated start or end commands return one transition and its original timestamps. Existing participant-owned recording and job uniqueness checks still apply.

After a committed role change, SSE invalidates the roster for project members and the project list for affected accounts. Both sides of a transfer receive the signal. The desktop reads the current role through the authenticated API and updates controls and live-status visibility. Stream reconnects perform the same reads.

## Planned recording and membership steps

A future orchestration command may come from either manager. Concurrent commands must share one authoritative state transition. Each participant device must independently satisfy account consent, local permission, recording notice, Smart Mute and privacy-hold checks. Manager disconnect does not end the meeting or stop eligible capture. The FEAT-04 notification audience is the current Leader and Co-Leader of each affected project. The consent roster uses the same current project roles. FEAT-05 reserves member removal for the Leader and must require a leadership transfer before a Leader can leave.
