# System architecture

TM-002 describes the proposed target. The desktop shell and health endpoint are implemented in TM-001. The accepted baseline is participant-side, consent-gated microphone recording and central asynchronous processing. The remaining choices are tracked in the [decision index](../decisions/README.md).

```mermaid
flowchart LR
  subgraph Desktop["Participant laptop"]
    UI["React UI · sandboxed renderer"]
    Mic["Recorder · browser media APIs"]
    Mute["Mute and device-state interface"]
    Preload["Typed Electron preload"]
    Main["Electron main process"]
    Local["Local session journal and audio spool"]
    Upload["Upload manager"]
    UI --> Mic
    Mute --> Mic
    Mute --> UI
    UI --> Preload
    Mic --> Preload
    Preload --> Main
    Main --> Local
    Main --> Upload
    Local --> Upload
  end
  subgraph Server["Central backend"]
    API["Fastify REST API"]
    Domain["Meeting, consent and recording services"]
    Review["Review and task services"]
    DB["PostgreSQL · metadata and audit"]
    Audio["Private audio storage"]
    Redis["Redis · job delivery"]
    Speech["Speech worker · Python"]
    AI["Extraction worker · Python"]
    API --> Domain
    API --> Review
    Domain --> DB
    Domain --> Audio
    Domain --> Redis
    Review --> DB
    Redis --> Speech
    Speech --> Audio
    Speech --> DB
    Speech --> Redis
    Redis --> AI
    AI --> DB
  end
  Upload -->|"HTTPS chunk PUT and status"| API
  Main -->|"HTTPS JSON and status polling"| API
```

## Desktop responsibilities

React presents meetings, consent, recording and upload progress, and review controls. The recorder uses browser microphone APIs in the trusted application renderer, subject to an explicit user action and Electron's main-process permission policy. Preload exposes narrow methods for session and chunk operations. Main validates the sending frame, meeting scope, payload size and session ownership. It manages authentication material, networking and bounded file access. Keep tokens, raw filesystem paths and privileged primitives out of React components. Use an authenticated HTTPS origin for a shared demo. [Electron security guidelines](https://www.electronjs.org/docs/latest/tutorial/security/)

The recorder reads an adapter exposing capture controls, track state, device interruptions and external mute observations. Device loss or revoked OS permission stops capture and surfaces the reason. External observations carry their source and can be unknown or stale. The proposed demo uses an explicit in-app pause with a persistent recording indicator. Unknown-state policy awaits approval in ADR 003. Never infer consent from the microphone or infer a platform mute state from silence. Probe Zoom, Teams and Google Meet separately for each tested OS and client version. [Media Capture and Streams](https://w3c.github.io/mediacapture-main/)

The journal associates immutable buffered chunks with a recording session, consent record, offsets, checksums, and acknowledgment state. Persist journal updates in a recoverable order. Main reconciles local state with server acknowledgments on restart. Keep the spool bounded and isolate it by local account and session. Require a deliberate recording restart after a crash. See ADR 004 for proposed spool details.

## Server responsibilities

Fastify authenticates requests and delegates authorization and writes to domain services. PostgreSQL owns membership, consent, session and workflow state. Store raw audio in private server-side storage. For the demo, a private server volume is a proposed candidate. Keep binary storage behind the service boundary. Redis delivers job IDs and retry notifications. PostgreSQL owns processing status and immutable input manifests. Use a database-backed enqueue record or reconciliation of queued rows so a transient Redis failure does not lose a requested job.

Workers consume job IDs, read approved job inputs and persist stage outputs against that job. Speech processes each source track and maps segment offsets onto a meeting timeline. Extraction uses those segments and writes pending suggestions with evidence references. Retry transient failures with bounded backoff and make result writes safe to repeat. Review validates optimistic revisions and writes the review and approved task in one transaction. Dashboard reads project-authorized, approved data and marks coverage gaps.

```mermaid
sequenceDiagram
  participant D as Desktop
  participant A as API
  participant L as Meeting manager
  participant DB as PostgreSQL
  participant Q as Redis
  participant W as Workers
  participant R as Reviewer
  D->>A: Join and record explicit consent
  A-->>D: Consent record and participant state
  D->>A: Open session and upload chunks by sequence
  A-->>D: Confirm durable receipts
  D->>A: Finalize expected chunk count
  A-->>D: Report upload gaps
  L->>A: Request processing for an ended meeting
  A->>DB: Commit queued job and immutable manifest
  A->>Q: Dispatch job ID
  Q->>W: Deliver job
  W->>DB: Persist transcript and extraction stage results
  R->>A: Review evidence and approve an item
  A->>DB: Commit review, revision and qualifying task together
  A-->>R: Return review result
```

The proposed deployment gives workers narrowly scoped PostgreSQL access. The API controls which results a project member can read.

## Failure and privacy boundaries

- Acknowledge a chunk after durable storage and metadata commit. Identical retries reuse the receipt. Conflicting payloads are rejected. The owner sees missing sequences and reported capture gaps. Reviewers and summary readers see incomplete coverage and which inputs were affected.
- Recheck project access and relevant consent on session creation, uploads, and processing. A withdrawal stops client capture, blocks further upload and quarantines affected input. Derived-result and deletion handling are open in ADR 007.
- Audit consent, reviewer actions, processing retries and deletion events using IDs and metadata. Exclude audio bytes, tokens, transcripts and extraction text from routine logs. Restrict access to local and server-side audio and treat fixtures as sensitive if they contain real voices.
- Keep worker access scoped to its stage. Redis payloads carry references. Use polling for demo progress and record permanent failures for operator review. Track unsupported devices or low clock confidence explicitly.

See the [OpenAPI proposal](../api/openapi.yaml), [database proposal](DATABASE_DESIGN.md), and [test strategy](../TEST_STRATEGY.md).
