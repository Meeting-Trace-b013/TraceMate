# Development notes

Run workspace commands from the repository root. The root development, test, and type-check commands compile the shared packages before invoking their consumers. The production build follows TypeScript project references for packages and the API, then builds the Electron main, preload, and renderer.

Use `npm run build:packages` after changing package source while a development session is running. Restart the affected app if it has loaded the previous output.

For a desktop smoke check, start `npm run dev:desktop` before the API and confirm that it displays **Backend unavailable**. Start `npm run dev:api` and click **Retry Connection**. The desktop should display **Backend connected** and the API version.

The Microphone panel lists inputs and shows a live level after access is granted. Follow the [manual microphone check](../TEST_STRATEGY.md#microphone-picker-manual-check) on real hardware.

If the desktop still shows **Backend unavailable** after the API starts, open `http://127.0.0.1:3000/api/v1/health` in a browser. A response with `"status": "ok"` confirms the API is reachable at the default local address. If you configured a different API port, use that port in the URL.

Use `npm ci` when reproducing CI with the checked-in npm lockfile.

## PostgreSQL and migrations

Copy `.env.example` to the root `.env` when setting up a local database for the first time. Keep `DATABASE_URL` aligned with the host port, role, password, and database in Compose. Percent-encode URL credentials as needed. Leave the URL unset for health-only development. Treat connection URLs as secrets outside the disposable local setup.

```sh
npm run infra:up
npm run db:migrate
```

Run the migration command before starting work that needs the schema. For schema changes, edit the Drizzle declarations in `apps/api/src/db/schema.ts`, run `npm run db:generate -- --name=describe_schema_change`, and review the generated SQL. Commit the SQL and Drizzle metadata together. Apply them to a disposable database and repeat the migration command before opening the PR. Add subsequent changes as new migrations. The API starts independently of this command.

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

After signing in, create a project with `POST /api/v1/projects` and an `Idempotency-Key` header. The caller becomes the only owner. The owner adds registered accounts with `POST /api/v1/projects/{projectId}/members` and changes roles with `PUT /api/v1/projects/{projectId}/members/{userId}`. An account outside the project receives 404 for every project route. [OpenAPI](../api/openapi.yaml) and [ADR 014](../decisions/014-project-authorization.md)

Run the project tests with `npm test` for the unit tests and `npm run test:db` for the PostgreSQL suites. In PowerShell, set `$env:TEST_DATABASE_URL` as described above when PostgreSQL uses a non-default port. Docker Compose reads `.env` from the `infra` folder. Set `$env:POSTGRES_PORT` in the shell to change the published PostgreSQL port.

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

Install FFmpeg with its native FLAC decoder and make `ffmpeg` available on the API service PATH. The database integration suite generates synthetic recordings using the same executable. Create a dedicated private directory owned by the API account on a POSIX filesystem, then set `API_AUDIO_STORAGE_DIRECTORY` to its absolute path. Run the database migrations before starting the API. Without usable storage, recording routes fail with 503. Other API modules continue to run. Keep database and volume paired and keep the volume outside served directories. Use synthetic audio until the permanent deletion policy for quarantined recordings is approved. [ADR 017](../decisions/017-audio-chunk-intake.md)
