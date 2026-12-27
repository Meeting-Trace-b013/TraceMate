# System architecture

The [November 30 Features specification](../requirements/TraceMate-Features-2026-11-30.pdf) defines product behavior. The current [stack and foundation](overview.md) establish Electron, React, TypeScript and plain CSS, the Node.js/Fastify API, PostgreSQL (which is also the job queue, [ADR 030](../decisions/030-processing-jobs.md)), Redis, which stays in Compose and carries nothing, and separate Python workers. The shell, health endpoint, local infrastructure, PostgreSQL persistence and account session API are implemented. [ADR 012](../decisions/012-account-sessions.md) This diagram describes the required product and draft implementation boundaries.

```mermaid
flowchart LR
  subgraph Desktop["Each consenting participant laptop"]
    Mic["Own microphone"]
    OS["OS volume, permission and hardware state"]
    UIA["Desktop app mute observer"]
    Ext["Local Chrome or Edge extension"]
    Gate["Smart Mute, consent and manual controls"]
    Recorder["16 kHz mono FLAC recorder"]
    Journal["SQLite sessions, chunks and events"]
    Files["Private local FLAC files"]
    Main["Electron main and typed preload"]
    OS --> Gate
    UIA --> Gate
    Ext --> Gate
    Mic --> Recorder
    Gate --> Recorder
    Recorder --> Journal
    Recorder --> Files
    Journal --> Main
    Files --> Main
  end
  subgraph Server["Leader laptop on Docker"]
    API["Node.js and Fastify"]
    DB["PostgreSQL including pgvector"]
    WorkerAPI["Private worker API (same process)"]
    Audio["Private FLAC, archive and evidence storage"]
    Speech["Python speech and alignment worker"]
    AI["Python extraction, summary and validation"]
    Review["Authorized human review"]
    Board["Task board and dashboard"]
    Chat["Project-scoped grounded chat"]
    API --> DB
    API --> Audio
    API --> WorkerAPI
    WorkerAPI -->|"claim, progress, one chunk at a time"| Speech
    Speech --> AI
    Speech -->|"results through the worker API only"| WorkerAPI
    AI -->|"results through the worker API only"| WorkerAPI
    WorkerAPI --> DB
    DB --> Review
    Review --> Board
    DB --> Chat
  end
  Main -->|"HTTPS through configured server access"| API
```

## Desktop responsibilities

The renderer mounts navigation, account-scoped data and subscriptions inside the signed-in workspace. It discards the workspace when sign-out starts or the session ends, and ignores asynchronous results from superseded sessions. [Desktop sessions](../decisions/017-desktop-sessions.md)

FE-02 adds a renderer-only presentation layer for semantic tokens and React primitives. A development-only showcase exercises that layer with synthetic meeting data and component-local state. Production startup continues to mount the desktop application through the existing renderer entry point. [Desktop design system](../design/DESIGN_SYSTEM.md) FE-03 places the signed-in screens in a renderer application shell with a sidebar, breadcrumbs, an account disclosure and a server reachability status, still without a routing package. The recording panel reports only its recorder phase to the shell, so navigation cannot leave an active recording. The shell adds no IPC. [Application shell](../design/FE-03-SHELL.md)

