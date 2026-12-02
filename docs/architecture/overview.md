# Architecture overview

## Foundation

TraceMate is an npm workspace monorepo with separate desktop and API applications. The desktop contains a sandboxed Electron renderer, a context-isolated preload, and a main process. React uses the preload's health method. The main process validates its caller, makes the configured HTTP request, and validates the response against the shared v1 contract.

Fastify serves `GET /api/v1/health`, logs structured request and error information, and shuts down on SIGINT or SIGTERM. It can start independently of Docker. PostgreSQL and Redis run as separate Compose services with independent health checks.

```mermaid
flowchart LR
  Renderer["React renderer"] --> Preload["Electron preload"]
  Preload -->|Check health| Main["Electron main process"]
  Main -->|GET /api/v1/health| API["Fastify API"]
  Main --> Contract["Shared v1 contract"]
  API --> Contract
  Compose["Docker Compose"] --> PostgreSQL
  Compose --> Redis
```

## Approved recording design

After consent, each desktop client will record its participant's microphone and keep local recording and interruption state. Clients will upload audio chunks to the central backend. Asynchronous processing will align participant audio along the meeting timeline, produce speaker-attributed transcripts, and extract information for human review. Egyptian Arabic, English, and code-switched speech are target inputs.

The plan uses participant-side capture. Mute behavior varies by operating system and conferencing platform and requires separate feasibility testing. A custom meeting bot is outside the approved design.

## Upcoming decisions

Database migrations, audio chunk storage, worker coordination, and dependency readiness at the API boundary are open design topics. See the [decision notes](../decisions/README.md).
