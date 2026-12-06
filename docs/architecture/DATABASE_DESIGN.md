# PostgreSQL and local SQLite design

Task 2.1 implements the PostgreSQL connection and the initial `users` migration. Task 2.2 adds `auth_sessions` as the server-side source for JWT revocation. Task 2.3 adds `projects`, `project_members` and `idempotency_keys`. Task 2.4 adds meetings, attendance, consent notices and consent events. Other entities describe planned persistence. [Drizzle schema](../../apps/api/src/db/schema.ts), [migrations](../../apps/api/drizzle/), and [ADR 012](../decisions/012-account-sessions.md)

## Relationships

```mermaid
erDiagram
  USERS ||--o{ AUTH_SESSIONS : owns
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
  EXTRACTED_ITEMS ||--o{ ITEM_EVIDENCE : cites
  TRANSCRIPT_SEGMENTS ||--o{ ITEM_EVIDENCE : supports
  EXTRACTED_ITEMS ||--o{ REVIEWS : receives
  USERS ||--o{ REVIEWS : performs
  EXTRACTED_ITEMS o|--o| TASKS : yields
  PROJECTS ||--o{ TASKS : tracks
  TASKS ||--o{ TASK_CHANGES : records
  PROJECTS ||--o{ CHAT_TURNS : scopes
  USERS ||--o{ CHAT_TURNS : owns
  PROJECTS ||--o{ AUDIT_EVENTS : scopes
```

## Tables and keys

Use UUIDs for entity IDs, UTC instants in PostgreSQL `timestamptz`, and integer milliseconds for relative media time. Composite keys below indicate natural uniqueness within a parent. Wire names and shapes are in the [v1 API contract](../api/openapi.yaml).

