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

The server stack is its own Compose project (`tracemate-server`) with its own volumes and password file (`infra/.env.server`). It does not touch the development database that `npm run infra:up` starts. Both publish the same loopback ports, so run only one at a time: `npm run infra:down` or `npm run deploy:down` first.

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

## Remote access with a temporary tunnel (no account)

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

- The address changes every time `tunnel-quick` restarts, including after a laptop restart. Run `npm run deploy:url` again and send the new address to members. They restart the app with the new `TRACEMATE_API_URL`. Accounts, projects and sessions are unaffected because they live in the API and database, not in the address.
- Cloudflare gives quick tunnels no uptime guarantee. Use them for development and rehearsals.
- Do not put real participants' data behind it yet. Login rate limiting (Task 4.3) is not implemented, so the address must carry test data only until it is.

## Stable address (needs a Cloudflare account and a domain)

The stable address keeps the same name across restarts. It needs a free Cloudflare account and a domain whose DNS is managed in Cloudflare. Cloudflare's menu names change, so follow the current [Cloudflare Tunnel guide](https://developers.cloudflare.com/tunnel/setup/) if a label differs.

1. In the Cloudflare dashboard open **Zero Trust → Networks → Tunnels** and create a **Cloudflared** tunnel named `tracemate`.
2. Copy the tunnel token it shows. Do not share it or commit it.
3. In `infra/.env.server` set `TUNNEL_TOKEN=<token>`.
4. In the tunnel's **Public hostname** tab add `api.<your-domain>` with service **HTTP** and URL `api:3000`.
5. Start it: `npm run deploy:tunnel -- stable`.
6. Check it: `npm run deploy:check -- https://api.<your-domain>`.

Members use `https://api.<your-domain>` as `TRACEMATE_API_URL`. Stop `tunnel-quick` first if both are running. This path is documented but **not verified**: it needs credentials that the implementation environment did not have.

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
| Desktop app sign-in through the tunnel                                                                                                                              | Not verified                                                                    |
| Stable named tunnel                                                                                                                                                 | Externally dependent: needs a Cloudflare account and a domain                   |
| Login rate limits                                                                                                                                                   | Not built (Task 4.3)                                                            |
| Backups, restore and one-command launcher                                                                                                                           | Planned (Task 4.17)                                                             |

## Manual check from a second device

1. Leader: run the steps above and `npm run deploy:url`.
2. Member (another network, such as a phone hotspot): open `<address>/api/v1/health` in a browser. Expect `{"status":"ok",...}` and a lock icon.
3. Member: set `TRACEMATE_API_URL`, start the desktop app, register a test account and sign in. Join no real meeting.
4. Leader: run `npm run deploy:down`, then `deploy:up` and `deploy:tunnel -- quick`. The address changes. Member: confirm the old address fails, set the new one and sign in again with the same account.
