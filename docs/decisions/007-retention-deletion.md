# Retention and evidence preservation

**Status** Accepted for the functional baseline. Implementation details and results are tracked separately.

[Features, pp. 5 and 8](../requirements/TraceMate-Features-2026-11-30.pdf#page=8) sets the normal retention stages and the pending-review hold.

## Problem

Raw audio is sensitive and consumes storage. Evidence must remain usable while suggestions are under review and after full audio expires.

## Selected behavior

Remove local audio three days after a confirmed upload. By default archive server audio as speech-only Opus after seven days, then remove full audio after thirty days while retaining evidence clips, transcripts and records. The server timing is per project. Pending review blocks server archival and deletion. Schedule every six hours, support Apply now, and display usage and counts by stage.

## Risks and open details

Deletion authority, withdrawal treatment, clips, backups and restore policy still require approval for these exceptional cases. Prevent jobs and restored data from republishing purged content. [ADR 043](043-meeting-and-project-deletion.md) settles who deletes a meeting and how its data goes (FR-048). Withdrawal, clips, backups and restore stay open.

[ADR 018](018-audio-chunk-intake.md) implements quarantine for raw uploaded audio. Permanent deletion and backup handling need approval before real-user deployment.