| Table               | Primary key and foreign keys                                                                                                | Proposed fields and constraints                                                                                                                                                                                                                                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| users               | PK id                                                                                                                       | Implemented. PostgreSQL generates the UUID. The trimmed, lowercased email is nonempty and unique. Stores display name and bcrypt password hash. Responses contain only the account ID, display name and email.                                                                                                                                    |
| auth_sessions       | PK id, FK user_id to users with cascade deletion                                                                            | Implemented. The session UUID is the JWT ID. `expires_at` is a UTC instant matching the JWT expiry. An index on user ID supports account-wide revocation. Sign-out deletes one session, and password reset updates the user and deletes their sessions atomically.                                                                                |
| projects            | PK id                                                                                                                       | Implemented except retention policy. Name (trimmed, 1–100 characters), creation time, speech and summary language with check constraints, and a vocabulary array of at most 200 entries. A deferred trigger requires an owner membership when a project is inserted, and the creation transaction inserts it. Retention policy is planned.        |
| project_members     | PK (project_id, user_id), FKs to projects and users                                                                         | Implemented without the active flag. Role key checked against the four roles and join time. A partial unique index allows one owner per project and a trigger rejects changing or deleting the owner while the project exists. Project deletion cascades. User deletion is restricted. The active flag waits for the removal decision in ADR 014. |
| idempotency_keys    | PK (actor_id, operation, resource, key), FK actor_id to users with cascade deletion                                         | Implemented. Request digest, response status and JSON body. Written in the same transaction as the operation it protects. No expiry window is set yet.                                                                                                                                                                                            |
| meetings            | PK id, FK project_id                                                                                                        | Implemented. Title, scheduled start, actual start and end, and checked lifecycle status. Record each actual time once. End cannot precede start.                                                                                                                                                                                                  |
| participants        | PK id, composite FK (meeting_id, project_id) to meetings and (project_id, user_id) to project_members                       | Implemented. Unique (meeting_id, user_id), join time, conferencing app, current consent state and event sequence. Recorder heartbeat is planned.                                                                                                                                                                                                  |
| consent_notices     | PK version                                                                                                                  | Implemented. Each immutable version stores the exact text served to participants.                                                                                                                                                                                                                                                                 |
| consent_records     | PK id, FK participant_id and FK notice_version                                                                              | Implemented. Immutable decision, exact notice version, server time and per-participant event number. Unique (participant_id, event_number). Update the participant’s current state and sequence under the same lock.                                                                                                                              |
| recording_sessions  | PK id, FK participant_id, composite FK (consent_id, participant_id) to consent_records                                      | Current matching grant required to open. Estimated server UTC of first sample, clock uncertainty, FLAC format (16 kHz mono), mute mode, status, nullable expected count and final capture-gap intervals with monotonic offsets and a pause/interruption kind. One open session per participant. Finalization freezes a nonnegative count.         |
| audio_chunks        | PK (session_id, sequence), FK session_id                                                                                    | Nonnegative sequence and start offset, positive duration and byte length, 32-byte SHA-256, private storage key, server receipt time. At finalization all existing sequences must be below expected count. After finalization the same bound applies to late uploads.                                                                              |
| processing_jobs     | PK id, FK meeting_id, FK requested_by to users                                                                              | Stage, created time, progress, input coverage, omission manifest, stage checkpoints, attempt count and a bounded error code. Each omission carries a participant ID, optional session ID and reason validated in meeting scope. One active job per meeting.                                                                                       |
| job_inputs          | PK (job_id, session_id, sequence), FKs to processing_jobs and audio_chunks                                                  | Immutable list of included chunks. Validate eligible consent and shared meeting under lock before freezing the manifest. At least one usable chunk per accepted job.                                                                                                                                                                              |
| transcript_segments | PK id, FK job_id, FK session_id                                                                                             | Original and corrected text, revision, speaker label, optional language tag, meeting-relative start and end. Session must occur in this job’s inputs. Derive meeting, source participant and clock uncertainty from job and session. Require end > start ≥ 0. Overlapping ranges are valid.                                                       |
| extracted_items     | PK id, FK job_id                                                                                                            | One of six specified type keys, title, JSON details, AI original, warnings, review state and positive revision. Exact type-specific fields remain draft. Derive meeting and project through the job.                                                                                                                                              |
| item_evidence       | PK (item_id, segment_id), FKs to extracted_items and transcript_segments                                                    | Include job_id in both scoped FKs. A publishable item cites at least one segment from the same job.                                                                                                                                                                                                                                               |
| reviews             | PK id, FK item_id, FK reviewer_id to users                                                                                  | Action, resulting revision, UTC event time and reason where required. Store the reviewed/edit snapshot under the same access controls as the item. Unique (item_id, resulting_revision).                                                                                                                                                          |
| tasks               | PK id, unique nullable FK source_item_id, FK project_id, nullable composite FK (project_id, assignee_id) to project_members | Title, description, priority, optional due time, status and positive revision. For AI tasks retain approved TASK provenance, meeting and evidence. Manual tasks can omit the AI source.                                                                                                                                                           |
| audit_events        | PK id, FK project_id, nullable FK actor_id to users                                                                         | Event kind, entity kind/ID, time and minimal operational metadata. A null actor denotes a worker or system action. Restrict writes and reads. Exclude audio, transcript text, review text, credentials and tokens.                                                                                                                                |

The fourth migration adds project-scoped meetings, membership-bound attendance, immutable notice versions and append-only consent events. A participant’s consent state and event number update in the same transaction as the event. Meeting transitions lock the meeting row before attendance and consent writes access it. Recorder heartbeat storage remains planned. [ADR 015](../decisions/015-meetings-and-consent.md)

Task changes preserve actor, time, optional note and previous/new values. Scope notifications to their recipient and authorize each linked target. Store chat turns by project and user and retain source references. Keep retrieval entries project-scoped with content hashes for incremental indexing and pgvector for semantic search. A retention hold must be visible to every audio lifecycle job.

## Local SQLite journal

