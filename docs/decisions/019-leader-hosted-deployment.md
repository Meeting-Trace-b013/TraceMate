# ADR 019 · Leader-hosted Docker deployment and Cloudflare Tunnel

**Status** Accepted for Task 2.6 (deployment foundation). The completion follow-up implements encrypted backups and protected named-tunnel startup. Live Cloudflare acceptance remains pending. [Features p. 9](../requirements/TraceMate-Features-2026-11-30.pdf#page=9), [ADR 011](011-postgresql-persistence.md), [ADR 018](018-audio-chunk-intake.md), [deployment guide](../development/DEPLOYMENT.md)

## Decision

The leader's laptop runs PostgreSQL, Redis, a one-shot migration and the Fastify API with Docker Compose. Members reach only the API, over HTTPS, through Cloudflare Tunnel. No paid cloud service is used.

- **One image, two commands.** `apps/api/Dockerfile` builds the API once. `migrate` runs `node dist/db/migrate-cli.js` and the API runs `node dist/index.js`. The API waits for `migrate` to finish successfully and for PostgreSQL and Redis to be healthy.
- **Profiles keep development unchanged.** `npm run infra:up` still starts PostgreSQL and Redis only. The base Compose file defines secure staging with `server` and `stable`. The development overlay defines `quick` on its own project and network, with separate volumes, database credentials, signing key and image tag. The development PostgreSQL and Redis services publish no host ports.
- **Persistent state.** Named volumes hold PostgreSQL, Redis (append-only), the private audio directory and the JWT key file. The audio volume keeps ADR 018's single-owner, identity-bound layout unchanged.
- **Private by default.** PostgreSQL, Redis and the API publish only on `127.0.0.1`. The tunnel reaches `api:3000` on the Docker network.
- **No trusted proxy.** `trustProxy` stays off. Forwarded headers are ignored until a rate-limiting design (Task 4.3) trusts one named header from the tunnel network only.
- **Secrets.** The database password is generated into the ignored `infra/.env.server`. The JWT key is generated into a volume. Neither is in the image or in Git.
- **Temporary versus stable.** The quick tunnel needs no account and gives a random address that changes on restart. A named tunnel with a domain on Cloudflare gives a stable address and needs a Cloudflare account and a token. Both use `cloudflare/cloudflared` pinned to a tag. The named connector uses 2026.12.0 for current Access validation behavior. The Node, PostgreSQL and Redis base images are pinned by digest (checked 2026-12-07) for reproducible builds. Refresh the digests deliberately when updating images.

## Backup and access follow-up

- The host stops the only writer, the API, before capturing a logical PostgreSQL dump and the corresponding audio volume. Readers stream through age to owner-only encrypted files. A Docker container name serializes backup runs and the bundle is published only after both streams finish and the API recovers. The Mac schedules the command with launchd. Since 2026-12-25 the job runs every hour: it retries a missed night, waits while a recording is running and warns when the newest bundle is over 36 hours old ([guide](../development/DEPLOYMENT.md#nightly-postgresql-and-audio-backups)). The private identity is separate from the published bundles and the LaunchAgent configuration.
- Verification restores into a new PostgreSQL container with networking disabled and a fresh audio volume. It checks the persisted database-to-volume identity and every receipt against the restored file, including quarantined audio. Redis and deployment secrets are outside the backup. An operator must review a cutover and reconcile withdrawal and deletion decisions before bringing a recovered database into service.
- Shared staging uses a named hostname with an exact Cloudflare Access application and connector JWT validation for that application's audience. The secure staging Compose file excludes Quick Tunnel. Its startup and shutdown commands also stop connectors left by the previous shared implementation. The nightly backup continues to target `tracemate-server`. The operator configures the authorized identities and device enrollment before starting the named tunnel. The startup helper checks anonymous denial before and after connecting. Approve the live configuration using the positive and negative controls in the deployment guide.

## Follow-up work

- Login rate limiting (Task 4.3) is absent. Real participants' data must not be exposed through a public address until it exists.
- Installer generation is Task 4.17. One-command startup and broader restart and restore testing belong to Task 4.18. Backup expiration and withdrawal handling require a policy decision.
- The desktop has no sign-in field for the server address. It reads `TRACEMATE_API_URL` (FR-037 follow-up).
- PostgreSQL and Redis restart with Docker on the server stack since 2026-12-25, as the API already did. The local development database does not.
- A PostgreSQL restart invalidates the audio ownership lock, so the API must be restarted after one. When Docker or the computer restarts, both start again and nothing more is needed. A crash of PostgreSQL alone still needs the API restart.
- Python workers are not services. A future worker joins the private network and receives provider keys from the server environment only.
