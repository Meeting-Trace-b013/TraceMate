# Server deployment and remote access

Task 2.6 · [ADR 019](../decisions/019-leader-hosted-deployment.md) · FR-037, FR-038

The leader's laptop runs the server in Docker. Members install the desktop app and reach the server over HTTPS through Cloudflare Tunnel. Nothing here uses a paid cloud service.

```
Member laptops  ──HTTPS──▶  Cloudflare Tunnel  ──▶  Leader's laptop (Docker)
                                                     ├─ api (Fastify)        ← only service the tunnel reaches (port 3000)
                                                     │    └─ private worker listener, port 3001, never published
                                                     ├─ postgres  (private)  volume postgres-data
                                                     ├─ redis     (private)  volume redis-data
                                                     └─ audio-data, api-secrets volumes
```

## What runs

| Service         | Purpose                                                                                                                                | Started by                |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| `postgres`      | Accounts, projects, meetings, consent, receipts                                                                                        | `infra:up`, `deploy:up`   |
| `redis`         | Kept in the stack. Jobs do not use it: PostgreSQL is the only job queue ([ADR 030](../decisions/030-processing-jobs.md))               | `infra:up`, `deploy:up`   |
| `migrate`       | One-shot `node dist/db/migrate-cli.js`. The API starts only if it passes                                                               | `deploy:up`               |
| `api`           | Fastify API with FFmpeg for FLAC validation, and the private worker listener when `WORKER_API_TOKEN` is set (port 3001, not published) | `deploy:up`               |
| `tunnel-quick`  | Temporary `https://<random>.trycloudflare.com` address                                                                                 | `deploy:quick -- tunnel`  |
| `tunnel-stable` | Stable address through a named tunnel (needs a domain)                                                                                 | `deploy:tunnel -- stable` |
| Python workers  | **Not deployed.** See [Worker boundary](#worker-boundary)                                                                              | —                         |

| Mode                     | Compose project       | Local API on the host             | Remote access                                                            |
| ------------------------ | --------------------- | --------------------------------- | ------------------------------------------------------------------------ |
| Secure staging (default) | `tracemate-server`    | Mac staging uses `127.0.0.1:3217` | Named Tunnel gated by Cloudflare Access. Loopback-only until configured. |
| Disposable development   | `tracemate-quick-dev` | `127.0.0.1:3227` by default       | Temporary Quick Tunnel, started explicitly.                              |

The modes use separate Docker networks, database credentials, PostgreSQL, Redis, audio and JWT key volumes, and API image tags. The development overlay gives its API the `quick-api` network alias and publishes no PostgreSQL or Redis ports. Secure staging retains its existing loopback PostgreSQL and Redis ports (15479 and 16479 on the Mac). The Quick Tunnel service exists only in the development overlay. Nightly backups still target the secure staging project. Keep using the dedicated staging checkout to operate the Mac deployment.

## Start secure staging (default)

1. Install and start Docker Desktop (WSL 2 backend). Check `docker version`.
2. In the repository root:

```powershell
git checkout dev
git pull
npm ci
npm run deploy:init
```

`deploy:init` creates `infra/.env.server` with a random database password. The file is ignored by Git. If a Windows PostgreSQL service already uses port 5432, open `infra/.env.server` and set `POSTGRES_PORT=5433`.

3. Start the database, Redis, migrations and API:

```powershell
npm run deploy:up
```

This builds the image, waits for PostgreSQL, applies migrations, then starts the API. It ends with the API healthy on `http://127.0.0.1:3000`. On macOS use the same commands in Terminal.

4. Check locally:

```powershell
Invoke-RestMethod http://127.0.0.1:3000/api/v1/health
```

## Development mode without a domain

Start Docker Desktop. Use Docker Compose 2.24.4 or later for the development overlay. On macOS or PowerShell, from the checkout with both modes:

```sh
npm run deploy:quick -- up
npm run deploy:quick -- tunnel
npm run deploy:quick -- url
```

`up` creates an ignored `infra/.env.quick` with a generated password, starts the isolated stack, and checks it on loopback. Keep this file with the checkout you use for development mode so its password stays aligned with its volumes. Set `API_PORT` in the file if port 3227 is occupied. `tunnel` publishes only the development API. If the URL is still being issued, rerun `url` in a few seconds. Verify HTTPS before sharing the address:

```sh
npm run deploy:check -- https://random-words.trycloudflare.com
```

Use disposable credentials and synthetic test data. The temporary address allows public access to the development API and changes when its connector restarts. A Quick Tunnel needs no domain or Cloudflare account. [Cloudflare Quick Tunnel limits](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)

`up` also starts a development worker container (`worker` in `infra/docker-compose.quick.yml`) that claims processing jobs, so a meeting finalized in the app is processed without a manual command ([speech worker README](../../services/speech-worker/README.md#run-processing-jobs-task-311)). It installs the worker packages and the Silero speech detector from the checkout at each start, which takes a minute or more. Without Silero it stops with an error. It reads provider keys from the ignored `services/speech-worker/.env`, and third-party engines also need `TM_ALLOW_PROVIDERS=1` there (use it only for recordings of team members who know about it). It publishes no port.

Run `npm run deploy:quick -- status` to see only development services. Run `npm run deploy:quick -- down` when the rehearsal ends. This closes the tunnel and stops the development stack. Its disposable volumes are kept for the next session, and secure staging continues independently.

### Connect teammates on macOS or Windows

Use the same TraceMate revision as the host. Run `npm ci` and `npm run build` once from the checkout. Substitute the HTTPS origin you were given. Use a separate Electron profile per hostname so switching servers keeps existing session tokens in their original profile. For secure staging, connect the enrolled Cloudflare One Client first.

**macOS**

```sh
./node_modules/.bin/install-electron
export TRACEMATE_API_URL=https://random-words.trycloudflare.com
profile="$HOME/Library/Application Support/TraceMate Remote/${TRACEMATE_API_URL#https://}"
mkdir -p -m 700 "$profile"
env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  ./apps/desktop "--user-data-dir=$profile"
```

**Windows PowerShell**

```powershell
.\node_modules\.bin\install-electron.cmd
$env:TRACEMATE_API_URL = 'https://random-words.trycloudflare.com'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$profile = Join-Path $env:LOCALAPPDATA "TraceMate Remote\$(([uri]$env:TRACEMATE_API_URL).Host)"
New-Item -ItemType Directory -Force -Path $profile | Out-Null
.\node_modules\electron\dist\electron.exe .\apps\desktop "--user-data-dir=$profile"
```

Register a disposable account in the development app. For a shared project, give its owner the test account email so they can add it on the same server. Sign in again with a fresh profile after a Quick Tunnel hostname change.

## Stable HTTPS with team-only Cloudflare Access

Use the existing `stable` Compose profile. The owner needs a Cloudflare account with a DNS zone for the domain and administrative access to Zero Trust. The Mac must stay connected and Docker Desktop must run. Keep the secure staging connector stopped while configuring the route.

1. In Cloudflare Zero Trust, create a **self-hosted Access application** for the exact HTTPS hostname, covering every path. Add an Allow policy for the seven approved identities using your identity provider or individual email addresses. Restrict device enrollment to the same approved identities and enable **Authenticate with Cloudflare One Client** for the application so Electron can call the API without a browser login redirect. Keep the operator Mac unenrolled while it runs the anonymous startup check. Leave out Bypass, Everyone and shared service credentials. Record the Access team name and application audience (AUD).
2. Create a remotely managed Cloudflared tunnel. Publish that hostname with service **HTTP** at `api:3000`. In the route's origin settings enable **Protect with Access** and set the Access team and AUD. Verify the saved route requires Access JWT validation at the connector. Publish no other route to the API, PostgreSQL or Redis. [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) · [Identity-gated tunnel](https://developers.cloudflare.com/reference-architecture/design-guides/identity-gated-edge/)
3. Set `TUNNEL_TOKEN`, `TUNNEL_HOSTNAME` (hostname only), and `TUNNEL_ACCESS_TEAM` (the organization slug) in the staging checkout's private `infra/.env.server`. Enter the token directly into that file. Keep file permissions at 0600 on macOS and keep the token out of chat, logs and Git.
4. Run `npm run deploy:tunnel -- stable` from the staging checkout. The command checks anonymous denial before and after starting the named connector. A failed post-start check stops the connector. The HTTP check verifies denial of anonymous health requests. The manually reviewed Access rules and connector AUD settings cover the full hostname.
5. From an unenrolled connection, request `/api/v1/health` and `/api/v1/auth/accounts`; verify Access denies the API or redirects to the configured Access team login. An HTTPS health response from TraceMate is a failed acceptance check. From an enrolled laptop using an unapproved identity, verify that Access denies it. From approved Windows and macOS laptops, connect Cloudflare One Client and set `TRACEMATE_API_URL=https://<hostname>` with a new Electron profile. Verify HTTPS health, disposable TraceMate sign-in and project access. Confirm `deploy:status` shows only the named tunnel. Check the same hostname after a connector restart.

If a denial check fails, stop the named connector with `npm run deploy:compose -- stop tunnel-stable`, correct Access and repeat. The host can still check the local API. Use of real participant data requires successful Access acceptance, Task 4.3 authentication limits, origin-bound desktop sessions, and approved withdrawal, retention and backup deletion behavior. Cloudflare Access controls who can reach staging. TraceMate still authenticates each account and enforces project membership.

## Nightly PostgreSQL and audio backups

The host backup command uses Docker and [age](https://age-encryption.org/). Install age on the Mac with `brew install age`. CI uses an isolated Linux Docker runner. Native Windows scheduling is outside this workflow. Use absolute paths in a private directory outside Git.

```sh
umask 077
mkdir -p "$HOME/Library/Application Support/TraceMate Backup Key"
identity="$HOME/Library/Application Support/TraceMate Backup Key/staging.age-key"
age-keygen -o "$identity"
export TRACEMATE_BACKUP_RECIPIENT="$(age-keygen -y "$identity")"
backups="$HOME/Library/Application Support/TraceMate Staging/Backups"
node scripts/deploy/backup.mjs create "$backups"
```

Generate an identity once. Keep the private key in approved recovery storage separately from the backup copies. The scheduled job uses its public recipient only. age 1.4 defaults to post-quantum recipients, which need age 1.4 or later for recovery. Use a trusted recovery host and a private identity file. The backup directory must be user-owned and private.

The command gracefully stops the API, the stack's sole writer, before reading PostgreSQL and the ADR 018 audio volume. Schedule around meetings. The API resumes and must become healthy before the bundle is published. PostgreSQL and Redis stay up. Backups stream an encrypted PostgreSQL custom dump and an encrypted audio archive containing the volume identity and private file modes. A manifest binds the ordered ciphertext checksums. Backups only publish after both files complete, and a failed run removes its partial bundle. Use one publisher and protect access to the backup directory, including the manifest. The bundle omits Redis, which holds no data, and the deployment credentials and JWT signing key. Recovery uses a fresh signing key and users sign in again.

On the Mac, copy [the LaunchAgent example](../../scripts/deploy/org.tracemate.staging-backup.plist.example) to `~/Library/LaunchAgents/org.tracemate.staging-backup.plist`. Fill in the absolute Node and staging checkout paths, backup and log locations, and the public age recipient. Use absolute paths to Docker and age via the agent's `PATH`. Under the staging host user's login:

```sh
job="$HOME/Library/LaunchAgents/org.tracemate.staging-backup.plist"
plutil -lint "$job"
launchctl bootstrap "gui/$(id -u)" "$job"
launchctl kickstart "gui/$(id -u)/org.tracemate.staging-backup"
launchctl print "gui/$(id -u)/org.tracemate.staging-backup"
```

The example runs `backup.mjs scheduled` every hour at half past. It makes one backup per night, from 02:30 in the Mac's local time, and exits at once when that night's backup exists. A backup missed because the Mac was off, logged out or without Docker is retried every hour until it succeeds, so it can run during the day. Because a backup stops the API for a short time, the job waits another hour when audio arrived, or a group recording started, in the last 15 minutes. An older recording window does not count, since a meeting nobody ended keeps one open. `backup.mjs create` still backs up at once without this check.

When the newest bundle is more than 36 hours old, or there is none, the job writes a `WARNING` line to the error log and shows a macOS notification, about once a day. It cannot warn while the Mac is off or logged out. Leave the user logged in and Docker Desktop running. Copy complete bundles to an approved off-Mac location with restricted access and protected history. Keep a separate recovery copy of the identity. This workflow leaves retention and off-Mac synchronization to the operator. Confirm disk monitoring, alerts and an approved expiration policy before storing real recordings.

If the Mac loses power or the backup process is forcibly killed while the API is down, confirm the job has stopped, inspect and remove its unique `tracemate-server-backup` container if it remains, and run `npm run deploy:compose -- start api`. Ignore `.pending-*` directories left by abrupt termination. Resume nightly backups only after the API is healthy.

## Verify a restore in isolation

Pass a specific completed backup folder and the private recovery identity:

```sh
node scripts/deploy/backup.mjs verify "/absolute/path/to/Backups/backup-TIMESTAMP-ID" "$identity"
```

The command checks both ciphertext hashes, decrypts into a fresh PostgreSQL 17 instance and a fresh audio volume, and verifies the schema, database-to-volume identity, audio file privacy, and size and SHA-256 for every database receipt, including quarantined audio. Its PostgreSQL container has no network or published ports. The default cleans up the temporary container and volumes. For recovery investigation, add `--keep` to retain a verified result. The command prints its generated names. Inspect it with `docker exec` and remove only those named drill resources when finished. Never point the tunnel at a drill. Bringing a restore into service requires a separately reviewed cutover and replay of applicable deletion or withdrawal decisions. The current policy and evidence use synthetic data only.

## Check that it works

```powershell
npm run deploy:smoke
# From an authorized client after named-host acceptance
npm run deploy:smoke -- https://staging.your-domain.example
```

The staging smoke check registers two disposable accounts, signs in, rejects a missing token, creates a project, confirms an outsider gets 404 and checks for passwords and tokens in service logs. Use the staging loopback address or an authorized named-tunnel connection. The CI job also runs the account smoke against the disposable stack on its own loopback port.

## Stop and restart secure staging

```powershell
npm run deploy:status   # what is running
npm run deploy:down     # stop everything, keep all data
npm run deploy:up       # start again with the same data
```

PostgreSQL, Redis and the API restart by themselves after a crash and when Docker starts (`infra/docker-compose.server.yml`, for this stack only). They stay stopped after `deploy:down`. Turn on **Start Docker Desktop when you sign in to your computer** in Docker Desktop, or they wait until someone opens it.

`deploy:down` keeps the volumes. Erasing them (`npm run deploy:compose -- down -v`) deletes accounts, meetings and audio. When only PostgreSQL restarts and the API keeps running, restart the API too (`npm run deploy:compose -- restart api`): the audio intake ownership lock is tied to the database connection and uploads are refused until the API reconnects ([ADR 018](../decisions/018-audio-chunk-intake.md)).

## Security decisions

- Secrets stay on the leader's machine. The database password is generated into `infra/.env.server`. The JWT key is generated once into the `api-secrets` volume and survives restarts. Provider keys for AI workers will also be server-side only. Nothing is baked into the image or committed.
- `deploy:up` refuses to start with a missing, default or weak database password. The API validates its own settings. In production it refuses to start without `DATABASE_URL` and `API_AUDIO_STORAGE_DIRECTORY`, and refuses an invalid database URL or port.
- CORS allows no browser origin. The desktop app calls the API from Electron main, which is not subject to CORS.
- Fastify does not trust `X-Forwarded-*` headers (`trustProxy` is off), so a caller cannot spoof its address, host or protocol. Behind the tunnel the logged client address is the tunnel container. Login rate limiting (Task 4.3) must read the real address from Cloudflare's header and trust it only from the tunnel network.
- Request size limits are unchanged: 4 KiB for JSON routes and 2 MiB for audio chunks, with upload slots and body timeouts ([ADR 018](../decisions/018-audio-chunk-intake.md)).
- The API container runs as the unprivileged `node` user. Audio and key volumes are private (mode 0700).
- Logs do not include the request body, headers or `DATABASE_URL`.

## Verify without GitHub Actions

When Actions is unavailable, run `scripts/deploy/verify-local.ps1` on a disposable Docker host for the original server smoke and restart checks, plus lint, formatting, type-check, tests and build. Follow the development and isolated restore checks in this guide for the newer coverage. It prints a PASS or FAIL table.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy/verify-local.ps1
```

On macOS use `pwsh` instead of `powershell`. Add `-SkipCode` to run only the deployment checks. Also run `npm run test:db` ([development notes](README.md)). Record the output in the pull request as the evidence, and say that CI did not run.

Task 2.23 provides [local runners for macOS and Windows](TWO_LAPTOP_ACCEPTANCE.md#local-automated-runs) that use separate disposable Docker projects for the database, deployment and recording checks. The shared meeting server has its own lifetime and data.

## Worker boundary

The speech and extraction workers run as standalone Python packages and command-line tools. The secure staging stack starts the API and its storage dependencies. The development Quick Tunnel overlay (`infra/docker-compose.quick.yml`) already runs a development worker that claims jobs through the private worker API (Task 3.11). A future staging worker service joins the Compose network under a `workers` profile (a commented stub is in `infra/docker-compose.yml`) with this contract:

- It publishes no port and is never reachable through the tunnel.
- It gets only the settings it needs: the address of the API's private worker listener (`http://api:3001` on the Compose network), the worker token and its own provider keys, all from `infra/.env.server`. It never gets the JWT key, a PostgreSQL or Redis address, or the audio volume. The route contract is [WORKER_API.md](../api/WORKER_API.md) ([ADR 030](../decisions/030-processing-jobs.md)).
- It reads audio only through the API's checked audio route, one chunk at a time (`GET /internal/v1/processing/jobs/{jobId}/audio/{sessionId}/{sequence}`, Task 3.2 part 3). The API checks the lease, the frozen inputs and the session's quarantine state, then the stored length and SHA-256, and checks the quarantine again just before the first byte. Since FEAT-03 it does not ask for current consent ([ADR 037](../decisions/037-account-recording-consent.md)), and the publishing routes withhold only lines of quarantined sessions. The public API has no audio read route, and a worker never mounts the audio volume.
- It keeps audio only in a **private scratch directory** (mode `0700`, owned by the worker's user, not a shared temporary folder) while the job runs, deletes it when the job ends and clears it at start-up. A container that runs a worker should give that directory its own writable path (a `tmpfs` or a container-local folder that is not a volume, so no backup, image layer or host mount ever holds participant audio). Nothing in this repository enforces the rule for a real worker yet.
- Retries must be safe to repeat (NFR-005).
- Starting it is a separate profile, so the API and tunnel run without it.

### The private worker listener and its token

- **Not published, not tunnelled.** The api service runs a second listener (port 3001) in the same process as the public one. Compose lists only port 3000 under `ports`, so Docker never publishes 3001 to the host, and both tunnel services point at `api:3000`. **Never add 3001 to `ports` and never route a tunnel to it.** The API binds `0.0.0.0` inside its container so that other containers on the Compose network can reach it (a container's loopback is not reachable from them). Those containers still need the token. Outside Docker the host defaults to `127.0.0.1`.
- **The token.** `WORKER_API_TOKEN` must have at least 32 characters. Below that, or empty, the worker listener does not start and its routes do not exist, while the public API runs normally (the log says so, never with the value). `npm run deploy:init` writes a random one into the ignored `infra/.env.server` next to the database password. `npm run deploy:up` adds one to an older `infra/.env.server`, and `npm run deploy:quick -- up` does the same for `infra/.env.quick`. They only fill in a missing or empty value: **they never regenerate or overwrite an existing token, the database password or a tunnel setting**, so running them again is safe. The two stacks have separate tokens. The token appears in the api container's environment, like the database password, so keep Docker access to trusted users. `npm run deploy:smoke` checks that it does not appear in the service logs.
- **Rotating it.** Delete the `WORKER_API_TOKEN=` value in the env file, run `npm run deploy:up` (or `deploy:quick -- up`) and give the new value to every worker. Do not paste it into a chat, issue or log.
- **Other settings.** `WORKER_API_LEASE_SECONDS` (60), `WORKER_API_MAX_ATTEMPTS` (3) and `WORKER_API_READ_SLOTS` (4, the audio reads in flight, separate from the upload slots) may be set in the env file and pass through Compose.

## Verification status

Evidence below was produced on 2026-12-07 on the team leader's Windows laptop with Docker Desktop, and on Linux in Docker for the database suites. GitHub Actions could not run for the pull request (usage limit), so the CI job is implemented but its result is not part of this evidence.

| Behavior                                                                                                                                                            | Status                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Lint, formatting, type-check, build and unit tests                                                                                                                  | Verified locally (`verify-local.ps1`)                                           |
| Image build, migrations before the API, API health, accounts, protected routes, project isolation, no secrets in logs                                               | Verified locally (`verify-local.ps1`, `deploy:smoke`)                           |
| API restart, `down` then `up` with data and JWT key kept, Redis down, PostgreSQL down then API restart, graceful stop (exit code 0), invalid `DATABASE_URL` refused | Verified locally (`verify-local.ps1`)                                           |
| Temporary tunnel over HTTPS, reached from a phone on mobile data, full smoke test through the tunnel, new address after restart                                     | Verified manually                                                               |
| Tasks 2.1–2.5 database suites (87 tests)                                                                                                                            | Verified on Linux in Docker. Windows cannot run the audio tests (POSIX storage) |
| `Server deployment (Docker)` CI job                                                                                                                                 | Implemented. Not run (Actions limit)                                            |
| Desktop app through the tunnel: create account, sign in, create a project, role shown as owner (now Leader, [ADR 039](../decisions/039-project-leadership.md))      | Verified manually on 2026-12-07                                                 |
| Stable named tunnel                                                                                                                                                 | Externally dependent: needs a Cloudflare account and a domain                   |
| Login rate limits                                                                                                                                                   | Not built (Task 4.3)                                                            |
| Encrypted backup and isolated restore                                                                                                                               | Implemented in Task 2.6. See the restore smoke check in the test strategy.      |
| Installer and one-command startup/restart testing                                                                                                                   | Tasks 4.17 and 4.18 respectively.                                               |

## Manual development check from a second device

1. Start development mode and share the HTTPS URL from `npm run deploy:quick -- url`.
2. From another network, open its `/api/v1/health` endpoint. Expect a valid TLS connection and `status: ok`.
3. Launch the desktop using a profile for that hostname, register a disposable account and sign in.
4. Run `npm run deploy:quick -- down` and confirm the old URL stops reaching TraceMate. Restart the development stack and tunnel, then sign in at the new hostname.
5. Confirm the secure staging API status and its existing volumes are unaffected.
