# Development notes

Run workspace commands from the repository root. The root development, test, and type-check commands compile the shared packages before invoking their consumers. The production build follows TypeScript project references for packages and the API, then builds the Electron main, preload, and renderer.

Use `npm run build:packages` after changing package source while a development session is running. Restart the affected app if it has loaded the previous output.

For a desktop smoke check, start `npm run dev:desktop` before the API and confirm that it displays **Backend unavailable**. Start `npm run dev:api` and click **Retry Connection**. The desktop should display **Backend connected** and the API version.

If the desktop still shows **Backend unavailable** after the API starts, open `http://127.0.0.1:3000/api/v1/health` in a browser. A response with `"status": "ok"` confirms the API is reachable at the default local address. If you configured a different API port, use that port in the URL.

Use `npm ci` when reproducing CI with the checked-in npm lockfile.

To reproduce the infrastructure smoke check, use a disposable Compose project with Docker running. Use free local PostgreSQL and Redis ports. The final command removes the smoke project's volumes.

```sh
docker compose -p tracemate-smoke -f infra/docker-compose.yml config --quiet
docker compose -p tracemate-smoke -f infra/docker-compose.yml up -d --wait --wait-timeout 90
docker compose -p tracemate-smoke -f infra/docker-compose.yml exec -T postgres sh -c 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT 1"'
docker compose -p tracemate-smoke -f infra/docker-compose.yml down --volumes
```

The health check should pass for both services and PostgreSQL should return one row with value `1`. Run the cleanup command after success or failure. If startup fails, inspect the smoke project with `docker compose -p tracemate-smoke -f infra/docker-compose.yml logs` before cleanup.
