# System architecture

The accepted baseline is participant-side, consent-gated microphone recording and central asynchronous processing. The desktop shell, health endpoint and local Compose services are the implemented foundation. The diagrams and responsibilities below describe the target. [Foundation and stack](overview.md) and [decision register](../decisions/README.md)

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

The proposed recorder separates TraceMate pause, device or permission loss, and conferencing mute observations. Decline and withdrawal prevent capture in either mode. A device disconnect or revoked OS permission interrupts capture and surfaces the reason. The independent manual demo option requires privacy approval, an explicit choice and a persistent indicator that identifies which control governs the recording. A mode that follows a conferencing mute signal would suspend capture when that signal is unknown, stale or contradictory. Probe Zoom, Teams and Google Meet separately for each tested OS and client version before relying on it. [ADR 002](../decisions/002-mute-observations.md), [ADR 003](../decisions/003-unknown-mute.md) and [Media Capture and Streams](https://w3c.github.io/mediacapture-main/)

The journal associates immutable buffered chunks with a recording session, consent record, offsets, checksums, and acknowledgment state. Persist journal updates in a recoverable order. Main reconciles local state with server acknowledgments on restart. Keep the spool bounded and isolate it by local account and session. Require a deliberate recording restart after a crash. See ADR 004 for proposed spool details.

## Server responsibilities

Fastify authenticates requests and delegates authorization and writes to domain services. PostgreSQL owns membership, consent, session and workflow state. Store raw audio in private server-side storage. For the demo, a private server volume is a proposed candidate. Keep binary storage behind the service boundary. Redis delivers job IDs and retry notifications. PostgreSQL owns processing status and immutable input manifests. Use a database-backed enqueue record or reconciliation of queued rows so a transient Redis failure does not lose a requested job.

Python workers consume job IDs and read eligible inputs from an immutable manifest. The speech worker prepares and transcribes each source track and maps segment offsets onto the meeting timeline. The extraction worker consumes transcript segments and writes pending suggestions with evidence references. The Node.js API owns consent, upload admission, authorization, review and task publication. Redis delivers job references. PostgreSQL holds durable job state. Under the review proposal, an authorized approval and any resulting task commit with the review record in one transaction. [Reviewer permissions](../decisions/006-reviewer-permissions.md) and [database design](DATABASE_DESIGN.md)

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
  L->>A: End meeting
  D->>A: Seal session manifest with expected count and gaps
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

## Meeting and recording lifecycle

| Boundary                | Proposed v1 behavior                                                                                                                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Meeting                 | `scheduled → in_progress → ended`. Use `in_progress` on the wire for the state a UI might call “Live”. `startsAt` is the scheduled time. `startedAt` anchors the timeline and `endedAt` records the end. Ending the meeting closes the window for new recording sessions.             |
| Participant and session | Join establishes attendance. A current grant is required for an `open` session. A manual pause or device interruption marks a gap on the source timeline. A `finalized` session has a sealed expected chunk count and gap list. Withdrawal can quarantine affected sessions.          |
| Upload coverage         | A finalized session can still be missing chunks. Reconcile durable receipts with the manifest, including a session that finalizes with zero chunks. The draft allows late, in-range chunks subject to the upload cutoff and current consent.                                          |
| Processing              | End the meeting before requesting a job. Complete coverage is the default path. The separate proposal for an authorized partial job requires usable, eligible input and explicit omissions. Each job freezes its input selection. The meeting stays `ended` while the job progresses. |

The draft defines session states, coverage and job states independently. There is no meeting-level `finalized` or `partially_finalized` field. Stop propagation to an offline desktop, the cutoff and partial-result replacement still need decisions. Application changes belong in the follow-up work, with matching OpenAPI, TypeScript and test updates. [ADR 005](../decisions/005-upload-coverage.md) and [OpenAPI draft](../api/openapi.yaml)

## Audio formats by stage

The reconciliation request reports a Baseline requirement for **16 kHz mono lossless chunks**. The suggested interpretation applies that format to normalized processing samples. Confirm the intended stage with the team before choosing a capture codec. If the Baseline requires lossless capture, transport or archival, that requirement must also govern the format at those earlier stages. This repository revision has no recorder, decoder or speech worker implementation.

| Stage                     | Proposed contract and open choices                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture                   | After consent, acquire the participant's own microphone at the supported device settings. A browser recorder producing audio-only WebM is a candidate. Verify container and codec support and record what was actually produced. The fixture value `audio/webm` identifies a container, with no guarantee of a sample rate, channel count or lossless encoding.                                                     |
| Upload and storage        | The draft PUT body is `application/octet-stream`. `RecordingSession.mediaType` describes the encoded recording. Keep the encoded bytes and their checksum, sequence, offset and session metadata intact in private storage. Treat each payload as part of one source session. Consecutive recorder blobs can depend on earlier initialization data, so recover a decodable stream before submitting it to a worker. |
| Internal audio processing | The proposed speech worker demuxes and decodes each eligible track, downmixes to mono and resamples to 16 kHz. Preserve the normalized samples in a lossless representation such as PCM or FLAC if intermediate chunks are needed. Preserve gap intervals and timing metadata through normalization. Decoding and re-encoding lossy input cannot recover discarded signal detail.                                   |
| Transcription input       | Pass decoded samples or a file in the selected model's required representation. Verify its sample rate, shape, dtype and time-offset behavior with fixtures before wiring the adapter. Keep each participant's source identifier and timing provenance through transcript generation.                                                                                                                               |

WebM carrying Opus is a lossy recording option. A requirement to preserve lossless samples before normalization calls for evaluating a lossless capture and storage path. Test standalone and stream-dependent payloads, truncated data, pauses and missing sequences. A partial manifest can contain chunks that are stored but cannot be decoded without earlier bytes. Establish decodability before calling that input usable. [WebM Container Guidelines](https://www.webmproject.org/docs/container/), [Opus specification](https://www.rfc-editor.org/rfc/rfc6716.html) and [MediaStream Recording](https://www.w3.org/TR/mediastream-recording/)

## Failure and privacy boundaries

- Acknowledge a chunk after durable storage and metadata commit. Identical retries reuse the receipt. Conflicting payloads are rejected. The owner sees missing sequences and reported capture gaps. Reviewers and summary readers see incomplete coverage and which inputs were affected.
- Recheck project access and relevant consent on session creation, uploads, and processing. A withdrawal stops client capture, blocks further upload and quarantines affected input. Derived-result and deletion handling are open in ADR 007.
- Audit consent, reviewer actions, processing retries and deletion events using IDs and metadata. Exclude audio bytes, tokens, transcripts and extraction text from routine logs. Restrict access to local and server-side audio and treat fixtures as sensitive if they contain real voices.
- Keep worker access scoped to its stage. Redis payloads carry references. Use polling for demo progress and record permanent failures for operator review. Track unsupported devices or low clock confidence explicitly.

See the [OpenAPI proposal](../api/openapi.yaml), [database proposal](DATABASE_DESIGN.md), and [test strategy](../TEST_STRATEGY.md).