Each consenting desktop captures one local microphone track. A recording bot and a mixed conference stream are outside the product design. The React UI presents consent, device/app selection, active level and duration, mute checks, Pause, Resume, Stop, Open folder and saved/uploaded/waiting counts. [ADR 034](../decisions/034-leader-orchestrated-recording.md) replaces this console in stages. Starting a meeting requests recording. Each participant answers one request card with the conference app, microphone and recording mode. Capture starts automatically after server-confirmed acceptance and stops when the meeting ends. Pause, Resume and Stop give way to a status display, a privacy stop with a durable local hold, and withdrawal. Electron main keeps authorizing every start through the existing lease. Task 2.8 implements device selection, the active level and the recorded-time display. Main grants audio-only media to the app renderer and denies other permissions. [ADR 016](../decisions/016-microphone-access.md) Task 2.9 adds Start, Stop, the saved-chunk count and local FLAC chunks after a grant. [ADR 022](../decisions/022-recorder-core.md) Use typed IPC with sender validation for settings, restricted file and database access, and the upload manager. Task 3.6 implements the upload manager in Electron main beside the recorder, without calling it: it uploads each saved chunk after verifying the journal, retries with backoff, resumes after a restart or sign-in, and blocks sends on sign-out or an account or origin mismatch. Since FEAT-03 a withdrawal does not block the queue: audio captured before it still uploads, and the server judges each chunk by its consent window ([ADR 037](../decisions/037-account-recording-consent.md)). The renderer receives counts and reason codes only. [ADR 027](../decisions/027-upload-queue.md) Task 3.8 adds the last upload and next try times, a next step for each reason and an All uploaded state to that panel. It also adds the owner's and leader's Live status view (superseded: the meeting panel replaced it, [ADR 040](../decisions/040-meeting-host-authorization.md)): while it is open, Electron main polls the participant list every five seconds with the token it holds, one request at a time with a three-second timeout, and pushes typed rows to the renderer through a sender-validated subscription. Main stops on close, sign-out, 401, 403, 404, 409 or an ended meeting and marks rows stale on other failures. [ADR 029](../decisions/029-leader-live-status.md) Electron main retains session tokens and validates the configured backend address. The local MV3 extension reports only browser-meeting mute observations to the desktop through a trusted local bridge. It takes no screenshots and webpages cannot act as a trusted sender. [Features pp. 2–4](../requirements/TraceMate-Features-2026-11-30.pdf#page=2)

### Smart Mute and lifecycle

The recorder combines OS input state and permission, digital hardware silence, desktop conferencing mute, browser conferencing mute, and manual control. The platform adapters described in Features use Windows Core Audio and UI Automation, macOS input volume and Accessibility or app menus, and a Chrome/Edge extension. Recognize Arabic and English self-mute labels and ignore host-wide controls. Show the exact observed label locally when applicable. Probe each supported OS, application and version before claiming verified behavior. [ADR 002](../decisions/002-mute-observations.md)

Known mute pauses capture. When the conferencing observation is unavailable and other checks pass, capture continues and the recorder discloses the unreadable check ([ADR 042](../decisions/042-default-mute-only.md)). Clear automatically imposed pauses when all required checks pass again and capture remains explicitly requested. Keep the privacy stop, withdrawal, device/permission loss, and session end authoritative. On pause, exclude frames past the boundary and preserve the gap on the meeting timeline. Sources that are stale, conflicted or permission-denied need the explicit classification in the [open decisions](../decisions/README.md#open-decisions-and-implementation-follow-up). [ADR 003](../decisions/003-unknown-mute.md) There is one mode and no override: [ADR 042](../decisions/042-default-mute-only.md) withdrew the Strict and Compatibility modes of [ADR 034](../decisions/034-leader-orchestrated-recording.md#recording-modes) and the ADR 025 override. The privacy stop's hold replaces manual Pause and Stop as the participant inhibit that automatic resume cannot clear.

Task 2.12 implements this gate in the Electron main process under `apps/desktop/src/main/mute`. Each check is a `MuteDetector` that reports muted, unmuted or unknown with a reason, a time and any control text it read. Main validates every report and treats errors, unavailable sources and malformed reports as unknown. A recording-policy controller keeps each check's latest observation, the mode, consent and the participant's Pause, Resume and Stop, and calls a pure evaluator that returns recording, paused or idle with the reasons. Pauses apply at once. An automatic resume waits 250 ms so a flapping control does not restart capture. Main sets consent and mode. The renderer reads the decision and sends Pause, Resume and Stop through sender-validated preload methods, and main pushes each changed decision only to windows showing the app's own renderer. Task 2.11 applies those decisions to a main-owned recording session. A resume must pass a fresh authorization check. Task 2.13 adds the macOS and Windows Core Audio checks behind one helper transport. Electron main starts the platform helper after verification, waits for a bounded first reading and keeps observing across capture pauses. The macOS helper reads main input mute and scalar gain for the Core Audio default. The Windows helper reads endpoint mute and scalar master volume for its bound console or communications default. Both report a known mute or exact zero volume using an allowlisted code. An unmapped route or invalidated binding supplies unknown. The existing recorder invalidates the capture generation and journals the interruption at a detected mute. [Native detectors](../decisions/002-mute-observations.md#system-microphone-detection-task-213) · [Policy evaluation](../decisions/003-unknown-mute.md#policy-evaluation-task-212)

Task 2.15 adds the first browser check as a prototype for Google Meet in Chrome and Edge. The MV3 extension in `apps/browser-extension` runs a content script only on `https://meet.google.com/*`. It reads the participant's own microphone toggle and sends muted, unmuted or unknown with the button text to the extension's service worker. The service worker checks that the message came from its own content script in a Meet tab's top frame, then posts it to `http://127.0.0.1:47615/v1/messages` in Electron main. The `ExtensionLink` interface hides the transport so Native Messaging can replace loopback later. The loopback link binds only to 127.0.0.1, accepts only allowlisted `chrome-extension://` origins with the per-install token from a user-only file in the desktop profile, sends no CORS headers and rejects malformed, oversized, stale and replayed messages. A `browser-meeting-app` detector, registered only for participants who chose Google Meet, keeps per-tab readings and reports unknown when no tab reports, a tab closes or goes silent for six seconds, the toggle is missing or the link is down. The policy, the unknown notice, the pause reasons and the SQLite journal treat it like any other check. Main copies the pairing code to the clipboard and clears it after one minute, so the renderer never receives the token. [ADR 026](../decisions/026-browser-extension-link.md)

```mermaid
flowchart LR
  Meet["meet.google.com tab"] -->|"own mic toggle"| CS["Content script"]
  CS -->|"runtime message"| SW["Service worker"]
  SW -->|"POST, Bearer token, extension origin"| Link["Loopback link in Electron main"]
  Link --> Det["browser-meeting-app detector"]
  Det --> Policy["Recording policy"]
```

While participating, the client reports presence every five seconds and at once when its status or pause reason changes (Task 3.3, [ADR 028](../decisions/028-recorder-presence.md)). Electron main sends it and the renderer does not. The server stores the latest report per participant with its own receive time and derives No signal when a report is more than twenty seconds old, without a background job. The meeting Host, the project Leader and every Co-Leader read it on the meeting roster, with every project member's attendance, account consent, microphone readiness and whether their TraceMate is running (app presence, FEAT-08), and see it in the meeting panel beside the live meeting room (FEAT-07, [FR-039](../requirements/SRS.md#fr-039), [ADR 040](../decisions/040-meeting-host-authorization.md#meeting-panel-as-delivered-feat-07-2026-12-22)). The panel replaced the Task 3.8 Live status view ([ADR 029](../decisions/029-leader-live-status.md)). Recorder presence and mute policy are separate from meeting state, recording manifest state and upload coverage. SQLite logs sessions, chunk metadata, upload receipts and pause/resume events. Capture finishes the open chunk on orderly quit. Crash recovery marks the local session Interrupted, restarts eligible transfers and leaves the microphone idle. [ADR 004](../decisions/004-local-recovery.md)

### Capture and audio formats

| Stage                             | Required representation and behavior                                                                                                                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Capture                           | Each selected microphone produces 16 kHz mono samples encoded into short independent lossless FLAC chunks using the project encoder. Record monotonic offsets and gap events.                                                                                            |
| Upload and initial server storage | Upload each saved FLAC chunk with sequence, timing and SHA-256. Retain original bytes and a durable receipt. Check FLAC format, rate and channel count. Keep private binary storage separate from PostgreSQL metadata.                                                   |
| Speech preparation                | Decode FLAC, identify speech using Silero VAD and maintain mappings from filtered windows to the unaltered source timeline. Send at most five minutes of speech per request as FLAC. The worker adapter handles each model's sample representation.                      |
| Archival                          | After the retention hold and default seven days, archive speech as Opus. Preserve playable evidence clips and their timing at full audio deletion after thirty days. Delete the confirmed local copy after three days. [ADR 007](../decisions/007-retention-deletion.md) |

Task 2.9 implements the capture stage up to local files. The renderer opens the chosen microphone with echo cancellation, noise suppression and automatic gain off. An AudioWorklet resamples it to 16 kHz and sends 100 ms batches of 16-bit samples to main through a sender-validated preload method. Main starts a session only for a participant whose granted consent it read from the API, cuts the samples into contiguous chunks of 10 seconds by default, encodes each chunk with the in-house FLAC encoder in `packages/shared`, and writes it atomically to private recording storage. Offsets within a continuous stretch come from the sample count. The first batch after a pause sets a new offset on the session’s monotonic timeline. Stopping, quitting, closing the window and signing out seal the open chunk. The renderer receives chunk metadata without file paths. Task 2.10 adds the main-process SQLite journal and moves new chunks into an API-origin and account namespace. Main commits each file intent before writing the FLAC and reports success after publishing it and marking it available. Task 2.11 closes each capture generation on Pause, seals accepted audio and journals the boundary. Each launch checks the files against the journal, marks unclosed sessions Interrupted and leaves the microphone idle. The signed-in account can see recovered recordings for its own attendance and open their session folder through main. Upload is the separate queue described below. [ADR 024](../decisions/024-recording-lifecycle.md) [ADR 022](../decisions/022-recorder-core.md) and [ADR 023](../decisions/023-recording-persistence.md)

Task 3.7 aligns each laptop's clock with the server ([ADR 010](../decisions/010-clock-alignment.md)). While a microphone lease or a recording is active, Electron main samples `GET /api/v1/time` NTP-style. The endpoint returns the PostgreSQL clock that recording admission uses. Main takes a burst of six at the start, one sample every 30 seconds, and a burst of three after Resume, system resume, a wall-clock jump or reconnection. It maps server time onto the monotonic clock with an uncertainty, interpolating between samples. The recorder reads that mapping synchronously for the first sample's server time, which opens the API session. Samples are journaled by media offset in SQLite and sealed in the manifest's `clockSamples`. Without a sample, the start comes from the laptop clock with a 1,050 ms bound. While recording, it is replaced by a measured one before the upload queue sends anything that uses it.

The consent correction reads meeting status and the caller's attendance in one API snapshot. Electron main uses a short-lived authorization tied to that participant and the signed-in account. It checks before microphone access, Start and Resume, and rechecks while previewing, recording or paused. Checks run one at a time. An overdue renewal runs when the previous check settles. A failed check immediately closes audio acceptance. With a qualifying transport failure on an established session, main suspends the grant and allows at most two checks inside the original lease. Both streams close during recovery. A fresh verified grant reopens capture only if the privacy hold and the Smart Mute policy permit. Denial, withdrawal, meeting end, expiry and exhausted checks stop the session. The timer reports accepted audio separately from elapsed time. [ADR 022](../decisions/022-recorder-core.md#consent-gate) and [ADR 024](../decisions/024-recording-lifecycle.md#authorization-renewal-through-a-tunnel)

WebM/Opus appeared in historical draft examples. It does not satisfy the lossless capture and transport requirement. Opus compression in the server archive is a separate, later stage.

## Shared staging operations

The Docker Compose deployment keeps PostgreSQL, Redis and the API on host loopback ports. An Access-protected named Cloudflare Tunnel is the intended shared staging ingress. The backup job streams coordinated PostgreSQL and audio snapshots while the sole writer is stopped, then restarts the API. The restore check runs in Docker without a network and validates the restored database and matching audio volume. [ADR 019](../decisions/019-leader-hosted-deployment.md)

Electron main also runs the upload queue, which sends each saved chunk and, once the meeting has ended, seals the participant's recording manifest (desktop manifest sealing, unassigned). It seals one manifest per API session, only when no local session is open or awaiting recovery and no chunk is still being written, computes the request once, stores it in SQLite and resends the same bytes. It learns that the meeting ended from the own-attendance read it already makes for consent, and reuses the queue's wake-ups and 60-second recheck. After sealing, the recorder refuses to start for that participant. [ADR 027](../decisions/027-upload-queue.md#manifest-sealing-desktop-manifest-sealing-unassigned)

## Server responsibilities

The Fastify API implements scheduling, attendance and consent decisions. PostgreSQL serializes meeting transitions and participant decisions. Each consent event records the exact notice version and a per-participant sequence. Recording and upload handlers recheck the current participant decision under lock. See [ADR 015](../decisions/015-meetings-and-consent.md).

The leader hosts Docker services with a protected named tunnel for staging and a temporary Quick Tunnel for the separate disposable development project. Task 2.6 implements this for the API: one image runs the migration and the API, volumes persist PostgreSQL, Redis, audio and the JWT key, only the API is reachable through the tunnel, and workers were not deployed yet; since Task 3.11 the development Quick Tunnel overlay runs a worker. [ADR 019](../decisions/019-leader-hosted-deployment.md) and [deployment guide](../development/DEPLOYMENT.md) The login flow accepts and validates local, LAN and tunnel addresses. Features describes tunnel-only remote access in its diagram and also lists local and LAN addresses in its settings. Loopback HTTP supports development health and account testing. Use authenticated HTTPS for remote access and settle LAN transport policy before rollout. Keep the JWT signing secret and provider credentials on the server. [Features pp. 8–10](../requirements/TraceMate-Features-2026-11-30.pdf#page=8)

The Fastify API owns identity, role checks, meeting lifecycle, consent, upload admission, job state, review, task publication and chat access. PostgreSQL is the durable source and the only job queue: a worker claims a job with a lease (`FOR UPDATE SKIP LOCKED`) through a private worker API, a separate Fastify listener in the same Node process that shares the database pool and the single audio-volume owner. Workers never touch PostgreSQL, Redis or the audio volume, and no worker route exists on the public port. [ADR 030](../decisions/030-processing-jobs.md) records the decision. Job creation and the frozen inputs (Task 3.2 part 1), and the worker API, lease with a fencing token, stage checkpoints, the lease sweep and the three reruns (part 2, [contract](../api/WORKER_API.md); FIX-04 added a fourth, `include_late_audio`) and the checked audio read (part 3) are implemented and tested with a development fake worker. The audio read is a worker-only route that checks the lease, the frozen inputs, the session's quarantine state and the stored digest before it sends one chunk, and checks the quarantine again just before the first byte. Since FEAT-03 it does not ask for current consent, so audio recorded before a withdrawal is processed ([ADR 037](../decisions/037-account-recording-consent.md)). A small window remains if a quarantine commits after that last check ([ADR 030](../decisions/030-processing-jobs.md#the-residual-window)). No real worker has run. Task 2.5 stores original FLAC on a dedicated private volume and commits PostgreSQL receipts after file durability. [ADR 018](../decisions/018-audio-chunk-intake.md) Use the job manifest with immutable chunk references, recheck consent before publishing, and make receipts and stage writes safe to repeat.

```mermaid
sequenceDiagram
  participant D as Participant desktop
  participant A as Fastify API
  participant L as Leader
  participant W as Python workers
  participant R as Authorized reviewer
  D->>A: Join, grant consent and open a track
  loop While meeting is active
    D->>A: Upload FLAC chunks and send presence
    A-->>D: Return durable receipts
  end
  L->>A: End meeting
  D->>A: Seal recording manifest and finish eligible uploads
  L->>A: Finalize and process (complete coverage or named omissions)
  A->>A: Freeze inputs and create the queued job in PostgreSQL
  W->>A: Claim the job with a lease through the worker API
  W-->>A: Heartbeat, stage progress and checkpoints through the worker API
  Note over W,A: A lease that expires requeues the job. A reported failure does not.
  R->>A: Review suggestions and approve qualifying tasks
  A-->>R: Return review and official task result
```

### Processing and evidence

Prepare input after complete upload coverage, or after the meeting's current Host names the missing or incomplete participants to leave out; the job then records partial coverage and its inputs exclude their sessions ([ADR 030](../decisions/030-processing-jobs.md#partial-finalize-task-34)). Measure server-clock offsets throughout each recording, interpolate between accepted samples reported with the manifest, preserve monotonic gap timing, and align to actual meeting start. Speech segments retain source-participant provenance. With crosstalk, a track label identifies the recording microphone. Test a safe echo-deduplication method against genuine simultaneous speech and preserve overlap. [ADRs 009–010](../decisions/README.md)

The required stage flow is queue, prepare, transcribe, synchronize, extract, summarize, validate and complete. Checkpoints are persisted per stage (Task 3.2). A rerun is a new job over the same frozen inputs and is one of three modes: resume from the last completed stage, a fresh run, or re-analysis of an existing transcript. A fresh run is refused when a session frozen into the job was quarantined after the freeze, so text derived before it is kept ([ADR 030](../decisions/030-processing-jobs.md)). The Features model targets and fallback order follow below. Verify identifiers, availability, quotas and model quality on this codebase before reporting support. [Features p. 10](../requirements/TraceMate-Features-2026-11-30.pdf#page=10)

| Job                          | Model and fallback order from Features                                                                                                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Voice activity detection     | Local Silero VAD. The source lists no alternate detector.                                                                                                                                                                                                                                        |
| Speech-to-text               | Cohere `cohere-transcribe-2.0` ([ADR 032](../decisions/032-cohere-speech-engine.md)), then Groq `whisper-large-v3-turbo`, then `whisper-large-v3`, then available local Faster-Whisper models in order `large-v3-turbo`, `large-v3`, `medium`, `small`. An engine without its key is skipped.    |
| Extraction, summary and chat | Groq `openai/gpt-oss-120b`, `qwen/qwen3.8-27b`, `openai/gpt-oss-20b`, Gemini 2.5 Flash, Google's `gemini-flash-latest` and `gemini-flash-lite-latest` aliases (Gemini 2.0 Flash is no longer offered, [ADR 020](../decisions/020-extraction-stage.md)), then optional local Ollama `qwen2.5:7b`. |
| Embeddings                   | Local `paraphrase-multilingual-MiniLM-L12-v2` via fastembed, Gemini `text-embedding-004`, then keyword-only search.                                                                                                                                                                              |

Validate evidence in code. Keep transcript corrections separate from the original speech result and link clips through stable source timing. Retain the AI original in review. Only a Leader, a Co-Leader or a Member with a review grant can make an AI item official ([ADR 039](../decisions/039-project-leadership.md)). A qualifying TASK approval creates one board task and stores an assignment record for its owner; delivering that notification is planned ([FR-020](../requirements/SRS.md#fr-020)). Pending warnings and review holds affect publication and audio lifecycle independently. [ADR 006](../decisions/006-reviewer-permissions.md)

Task 3.5 implements this review boundary for persisted suggestions. The API derives project access through the item and job, revalidates evidence for edits and approvals, and commits qualifying tasks with their reviews. Task 3.15 turns worker output and line citations into persisted suggestions and segment links ([ADR 035](../decisions/035-extraction-publishing-and-duplicates.md)). Rerun approval is held pending reconciliation. [Review API](../api/CONTRACT_NOTES.md#review-api-task-35) · [Database design](DATABASE_DESIGN.md#review-migration-and-deployment)

### Project chat

Postponed to phase 2, after the graduation demo ([SRS](../requirements/SRS.md#fr-031)). Nothing in this section is built.

Authorize retrieval before ranking or model calls. Search project transcripts, summaries, approved extracted items, task and history records, and live project facts. Resolve follow-ups, rewrite Arabic and English queries, and fuse Arabic-aware keyword and multilingual pgvector results using reciprocal rank fusion. Use content hashes for changed-record indexing. If embeddings are unavailable, use keyword search. Answers cite valid project evidence with deep links or abstain. Keep conversation history scoped to its owner and project and provide clearing. [Features pp. 7–8](../requirements/TraceMate-Features-2026-11-30.pdf#page=7)

See the [SRS](../requirements/SRS.md), [wire contract notes](../api/CONTRACT_NOTES.md) and [proposed persistence design](DATABASE_DESIGN.md) for acceptance and boundary details.
