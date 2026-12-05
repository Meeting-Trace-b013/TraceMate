# Development notes

Run workspace commands from the repository root. The root development, test, and type-check commands compile the shared packages before invoking their consumers. The production build follows TypeScript project references for packages and the API, then builds the Electron main, preload, and renderer.

Use `npm run build:packages` after changing package source while a development session is running. Restart the affected app if it has loaded the previous output.

For a desktop smoke check, start `npm run dev:desktop` before the API and confirm that it displays **Backend unavailable**. Start `npm run dev:api` and click **Retry Connection**. The desktop should display **Backend connected** and the API version.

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
