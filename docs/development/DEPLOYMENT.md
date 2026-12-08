# Server deployment and remote access

Task 2.6 · [ADR 019](../decisions/019-leader-hosted-deployment.md) · FR-037, FR-038

The leader's laptop runs the server in Docker. Members install the desktop app and reach the server over HTTPS through Cloudflare Tunnel. Nothing here uses a paid cloud service.

```
Member laptops  ──HTTPS──▶  Cloudflare Tunnel  ──▶  Leader's laptop (Docker)
                                                     ├─ api (Fastify)        ← only service the tunnel reaches
                                                     ├─ postgres  (private)  volume postgres-data
                                                     ├─ redis     (private)  volume redis-data
                                                     └─ audio-data, api-secrets volumes
```

## What runs

| Service         | Purpose                                                                  | Started by                |
| --------------- | ------------------------------------------------------------------------ | ------------------------- |
| `postgres`      | Accounts, projects, meetings, consent, receipts                          | `infra:up`, `deploy:up`   |
| `redis`         | Reserved for worker queues. The API does not use it yet                  | `infra:up`, `deploy:up`   |
| `migrate`       | One-shot `node dist/db/migrate-cli.js`. The API starts only if it passes | `deploy:up`               |
| `api`           | Fastify API with FFmpeg for FLAC validation                              | `deploy:up`               |
| `tunnel-quick`  | Temporary `https://<random>.trycloudflare.com` address                   | `deploy:tunnel -- quick`  |
| `tunnel-stable` | Stable address through a named tunnel (needs a domain)                   | `deploy:tunnel -- stable` |
| Python workers  | **Not deployed.** See [Worker boundary](#worker-boundary)                | —                         |

Only `127.0.0.1` ports are published: PostgreSQL, Redis and the API (for local checks). The tunnel connects to `api:3000` on the private Docker network, so no port is opened to your network or the internet.

The server stack is its own Compose project (`tracemate-server`) with its own volumes and password file (`infra/.env.server`). Development and staging can run together after you set distinct loopback ports in the staging file. On the rehearsal Mac, staging uses API port 3217, PostgreSQL port 15479 and Redis port 16479. Use the staging checkout for deployment commands.

## First-time setup (Windows PowerShell)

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

## Temporary public tunnel for synthetic rehearsals

```powershell
npm run deploy:tunnel -- quick
npm run deploy:url
```

`deploy:url` prints an address like `https://random-words.trycloudflare.com`. Check it, then give it to members:

```powershell
npm run deploy:check -- https://random-words.trycloudflare.com
```

A member sets the address before starting the desktop app (the app accepts an HTTPS or a loopback HTTP origin only, with no path):

```powershell
$env:TRACEMATE_API_URL = "https://random-words.trycloudflare.com"
npm run dev:desktop
```

A sign-in screen field for the address is not built yet (FR-037 desktop part, follow-up).

### Limits of the temporary address

- The address changes every time `tunnel-quick` restarts, including after a laptop restart. Run `npm run deploy:url` again and send the new address to members. They restart the app with the new `TRACEMATE_API_URL`. Accounts and projects persist on the server. Use a fresh Electron profile for each hostname and sign in again. An existing profile may send a stored session token to the new server if the origin changes.
- Cloudflare gives quick tunnels no uptime guarantee. Use them for development and rehearsals.
- Do not put real participants' data behind it yet. Login rate limiting (Task 4.3) is not implemented, so the address must carry test data only until it is.

## Stable HTTPS with team-only Cloudflare Access

Use the existing `stable` Compose profile. The owner needs a Cloudflare account with a DNS zone for the domain and administrative access to Zero Trust. The Mac must stay connected and Docker Desktop must run. Keep both connectors stopped while configuring the route.

1. In Cloudflare Zero Trust, create a **self-hosted Access application** for the exact HTTPS hostname, covering every path. Add an Allow policy for the seven approved identities using your identity provider or individual email addresses. Restrict device enrollment to the same approved identities and enable **Authenticate with Cloudflare One Client** for the application so Electron can call the API without a browser login redirect. Keep the operator Mac unenrolled while it runs the anonymous startup check. Leave out Bypass, Everyone and shared service credentials. Record the Access team name and application audience (AUD).
2. Create a remotely managed Cloudflared tunnel. Publish that hostname with service **HTTP** at `api:3000`. In the route's origin settings enable **Protect with Access** and set the Access team and AUD. Verify the saved route requires Access JWT validation at the connector. Publish no other route to the API, PostgreSQL or Redis. [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) · [Identity-gated tunnel](https://developers.cloudflare.com/reference-architecture/design-guides/identity-gated-edge/)
3. Set `TUNNEL_TOKEN`, `TUNNEL_HOSTNAME` (hostname only), `TUNNEL_ACCESS_TEAM` (the organization slug) and `TUNNEL_TEAM_ONLY=1` in the staging checkout's private `infra/.env.server`. Enter the token directly into that file. Keep file permissions at 0600 on macOS and keep the token out of chat, logs and Git.
4. Run `npm run deploy:tunnel -- stable` from the staging checkout. The command stops Quick Tunnel and checks anonymous denial before and after starting the named connector. A failed post-start check stops the connector. The HTTP check verifies denial of anonymous health requests. The manually reviewed Access rules and connector AUD settings cover the full hostname.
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

The command gracefully stops the API, the stack's sole writer, before reading PostgreSQL and the ADR 018 audio volume. Schedule around meetings. The API resumes and must become healthy before the bundle is published. PostgreSQL and Redis stay up. Backups stream an encrypted PostgreSQL custom dump and an encrypted audio archive containing the volume identity and private file modes. A manifest binds the ordered ciphertext checksums. Backups only publish after both files complete, and a failed run removes its partial bundle. Use one publisher and protect access to the backup directory, including the manifest. The bundle omits the Redis queue, deployment credentials and JWT signing key. Recovery uses a fresh signing key and users sign in again.

On the Mac, copy [the LaunchAgent example](../../scripts/deploy/org.tracemate.staging-backup.plist.example) to `~/Library/LaunchAgents/org.tracemate.staging-backup.plist`. Fill in the absolute Node and staging checkout paths, backup and log locations, and the public age recipient. Use absolute paths to Docker and age via the agent's `PATH`. Under the staging host user's login:

```sh
job="$HOME/Library/LaunchAgents/org.tracemate.staging-backup.plist"
plutil -lint "$job"
launchctl bootstrap "gui/$(id -u)" "$job"
launchctl kickstart "gui/$(id -u)/org.tracemate.staging-backup"
launchctl print "gui/$(id -u)/org.tracemate.staging-backup"
```

The example schedules 02:30 in the Mac's local time. Leave the user logged in and Docker Desktop running. A powered-off or logged-out Mac can miss the window. Inspect the last exit status, the private log and the age of the newest verified bundle. Copy complete bundles to an approved off-Mac location with restricted access and protected history. Keep a separate recovery copy of the identity. This workflow leaves retention and off-Mac synchronization to the operator. Confirm disk monitoring, alerts and an approved expiration policy before storing real recordings.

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
npm run deploy:smoke -- https://random-words.trycloudflare.com
```

The check registers two disposable accounts, signs in, rejects a missing token, creates a project, confirms an outsider gets 404, confirms the sign-in and database survive, and confirms no password or token appears in the service logs. It works against the local address or the tunnel address.

## Stop and restart

```powershell
npm run deploy:status   # what is running
npm run deploy:down     # stop everything, keep all data
npm run deploy:up       # start again with the same data
```

`deploy:down` keeps the volumes. Erasing them (`npm run deploy:compose -- down -v`) deletes accounts, meetings and audio. After PostgreSQL restarts on its own, restart the API too (`npm run deploy:compose -- restart api`): the audio intake ownership lock is tied to the database connection and uploads are refused until the API reconnects ([ADR 018](../decisions/018-audio-chunk-intake.md)).

## Security decisions

- Secrets stay on the leader's machine. The database password is generated into `infra/.env.server`. The JWT key is generated once into the `api-secrets` volume and survives restarts. Provider keys for AI workers will also be server-side only. Nothing is baked into the image or committed.
- `deploy:up` refuses to start with a missing, default or weak database password. The API validates its own settings. In production it refuses to start without `DATABASE_URL` and `API_AUDIO_STORAGE_DIRECTORY`, and refuses an invalid database URL or port.
- CORS allows no browser origin. The desktop app calls the API from Electron main, which is not subject to CORS.
- Fastify does not trust `X-Forwarded-*` headers (`trustProxy` is off), so a caller cannot spoof its address, host or protocol. Behind the tunnel the logged client address is the tunnel container. Login rate limiting (Task 4.3) must read the real address from Cloudflare's header and trust it only from the tunnel network.
- Request size limits are unchanged: 4 KiB for JSON routes and 2 MiB for audio chunks, with upload slots and body timeouts ([ADR 018](../decisions/018-audio-chunk-intake.md)).
- The API container runs as the unprivileged `node` user. Audio and key volumes are private (mode 0700).
- Logs do not include the request body, headers or `DATABASE_URL`.

## Verify without GitHub Actions

When Actions is unavailable, `scripts/deploy/verify-local.ps1` runs the same checks as the CI deployment job on your own machine, plus lint, formatting, type-check, tests and build. It prints a PASS or FAIL table.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/deploy/verify-local.ps1
```

On macOS use `pwsh` instead of `powershell`. Add `-SkipCode` to run only the deployment checks. Also run `npm run test:db` ([development notes](README.md)). Record the output in the pull request as the evidence, and say that CI did not run.

## Worker boundary

Python workers are not services yet: the speech worker is a library and command-line scorer, and extraction has no code. The stack therefore starts none, and nothing here claims a worker is production-ready. When a worker is ready it joins the Compose network under a `workers` profile (a commented stub is in `infra/docker-compose.yml`) with this contract:

- It publishes no port and is never reachable through the tunnel.
- It gets only the settings it needs: the PostgreSQL and Redis addresses on the private network and its own provider keys from `infra/.env.server`. It never gets the JWT key.
- It reads audio only through the API's ADR 018 receipts and quarantine checks, and rechecks current consent before publishing. Task 2.6 adds no audio read path.
- Retries must be safe to repeat (NFR-005).
- Starting it is a separate profile, so the API and tunnel run without it.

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
| Desktop app through the tunnel: create account, sign in, create a project, role shown as owner                                                                      | Verified manually on 2026-12-07                                                 |
| Stable named tunnel                                                                                                                                                 | Externally dependent: needs a Cloudflare account and a domain                   |
| Login rate limits                                                                                                                                                   | Not built (Task 4.3)                                                            |
| Encrypted backup and isolated restore                                                                                                                               | Implemented in Task 2.6. See the restore smoke check in the test strategy.      |
| Installer and one-command startup/restart testing                                                                                                                   | Tasks 4.17 and 4.18 respectively.                                               |

## Manual check from a second device

1. Leader: run the steps above and `npm run deploy:url`.
2. Member (another network, such as a phone hotspot): open `<address>/api/v1/health` in a browser. Expect `{"status":"ok",...}` and a lock icon.
3. Member: set `TRACEMATE_API_URL`, start the desktop app, register a test account and sign in. Join no real meeting.
4. Leader: run `npm run deploy:down`, then `deploy:up` and `deploy:tunnel -- quick`. The address changes. Member: confirm the old address fails, set the new one and sign in again with the same account.
