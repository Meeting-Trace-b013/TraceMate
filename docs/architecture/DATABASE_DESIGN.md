# Preliminary PostgreSQL design

This proposed model supports a central Node.js API and two asynchronous Python worker stages. The local PostgreSQL service is implemented and smoke-tested. TraceMate tables, the API persistence layer and migrations are planned. Select data access and migration tooling when the persistence task has concrete requirements.

## Relationships

```mermaid
erDiagram
  USERS ||--o{ PROJECT_MEMBERS : joins
  PROJECTS ||--o{ PROJECT_MEMBERS : includes
  PROJECTS ||--o{ MEETINGS : schedules
  PROJECT_MEMBERS ||--o{ PARTICIPANTS : attends
  MEETINGS ||--o{ PARTICIPANTS : includes
  PARTICIPANTS ||--o{ CONSENT_RECORDS : decides
  CONSENT_RECORDS ||--o{ RECORDING_SESSIONS : authorizes
  RECORDING_SESSIONS ||--o{ AUDIO_CHUNKS : collects
  MEETINGS ||--o{ PROCESSING_JOBS : processes
  PROCESSING_JOBS ||--|{ JOB_INPUTS : snapshots
  AUDIO_CHUNKS ||--o{ JOB_INPUTS : supplies
  PROCESSING_JOBS ||--o{ TRANSCRIPT_SEGMENTS : produces
  RECORDING_SESSIONS ||--o{ TRANSCRIPT_SEGMENTS : sources
  PROCESSING_JOBS ||--o{ EXTRACTED_ITEMS : proposes
  EXTRACTED_ITEMS ||--|{ ITEM_EVIDENCE : cites
  TRANSCRIPT_SEGMENTS ||--o{ ITEM_EVIDENCE : supports
  EXTRACTED_ITEMS ||--o{ REVIEWS : receives
  USERS ||--o{ REVIEWS : performs
  EXTRACTED_ITEMS ||--o| TASKS : yields
  PROJECTS ||--o{ TASKS : tracks
  PROJECTS ||--o{ AUDIT_EVENTS : scopes
```

## Tables and keys

Use UUIDs for entity IDs, UTC instants in PostgreSQL `timestamptz`, and integer milliseconds for relative media time. Composite keys below indicate natural uniqueness within a parent. Wire names and shapes are in the [v1 API contract](../api/openapi.yaml).

| Table               | Primary key and foreign keys                                                                                       | Proposed fields and constraints                                                                                                                                                                                                                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| users               | PK id                                                                                                              | Display name and unique normalized sign-in identity. Demo password authentication needs a password hash in a restricted credential field or store. Credentials never enter a User response.                                                                                                                     |
| projects            | PK id                                                                                                              | Name and creation time. Create the initial management membership in the project creation transaction.                                                                                                                                                                                                           |
| project_members     | PK (project_id, user_id), FKs to projects and users                                                                | Role key, join time and active state. Preserve historical membership references after access is revoked. The four role keys and grants await approval.                                                                                                                                                          |
| meetings            | PK id, FK project_id                                                                                               | Title, scheduled starts_at, nullable actual started_at and ended_at, status. Record each actual transition time once. End cannot precede start.                                                                                                                                                                 |
| participants        | PK id, FK meeting_id, composite FK (project_id, user_id) to project_members                                        | Unique (meeting_id, user_id). Constrain (meeting_id, project_id) to its project-scoped meeting. Join time and current consent state, initially pending.                                                                                                                                                         |
| consent_records     | PK id, FK participant_id                                                                                           | Immutable decision, notice version, server time and per-participant event number. Unique (participant_id, event_number). Update the participant’s consent state under the same lock. Preserve the exact notice text by version.                                                                                 |
| recording_sessions  | PK id, FK participant_id, composite FK (consent_id, participant_id) to consent_records                             | Current matching grant required to open. Estimated server UTC of first sample, clock uncertainty, media type, status, nullable expected count and final capture-gap intervals with monotonic offsets and a pause/interruption kind. One open session per participant. Finalization freezes a nonnegative count. |
| audio_chunks        | PK (session_id, sequence), FK session_id                                                                           | Nonnegative sequence and start offset, positive duration and byte length, 32-byte SHA-256, private storage key, server receipt time. At finalization all existing sequences must be below expected count. After finalization the same bound applies to late uploads.                                            |
| processing_jobs     | PK id, FK meeting_id, FK requested_by to users                                                                     | Stage, created time, input coverage, omission manifest, attempt count and a bounded error code. Each omission carries a participant ID, optional session ID and reason validated in meeting scope. One active job per meeting.                                                                                  |
| job_inputs          | PK (job_id, session_id, sequence), FKs to processing_jobs and audio_chunks                                         | Immutable list of included chunks. Validate eligible consent and shared meeting under lock before freezing the manifest. At least one usable chunk per accepted job.                                                                                                                                            |
| transcript_segments | PK id, FK job_id, FK session_id                                                                                    | Text, optional language tag, meeting-relative start and end. Session must occur in this job’s inputs. Derive meeting, source participant and clock uncertainty from job and session. Require end > start ≥ 0. Overlapping ranges are valid.                                                                     |
| extracted_items     | PK id, FK job_id                                                                                                   | Opaque type key, title, JSON object details, review state and positive revision. The six expected type keys, field schemas and task mapping await approval. Derive meeting and project through the job.                                                                                                         |
| item_evidence       | PK (item_id, segment_id), FKs to extracted_items and transcript_segments                                           | Include job_id in both scoped FKs. A publishable item cites at least one segment from the same job.                                                                                                                                                                                                             |
| reviews             | PK id, FK item_id, FK reviewer_id to users                                                                         | Action, resulting revision, UTC event time and reason where required. Store the reviewed/edit snapshot under the same access controls as the item. Unique (item_id, resulting_revision).                                                                                                                        |
| tasks               | PK id, unique FK source_item_id, FK project_id, nullable composite FK (project_id, assignee_id) to project_members | Title, description, optional due time, status and positive revision. Derive project from the source and validate it on creation. Only an approved task-producing item may generate a task.                                                                                                                      |
| audit_events        | PK id, FK project_id, nullable FK actor_id to users                                                                | Event kind, entity kind/ID, time and minimal operational metadata. A null actor denotes a worker or system action. Restrict writes and reads. Exclude audio, transcript text, review text, credentials and tokens.                                                                                              |

