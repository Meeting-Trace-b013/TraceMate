# Worker API

The private contract between the TraceMate API and the Python workers that run processing jobs. It is **not** part of the public [OpenAPI](openapi.yaml): no desktop app, browser or project member can reach it. Decisions and reasons: [ADR 030](../decisions/030-processing-jobs.md).

**Status.** Implemented in Task 3.2, part 2, and tested with the development fake worker ([`scripts/dev/fake-worker.mjs`](../../scripts/dev/fake-worker.mjs)) and automated tests ([evidence](../TEST_STRATEGY.md#private-worker-api-leases-and-reruns-task-32-part-2)). **No real worker has run against it yet.** The checked audio read route is part 3 and is not here: until it lands a worker can read the frozen manifest but not the audio.

## What a worker may and may not touch

- A worker talks **only** to this API. It never opens a connection to PostgreSQL or Redis and never mounts the audio volume ([ADR 030](../decisions/030-processing-jobs.md), D2 and D4).
- PostgreSQL is the queue. A worker polls `POST /claims`. There is no Redis job, Celery task or message to subscribe to.
- The API process serves this contract on a **second listener** in the same process. It is bound to `127.0.0.1` in development and is never published to the host or routed through a tunnel. No worker route exists on the public port, and no public route exists here.
- A worker needs three things: the API's worker address, the worker token, and its own provider keys. It never gets the JWT signing key or a database address.

## Settings (API side)

| Variable                   | Default     | Meaning                                                                                                                             |
| -------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `WORKER_API_TOKEN`         | none        | Shared secret. **At least 32 characters.** Missing or shorter means the worker listener does not start and its routes do not exist. |
| `WORKER_API_HOST`          | `127.0.0.1` | Bind address. The Compose api service sets `0.0.0.0` inside its container and publishes no host port.                               |
| `WORKER_API_PORT`          | `3001`      | Listener port. It must differ from `API_PORT`.                                                                                      |
| `WORKER_API_LEASE_SECONDS` | `60`        | Lease length, 15 to 600.                                                                                                            |
| `WORKER_API_MAX_ATTEMPTS`  | `3`         | Attempts before a job whose lease keeps expiring fails, 1 to 10.                                                                    |

The sweep period (15 s) is a constant, not a setting. `npm run deploy:init` and `npm run deploy:up` generate the token into the ignored `infra/.env.server` (and `infra/.env.quick`) and never change one that is set. Give it to the worker through its environment. Never write it in code, a log, an issue or a chat.

## Authentication

Every request carries `Authorization: Bearer <WORKER_API_TOKEN>`. The API compares it in constant time. A missing or wrong token gets `401 worker_unauthorized` with `WWW-Authenticate: Bearer`. A user's access token is **not** a worker token and is refused here. The worker token is refused on the public port.

All routes live under `/internal/v1/processing`. Responses carry `Cache-Control: no-store`. Send a JSON body with `Content-Type: application/json` on every POST and PUT. A call that has nothing to say (a heartbeat) sends `{}`. A request with another content type, including the form type some HTTP clients add to an empty POST, is `415 invalid_input`. The Python `requests` library adds no content type to a POST without a body, so it is not affected.

## The lease

A worker takes a job with `POST /claims`. The claim gives it a **lease**: the right to write to that job until `leaseExpiresAt`. Every later call must prove the lease:

| Header            | Value                                                                    |
| ----------------- | ------------------------------------------------------------------------ |
| `X-Worker-Id`     | The `workerId` used in the claim.                                        |
| `X-Fencing-Token` | The `fencingToken` the claim returned. Every claim of the job raises it. |

The API accepts a call only when all of these hold: the job exists, it is not finished, the worker ID matches, the fencing token is the current one, and the lease has not ended. Anything else is `409 lease_lost`. **On `lease_lost`, stop work on that job, throw away local results and claim again.** Another worker (or the same one, with a newer token) owns it.

- **Heartbeat.** `POST /jobs/{jobId}/heartbeat` extends the lease to now plus `leaseSeconds`. Send it every `heartbeatSeconds` (a third of the lease, 20 s by default) from a **background thread**, because a stage can run for minutes. Every accepted write (start, progress, checkpoint, complete) also extends the lease.
- **Expiry.** A lease that ends without a heartbeat is the only thing that returns a job to the queue (below). A worker that was only slow, and then writes, is refused with `lease_lost`.
- **One job per worker ID.** A worker ID holds one job at a time. If the same ID claims again while its lease is live it receives the same job and token again, so a lost claim response cannot strand a job. Use an ID that is unique per process, for example a UUID made at startup. Two processes with one ID would share one lease.
- **Clocks.** The API alone decides when a lease ends. A worker never compares clock times; it uses `heartbeatSeconds`.

## Routes

`{jobId}` is a UUID. A bad ID or a missing lease header is `400 invalid_input`. An unknown job is `404 processing_job_not_found`.

| Route                                         | Purpose                                                                                        |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `POST /claims`                                | Take the oldest queued job. Body `{"workerId": "..."}`. `200` with the job, or `204` for none. |
| `POST /jobs/{jobId}/heartbeat`                | Extend the lease.                                                                              |
| `GET /jobs/{jobId}/manifest`                  | The frozen inputs and their timing. No audio bytes and no file path.                           |
| `GET /jobs/{jobId}/checkpoints`               | Saved checkpoints, to resume a stage that was interrupted.                                     |
| `POST /jobs/{jobId}/stages/{stage}/start`     | Begin a stage. The status becomes the stage name.                                              |
| `POST /jobs/{jobId}/stages/{stage}/progress`  | Optional `{"fraction": 0..1}` of the running stage.                                            |
| `PUT /jobs/{jobId}/stages/{stage}/checkpoint` | Save `{"data": <any JSON>}` for the running stage. Replaces the earlier one.                   |
| `POST /jobs/{jobId}/stages/{stage}/complete`  | Finish a stage. Optional `{"checkpoint": <any JSON>}` is saved with it.                        |
| `POST /jobs/{jobId}/fail`                     | Report a failure: `{"stage", "code", "message"}`. Terminal.                                    |
| `POST /jobs/{jobId}/complete`                 | Finish the job after all six stages. Terminal.                                                 |

`{stage}` is one of `preparing`, `transcribing`, `synchronizing`, `extracting`, `summarizing`, `validating`.

### Claim

```http
POST /internal/v1/processing/claims
{"workerId": "speech-3f9a1c"}
```

A `200` answers with the **job view**. Every state-changing route returns the same view, except that only the claim adds `workerId` and `rerunMode`:

```json
{
  "jobId": "…",
  "workerId": "speech-3f9a1c",
  "status": "queued",
  "currentStage": null,
  "completedStages": ["preparing"],
  "nextStage": "transcribing",
  "progressPercent": 5,
  "attempt": 2,
  "fencingToken": 4,
  "leaseExpiresAt": "2026-12-20T18:01:00.000Z",
  "leaseSeconds": 60,
  "heartbeatSeconds": 20,
  "rerunMode": "resume_from_checkpoint"
}
```

`nextStage` is where to start. It is `null` when every stage is already complete: go straight to `/complete`. `rerunMode` is `null` for a first job. `attempt` counts claims: a job whose worker died is claimed again with the next number. The worker never sees a participant name, a project name or an email.

### Manifest

`GET /jobs/{jobId}/manifest` returns what Finalize froze. Later uploads never change it.

```json
{
  "jobId": "…",
  "meetingId": "…",
  "inputCoverage": "complete",
  "sessions": [
    {
      "sessionId": "…",
      "participantId": "…",
      "startedAt": "2026-12-20T17:00:00.000Z",
      "clockUncertaintyMs": 40,
      "expectedChunkCount": 3,
      "captureGaps": [
        { "startOffsetMs": 100, "endOffsetMs": 200, "kind": "paused" }
      ],
      "clockSamples": []
    }
  ],
  "chunks": [
    {
      "sessionId": "…",
      "sequence": 0,
      "startOffsetMs": 0,
      "durationMs": 10000,
      "byteLength": 1000,
      "sha256": "…"
    }
  ]
}
```

`participantId` is the identity every transcript segment must keep. Timing is the session start plus a chunk's `startOffsetMs`, with `clockUncertaintyMs` as the error bar. A capture gap is a stretch with no audio (a pause or an interruption), not an error. The audio of a chunk is read through the checked audio route (part 3). Its `sha256` and `byteLength` are what the worker must verify.

### Stage calls

A stage runs in this order: `start`, any number of `progress` and `checkpoint` calls, then `complete`.

- `start` is accepted only for the **next** stage, the first one not complete. Skipping ahead is `409 stage_out_of_order`. A finished stage is `409 stage_already_completed`. Repeating `start` for the running stage is harmless.
- `progress` is optional. `fraction` is how far through the running stage the worker is, `0` to `1`. Leave it out for a stage with no measure.
- `checkpoint` stores opaque JSON that a later attempt can read back from `/checkpoints`. The API never inspects it. One checkpoint holds **at most 128 KiB of JSON text** (`413 checkpoint_too_large`). All of a job's checkpoints share about 1 MiB of database storage, which can be less than six full checkpoints. Store references and small state (window indexes, hashes), **never audio or transcript text in bulk**. A checkpoint cannot be changed after its stage completes (`409 stage_already_completed`).
- `complete` marks the stage done. The status stays at the stage name until the next `start`.

### Progress

`progressPercent` is the same number every project member sees. It is the finished weight plus the measured part of the running stage, and it **never decreases** during a job, whatever order calls arrive in. It reaches 100 only when the job succeeds (until then the most it shows is 99).

| Stage           | Weight |
| --------------- | -----: |
| `preparing`     |      5 |
| `transcribing`  |     45 |
| `synchronizing` |     10 |
| `extracting`    |     25 |
| `summarizing`   |     10 |
| `validating`    |      5 |

### Failing and completing

`POST /fail` takes `stage` (one of the six), `code` (lower case, digits and `_`, starting with a letter, at most 64 characters) and `message` (1 to 500 characters). The code and message become the public `failure` that every project member reads. **Write them for a student, and put no transcript text, participant name, key or path in them.** A failure is **terminal**.

`POST /complete` is accepted only when all six stages are complete. It finishes the job with progress 100.

## State machine

```text
            claim            start (next stage)
  queued ───────────► queued ───────────────────► preparing ─► transcribing ─► synchronizing
    ▲        (lease)                                                               │
    │                                                                              ▼
    │  lease expired,                                          validating ◄─ summarizing ◄─ extracting
    │  attempts left                                                │
    └──────────────── (any running or claimed state)                 ▼  complete
                                                                succeeded

  any running or claimed state ── fail ──────────────────────────► failed
  any running or claimed state ── lease expired, last attempt ────► failed (max_attempts_exceeded)
  cancelled is reserved. Nothing sets it today.
```

`succeeded`, `failed` and `cancelled` are final: no worker call changes them. A claimed job still reads `queued` until its first `start`.

## Failure and lease expiry are different

| Event                                                   | Result                                                                                                                      |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| The worker calls `/fail`                                | The job is `failed` **now** and **never retries on its own**. A project owner or leader decides what to do (reruns, below). |
| The lease expires with attempts left                    | The job returns to `queued` keeping its progress, finished stages and checkpoints. The next claim is the next attempt.      |
| The lease expires on the last attempt (`attempt` = max) | The job is `failed` with code `max_attempts_exceeded` at the stage that was running.                                        |

Only lease expiry requeues. A bug a worker can detect belongs in `/fail`. A crash or a lost network cannot be reported, so it is covered by the lease. The API finds expired leases when a worker claims and in a sweep every 15 seconds. The sweep is safe to run in several API processes at once.

## Reruns

A project owner or leader can start a rerun of a **finished** job. A rerun is a **new job** with its own ID that copies the frozen inputs. A worker claims it like any job and learns what to do from `completedStages`, `nextStage` and `rerunMode`:

| Mode                     | Starts at             | Reuses                                |
| ------------------------ | --------------------- | ------------------------------------- |
| `resume_from_checkpoint` | The stage that failed | Checkpoints of the stages before it   |
| `from_start`             | `preparing`           | Nothing                               |
| `analysis_only`          | `extracting`          | The transcript stages and checkpoints |

Read `/checkpoints` to get what the earlier job saved. Rules for the project side are in the [contract notes](CONTRACT_NOTES.md#processing-jobs-and-finalize).

## Withdrawal during a job

A participant can withdraw consent while a job runs. The job **never** fails or blocks because of that. Text and items already derived stay. The withdrawn participant's audio is quarantined at once and must never be read again: the audio route (part 3) answers `409 consent_withdrawn` for it, and the worker continues without that participant's remaining audio. The API records who withdrew in an internal column and **does not** show it to workers or members. A worker must not guess or log who withdrew.

## Errors

Every error is `{ "error", "message", "code" }`.

| Status | `code`                                                                                    | Meaning and what to do                                                                                     |
| -----: | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
|    400 | `invalid_input`                                                                           | A bad ID, stage, body or missing lease header. Fix the request.                                            |
|    401 | `worker_unauthorized`                                                                     | No valid worker token.                                                                                     |
|    404 | `processing_job_not_found`, `not_found`                                                   | An unknown job, or a route that does not exist.                                                            |
|    409 | `lease_lost`                                                                              | You no longer hold the job. Stop, discard, claim again.                                                    |
|    409 | `job_finished`                                                                            | The job is final. Nothing more to write.                                                                   |
|    409 | `stage_out_of_order`, `stage_already_completed`, `stage_not_running`, `stages_incomplete` | The call does not fit the stage order. Reread the job view.                                                |
|    413 | `checkpoint_too_large`, `payload_too_large`                                               | The checkpoint or body is too big.                                                                         |
|    503 | `processing_unavailable`                                                                  | The database is busy or down. Retry the same call after the `Retry-After` seconds, or after a short delay. |

## Idempotency (NFR-005)

Every write is safe to repeat. A worker that does not see a response retries the same call.

- `claims`: the same worker ID with a live lease gets the same job and token back.
- `start`, `progress`, `checkpoint`: a repeat changes nothing new. Progress takes the larger value.
- `complete` (stage): the first checkpoint sent with a completion wins. A later repeat returns the same view.
- `fail` and `complete` (job): the same final call from the lease holder again returns `200`. A different outcome after the job finished is `409 job_finished`.

## Python example

Needs `requests`. `run_stage` is yours: it reads the audio through the checked route, keeps local files in a private scratch directory and deletes them when the job ends.

```python
import os, threading, uuid
import requests

API = os.environ["WORKER_API_URL"].rstrip("/") + "/internal/v1/processing"
STAGES = ["preparing", "transcribing", "synchronizing", "extracting", "summarizing", "validating"]
WORKER_ID = "speech-" + uuid.uuid4().hex[:12]  # unique per process
http = requests.Session()
http.headers["Authorization"] = "Bearer " + os.environ["WORKER_API_TOKEN"]

class LeaseLost(Exception):
    pass

def call(method, path, job=None, **kwargs):
    headers = {"X-Worker-Id": WORKER_ID, "X-Fencing-Token": str(job["fencingToken"])} if job else {}
    if method != "GET":
        kwargs.setdefault("json", {})  # every POST and PUT sends a JSON body
    response = http.request(method, API + path, headers=headers, timeout=15, **kwargs)
    if response.status_code == 409 and response.json().get("code") == "lease_lost":
        raise LeaseLost()
    response.raise_for_status()
    return response.json() if response.content else None

def heartbeats(job, stop):
    while not stop.wait(job["heartbeatSeconds"]):
        try:
            call("POST", f"/jobs/{job['jobId']}/heartbeat", job)
        except Exception:
            pass  # the next beat retries; lease expiry is the safety net

def work(job):
    base, stage, stop = f"/jobs/{job['jobId']}", None, threading.Event()
    manifest = call("GET", base + "/manifest", job)
    saved = call("GET", base + "/checkpoints", job)["stages"]
    threading.Thread(target=heartbeats, args=(job, stop), daemon=True).start()
    try:
        for stage in STAGES[STAGES.index(job["nextStage"]):] if job["nextStage"] else []:
            call("POST", f"{base}/stages/{stage}/start", job)
            result = run_stage(stage, manifest, saved)  # may POST .../progress
            call("POST", f"{base}/stages/{stage}/complete", job, json={"checkpoint": result})
        call("POST", base + "/complete", job)
    except LeaseLost:
        pass  # another worker owns the job now: stop and discard local work
    except Exception:
        call("POST", base + "/fail", job, json={"stage": stage or "preparing", "code": "worker_error",
                                                 "message": "The worker stopped on an error."})
    finally:
        stop.set()

claim = http.post(API + "/claims", json={"workerId": WORKER_ID}, timeout=15)
if claim.status_code == 200:
    work(claim.json())  # 204 means nothing is waiting: sleep a few seconds and ask again
```

## Try it without a real worker

`scripts/dev/fake-worker.mjs` claims a job and walks it through the stages with dummy checkpoints. It can fail at a stage (`--fail-at transcribing`) or die mid-stage without telling the server (`--die-at transcribing`), which lets the lease expire. It is development only, is not in any image, and keeps a call log. The manual steps are in the [test strategy](../TEST_STRATEGY.md#private-worker-api-leases-and-reruns-task-32-part-2).

## Not here yet

- The checked audio read route (Task 3.2, part 3).
- Real transcription, extraction and summaries (Tasks 3.11, 3.13 and 3.15).
- Partial-input jobs (Task 3.4). The manifest already carries `inputCoverage`, and Task 3.2 only ever writes `complete`.
