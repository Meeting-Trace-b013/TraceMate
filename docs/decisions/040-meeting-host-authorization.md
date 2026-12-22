# ADR 040 · Project membership and meeting hosting

**Status** Approved product model from Finalize Project and Meeting Roles & Permissions. [Delivery and verification in PR #106](https://github.com/Meeting-Trace-b013/TraceMate/pull/106).

This decision supersedes ADR 039’s project-role rules for meeting creation, lifecycle, recording control, consent visibility and notifications, live status, finalization and reruns. It also supersedes the meeting authorization portions of ADRs 014, 015, 034, 037 and 038. ADR 037 governs account consent, and the existing task, review-grant and results access policies still apply.

## Project permissions

| Permission                  | Leader | Co-Leader | Member | Enforcement                                                         |
| --------------------------- | ------ | --------- | ------ | ------------------------------------------------------------------- |
| Edit project settings       | Yes    | No        | No     | `settings.manage`                                                   |
| Delete project              | Yes    | No        | No     | `project.delete`, with history retention guard                      |
| Assign or remove Co-Leader  | Yes    | No        | No     | `members.manageRoles`                                               |
| Transfer project leadership | Yes    | No        | No     | `members.manageRoles`, serialized role change                       |
| Invite members              | Yes    | Yes       | No     | `members.invite`                                                    |
| Remove members              | Yes    | No        | No     | `members.remove`, serialized removal                                |
| Create meetings             | Yes    | Yes       | Yes    | `meetings.create`                                                   |
| Join meetings               | Yes    | Yes       | Yes    | `meetings.join`, lifecycle and own attendance                       |
| Become Host                 | Yes    | Yes       | Yes    | Creation or transfer to eligible attendance                         |
| View dashboard              | Yes    | Yes       | Yes    | `project.read`, scoped resources                                    |
| View tasks                  | Yes    | Yes       | Yes    | `tasks.read` contract, scoped task resources                        |
| View meeting results        | Yes    | Yes       | Yes    | Membership, job ownership scope and publication checks              |
| Use project AI chatbot      | Yes    | Yes       | Yes    | `chat.use` contract, authorized project evidence and approved items |

Task listing and project/meeting chatbot endpoints are future work. They must use the named membership capabilities and apply resource authorization to each data read. The meeting chat may draw only from the authorized meeting. Project and meeting hosts receive no additional task or AI review grant through hosting.

## Meeting permissions

| Permission                           | Host | Participant | Enforcement                                                               |
| ------------------------------------ | ---- | ----------- | ------------------------------------------------------------------------- |
| Start and end meeting                | Yes  | No          | Current Host under the meeting row lock                                   |
| Initiate recording request           | Yes  | No          | Starting the group window is the recording request                        |
| Manage own recording consent         | Yes  | Yes         | ADR 037 account endpoint                                                  |
| Start and stop group recording       | Yes  | No          | Current Host under the meeting row lock                                   |
| View consent panel                   | Yes  | No          | Host and project Leader: the member roster (FEAT-07)                      |
| Receive meeting consent notification | Yes  | No          | Host and project Leader: `meeting-consent` invalidation (FEAT-07)         |
| View participants’ live status       | Yes  | No          | Host and project Leader: the member roster (FEAT-07)                      |
| View own recording status            | Yes  | Yes         | Participant ownership or current Host                                     |
| Transfer hosting                     | Yes  | No          | Atomic update to eligible joined project member                           |
| Finalize or rerun processing         | Yes  | No          | Current Host under the meeting row lock, including key replay             |
| View authorized results              | Yes  | Yes         | Membership and job publication checks; per-person omissions are Host-only |
| Use authorized meeting chatbot       | Yes  | Yes         | Planned membership, meeting scope and evidence checks                     |

## Persistence and rollout

Migration 0017 adds a non-null Host user ID and a composite foreign key to the same project’s membership. Each existing meeting is assigned its project’s current Leader as the operational Host at migration time. Historical creator information is left unknown. The migration derives one group window from each existing live or ended meeting’s actual lifecycle so in-flight capture and eligible late uploads retain their historical bounds. Apply migrations before starting the API and upgrade the desktop with the API.

The creator is stored as Host in the creation transaction. A scheduled meeting has no joined participants to transfer to until it goes live. Hosts can also hand off an ended meeting to a current member who attended so that person can finalize or rerun processing. Transfer and Host-only writes serialize on the meeting row and recheck current authority. The commit changes one Host field. The project role, recording window, participant records, consent and recording ownership stay as they were. Leadership transfer changes project roles only. Disconnects leave hosting and the group window in place.

Member removal revokes access and frees the Co-Leader slot while retaining the membership key referenced by attendance and tasks. The Leader must first transfer leadership before being removed. No one can leave a project on their own. Removal rejects a Host of a scheduled or live meeting and any attendee of a live meeting. An ended meeting retains the Host assignment as history. If that Host is removed, a transfer before removal is the way to keep management available to another current member. Reinvitation restores a Member role, with no automatic review grant. Existing active review grants retain their behavior.

## Consent and realtime

Host Start opens a time-bounded group permission to record. The participant still enables their microphone locally in the joined meeting room. Main confirms the group window and account consent before capture, pins both during the capture lease, and rechecks on signals and polling. The participant can use Privacy stop. Smart Mute, permission checks and local recording ownership still apply. The server checks capture timing against both consent and group windows. Stop or End closes the group window and eligible audio from before the stop remains uploadable under the existing admission rules.

The `meetings` signal invalidates the meeting list and open meeting surfaces when hosting, lifecycle or group recording changes. `attendance` and `meeting-consent` use the current Host audience. They keep the ADR 038 merge window, and a Host transfer drops merged copies still queued for anyone but the new Host. The account’s own `consent` event still goes to that account’s devices. Meeting notifications are live, payload-free invalidations; durable notification history remains a separate feature.

[Permission verification and remaining platform checks](../requirements/TRACEABILITY.md#project-and-meeting-authorization-adr-040).

## Maintainer review of 2026-12-22

A review of the code against the maintainer's plan (DOC-01) found that this ADR delivers part of the side panel and Start Recording steps of [ADR 037](037-account-recording-consent.md#delivery-plan), not all of them. The maintainer decided:

- **Every member may still create and host a meeting.** The maintainer kept this ADR's rule over the earlier "only the leader starts a meeting" decision ([FIX-05](../requirements/TRACEABILITY.md#fix-05--leader-only-meeting-start)), for now.
- **Project chat moves to phase 2.** The chat permissions above stay as a contract for later. No chat route is built before the graduation demo.
- **Host Stop stays.** Stop group recording remains, replacing the earlier rule that no one stops recording for everyone.
- **Start Recording needs no participant action.** Starting group recording must start every joined device that has account consent and a ready microphone, including late joiners and reconnects. Today each participant must press Enable microphone first. [FR-040](../requirements/SRS.md#fr-040) is rewritten and stays partly implemented.
- **The Leader sees the panel too.** The project Leader sees the panel in every live meeting, hosting or not. This changes "View consent panel" and "View participants’ live status" in the meeting permissions above from Host only to Host and Leader. The Leader gains no other Host permission.
- **The Host's panel lists every member.** It shows members who have not joined and microphone readiness, beside the meeting room. Today's Live status page lists only joined participants. [FR-039](../requirements/SRS.md#fr-039) is rewritten and stays partly implemented.

- **No one leaves a project.** Only the Leader removes members, and no one can leave a project on their own. The code already works this way. [FR-044](../requirements/SRS.md#fr-044) says so, and the leave-project part of FEAT-05 is dropped.

## Meeting panel as delivered (FEAT-07, 2026-12-22)

FEAT-07 delivers the panel the review above describes ([FR-039](../requirements/SRS.md#fr-039)). The project Leader reads the panel through the same gate as the current Host, and gains no other Host permission: a Leader who is not hosting still cannot start or end the meeting, control group recording, transfer hosting or finalize.

- **Roster.** `GET /meetings/{id}/roster` lists every active project member in user ID order, joined or not: display name, project role, whether they host, attendance and conference app when joined, account consent in the panel's words (Consented, No consent, Withdrawn), microphone readiness and recorder presence. It locks the meeting and the caller's membership for share, answers 404 to anyone outside the project and 403 `meeting_panel_forbidden` to a Co-Leader or Member who is not the Host. It pages 50 at a time with an opaque cursor scoped to the project and meeting.
- **Microphone readiness.** `PUT /meetings/{id}/participants/me/microphone` takes `ready`, `no_permission` or `no_device` from the caller's own desktop while the meeting is live. Migration 0018 stores the word and the server time it arrived on the attendance row, with a check that both are set or both are empty. A report older than 45 s (three missed 15 s reports) reads Unknown, and a late report never overwrites a newer one. The desktop derives the word from the OS permission and whether an input device exists. It never opens the microphone to find out, and no device name leaves the renderer.
- **Who hears it.** `attendance` and `meeting-consent` go to the current Host and the project Leader. A Host transfer drops merged copies for everyone but the new Host and the Leader. A microphone report signals only when the word changes. An account consent change also signals the panel of every live meeting in the person's projects that they have not joined, because the panel lists them too.
- **Desktop.** The meeting room shows the panel beside the room for the whole live meeting, for the Host and the Leader, and the shell widens while it shows. In a narrow window it wraps below the room. The separate Live status page and its buttons are retired. A refused read closes the panel and reads the caller's role again.

The migration is additive and needs the maintainer's approval in the PR. Verification is in the [FR-039 row](../requirements/TRACEABILITY.md#account-recording-consent-adr-037).
