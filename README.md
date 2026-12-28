# TraceMate

TraceMate is a graduation project for student and project teams. It is designed to help teams capture meetings, process conversations, and review the tasks, decisions, and deadlines discussed.

TM-001 provides the desktop shell, versioned API health check, shared TypeScript packages, and local infrastructure. The desktop reports whether it can reach the API and lets you retry the check.

## Architecture

- **Desktop** uses Electron, React, TypeScript, Vite and plain CSS. The renderer reaches the API only through a narrow, sender-validated preload bridge, and the main process holds the session token ([ADR 017](docs/decisions/017-desktop-sessions.md)). You register and accept the Terms, Privacy Policy and recording consent, then see your projects with your role, their meetings, members and settings. Recording consent belongs to your account and is changed in Settings → Privacy & recording ([ADR 037](docs/decisions/037-account-recording-consent.md)). In the meeting room you choose your microphone and meeting app. When the meeting's Host starts the group recording, every joined desktop whose consent the server confirms records only its own microphone, while its meeting room is open, as 16 kHz mono FLAC chunks of up to 10 seconds in a private folder, with no press ([FR-040](docs/requirements/SRS.md#fr-040), [ADR 022](docs/decisions/022-recorder-core.md)); the only participant controls are **Privacy stop** and **Record again**. Smart Mute pauses on a detected mute ([ADR 042](docs/decisions/042-default-mute-only.md)), and a recording survives a crash ([ADR 024](docs/decisions/024-recording-lifecycle.md)). Each saved chunk uploads from the main process with retry and resume after a restart ([ADR 027](docs/decisions/027-upload-queue.md)), and the recorder reports its state every five seconds. The Host, the project Leader and every Co-Leader see every member in the meeting panel ([FR-039](docs/requirements/SRS.md#fr-039)). After the meeting the Host runs Finalize & process, and members read the results, review suggestions and work on the task board. A participant can leave and rejoin a meeting, and the Leader deletes meetings and archives or deletes projects ([ADR 043](docs/decisions/043-meeting-and-project-deletion.md)).
- **Main API** uses Node.js, Fastify and TypeScript with a versioned REST API ([OpenAPI](docs/api/openapi.yaml)): accounts and agreements, account consent, projects with three roles, Leader, Co-Leader and Member ([ADR 039](docs/decisions/039-project-leadership.md)), meetings and their Host ([ADR 040](docs/decisions/040-meeting-host-authorization.md)), attendance, recorder and app presence, recording intake, processing jobs, results, review, tasks, deletion and archive, and a server-sent-events stream of change signals ([ADR 038](docs/decisions/038-realtime-events.md)).
- **Infrastructure** runs PostgreSQL and Redis in local Docker Compose. PostgreSQL stores users and revocable sessions using the pooled Drizzle connection. PostgreSQL also holds processing jobs and is the only job queue ([ADR 030](docs/decisions/030-processing-jobs.md)). The Redis service carries no jobs.
- **AI processing** runs in separate Python speech and extraction workers under `services/`, which claim jobs only through the [worker API](docs/api/WORKER_API.md). The speech worker provides the speech stage (silence removal and transcription) and the speech evaluation toolkit ([README](services/speech-worker/README.md)). The extraction worker proposes the six item types and writes the summary ([README](services/extraction-worker/README.md)).

[TraceMate — Features, November 30, 2026](docs/requirements/TraceMate-Features-2026-11-30.pdf) is the product requirements source. Each consenting desktop captures an independent 16 kHz mono FLAC track and records local state in SQLite. Smart Mute pauses on a detected mute and keeps recording, with a notice, when a check cannot tell ([ADR 042](docs/decisions/042-default-mute-only.md)); the participant's Privacy stop always holds. The design excludes a recording bot. An authorized human must approve an AI suggestion before it becomes official. [Architecture baseline](docs/architecture/overview.md) and [decisions](docs/decisions/README.md)

## Design and contracts

The two-laptop demo is a verification milestone within the full product scope. Health, accounts, projects, membership, meetings and their Host, attendance, account consent, recording upload, processing jobs, transcripts, summaries, AI review and tasks are implemented. Notifications, the dedicated dashboard, transcript playback and correction, and the audio retention tools are not built yet, and project chat is postponed to phase 2, after the graduation demo; the [OpenAPI](docs/api/openapi.yaml) marks each operation implemented or proposed.