For composite references, declare matching unique keys on the target tuples. Enforce rules spanning multiple rows in the service transaction or with a deferred database check. In particular, lock the current consent before accepting input, and serialize a withdrawal with grants, session state changes and processing publication. Authorize each read from its owning project. A valid UUID by itself grants no access.

Keep meeting status, recording status, job stage, job input coverage, review status and task status as separate fields. Store the original upload media type on the recording session. The proposed worker derives normalized audio from stored bytes and associates its timing with the same source session. Finalizing the manifest leaves sequence completeness and eligibility as independent checks. [Lifecycle and audio formats](SYSTEM_ARCHITECTURE.md#meeting-and-recording-lifecycle) and [proposed enum values](../requirements/SRS.md#proposed-lifecycle-vocabulary)

## Failure and concurrency

- A chunk store and PostgreSQL cannot share a transaction. Stage the object privately, validate size and digest, then bind a durable object to its unique sequence and commit before acknowledging. Concurrent retries return the matching receipt. Remove unreferenced temporary objects during reconciliation.
- A job transaction freezes inputs and omissions and sets its state to queued. A dispatcher scans queued or expired leased jobs and sends job IDs to Redis. Workers claim a bounded lease and publish a stage once under its job ID. A crashed attempt cannot overwrite output from a later attempt. Recheck authorization to use input before publishing.
- Scope retry keys to (actor, operation, resource, key) and store a request digest and result reference with a unique constraint. Commit the key with the write, reject reuse with a different payload, and recheck current access before replay. Agree a retry window before expiring records.
- The review transaction checks capability, pending status and expected revision, updates the item, inserts its review, and creates a task only on a qualifying approval. Two reviewers racing on one revision produce one action and a conflict. A replacement processing run requires an explicit reconciliation decision before publishing a second set of suggestions or tasks.

## Indexes and lifecycle

Start with the keys above. Add indexes for the actual demo queries, then inspect query plans with realistic fixture sizes.

| Query                                                   | Suggested index                                                                                                                                |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Projects for a signed-in user and meetings in a project | project_members (user_id, project_id) for active rows and meetings (project_id, starts_at, id)                                                 |
| Consent and upload coverage                             | consent_records (participant_id, event_number DESC), unique recording_sessions (participant_id) for open rows and the audio_chunks primary key |
| Queue claims or a meeting’s latest job                  | processing_jobs (status, lease_until) for runnable rows and (meeting_id, created_at, id)                                                       |
| Timeline, review queue and task board                   | transcript_segments (job_id, start_ms, id), extracted_items (job_id, review_status, id), tasks (project_id, status, id)                        |
| Project audit chronology                                | audit_events (project_id, recorded_at, id)                                                                                                     |

Local spools, server audio, derived text, approved tasks, audit events and backups have different deletion consequences. Maintain enough storage references to verify deletion and prevent orphaned bytes. Quarantine withdrawn inputs, suppress affected publication and make purge work resumable. Backups need an expiry and a restore procedure that reapplies deletion markers. Lifetime, authority, treatment of already approved tasks and evidence, and notice text are open in [ADR 007](../decisions/007-retention-deletion.md). Use the two-laptop protocol with consenting testers and synthetic meeting content while these decisions are under review.
