# TraceMate v1 contract notes

[OpenAPI](openapi.yaml) describes the v1 REST interface for the approved [Features requirements](../requirements/SRS.md) and [system architecture](../architecture/SYSTEM_ARCHITECTURE.md). Health, account, project, membership, meeting, consent, recorder presence, recording-session creation and chunk upload operations are implemented. The public [health endpoint](health.md) retains its existing response and foundation error envelope. The other operations are draft.

## Accounts and sessions

| Operation                              | Success                                                     |
| -------------------------------------- | ----------------------------------------------------------- |
| `POST /api/v1/auth/accounts`           | `201` with account identity                                 |
| `POST /api/v1/auth/sessions`           | `201` with an access token, UTC expiry and account identity |
| `GET /api/v1/users/me`                 | `200` with account identity                                 |
| `DELETE /api/v1/auth/sessions/current` | `204` with an empty body                                    |

Account requests accept JSON. The server trims and lowercases emails, returns `409` for a duplicate, and uses a generic `401` for incorrect credentials. Send JWTs using the `Authorization: Bearer <token>` header. Missing, invalid, expired or revoked sessions return `401` when authentication storage is configured. Account operations require PostgreSQL. Account responses use `Cache-Control: no-store` and never include password hashes. The server administrator uses a host-side command to reset passwords. [ADR 012](../decisions/012-account-sessions.md) and [runbook](../development/README.md#administrator-password-reset)

## Projects and membership

| Operation                                           | Who         | Success                                      |
| --------------------------------------------------- | ----------- | -------------------------------------------- |
| `GET /api/v1/projects`                              | Any account | `200` page of the caller's projects          |
| `POST /api/v1/projects`                             | Any account | `201` project. The creator becomes its owner |
| `GET /api/v1/projects/{projectId}`                  | Any member  | `200` project with its settings              |
| `GET /api/v1/projects/{projectId}/members`          | Any member  | `200` page of memberships                    |
| `POST /api/v1/projects/{projectId}/members`         | Owner       | `201` membership for a registered email      |
| `PUT /api/v1/projects/{projectId}/members/{userId}` | Owner       | `201` created or `200` replaced or repeated  |
| `PUT /api/v1/projects/{projectId}/ai-settings`      | Owner       | `200` settings                               |

The server reads the caller's role from PostgreSQL on every request. For scoped writes it authenticates and authorizes before checking the media type or parsing the request body. Non-members receive the same `404 project_not_found` as for an unknown project. A member without the capability receives `403 forbidden`. A malformed ID returns `400 invalid_input`. Authorized writes accept JSON and enforce a body limit of 4096 bytes for membership and 131072 bytes for AI settings.

Both creation operations require an `Idempotency-Key` header. Replays return the original status and body. A changed request under the same key returns `409 idempotency_key_conflict`. Uppercase, lowercase and mixed-case UUIDs identify the same project for membership retries, including records written before canonicalization. List pages hold 50 items and the `nextCursor` is opaque. Project responses use `Cache-Control: no-store`.

The owner role cannot be assigned or changed. Ownership transfer is not defined, so the API returns `422 ownership_transfer_unsupported` or `422 owner_role_immutable`. An unregistered email or unknown account returns `404 account_not_found`. A duplicate membership returns `409 already_member`. Vocabulary entries must be well-formed Unicode and unique after trimming. Vocabulary violations return `422 invalid_vocabulary`. [ADR 014](../decisions/014-project-authorization.md)

## Meetings and consent

Owners and leaders schedule, start and end meetings. Project members can list and read meetings, obtain the versioned notice and join a live meeting. Only owners and leaders list attendance. Scoped writes authorize before parsing, and resources outside the caller's project return the same not-found response as unknown resources.

Scheduling and consent writes require an idempotency key. Repeating a meeting's current transition target preserves its actual timestamps. Rejoining returns the original attendance record with its current consent state. A new attendee starts with pending consent. An attendee can append a decision for their own current notice and can deliver a withdrawal after the meeting ends. Withdrawal keeps the attendance record closed to grants pending a re-grant policy. A consent replay is a historical receipt. Server-side current consent and the matching event must govern future capture and upload checks. [ADR 015](../decisions/015-meetings-and-consent.md)

Meeting and attendance list cursors are specific to the originating project or meeting and list type. An invalid or out-of-scope cursor returns `400 invalid_input`. Restart the list from the first page when an old unsigned meeting cursor is rejected. Scheduling accepts UTC timestamps with either case of T and Z and trims nonblank titles.

## Wire vocabulary

Use existing camelCase property names, lowercase snake_case enum values, UUIDs, UTC timestamps and meeting-relative integer milliseconds.

| Concept            | Proposed v1 representation                                                                                                                     | Product meaning                                                                                                                                                                    |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project role       | `owner`, `leader`, `reviewer`, `member`                                                                                                        | OWNER, LEADER, REVIEWER, MEMBER                                                                                                                                                    |
| Meeting status     | `scheduled`, `in_progress`, `ended`                                                                                                            | SCHEDULED, LIVE, ENDED                                                                                                                                                             |
| Recorder presence  | `recording`, `paused`, `idle`, `no_signal`                                                                                                     | Recorder status with pause reason. The server derives No signal when a report is more than twenty seconds old and the client reports every five seconds.                           |
| Mute policy        | `default`, `strict`                                                                                                                            | Both pause on detected mute. Default permits capture when conferencing detection is unavailable and other gates pass. Strict pauses. System gates and manual controls still apply. |
| Recording manifest | `open`, `finalized`, `quarantined`                                                                                                             | Server authorization and manifest state. Finalized seals the count and can still have missing chunks. Interrupted is a local SQLite recovery state.                                |
| Extraction type    | `task`, `decision`, `agreement`, `problem`, `question`, `progress`                                                                             | The six product types. TASK supports owner, due date and priority. PROBLEM supports severity.                                                                                      |
| Review             | `pending`, `approved`, `rejected`                                                                                                              | A permitted human changes the state. Pending suggestions can show warnings. The shared approved-items view excludes the review queue and AI originals.                             |
| Task state         | `todo`, `in_progress`, `blocked`, `done`, `cancelled`                                                                                          | To do, In progress, Blocked, Completed, Cancelled. Priority is supported. The registry is open.                                                                                    |
| Job state          | `queued`, `preparing`, `transcribing`, `synchronizing`, `extracting`, `summarizing`, `validating`, `succeeded`, `failed`, reserved `cancelled` | Processing status per job. Show a percentage when measurable or the stage alone. Reruns are `resume_from_checkpoint`, `from_start` or `analysis_only`.                             |

## API boundaries

- **Membership.** Apply the [SRS capability matrix](../requirements/SRS.md#actors-and-use-cases) within the resource's project. Owners assign members and settings. Owners and leaders manage meetings and tasks. Owners, leaders and reviewers can review. A member can update status on their own task. Consent, recording writes and presence updates are bound to the participant.
- **Capture.** A recording session declares `mediaType: audio/flac`, `sampleRateHz: 16000`, `channelCount: 1`, and the mute policy. Send independently decodable FLAC bytes using binary PUT (`application/octet-stream`) with sequence, timing and SHA-256, and acknowledge only after durable commit. Replaying identical metadata and bytes returns the original receipt. Raw mute observations, control labels, device details and capture gating stay local. The heartbeat reports the derived status and pause reason. The sealed manifest records pauses, interruptions and available clock samples.
- **Processing.** End the meeting, seal participant manifests and finish eligible uploads before the leader requests Finalize & process. The server checks all expected tracks and rejects incomplete coverage. Persist input and coverage before queuing. A declined track is outside the expected set. Draft response fields for omissions and partial input reserve a representation for future policy. The processing request has no partial-input switch.
- **Review and tasks.** An evidence-free pending item requires a `missing_evidence` warning. The service validates that approved items cite one or more existing, authorized transcript segments from the same processing job. Keep immutable AI originals and append-only actions. One authorized, revision-checked TASK approval can produce one official task. An approved PROGRESS recommendation needs an authorized task change. The manual task endpoint takes no AI source item, and a manual task has a null `sourceItemId`. Recheck access on evidence playback and preserve the transcript original after correction.
- **Chat.** Search only authorized project records, including approved extracted items and task history. Source cards identify the referenced resource and optional segment. A grounded response carries evidence. An unsupported query receives an insufficient-evidence response. Conversation reads and clearing act on the caller's own history within the project.
- **Retention.** The owner configures archive and deletion ages and may request a run of the same retention checks used by the scheduler. Pending review blocks both server archival and full-audio deletion. Evidence playback can use the retained media representation.

The draft uses REST and polling. Payload limits, retry-key lifetime, exact mute reason classification, incomplete inputs and late arrivals, grant edge cases, priority and severity values, per-type details, rerun publication and exceptional privacy rules await the relevant implementation decisions. See the [decision register](../decisions/README.md#open-decisions-and-implementation-follow-up).

## Recorder presence

`PUT /api/v1/meetings/{meetingId}/participants/me/recording-presence` implements Task 3.3 and [FR-019](../requirements/SRS.md#fr-019). The desktop reports every 5 seconds and at once when its status or pause reason changes. The body has exactly `status` (`idle`, `recording`, `paused`), `pauseReason`, `muteMode`, `chunksSaved`, `chunksUploaded` and `chunksWaiting`. A paused report needs one of the five pause reasons and any other status must send `null`. An extra field, such as raw mute button text, a device name or a client time, returns `400 invalid_input`. The route names no participant, so a caller can only write their own attendance.

| Condition                              | Response                                           |
| -------------------------------------- | -------------------------------------------------- |
| Invalid session                        | `401`                                              |
| Malformed meeting ID or body           | `400 invalid_input`                                |
| Not JSON, or over 4096 bytes           | `415 unsupported_media_type`, `413 body_too_large` |
| Not a project member                   | `404 meeting_not_found`                            |
| Has not joined                         | `404 participant_not_found`                        |
| Consent pending, declined or withdrawn | `403 recording_consent_required`                   |
| Meeting scheduled or ended             | `409 meeting_not_live`                             |
| Stored                                 | `200` with the stored `RecorderPresence`           |

The server stamps each report with its own receive time. A report received earlier than the stored one changes nothing and the answer is the stored presence. A repeat is harmless. Any read derives `no_signal` when the stored report is more than 20 seconds old (exactly 20 seconds is still live), with a null pause reason and the last known counts, mute mode and `lastHeartbeatAt`. A participant who has never reported has `recorderPresence: null`. The owner and leader read it on `GET /meetings/{meetingId}/participants`. Each participant reads their own on `GET /meetings/{meetingId}/participants/me`, and a member or reviewer cannot list the others. Presence never changes consent, recording sessions or upload coverage. The timing constants are `recorderHeartbeatIntervalMs` and `recorderNoSignalAfterMs` in `@tracemate/contracts`. [ADR 028](../decisions/028-recorder-presence.md)

**Display name (Task 3.8, proposed for team approval).** Every `MeetingParticipant` carries a required `displayName`, read from the account at response time. The participant list gives the owner and leader every participant's name for the live status panel. The own-attendance and join routes return only the caller's own name. The project member list is unchanged and still returns IDs, roles and join times only. The desktop polls the participant list every 5 seconds while an owner or leader has the panel open, reads every page, and passes the server's status through without deriving No signal itself. [ADR 029](../decisions/029-leader-live-status.md)

## Meeting recording coverage

An owner or leader reads `GET /api/v1/meetings/{meetingId}/recording-coverage`. The server derives `expectedParticipants` from recording grants and session state. Participants who declined consent without an expected session are excluded. An expected participant with no registered session is **missing**. A participant with a registered session but outstanding input or an unsealed manifest is **incomplete**. A participant with all expected sessions sealed and verified is **complete**. Each session lists its ID, status, expected and received chunk counts, and missing sequence ranges for a sealed manifest.

`uploadReady` requires a nonempty expected set with all entries complete. Counts and status come from verified server receipts and manifests. A heartbeat or an offline client does not establish upload readiness. `eligibleForFinalization` additionally requires an ended meeting, eligible audio, and no prior accepted initial processing request. The processing write rechecks eligibility before atomically freezing its input manifest. After a coverage conflict, re-read this endpoint. Abandoned or withdrawn expected recordings require the separately agreed handling in [ADR 005](../decisions/005-upload-coverage.md). Partial processing remains a separate proposal.

## Recording session and chunk intake

`POST /api/v1/participants/{participantId}/recording-sessions` and `PUT /api/v1/recording-sessions/{sessionId}/chunks/{sequence}` implement Task 2.5. Open a session with the caller's own current grant, estimated first-sample UTC and clock uncertainty. Send raw FLAC with SHA-256, start offset and duration headers. Use at most 2 MiB and 30 seconds per chunk. The duration header is the sample-derived duration rounded up to whole milliseconds. Standard responses include 201 for a durable first upload, 200 for a verified identical replay, 409 for a conflict or closed window, 413 for body size, 422 for invalid audio, checksum or timing, 408 for an incomplete body after the admission deadline, 429 with Retry-After for upload or decoder capacity, and 503 for unavailable or inconsistent storage. Retry transient failures with the same sequence and bytes. Uploads and retries require current matching consent and close 24 hours after meeting end. The timing estimate is supplied by the client and is checked for consistency. Quarantined audio has no read route. Manifest sealing and status, processing and permanent deletion remain planned. [ADR 018](../decisions/018-audio-chunk-intake.md)
