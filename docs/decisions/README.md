# Design decisions

The [November 30 Features specification](../requirements/TraceMate-Features-2026-11-30.pdf) and the approved current stack determine scope. **Accepted** records approved behavior with its source. **Proposed** records a design to validate. **Deferred** leaves a decision open. **Superseded** identifies a retired proposal and its replacement. Delivery and verification are tracked separately. The tracked register uses ADRs 001–025. The external D1–D12 identifiers were unavailable and have no inferred mapping.

| ADR | Decision                                                                   | Status                                          |
| --- | -------------------------------------------------------------------------- | ----------------------------------------------- |
| 001 | [Participant-side recording](001-participant-recording.md)                 | Accepted                                        |
| 002 | [Smart Mute detection](002-mute-observations.md)                           | Accepted functional baseline                    |
| 003 | [Default and Strict policies](003-unknown-mute.md)                         | Accepted functional baseline                    |
| 004 | [Local SQLite and recovery](004-local-recovery.md)                         | Accepted functional baseline                    |
| 005 | [Complete finalization path](005-upload-coverage.md)                       | Accepted functional baseline                    |
| 006 | [Roles and approval boundary](006-reviewer-permissions.md)                 | Accepted functional baseline                    |
| 007 | [Normal retention stages and hold](007-retention-deletion.md)              | Accepted functional baseline                    |
| 008 | [Client–server transport design](008-client-server.md)                     | Proposed                                        |
| 009 | [Overlap and echo handling design](009-speaker-overlap.md)                 | Proposed                                        |
| 010 | [Clock alignment algorithm](010-clock-alignment.md)                        | Proposed                                        |
| 011 | [PostgreSQL persistence and migrations](011-postgresql-persistence.md)     | Accepted for Task 2.1                           |
| 012 | [Account sessions and password reset](012-account-sessions.md)             | Accepted for Task 2.2                           |
| 013 | [Speech stage and engine interface](013-speech-stage.md)                   | Accepted for Task 2.19                          |
| 014 | [Project membership and authorization](014-project-authorization.md)       | Accepted for Task 2.3                           |
| 015 | [Meeting lifecycle and participant consent](015-meetings-and-consent.md)   | Task 2.4 implementation                         |
| 016 | [Desktop microphone access](016-microphone-access.md)                      | Proposed for Task 2.8                           |
| 017 | [Desktop session storage](017-desktop-sessions.md)                         | Proposed for Task 2.7                           |
| 018 | [Consent-gated audio chunk intake](018-audio-chunk-intake.md)              | Accepted for Task 2.5                           |
| 019 | [Leader-hosted Docker deployment](019-leader-hosted-deployment.md)         | Accepted for Task 2.6                           |
| 020 | [Extraction stage and code checks](020-extraction-stage.md)                | Accepted for Tasks 2.21–2.22                    |
| 021 | [Desktop design foundation](021-desktop-design-foundation.md)              | Proposed for PR review                          |
| 022 | [Desktop recorder core](022-recorder-core.md)                              | Proposed for Task 2.9                           |
| 023 | [Desktop recording persistence](023-recording-persistence.md)              | Proposed                                        |
| 024 | [Recording lifecycle and crash recovery](024-recording-lifecycle.md)       | Proposed for Task 2.11                          |
| 025 | [Unknown mute notice and participant override](025-unknown-mute-notice.md) | Implemented for Task 2.14; scope rules proposed |

The approved source settles functional behavior. A merged draft or passing contract test supplies no evidence of working recording, model quality or desktop support. The former manual-only demo proposal, earlier WebM transport example and older leader-upload or meeting-bot PoCs are historical. The current main API uses Node.js and Fastify. [Stack and verification](../architecture/overview.md)

## Open decisions and implementation follow-up

| Approval still needed                    | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mute edge cases and adapter verification | Specify treatment of stale, conflicting, denied or forged observations, controls for mode switching and latency tolerances on each supported app/OS combination. Never infer unmuted from failed detection. Task 2.12 settles the initial state and resume timing and lists the remaining proposals in [ADR 003](003-unknown-mute.md#policy-evaluation-task-212). Task 2.14 adds the unknown-state notice and Strict override in [ADR 025](025-unknown-mute-notice.md). |
| Local persistence and media limits       | Task 2.10 implements the SQLite binding and file publication order in [ADR 023](023-recording-persistence.md). Task 2.11 adds Interrupted recovery in [ADR 024](024-recording-lifecycle.md). Local encryption, quotas and recovery uploads remain open. Task 2.5 sets the API intake limits. Task 2.9 proposes 10-second chunks and an in-house FLAC encoder ([ADR 022](022-recorder-core.md)). Verify capture on macOS hardware.                                       |
| Incomplete inputs and worker execution   | Define offline stop propagation, omitted or withdrawn tracks, late chunks and whether to permit partial-input jobs as a distinct product change. Select Redis worker delivery and checkpoint/replacement mechanics.                                                                                                                                                                                                                                                     |
| Role and review edges                    | Confirm self-review, edit-and-approve, reopening and incidental grants, along with the priority and severity vocabularies. Keep the specified roles, task states, extraction types and approval boundary. Task 2.3 also leaves ownership transfer and member removal open ([ADR 014](014-project-authorization.md)).                                                                                                                                                    |
| Exceptional privacy and storage          | Confirm withdrawal and deletion authority, evidence clip access lifetime, backups and restoration. Preserve the normal retention defaults and pending-review hold.                                                                                                                                                                                                                                                                                                      |
| Deployment and measurement               | Set LAN transport and tunnel usage policy, credential and access boundaries, synchronization and echo thresholds, provider fallback verification and reproducible model-quality evidence.                                                                                                                                                                                                                                                                               |

[Contract notes](../api/CONTRACT_NOTES.md) detail the proposed wire mappings and what is still open.