| Start here                                                                                                                  | Use it to                                                                           |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [Demo story](docs/DEMO_STORY.md)                                                                                            | Follow the end-to-end demo and its acceptance conditions.                           |
| [System architecture](docs/architecture/SYSTEM_ARCHITECTURE.md) and [database design](docs/architecture/DATABASE_DESIGN.md) | Trace audio, ownership, evidence and review decisions across the client and server. |
| [Decision register](docs/decisions/README.md)                                                                               | Check what is accepted, proposed or deferred before implementing a policy.          |
| [OpenAPI v1](docs/api/openapi.yaml) and [contract notes](docs/api/CONTRACT_NOTES.md)                                        | Review endpoint authorization, wire fields, error handling and retry behavior.      |
| [Worker API](docs/api/WORKER_API.md)                                                                                        | Build a worker against the private job routes: lease, checkpoints, stages, errors.  |
| [Test strategy](docs/TEST_STRATEGY.md)                                                                                      | Find the two-laptop protocol and bilingual speech and extraction evaluation.        |

The [SRS](docs/requirements/SRS.md) and [traceability matrix](docs/requirements/TRACEABILITY.md) connect the demo to acceptance criteria and tests. The [graduation thesis](docs/thesis/README.md) contains the seven-chapter manuscript. See the [documentation workflow and versioning conventions](docs/DOCUMENTATION.md) for updates.

## Prerequisites

- Git
- Node.js 24.x and npm 11.x
- A graphical desktop session for launching Electron
- Xcode or Command Line Tools on macOS for building the Core Audio helper
- On Windows, the .NET Framework 4.8 C# compiler that ships with Windows 10 and 11 builds the Core Audio helper. No SDK is needed.
- Docker Engine or Docker Desktop with the Docker Compose plugin if running PostgreSQL and Redis

## Install and run

Run these commands from the repository root.

```sh
npm install
npm run dev
```

The first Electron launch downloads its platform binary if it is absent from the local cache. The API and desktop run with built-in local defaults. To run them in separate terminals, use these commands.

```sh
npm run dev:api
```

```sh
npm run dev:desktop
```

Check the backend directly.

```sh
curl http://127.0.0.1:3000/api/v1/health
```

In PowerShell, you can also use `Invoke-RestMethod http://127.0.0.1:3000/api/v1/health`. The [health endpoint reference](docs/api/health.md) documents the response.

