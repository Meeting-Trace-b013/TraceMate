# ADR 015 · Meeting lifecycle and participant consent

> [ADR 040](040-meeting-host-authorization.md) supersedes this decision where it assigns meeting powers or meeting consent notifications by project role: any member creates a meeting and its current Host starts and ends it. [ADR 037](037-account-recording-consent.md) supersedes the per-meeting consent decision: joining copies the account grant into the meeting, there is no in-meeting decline, a withdrawal is made in Settings and is not final, and ADR 037 governs account consent and consent windows.

## Project leadership amendment

[ADR 039](039-project-leadership.md) defines the three project roles. [ADR 040](040-meeting-host-authorization.md) governs meeting powers: any member creates a meeting and becomes its Host, and only the current Host starts and ends it. The Host, the Leader and every Co-Leader see attendance in the meeting panel ([FR-039](../requirements/SRS.md#fr-039)). Account recording consent is governed by [ADR 037](037-account-recording-consent.md), under which a withdrawal is no longer final: agreeing again continues the same recording. Where the text below says otherwise, these records win.

**Status** Task 2.4 implementation of the approved lifecycle and consent requirements. The open decisions below remain pending team agreement. [ADR 034](034-leader-orchestrated-recording.md) amends it on 2026-12-15 ([below](#amended-by-adr-034)). [Features pp. 2–3](../requirements/TraceMate-Features-2026-11-30.pdf#page=3), [SRS FR-005–008](../requirements/SRS.md#fr-005) and [ADR 001](001-participant-recording.md)

## Project access and lifecycle

Project owners and leaders schedule and end meetings, and the leader starts them ([below](#amended-by-fix-05)). Current project members can list and read meetings, read the notice and join live meetings. Owners and leaders can list current attendance and its consent state under the existing meeting management and oversight roles. The server resolves the resource's project and checks the caller's current role before processing write bodies. Participant consent writes additionally require the authenticated participant's own attendance record. Unknown and hidden resources receive equivalent not-found responses.

The API locks the meeting row for transitions and accepts scheduled → live → ended. Repeating the current target returns the existing state and actual timestamps. Server time supplies the first actual start and end independently of the scheduled start. API timestamps use UTC and millisecond precision. New attendance requires a live meeting. A repeat join returns the original attendance identity, conferencing app and join time and the current consent state. It can return an existing record after the meeting ends. Meeting scheduling uses the shared transaction-backed idempotency key.

Meeting and attendance list cursors are signed and scoped to the list operation and its canonical resource IDs. The API returns `400 invalid_input` for altered cursors or cursors from another list. Clients holding old unsigned meeting or attendance cursors restart from the first page.

Scheduling accepts RFC 3339 UTC timestamps with uppercase or lowercase T and Z. Responses use uppercase separators and millisecond precision. The API trims surrounding whitespace from titles and requires a nonblank title.

## Consent

Attendance begins with pending consent. The API serves the exact versioned notice text, and each explicit decision refers to that version. A stale notice conflicts. Within a transaction the API locks the meeting before the attendance record, appends an event with a per-participant sequence and updates the current consent state and sequence. Repeated keys replay the historical decision without rewriting current consent. Only a current grant can be considered for recording by later tasks, and the attendance row points to that decision by participant ID and event sequence.

Grants and declines require a live meeting. Withdrawal can be recorded after the meeting ends so a delayed delivery can still revoke the grant. Once withdrawn, the record stays withdrawn. _(Superseded by [ADR 037](037-account-recording-consent.md): the account can agree again, and the same recording continues in a new consent window.)_ A future re-grant protocol must distinguish deliberate new consent from a delayed grant. Neither attendance nor an earlier grant replay supplies current consent.

Accepting the same notice version again while the grant is current keeps that grant and returns it (Task 3.22). No event is appended, so recordings made under it stay bound to current consent. A newer notice version, or an agreement after a decline, appends a new grant. [ADR 030](030-processing-jobs.md#accepting-the-notice-again-task-322) records what happens to earlier recordings then.

The first notice describes optional local-microphone capture, upload, authorized project use and withdrawal. The migration seeds its text. Deploy a new text version by inserting a new notice and updating the API's active version. The database preserves the old text and decision rows.

The own-attendance read uses the existing `meetings.join` capability and exposes only the caller's attendance. It returns meeting status with a null participant before attendance exists. Desktop microphone authorization uses that read without creating attendance or changing consent.

## Open decisions and dependencies

- Pre-meeting attendance and broader visibility of attendance or decision history require an explicit role policy.
- Re-grant after withdrawal, applying a changed notice to an existing recording, and any future grant precondition protocol require agreement.
- Client notice presentation, microphone choice, capture gating, and offline delivery have separate acceptance work. [ADR 018](018-audio-chunk-intake.md) defines server-side upload enforcement and quarantine. Withdrawal and deletion of prior artifacts remain governed by the open policies in [ADR 005](005-upload-coverage.md) and [ADR 007](007-retention-deletion.md).

## Amended by ADR 034

- **Recording request.** Starting a meeting issues the recording request to every current project member. There is no separate request action. A member's Pending consent is the open request. Members who have not joined count as Pending, with attendance shown separately.
- **Consent semantics are unchanged.** Decisions stay append-only and explicit. Withdrawal stays terminal for the meeting. There is no re-grant protocol. _(Superseded by ADR 037: agreeing again is allowed.)_ A grant now also requires the account's current policy acceptance, checked when consent is granted.
- **Visibility.** Owners and leaders will read every current member's attendance and consent through a new roster capability. Withdrawn is shown separately from Declined.
- **Client presentation.** Notice presentation, microphone choice and capture gating, listed above as open, are decided: one request card, then automatic capture after server-confirmed acceptance.

[ADR 034](034-leader-orchestrated-recording.md) has the details and delivery steps.

## Amended by ADR 037

[ADR 037](037-account-recording-consent.md) (proposed 2026-12-16) moves consent to the account. When it is delivered, the participant no longer writes consent: the server writes each meeting's grant and withdrawal from the account's recording consent. A withdrawal stops capture and is no longer terminal, and a later grant opens a new window, which closes the open re-grant decision above. Audio recorded before a withdrawal is kept. Until the delivery steps land, this ADR and ADR 034 describe what the code does. **Delivered by FEAT-03 on 2026-12-17** ([desktop part](037-account-recording-consent.md#feat-03-desktop-part-as-delivered-2026-12-17)): the participant consent route `POST /participants/{participantId}/consents` and `GET /meetings/{meetingId}/consent-notice` are retired and answer 404, joining with account consent writes the meeting's grant, and the desktop has no per-meeting decision. Records the old route wrote are kept.

## Amended by FIX-05

Only the leader starts a meeting, as [FR-005](../requirements/SRS.md#fr-005) states. The owner kept the start through `meetings.manage` until December 2026 manual testing found it. The new `meetings.start` capability ([ADR 014](014-project-authorization.md)) is checked again under the meeting row lock. Scheduling and ending are unchanged.

[OpenAPI](../api/openapi.yaml) and [live HTTP suite](../../apps/api/tests/meetings.integration.ts)