Each recorder maintains local sessions, ordered chunk metadata, file references, upload receipts and pause/resume events. Keep FLAC in private files. Record hashes and timing before queueing upload. Reconcile an orphaned file or incomplete row after a crash and mark active sessions Interrupted. Stop or orderly quit seals the current chunk. Capture stays idle on restart until the user acts. The [recovery decision](../decisions/004-local-recovery.md) distinguishes required behavior from the proposed crash-safe write order.

For composite references, declare matching unique keys on the target tuples. Enforce rules spanning multiple rows in the service transaction or with a deferred database check. In particular, lock the current consent before accepting input, and serialize a withdrawal with grants, session state changes and processing publication. Authorize each read from its owning project. A valid UUID by itself grants no access.

Keep meeting status, recording status, job stage, job input coverage, review status and task status as separate fields. Store the original upload media type on the recording session. The proposed worker derives normalized audio from stored bytes and associates its timing with the same source session. Finalizing the manifest leaves sequence completeness and eligibility as independent checks. [Audio formats](SYSTEM_ARCHITECTURE.md#capture-and-audio-formats) and [wire vocabulary](../api/CONTRACT_NOTES.md#wire-vocabulary)

## Failure and concurrency

- A chunk store and PostgreSQL cannot share a transaction. Stage the object privately, validate size and digest, then bind a durable object to its unique sequence and commit before acknowledging. Concurrent retries return the matching receipt. Remove unreferenced temporary objects during reconciliation.
- A job transaction freezes inputs and omissions and sets its state to queued. A dispatcher scans queued or expired leased jobs and sends job IDs to Redis. Workers claim a bounded lease and publish a stage once under its job ID. A crashed attempt cannot overwrite output from a later attempt. Recheck authorization to use input before publishing.
- Scope retry keys to (actor, operation, resource, key) and store a request digest and result reference with a unique constraint. Commit the key with the write, reject reuse with a different payload, and recheck current access before replay. Agree a retry window before expiring records. New membership retry records store the lowercase project UUID. Existing casing variants are resolved at read time using the precedence in [ADR 014](../decisions/014-project-authorization.md#retry-safety-and-concurrency).
- The review transaction checks capability, pending status and expected revision, updates the item, inserts its review, and creates a task only on a qualifying approval. Two reviewers racing on one revision produce one action and a conflict. A replacement processing run requires an explicit reconciliation decision before publishing a second set of suggestions or tasks.

## Indexes and lifecycle

Start with the keys above. Add indexes for the actual demo queries, then inspect query plans with realistic fixture sizes.

| Query                                                   | Suggested index                                                                                                                                |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Projects for a signed-in user and meetings in a project | Implemented: project_members (user_id, project_id). Planned: meetings (project_id, starts_at, id)                                              |
| Consent and upload coverage                             | consent_records (participant_id, event_number DESC), unique recording_sessions (participant_id) for open rows and the audio_chunks primary key |
| Queue claims or a meeting’s latest job                  | processing_jobs (status, lease_until) for runnable rows and (meeting_id, created_at, id)                                                       |
| Timeline, review queue and task board                   | transcript_segments (job_id, start_ms, id), extracted_items (job_id, review_status, id), tasks (project_id, status, id)                        |
| Project audit chronology                                | audit_events (project_id, recorded_at, id)                                                                                                     |

Local spools, server audio, derived text, approved tasks, audit events and backups have different deletion consequences. Maintain enough storage references to verify deletion and prevent orphaned bytes. Quarantine withdrawn inputs, suppress affected publication and make purge work resumable. Backups need an expiry and a restore procedure that reapplies deletion markers. Apply three-day confirmed local cleanup and the server archive/deletion schedule and pending-review hold in [ADR 007](../decisions/007-retention-deletion.md). Exceptional withdrawal, backup and clip access policy remains open. Use the two-laptop protocol with consenting testers and synthetic meeting content while these decisions are under review.