Accounts, projects and meetings need PostgreSQL. Run `npm run infra:up` and `npm run db:migrate` before `npm run dev`. In the desktop, select **Create an account**, then use **New project**. Open **Members** to see the roster. The Leader and Co-Leaders add registered accounts; the Leader changes roles and manages speech language, summary language and vocabulary in **Settings**. Any member uses **New meeting** and becomes the meeting's Host; the current Host starts and ends it and can transfer hosting ([ADR 040](docs/decisions/040-meeting-host-authorization.md)). Recording consent belongs to the account: you agree at registration and change it in **Settings → Privacy & recording** ([ADR 037](docs/decisions/037-account-recording-consent.md)). In a live meeting, choose your meeting app and select **Join meeting**. When the Host selects **Start recording**, every joined, consenting participant's desktop records its own microphone with no press ([FR-040](docs/requirements/SRS.md#fr-040)); the Host's **Stop recording** ends the group recording. The desktop saves a FLAC chunk every 10 seconds. **Privacy stop** stops your own recording at once and holds until you select **Record again**. After an unexpected exit, reopen the meeting to see interrupted recordings and open the local folder for each saved session. The SQLite journal and FLAC files stay in `recordings/v1/` in the desktop profile across restarts. [Local storage layout](docs/architecture/DATABASE_DESIGN.md#local-sqlite-journal) The desktop remembers your sign-in across restarts only when the operating system can encrypt it. Otherwise, sign in after each launch.

### Google Meet browser extension (prototype)

Smart Mute can read your own microphone button in Google Meet through a Chrome or Edge extension. It works only for participants who choose **Google Meet** when they join.

1. Run `npm run build -w @tracemate/browser-extension`. The root `npm run build` also builds it.
2. Open `chrome://extensions` or `edge://extensions`, turn on **Developer mode**, select **Load unpacked** and choose `apps/browser-extension/dist`. The extension ID is `afjhkjapjeflbcfoeenlphbccleeloph`.
3. In TraceMate, join a live meeting with **Google Meet**, agree to recording and select **Copy pairing code**. Open the extension from the browser toolbar, paste the code and select **Pair**. TraceMate removes the code from the clipboard after one minute.
4. Join the call in that browser. While you record, **Mute checks** shows **Google Meet in the browser** with the state and button text.

The extension runs only on `https://meet.google.com/*` and sends the button state to `http://127.0.0.1:47615` and nowhere else. The token in the pairing code stays in the desktop profile (`extension-link.json`) and in the extension's local storage. This is a development prototype: it is unpacked, unsigned and verified only against a local page with Meet's structure. See [ADR 026](docs/decisions/026-browser-extension-link.md) and the [manual acceptance steps](docs/TEST_STRATEGY.md#browser-extension-task-215).

## Environment

Copy `.env.example` to `.env` in the repository root when you need to override defaults.

```sh
cp .env.example .env
```

On PowerShell, use `Copy-Item .env.example .env`. The API and local Electron launcher load the root file. Shell environment variables take precedence. Restart the affected application after changing its settings.

| Variable                          | Local default                      | Purpose                                                                                                                                    |
| --------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `API_HOST`                        | `127.0.0.1`                        | Fastify bind address                                                                                                                       |
| `API_PORT`                        | `3000`                             | Fastify listen port                                                                                                                        |
| `API_LOG_LEVEL`                   | `info`                             | Pino log level                                                                                                                             |
| `API_CORS_ORIGIN`                 | `http://127.0.0.1:5173`            | Single browser origin allowed by CORS. Set to an empty string to disable CORS. With `NODE_ENV=production`, the unset default is disabled.  |
| `DATABASE_URL`                    | Unset                              | PostgreSQL connection URL. Set it to enable a pool and run migrations. Use the Compose connection in `.env.example` for local development. |
| `JWT_SECRET`                      | Unset                              | Optional server signing secret from at least 32 cryptographically random bytes encoded as base64url.                                       |
| `JWT_SECRET_FILE`                 | `~/.tracemate/jwt-secret`          | Private persistent fallback signing key location.                                                                                          |
| `WORKER_API_TOKEN`                | Unset                              | Secret for the private worker API, at least 32 characters. Missing or shorter means the worker listener does not start. Never commit it.   |
| `WORKER_API_HOST`                 | `127.0.0.1`                        | Bind address of the private worker listener (never published).                                                                             |
| `WORKER_API_PORT`                 | `3001`                             | Port of the private worker listener. It must differ from `API_PORT`.                                                                       |
| `WORKER_API_LEASE_SECONDS`        | `60`                               | How long a worker holds a job without a heartbeat, from 15 to 600.                                                                         |
| `WORKER_API_MAX_ATTEMPTS`         | `3`                                | Attempts before a job whose lease keeps expiring fails, from 1 to 10.                                                                      |
| `WORKER_API_READ_SLOTS`           | `4`                                | Audio reads in flight at once on the worker listener, from 1 to 32. Uploads have their own slots.                                          |
| `TRACEMATE_API_URL`               | `http://127.0.0.1:3000`            | Backend origin used by Electron. Supports loopback HTTP and HTTPS.                                                                         |
| `TRACEMATE_RECORDER_CHUNK_MS`     | `10000`                            | Desktop recording chunk length in whole milliseconds, from 1000 to 25000.                                                                  |
| `TRACEMATE_RECORDING_DIAGNOSTICS` | Disabled                           | Set to `1` to log sanitized authorization check timings and outcomes in Electron main. Terminal failures are logged by default.            |
| `TRACEMATE_EXTENSION_PORT`        | `47615`                            | Loopback port for the browser extension link, from 1024 to 49151. The pairing code carries it to the extension.                            |
| `TRACEMATE_EXTENSION_IDS`         | `afjhkjapjeflbcfoeenlphbccleeloph` | Comma-separated extension IDs allowed to report. An invalid value keeps the link closed.                                                   |
| `TRACEMATE_EXTENSION_DIAGNOSTICS` | Disabled                           | Set to `1` to log the link's accepted and rejected requests with reason codes only. Start-up failures are logged by default.               |
| `POSTGRES_DB`                     | `tracemate`                        | Initial local database name                                                                                                                |
| `POSTGRES_USER`                   | `tracemate`                        | Initial local database user                                                                                                                |
| `POSTGRES_PASSWORD`               | `tracemate_local`                  | Local development password                                                                                                                 |
| `POSTGRES_PORT`                   | `5432`                             | PostgreSQL host port                                                                                                                       |
| `REDIS_PORT`                      | `6379`                             | Redis host port                                                                                                                            |

For setup, key persistence and the server administrator reset command, see the [account authentication runbook](docs/development/README.md#account-authentication).

## Docker

Start Docker, then run the following from the root. The first command waits for both containers' health checks.

```sh
npm run infra:up
npm run infra:status
```

Both services publish their ports on loopback. Use `npm run infra:down` to stop and remove the Compose containers while retaining the PostgreSQL volume. PostgreSQL applies the initial database name, user, and password when the volume is empty. Use PostgreSQL administration commands when changing credentials on an initialized volume.

With `DATABASE_URL` set in the shell or root `.env`, apply the checked-in schema with `npm run db:migrate`. Running the command again keeps previously applied migrations and rows intact. API liveness works with `DATABASE_URL` unset or PostgreSQL stopped. See the [migration and integration test instructions](docs/development/README.md#postgresql-and-migrations).

Teammates install the desktop app from the [internal beta guide](docs/development/INTERNAL_BETA.md).

See [Server deployment and remote access](docs/development/DEPLOYMENT.md) to run the API in Docker and share it through a Cloudflare tunnel (`npm run deploy:init`, `deploy:up`, `deploy:tunnel`, `deploy:url`, `deploy:down`).

## Testing and builds

```sh
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

Vitest covers API behavior, the desktop health client, account service, IPC checks, auth state and consent screen, the microphone picker, level meter, timer and permission policy, the recorder (FLAC encoder, resampler, capture, chunk storage and controls), the Smart Mute policy, detectors and browser extension link, the browser extension (Google Meet page reading on synthetic fixtures, service worker and manifest) and the OpenAPI contract. The desktop tests use fake devices and audio, so no microphone is needed. When FFmpeg is installed, the encoder tests also decode their output with it. GitHub Actions runs the same checks and builds on Linux for every pull request. It adds Windows and macOS, the PostgreSQL and Redis suite (`npm run test:db`), the Docker deployment smoke test, and the speech worker checks when the changed paths need them. The manual **CI full cross-platform** workflow runs everything on every platform. See the [test strategy](docs/TEST_STRATEGY.md) for test discovery and verification responsibilities. Build output goes to `apps/api/dist`, `apps/desktop/out`, `apps/browser-extension/dist`, and the two package `dist` directories.

After building, run `npm run start:api` to launch the compiled API. In another terminal, run `npm run start:desktop` to build and preview the desktop app in production mode.

## Repository layout

```text
apps/api/                    Fastify API, configuration, routes, and tests
apps/desktop/                Electron main, preload, React renderer, and tests
apps/browser-extension/      Chrome and Edge extension prototype for Google Meet Smart Mute
packages/contracts/          Versioned API contracts
packages/shared/             Shared TypeScript utilities
services/                    Python workers (speech stage and evaluation; extraction reserved)
infra/                       Local Docker Compose configuration
docs/                        Architecture, API, decisions, and development notes
scripts/                     Reserved for repository automation
.github/workflows/           CI
```

## Troubleshooting

| Symptom                                | Check                                                                                                                      |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Sign-in says the server is unavailable | Start PostgreSQL with `npm run infra:up`, run `npm run db:migrate`, and restart the API.                                   |
| Desktop shows **Server unavailable**   | Start the API, verify the health URL, and click **Check again**. Match `TRACEMATE_API_URL` to the API's port.              |
| API reports `EADDRINUSE`               | Release port 3000 or change both `API_PORT` and `TRACEMATE_API_URL`.                                                       |
| Vite reports a port conflict           | Release port 5173 for the desktop development server.                                                                      |
| Electron fails to download or launch   | Check network access for the first binary download and launch from a graphical desktop session.                            |
| Desktop shows **Microphone blocked**   | Allow microphone access for TraceMate (or Electron in development) in the OS privacy settings, then click **Check Again**. |
| Docker cannot connect                  | Start Docker Engine or Docker Desktop and retry. You can still run the API and Electron shell.                             |
| Compose reports a port conflict        | Choose available host ports using `POSTGRES_PORT` or `REDIS_PORT`.                                                         |

See [development notes](docs/development/README.md) for workspace build order and local verification.

## Contributing

For renderer work, use the [desktop design system](docs/design/DESIGN_SYSTEM.md), [repository skills](docs/design/SKILLS.md) and [Electron screenshot workflow](docs/design/VISUAL_VERIFICATION.md). The [baseline audit](docs/design/AUDIT.md) records the current UI and follow-up priorities.

Use a task branch and open a pull request to `dev`. See [CONTRIBUTING.md](CONTRIBUTING.md) for local checks and [the Git workflow](docs/development/GIT_WORKFLOW.md) for branch conventions, release promotion, and repository setup.
