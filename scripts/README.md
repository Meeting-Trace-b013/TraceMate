# Repository scripts

Use the npm scripts in the [root package manifest](../package.json) for workspace commands.

The [CI job selection and aggregate checks](ci/) decide which GitHub Actions jobs a change needs and whether the required **TraceMate CI** check passes. The [GitHub checklist sync](../docs/development/GIT_WORKFLOW.md#sync-the-shared-task-checklist) uses `checklist/sync.mjs` in GitHub Actions and `checklist/Code.js` in Google Apps Script.

The [server deployment helpers](../docs/development/DEPLOYMENT.md) are `deploy/deploy.mjs` (the `npm run deploy:*` commands), `deploy/smoke.mjs` (live check with disposable accounts) and `deploy/verify-local.ps1` (local replacement for the CI deployment job).

The [two-laptop acceptance runners](../docs/development/TWO_LAPTOP_ACCEPTANCE.md) are under `acceptance/`. Run the platform wrapper from a clean checkout. The shared server, relay and recording verifier have separate entry points.

`dev/seed-meeting.mjs` seeds one ended meeting with synthetic tone recordings on a local development API so Finalize & process can be tried by hand ([manual steps](../docs/TEST_STRATEGY.md#processing-jobs-and-finalize-task-32)). It refuses any address that is not loopback, creates disposable accounts and prints their tokens. `--leave-unsealed` leaves the second participant's manifest unsealed, and `--leave-missing` lets that participant consent without recording anything, for [partial finalize](../docs/TEST_STRATEGY.md#partial-finalize-task-34).

`dev/fake-worker.mjs` is a development-only worker that drives a job through the private worker API with dummy checkpoints. It can fail or die at a chosen stage to test leases and reruns ([worker API](../docs/api/WORKER_API.md), [manual steps](../docs/TEST_STRATEGY.md#private-worker-api-leases-and-reruns-task-32-part-2)). It does no transcription, extraction or summary, reads no audio and is not part of any image.

`dev/tm.sh` starts the development stack and opens one desktop window per participant on a single Mac ([local testing guide](../docs/development/LOCAL_TESTING.md)).
