# Development notes

Run workspace commands from the repository root. The root development, test, and type-check commands compile the shared packages before invoking their consumers. The production build follows TypeScript project references for packages and the API, then builds the Electron main, preload, and renderer.

Use `npm run build:packages` after changing package source while a development session is running. Restart the affected app if it has loaded the previous output.

For a desktop smoke check, start `npm run dev:desktop` before the API and confirm that the sign-in footer displays **Server unavailable**. Start `npm run dev:api` and click **Check again**. The footer should display **Server reachable**.

The Microphone panel lists inputs and shows a live level after access is granted. Follow the [manual microphone check](../TEST_STRATEGY.md#microphone-picker-manual-check) on real hardware.

If the desktop still shows **Server unavailable** after the API starts, open `http://127.0.0.1:3000/api/v1/health` in a browser. A response with `"status": "ok"` confirms the API is reachable at the default local address. If you configured a different API port, use that port in the URL.

Use `npm ci` when reproducing CI with the checked-in npm lockfile.

To try a meeting with several participants on one Mac, follow [Run TraceMate on one Mac](LOCAL_TESTING.md).

## PostgreSQL and migrations

Copy `.env.example` to the root `.env` when setting up a local database for the first time. Keep `DATABASE_URL` aligned with the host port, role, password, and database in Compose. Percent-encode URL credentials as needed. Leave the URL unset for health-only development. Treat connection URLs as secrets outside the disposable local setup.

```sh
npm run infra:up
npm run db:migrate
```

Run the migration command before starting work that needs the schema. Task 3.3 added migration `0006_recorder_presence`, so an existing database needs `npm run db:migrate` before the presence route works. The desktop's presence reports log outcome classes and codes only. Set `TRACEMATE_RECORDING_DIAGNOSTICS=1` to also log each successful report. For schema changes, edit the Drizzle declarations in `apps/api/src/db/schema.ts`, run `npm run db:generate -- --name=describe_schema_change`, and review the generated SQL. Commit the SQL and Drizzle metadata together. Apply them to a disposable database and repeat the migration command before opening the PR. Add subsequent changes as new migrations. The API starts independently of this command.

To reproduce the infrastructure job, use a separate Compose project with Docker running and free loopback ports. The integration tests create and drop uniquely named databases on that disposable PostgreSQL instance. `TEST_DATABASE_URL` must point to that instance with permission to create databases. The final command removes only the isolated project's volumes.

```sh
docker compose -p tracemate-smoke -f infra/docker-compose.yml config --quiet
docker compose -p tracemate-smoke -f infra/docker-compose.yml up -d --wait --wait-timeout 90
docker compose -p tracemate-smoke -f infra/docker-compose.yml exec -T postgres sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT 1"'
TEST_DATABASE_URL=postgresql://tracemate:tracemate_local@127.0.0.1:5432/tracemate npm run test:db
docker compose -p tracemate-smoke -f infra/docker-compose.yml down --volumes
```

If you changed the Compose defaults or ports, adjust the test URL as well. In PowerShell, set the test URL with `$env:TEST_DATABASE_URL = 'postgresql://tracemate:tracemate_local@127.0.0.1:5432/tracemate'` before running the test command. Run cleanup after success or failure. The migration command limits lock waits to five seconds. If another migration holds the lock, let it finish before retrying. For other failures, check PostgreSQL access and the unapplied SQL.

## Projects and roles

After signing in, create a project with `POST /api/v1/projects` and an `Idempotency-Key` header. The caller becomes its Leader. The Leader or a Co-Leader adds registered accounts with `POST /api/v1/projects/{projectId}/members`, and the Leader changes roles with `PUT /api/v1/projects/{projectId}/members/{userId}` and removes members with `DELETE` on the same path. An account outside the project receives 404 for every project route. [OpenAPI](../api/openapi.yaml), [ADR 039](../decisions/039-project-leadership.md) and [ADR 040](../decisions/040-meeting-host-authorization.md)

Run the project tests with `npm test` for the unit tests and `npm run test:db` for the PostgreSQL suites. `test:db` runs one test file at a time (`fileParallelism: false` in `vitest.database.config.ts`) and takes about four minutes, because the suites hash passwords with bcrypt and start many disposable databases, and running them in parallel made slow tests exceed their default 5-second timeout on a small machine. In PowerShell, set `$env:TEST_DATABASE_URL` as described above when PostgreSQL uses a non-default port. Docker Compose reads `.env` from the `infra` folder. Set `$env:POSTGRES_PORT` in the shell to change the published PostgreSQL port.

## Account authentication

Start PostgreSQL, apply the migrations, and start the API. See [OpenAPI](../api/openapi.yaml) for the four account endpoints and their JSON payloads. The desktop still uses its health panel. Exercise the account endpoints with an API client and disposable credentials.

Set `JWT_SECRET` to at least 32 cryptographically random bytes encoded as base64url when managing the key yourself. A local API with a missing or invalid configured value generates a random key once and reuses it from `~/.tracemate/jwt-secret`. Set `JWT_SECRET_FILE` to relocate it to private persistent storage outside the checkout. The API requires a private file on macOS and Linux. On Windows, use a directory whose ACL limits access to the server account and authorized administrators. Preserve the key across restarts and keep it separate from client configuration, logs and version control. Use HTTPS outside loopback development. [ADR 012](../decisions/012-account-sessions.md)

### Administrator password reset

Run on the server as an administrator with access to the configured PostgreSQL database. Apply the database migrations first. The password must meet the same rules as registration. This Bash example reads it without displaying it or placing it in command history or process arguments.

```bash
IFS= read -rs -p "New account password: " new_password
printf '\n'
printf '%s\n' "$new_password" | npm run auth:reset-password -- member@example.test
unset new_password
```

On other shells, use a hidden input prompt and pipe the password as UTF-8 text to the same command. Success revokes all existing sessions for the account immediately. Verify with a disposable account by signing in twice, resetting its password, checking both earlier tokens receive `401`, and signing in with the replacement password. The [PostgreSQL suite](../../apps/api/tests/database.integration.ts) automates the command and these checks.

### Run audio chunk intake

Install FFmpeg with its native FLAC decoder and make `ffmpeg` available on the API service PATH. The database integration suite generates synthetic recordings using the same executable. Create a dedicated private directory owned by the API account on a POSIX filesystem, then set `API_AUDIO_STORAGE_DIRECTORY` to its absolute path. On Windows the API refuses the variable at startup, because the volume's privacy check needs POSIX owner and mode bits that Windows does not have: run the API in Docker there (`npm run deploy:quick` or `npm run deploy:up`), as the team does. Without the variable the API still starts on Windows and the recording routes return 503. Run the database migrations before starting the API. If storage is unconfigured, recording routes return 503. If storage is configured, the API refuses startup when the volume identity is missing after binding, differs from PostgreSQL, cannot be accessed, or has another active owner. Stop the old instance before restarting it. Use a direct or session-pooled PostgreSQL connection because the owner lock must stay with a dedicated database session. Keep the volume outside served directories. Use synthetic audio until the permanent deletion and backup policies for quarantined recordings are approved. [ADR 018](../decisions/018-audio-chunk-intake.md)

For the upgrade, stop audio intake, apply migration 0005, and start one API instance against the original volume. The first startup verifies all legacy receipts against the original files before creating the binding. Keep `.tracemate-audio-volume` with the namespace directory. If startup rejects identity or missing files, leave the database and volume intact and locate the original matching volume. Do not regenerate the marker or clear the database binding. The Task 2.6 deployment keeps this same pairing and the API-owned storage lease, and its backup and restore check the database-to-volume identity ([DEPLOYMENT](DEPLOYMENT.md)).

`API_AUDIO_UPLOAD_SLOTS` defaults to 8 and accepts 1–32. `API_AUDIO_BODY_TIMEOUT_MS` defaults to 20000 and accepts 100–120000. The defaults cover seven team members plus a spare upload slot. Each admitted request may buffer up to 2 MiB of audio. Increase the deadline for a slower tunnel before raising concurrency. A 408 or 429 is retryable with the same sequence and payload. FFmpeg keeps its independent four-decoder limit.

## Server deployment

To build desktop installers for the team, follow the [internal beta guide](INTERNAL_BETA.md). To run the API, migrations, PostgreSQL and Redis in Docker and share the API through a Cloudflare tunnel, follow the [deployment guide](DEPLOYMENT.md). `npm run deploy:smoke` checks a running server with disposable accounts. `npm run infra:up` still starts PostgreSQL and Redis only.
