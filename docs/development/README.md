# Development notes

Run workspace commands from the repository root. The root development, test, and type-check commands compile the shared packages before invoking their consumers. The production build follows TypeScript project references for packages and the API, then builds the Electron main, preload, and renderer.

Use `npm run build:packages` after changing package source while a development session is running. Restart the affected app if it has loaded the previous output.

For a desktop smoke check, start `npm run dev:desktop` before the API and confirm that it displays **Backend unavailable**. Start `npm run dev:api` and click **Retry Connection**. The desktop should display **Backend connected** and the API version.

Use `npm ci` when reproducing CI with the checked-in npm lockfile.
