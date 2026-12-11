# Architecture overview

## Foundation

TraceMate is an npm workspace monorepo with separate desktop and API applications. The desktop contains a sandboxed Electron renderer, a context-isolated preload, and a main process. React uses the preload's health, account, microphone-access and recorder methods. Main grants only audio-only media requests from the app renderer. [ADR 016](../decisions/016-microphone-access.md) The renderer sends 16 kHz recorder audio to main, which encodes FLAC chunks and writes them to a private local folder. [ADR 022](../decisions/022-recorder-core.md) The main process validates its caller, makes the configured HTTP request, and validates the response against the shared v1 contract.

Fastify serves health, account, project, meeting, consent, recording, recording-coverage and processing-job endpoints, logs structured request and error information, and shuts down on SIGINT or SIGTERM. Authentication verifies the bearer JWT and its current PostgreSQL session. [ADR 012](../decisions/012-account-sessions.md) Project routes add a membership and role check on every request. [ADR 014](../decisions/014-project-authorization.md) It can start independently of Docker. PostgreSQL and Redis run as separate Compose services with independent health checks. A `server` profile adds a migration step and the API image, and a tunnel profile exposes only the API over HTTPS. [ADR 019](../decisions/019-leader-hosted-deployment.md) A configured API owns a lazy Drizzle/node-postgres pool and closes it during Fastify shutdown. Schema migrations run via a separate command. [ADR 011](../decisions/011-postgresql-persistence.md)

| Component          | Intended technology                             | Delivery on `dev`                                                                                                                                                                                                                                                                                                                                      |
| ------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Desktop            | Electron, React, TypeScript, Vite and plain CSS | Implemented shell, sign-in, project and meeting screens, a join screen with consent, and the microphone picker. After a grant, Start and Stop record local 16 kHz mono FLAC chunks. Main grants only audio-only microphone requests from the app renderer. Upload, Pause and Resume are planned.                                                       |
| Main API           | Node.js, Fastify and TypeScript                 | Implemented versioned health, accounts, project membership, meeting lifecycle, attendance, consent and the latest recorder presence report (Task 3.3). Later product operations are proposed. Python FastAPI is outside the main API stack.                                                                                                            |
| Relational storage | PostgreSQL                                      | Implemented PostgreSQL storage for accounts, sessions, projects, meetings, attendance, consent and recorder presence. Disposable database tests verify migration and API behavior.                                                                                                                                                                     |
| Job coordination   | PostgreSQL job table with leases                | Decided by the leader in [ADR 030](../decisions/030-processing-jobs.md): PostgreSQL is the only job state and queue, with no Celery and no queue library. Job creation and frozen inputs are implemented (Task 3.2 part 1). The private worker API and leases are planned. The Redis Compose service remains, with a smoke check, and carries no jobs. |
| AI processing      | Separate Python speech and extraction workers   | The speech stage and evaluation toolkit exist. Pipeline integration and extraction are planned. The Features model and fallback targets guide the adapters. Their implementation and measured quality on this repository remain unverified.                                                                                                            |

```mermaid
flowchart LR
  Renderer["React renderer"] --> Preload["Electron preload"]
  Preload -->|Check health| Main["Electron main process"]
  Preload -->|Microphone access and settings| Main
  Main -->|Audio-only grant| Renderer
  Preload -->|Recorder audio and controls| Main
  Main -->|FLAC chunks| Files["Private local recordings"]
  Main -->|GET /api/v1/health| API["Fastify API"]
  Main --> Contract["Shared v1 contract"]
  API --> Contract
  Compose["Docker Compose"] --> PostgreSQL
  Compose --> Redis
```

## Approved recording design

After consent, each desktop client will record its participant's microphone and keep local recording and interruption state. Clients will upload audio chunks to the central backend. Asynchronous processing will align participant audio along the meeting timeline, produce speaker-attributed transcripts, and extract information for human review. Egyptian Arabic, English, and code-switched speech are target inputs.

The plan uses participant-side capture. Mute behavior varies by operating system and conferencing platform and requires separate feasibility testing. A custom meeting bot is outside the approved design.

## Design and verification

The [November 30 Features specification](../requirements/TraceMate-Features-2026-11-30.pdf) governs product behavior. Its FastAPI, SQLAlchemy, Pydantic, Celery and Tailwind entries are historical stack proposals. Use the Node.js/Fastify, plain CSS and PostgreSQL-coordinated Python worker baseline above (workers use a private API, not the database). Older leader-only upload and meeting-bot PoCs are historical experiments. The system design describes planned responsibilities and draft interfaces. Implementation status and verification evidence are tracked per requirement. [System design](SYSTEM_ARCHITECTURE.md), [decision register](../decisions/README.md) and [traceability matrix](../requirements/TRACEABILITY.md)
