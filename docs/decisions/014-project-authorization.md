# ADR 014 · Project membership and authorization

> [ADR 039](039-project-leadership.md) replaces the four roles below with three: Leader, Co-Leader and Member, with an optional review grant for a Member. [ADR 040](040-meeting-host-authorization.md) supersedes this decision where it assigns meeting powers or meeting consent notifications by project role. ADR 037 continues to govern account consent and consent windows.

## Current project capabilities

[ADR 039](039-project-leadership.md)The current capability matrix, role integrity, leadership transfer, migration and concurrency rules are in ADR 039. The sections below record how earlier releases implemented authorization.

**Status** Accepted for Task 2.3 on 2026-12-06. Items marked **Proposed** or **Open** need team confirmation. The [Features specification, pp. 2–3](../requirements/TraceMate-Features-2026-11-30.pdf#page=2) names the four project roles and the owner's membership and settings authority. [FR-004](../requirements/SRS.md#fr-004), [FR-018](../requirements/SRS.md#fr-018) and [NFR-002](../requirements/SRS.md#nfr-002) apply. [ADR 006](006-reviewer-permissions.md) defines the role capabilities.

## Authorization model

Every route below `/api/v1/projects/{projectId}` runs the authentication hook and then one reusable check, `requireProjectCapability`. The check reads the caller's role from `project_members` on each request. The role is never stored in the token and no client-supplied role, user ID or header is trusted. The outcomes are:

| Condition                                             | Response                |
| ----------------------------------------------------- | ----------------------- |
| Malformed project ID                                  | 400 `invalid_input`     |
| Caller is not a member, or the project does not exist | 404 `project_not_found` |
| Member whose role lacks the capability                | 403 `forbidden`         |
| Member whose role has the capability                  | The handler runs        |

An outsider receives the same 404 for a hidden and an unknown project. Scoped writes run authentication and the project capability check in Fastify's `onRequest` hook before checking media type or parsing the body. Authorized callers still receive the configured media-type, body-size and validation errors. Capabilities live in one table in `capabilities.ts`. A capability that is not in the table is denied to every role. Each later task adds the capabilities for its own routes.

## Capabilities implemented in Task 2.3

| Capability        | OWNER | LEADER | REVIEWER | MEMBER |
| ----------------- | ----- | ------ | -------- | ------ |
| `project.read`    | Yes   | Yes    | Yes      | Yes    |
| `members.read`    | Yes   | Yes    | Yes      | Yes    |
| `members.manage`  | Yes   | No     | No       | No     |
| `settings.manage` | Yes   | No     | No       | No     |

Project creation requires only an authenticated account. The creator becomes the OWNER in the same transaction. Membership is added by the email of a registered account or by account ID. An unregistered email returns 404 `account_not_found` and a repeated membership returns 409 `already_member`.

The read-only `GET /meetings/:meetingId/participants/me` route uses `meetings.join` for all current project roles. Its result is scoped to the caller.

Task 2.4 adds the meeting and attendance capabilities described in [ADR 015](015-meetings-and-consent.md).

## Ownership integrity

A project has exactly one OWNER, its creator. PostgreSQL enforces this with a partial unique index on the owner role and a deferred trigger that requires an owner when a project is inserted. A trigger also rejects changing or deleting the owner's membership while the project exists. The API rejects assigning the owner role (422 `ownership_transfer_unsupported`) and changing the owner's role (422 `owner_role_immutable`). Deleting a user who is a project member is restricted.

## Retry safety and concurrency

`POST /projects` and `POST /projects/{id}/members` require an `Idempotency-Key` header. The key row is stored in `idempotency_keys` under (actor, operation, resource, key) and committed with the write, so concurrent retries return one result. The same key with another request returns 409 `idempotency_key_conflict`. A failed request rolls its key back. A replayed project creation returns 404 once the caller no longer belongs to the project. Membership writes rely on the (project, user) primary key, so two simultaneous additions produce one membership and one conflict.

Membership retry keys use the lowercase form of the validated project UUID. The API reads historical UUID casing variants within the same actor, operation and key. An existing lowercase record takes precedence. Otherwise the oldest stored variant supplies the response, with the stored resource string breaking timestamp ties. The lookup preserves the historical records and requires no migration.

## Settings

Project settings use the existing fields: speech language (`arabic`, `english`, `mixed`, `auto`, default `arabic`), summary language (`meeting_language`, `arabic`, `english`, default `meeting_language`) and a vocabulary list. The server trims vocabulary entries and rejects more than 200 entries, blank or duplicate entries, control characters, unpaired Unicode surrogates and entries longer than 100 characters (422 `invalid_vocabulary`). Valid Unicode, including supplementary characters, is stored as entered after trimming. Project names are trimmed and limited to 1–100 characters.

## Proposed and open decisions

- **Confirmed by the team leader on 2026-12-06.** Every project member can read the project and its membership list. The list returns IDs, roles and join times only.
- **Open.** Ownership transfer, multiple owners and owner departure. Task 2.3 keeps one fixed owner.
- **Closed.** Member removal or leaving a project. No endpoint exists in the draft contract, so none was added. Historical references and an active flag need a decision first. [ADR 039](039-project-leadership.md) and [ADR 040](040-meeting-host-authorization.md) later built Leader-only removal, and the maintainer decided on 2026-12-22 that no one leaves a project on their own.
- **Open.** A permission to create projects beyond holding an account. Self-review and other grants from ADR 006 remain open for the review task.
- **Open.** The retention window for idempotency records. Task 2.3 keeps them without expiry.
- **Open.** Project listing order. Pages of 50 are ordered by project ID. Clients sort by creation time.

[Database design](../architecture/DATABASE_DESIGN.md), [API contract](../api/CONTRACT_NOTES.md#projects-and-membership), [authorization module](../../apps/api/src/modules/projects/), [integration suite](../../apps/api/tests/projects.integration.ts)

Task 2.5 adds `recordings.writeOwn` for all four project roles. Each write also checks ownership of the attendance and current matching recording consent. [ADR 018](018-audio-chunk-intake.md)

Task 3.3 adds `presence.reportOwn` for all four project roles. The route has no participant ID, so it writes only the caller's own attendance, and it also checks current granted consent and a live meeting. Presence is read by owners and leaders through `attendance.read` and by each participant through `meetings.join`. [ADR 028](028-recorder-presence.md)

Task 3.2 adds three capabilities ([ADR 030](030-processing-jobs.md)). `recordings.readCoverage` (owner and leader) reads the meeting's recording coverage and a participant's session status. `processing.request` (owner and leader) requests Finalize & process, and the route rechecks it under the meeting row lock. `processing.read` (all four roles) reads a processing job and the latest job of a meeting. Sealing a manifest has no new capability. It uses `recordings.writeOwn` and the same ownership and current-consent checks as an upload.

| Capability                | OWNER | LEADER | REVIEWER | MEMBER |
| ------------------------- | ----- | ------ | -------- | ------ |
| `recordings.readCoverage` | Yes   | Yes    | No       | No     |
| `processing.request`      | Yes   | Yes    | No       | No     |
| `processing.read`         | Yes   | Yes    | Yes      | Yes    |

Task 3.5 resolves the project through the extracted item, processing job and meeting. Review routes use the current project role, including before replaying a write receipt. An outsider and an unknown item return the same 404.

| Capability      | OWNER | LEADER | REVIEWER | MEMBER |
| --------------- | ----- | ------ | -------- | ------ |
| `reviews.read`  | Yes   | Yes    | Yes      | No     |
| `reviews.write` | Yes   | Yes    | Yes      | No     |

FIX-05 (December 2026 manual testing) adds `meetings.start` for the leader only, as [FR-005](../requirements/SRS.md#fr-005) states. `PATCH /meetings/{meetingId}` still requires `meetings.manage`. When the target is `in_progress`, the store reads the caller's role again under the meeting row lock, with a share lock on the membership row, so a role change made at the same time waits for the start or applies before it. Every role other than the leader receives 403 `forbidden`, including the owner and a repeated start of a live meeting. Owners and leaders still schedule and end meetings. A project without a leader cannot start meetings until the owner assigns one.

| Capability       | OWNER | LEADER | REVIEWER | MEMBER |
| ---------------- | ----- | ------ | -------- | ------ |
| `meetings.start` | No    | Yes    | No       | No     |

The results read routes ([ADR 033](033-results-persistence.md) R1) add two capabilities for all four roles. `transcripts.read` reads a job's sealed transcript lines and `summaries.read` its sealed summary. They resolve the project through the processing job and meeting, and an outsider and an unknown job return the same 404.

| Capability         | OWNER | LEADER | REVIEWER | MEMBER |
| ------------------ | ----- | ------ | -------- | ------ |
| `transcripts.read` | Yes   | Yes    | Yes      | Yes    |
| `summaries.read`   | Yes   | Yes    | Yes      | Yes    |

FIX-07 adds no capability. The realtime stream ([ADR 038](038-realtime-events.md)) follows this table: a signal about attendance goes only to roles holding `attendance.read`, and every other signal goes to the members of the project it names. The audience is read from the membership table each time a signal is sent, so a role change takes effect on the next signal. FIX-07 also found that the table has no way to remove a member or to leave a project, so a person cannot lose access to a project today; the desktop now handles that case when it comes.

FIX-08 adds no capability. Within the `processing.read` and `summaries.read` answers, who was left out of a job and whose audio has gaps (`omissions`, `partialInputs`) is filled in only for a role that holds `recordings.readCoverage`, so owners and leaders. Reviewers and members get empty lists and the unchanged `inputCoverage` ([ADR 030](030-processing-jobs.md#who-can-see-the-omissions)).

ADR 037 (proposed) adds no capability by itself. The roster capability that [ADR 034](034-leader-orchestrated-recording.md#planned-contract-and-storage-changes) planned will also expose each current member's derived consent (Consented, No consent or Withdrawn) to owners and leaders only, and consent-change notifications go to owners and leaders of every project the person belongs to. [ADR 037](037-account-recording-consent.md#decided-by-the-maintainer-on-2026-12-16) asks the maintainer to confirm both.
