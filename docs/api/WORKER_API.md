# Worker API

The private contract between the TraceMate API and the Python workers that run processing jobs. It is **not** part of the public [OpenAPI](openapi.yaml): no desktop app, browser or project member can reach it. Decisions and reasons: [ADR 030](../decisions/030-processing-jobs.md).

**Status.** Implemented in Task 3.2, parts 2 and 3, and tested with the development fake worker ([`scripts/dev/fake-worker.mjs`](../../scripts/dev/fake-worker.mjs)) and automated tests ([part 2 evidence](../TEST_STRATEGY.md#private-worker-api-leases-and-reruns-task-32-part-2), [part 3 evidence](../TEST_STRATEGY.md#checked-audio-read-task-32-part-3)). Since Task 3.11 the speech worker's `tm-speech work` claims jobs and runs every stage through it ([ADR 036](../decisions/036-worker-job-loop.md)). It has run on a development stack with synthetic audio, not yet on a real meeting recording.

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
| `WORKER_API_READ_SLOTS`    | `4`         | Audio reads in flight at once, 1 to 32. Uploads have their own slots, so reads never take an upload's capacity.                     |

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

`{jobId}` is a UUID. A bad ID or a missing lease header is `400 invalid_input`. An unknown job is `404 processing_job_not_found`. A job is also unknown once the project Leader deletes its meeting ([FR-048](../requirements/SRS.md#fr-048), [ADR 043](../decisions/043-meeting-and-project-deletion.md)): **treat `processing_job_not_found` like `lease_lost`**, stop, throw away local results and claim again. Both bundled workers do.

| Route                                            | Purpose                                                                                        |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `POST /claims`                                   | Take the oldest queued job. Body `{"workerId": "..."}`. `200` with the job, or `204` for none. |
| `POST /jobs/{jobId}/heartbeat`                   | Extend the lease.                                                                              |
| `GET /jobs/{jobId}/manifest`                     | The frozen inputs and their timing. No audio bytes and no file path.                           |
| `GET /jobs/{jobId}/audio/{sessionId}/{sequence}` | One frozen audio chunk of the job, after a consent check ([below](#reading-audio)).            |
| `GET /jobs/{jobId}/checkpoints`                  | Saved checkpoints, to resume a stage that was interrupted.                                     |
| `GET /jobs/{jobId}/transcript`                   | The sealed transcript for the analysis stages ([below](#transcript)).                          |
| `PUT /jobs/{jobId}/stages/synchronizing/lines`   | Publish the timeline's transcript lines ([below](#publishing-transcript-lines)).               |
| `PUT /jobs/{jobId}/stages/extracting/items`      | Publish the extracting stage's items ([below](#publishing-items)).                             |
| `PUT /jobs/{jobId}/stages/summarizing/summary`   | Publish the summarizing stage's summary ([below](#publishing-the-summary)).                    |
| `POST /jobs/{jobId}/stages/{stage}/start`        | Begin a stage. The status becomes the stage name.                                              |
| `POST /jobs/{jobId}/stages/{stage}/progress`     | Optional `{"fraction": 0..1}` of the running stage.                                            |
| `PUT /jobs/{jobId}/stages/{stage}/checkpoint`    | Save `{"data": <any JSON>}` for the running stage. Replaces the earlier one.                   |
| `POST /jobs/{jobId}/stages/{stage}/complete`     | Finish a stage. Optional `{"checkpoint": <any JSON>}` is saved with it.                        |
| `POST /jobs/{jobId}/fail`                        | Report a failure: `{"stage", "code", "message"}`. Terminal.                                    |
| `POST /jobs/{jobId}/complete`                    | Finish the job after all six stages. Terminal.                                                 |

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

`nextStage` is where to start. It is `null` when every stage is already complete: go straight to `/complete`. `rerunMode` is `null` for a first job. `attempt` counts claims: a job whose worker died is claimed again with the next number. The job view never holds a participant name, a project name or an email.

### Manifest

`GET /jobs/{jobId}/manifest` returns what Finalize froze, and the project's speech settings. Later uploads never change the frozen part.

```json
{
  "jobId": "…",
  "meetingId": "…",
  "inputCoverage": "complete",
  "speech": { "language": "mixed", "vocabulary": ["TraceMate", "backend"] },
  "sessions": [
    {
      "sessionId": "…",
      "participantId": "…",
      "startedAt": "2026-12-20T17:00:00.000Z",
      "clockUncertaintyMs": 40,
      "expectedChunkCount": 3,
      "missingSequenceRanges": [],
      "missingIntervals": [],
      "captureGaps": [
        { "startOffsetMs": 100, "endOffsetMs": 200, "kind": "paused" }
      ],
      "clockSamples": [
        {
          "offsetMs": 0,
          "estimatedServerTime": "2026-12-20T17:00:00.000Z",
          "uncertaintyMs": 40
        }
      ]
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

`speech` holds the project's speech language (`arabic`, `english`, `mixed` or `auto`) and its vocabulary, at most 200 entries ([FR-018](../requirements/SRS.md#fr-018)). They are **not** frozen: the API reads them when the manifest is requested, so a rerun that transcribes again uses the settings as they are then. A vocabulary entry can be a person's name, so never log the list. An engine that takes a prompt sends it to its provider, under the same provider consent as the audio.

`inputCoverage` is `partial` when the leader left participants out (Task 3.4) or chose to process the audio a participant has (FIX-04). Left-out sessions and chunks are not in the manifest, and reading one is `404 audio_chunk_not_found`. A worker is not told who was left out.

A session processed with the audio it has lists only the chunks that arrived, with their own `sequence` and `startOffsetMs`. Nothing is renumbered or moved to close a gap. `missingSequenceRanges` names the sequence numbers the job does not have, and `missingIntervals` the stretches of the session's audio they cover, as `{ "startOffsetMs", "endOffsetMs" }` from the end of the chunk before to the start of the chunk after. A missing first chunk starts at `0`. A missing final chunk has `"endOffsetMs": null`. `expectedChunkCount` is `null` for a session that was never sealed, and then audio after its last chunk may be missing too. Both lists are empty for a complete session. **Never join audio across a missing chunk**: transcribe each run of consecutive chunks on its own (the speech worker does this since FIX-04).

`participantId` is the identity every transcript segment must keep. Timing is the session start plus a chunk's `startOffsetMs`, with `clockUncertaintyMs` as the error bar. A capture gap is a stretch with no audio (a pause or an interruption), not an error. The audio of a chunk is read through the [checked audio route](#reading-audio). Its `sha256` and `byteLength` are what the worker must verify.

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

## Reading audio

```
GET /internal/v1/processing/jobs/{jobId}/audio/{sessionId}/{sequence}
```

The only way a worker gets audio. It sends the worker token and the lease headers like every other call. `{sessionId}` and `{sequence}` come from the manifest. The route takes no path, file name, storage key, range or query value, and it has no listing and no `HEAD`. One request returns one chunk (at most 2 MiB).

**What the API checks, in this order, on every read:**

1. The worker token, then the lease: the worker holds this job's current lease with the current fencing token. Otherwise `409 lease_lost`.
2. The job is not finished (`409 job_finished`) and `(sessionId, sequence)` is one of this job's frozen inputs. An unknown session, a session of another job or a sequence the job does not hold all answer the same `404 audio_chunk_not_found`.
3. The session's quarantine state, read under the meeting and participant locks that uploads and withdrawals use. A quarantined session gets `409 consent_withdrawn`. Current consent is not asked: every stored chunk lies inside a consent window, which the upload checked, so audio recorded before a withdrawal in Settings is read and processed ([ADR 037](../decisions/037-account-recording-consent.md), C4). No file is opened. The API notes the withdrawal in its internal column and **the job does not fail**.
4. The stored file's length and SHA-256 are checked against the receipt that was frozen with the job. A missing or damaged file is `503 audio_chunk_unavailable`. The receipt and the file are left alone. Unverified bytes are never sent.
5. The check in step 3 runs again just before the first byte is sent.

**A success** is `200` with the chunk as `audio/flac` and these headers:

| Header                    | Value                                                |
| ------------------------- | ---------------------------------------------------- |
| `Content-Type`            | `audio/flac`                                         |
| `Content-Length`          | The chunk's `byteLength`.                            |
| `X-Chunk-Sha256`          | The chunk's SHA-256, hex. Equal to the manifest's.   |
| `X-Chunk-Duration-Ms`     | `durationMs` from the manifest.                      |
| `X-Chunk-Start-Offset-Ms` | `startOffsetMs` from the manifest.                   |
| `Cache-Control`           | `no-store`                                           |
| `Accept-Ranges`           | `none`. A `Range` header is ignored: you get it all. |

**What a worker does with each answer:**

| Answer                               | Do this                                                                                                                                                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200`                                | Hash the body and compare it and its length with the manifest before use. A mismatch is a corrupted transfer: drop it and read again once.                                                                    |
| `409 consent_withdrawn`              | Stop reading that participant's chunks, delete any audio of theirs you kept, derive nothing new from it, and **carry on with the other participants**. Do not fail the job. Never log who it was.             |
| `429 audio_read_busy`                | Wait `Retry-After` seconds and ask again. Do not open more reads in parallel than you need.                                                                                                                   |
| `503 audio_chunk_unavailable`        | The stored copy could not be verified. Try once more after a few seconds. If it persists, report a failure with your own code (for example `audio_unavailable`). The server never retries a reported failure. |
| `409 lease_lost`, `409 job_finished` | Stop. Delete your scratch files.                                                                                                                                                                              |
| `503 processing_unavailable`         | The database was busy: a lock wait over 5 s or a statement over 10 s inside the read. Nothing was sent, the job is untouched and the lease still holds. Retry the same read after `Retry-After` seconds (2).  |
| `503 audio_storage_unavailable`      | The API has no audio volume or lost it. Retry later.                                                                                                                                                          |

**Scratch files.** A worker keeps audio only in a **private scratch directory** (mode `0700`, owned by the worker, not a shared temporary folder) and only while the job runs. It deletes the files when the job ends, whether it succeeded, failed or lost its lease, and clears the directory when it starts. Audio never goes into a checkpoint, a log, an image, a backup or an error message. Quarantined audio stays on the API's volume ([ADR 018](../decisions/018-audio-chunk-intake.md)) but no job can read it.

**What the checks do not promise.** A chunk that was authorized at the last check can still be sent if a quarantine commits a moment after it. The API cannot recall bytes that have left it. This residual window is described in [ADR 030](../decisions/030-processing-jobs.md#the-residual-window). A worker that sees `consent_withdrawn` on a later read must treat everything it derived from that session after the quarantine as unpublishable, which is what the publishing routes will check ([Withdrawal during a job](#withdrawal-during-a-job)).

A read is not a heartbeat and does not extend the lease. Keep heartbeating from the background thread while you read.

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

| Event                                                   | Result                                                                                                                       |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| The worker calls `/fail`                                | The job is `failed` **now** and **never retries on its own**. The meeting's current Host decides what to do (reruns, below). |
| The lease expires with attempts left                    | The job returns to `queued` keeping its progress, finished stages and checkpoints. The next claim is the next attempt.       |
| The lease expires on the last attempt (`attempt` = max) | The job is `failed` with code `max_attempts_exceeded` at the stage that was running.                                         |

Only lease expiry requeues. A bug a worker can detect belongs in `/fail`. A crash or a lost network cannot be reported, so it is covered by the lease. The API finds expired leases when a worker claims and in a sweep every 15 seconds. The sweep is safe to run in several API processes at once.

## Reruns

The meeting's current Host can start a rerun of a **finished** job ([ADR 040](../decisions/040-meeting-host-authorization.md)). A rerun is a **new job** with its own ID that copies the frozen inputs. A worker claims it like any job and learns what to do from `completedStages`, `nextStage` and `rerunMode`:

| Mode                     | Starts at             | Reuses                                                 |
| ------------------------ | --------------------- | ------------------------------------------------------ |
| `resume_from_checkpoint` | The stage that failed | Checkpoints and stored results of the stages before it |
| `from_start`             | `preparing`           | Nothing                                                |
| `analysis_only`          | `extracting`          | The transcript, its stages and checkpoints             |
| `include_late_audio`     | `preparing`           | Nothing                                                |

The API copies the stored results into the new job before a worker can claim it ([ADR 033](../decisions/033-results-persistence.md#rerun-carry-over-fr-012-unassigned)), so `GET /jobs/{jobId}/transcript` works at once with the new job's ID. A stage whose result was never sealed is not in `completedStages` and runs again.

`include_late_audio` (FIX-04) refreezes the sessions the earlier job processed with missing audio, with every chunk that has arrived since, and copies the other inputs. Its manifest can therefore have more chunks, or fewer missing ranges, than the earlier job's. Read `/checkpoints` to get what the earlier job saved. Rules for the project side are in the [contract notes](CONTRACT_NOTES.md#processing-jobs-and-finalize).

## Withdrawal during a job

A participant can withdraw consent while a job runs. The job **never** fails or blocks because of that. Text and items already derived stay. A withdrawal in Settings quarantines nothing: the audio recorded before it is kept and read as usual ([ADR 037](../decisions/037-account-recording-consent.md)). Only a quarantined session's audio must never be read again: the [audio route](#reading-audio) answers `409 consent_withdrawn` for it, and the worker continues without that participant's remaining audio. The API records who withdrew in an internal column and **does not** show it to workers or members. A worker must not guess or log who withdrew.

## Errors

Every error is `{ "error", "message", "code" }`.

| Status | `code`                                                                                                          | Meaning and what to do                                                                                                                    |
| -----: | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
|    400 | `invalid_input`                                                                                                 | A bad ID, stage, body or missing lease header. Fix the request.                                                                           |
|    401 | `worker_unauthorized`                                                                                           | No valid worker token.                                                                                                                    |
|    404 | `processing_job_not_found`, `not_found`                                                                         | An unknown job, or a route that does not exist.                                                                                           |
|    404 | `audio_chunk_not_found`                                                                                         | The session or sequence is not one of this job's inputs. Use the IDs from the manifest.                                                   |
|    409 | `consent_withdrawn`                                                                                             | The session is quarantined. Skip that audio and carry on. The job is not failed.                                                          |
|    429 | `audio_read_busy`                                                                                               | Every audio read slot is taken. Retry after `Retry-After`.                                                                                |
|    503 | `audio_chunk_unavailable`, `audio_storage_unavailable`                                                          | The stored chunk could not be verified, or there is no audio volume. See [Reading audio](#reading-audio).                                 |
|    409 | `lease_lost`                                                                                                    | You no longer hold the job. Stop, discard, claim again.                                                                                   |
|    409 | `job_finished`                                                                                                  | The job is final. Nothing more to write.                                                                                                  |
|    409 | `transcript_sealed`, `transcript_stale`, `unknown_session`, `transcript_line_taken`, `line_spans_missing_audio` | Transcript publishing: sealed, lines of an earlier claim, a session outside the job, a rerun copy's line, or a line across missing audio. |
|    409 | `stage_out_of_order`, `stage_already_completed`, `stage_not_running`, `stages_incomplete`                       | The call does not fit the stage order. Reread the job view.                                                                               |
|    413 | `checkpoint_too_large`, `payload_too_large`                                                                     | The checkpoint or body is too big.                                                                                                        |
|    503 | `processing_unavailable`                                                                                        | The database is busy or down. Retry the same call after the `Retry-After` seconds, or after a short delay.                                |

## Idempotency (NFR-005)

Every write is safe to repeat. A worker that does not see a response retries the same call.

- `claims`: the same worker ID with a live lease gets the same job and token back.
- `start`, `progress`, `checkpoint`: a repeat changes nothing new. Progress takes the larger value.
- `complete` (stage): the first checkpoint sent with a completion wins. A later repeat returns the same view.
- `fail` and `complete` (job): the same final call from the lease holder again returns `200`. A different outcome after the job finished is `409 job_finished`.

## Python example

Needs `requests`. `run_stage` is yours: it calls `fetch_chunk` for the chunks it needs, which saves a verified copy in the private scratch directory (deleted when the job ends) and returns `None` for a participant who withdrew.

```python
import hashlib, os, shutil, tempfile, threading, time, uuid
import requests

API = os.environ["WORKER_API_URL"].rstrip("/") + "/internal/v1/processing"
STAGES = ["preparing", "transcribing", "synchronizing", "extracting", "summarizing", "validating"]
WORKER_ID = "speech-" + uuid.uuid4().hex[:12]  # unique per process
http = requests.Session()
http.headers["Authorization"] = "Bearer " + os.environ["WORKER_API_TOKEN"]

class LeaseLost(Exception):
    pass

def lease_headers(job):
    return {"X-Worker-Id": WORKER_ID, "X-Fencing-Token": str(job["fencingToken"])} if job else {}

def call(method, path, job=None, **kwargs):
    headers = lease_headers(job)
    if method != "GET":
        kwargs.setdefault("json", {})  # every POST and PUT sends a JSON body
    response = http.request(method, API + path, headers=headers, timeout=15, **kwargs)
    if response.status_code == 409 and response.json().get("code") == "lease_lost":
        raise LeaseLost()
    response.raise_for_status()
    return response.json() if response.content else None

def fetch_chunk(job, chunk, scratch):
    """A verified local copy of one chunk, or None when the participant withdrew."""
    url = f"{API}/jobs/{job['jobId']}/audio/{chunk['sessionId']}/{chunk['sequence']}"
    for _ in range(5):
        response = http.get(url, headers=lease_headers(job), timeout=30)
        if response.status_code == 429:  # every read slot is taken
            time.sleep(int(response.headers.get("Retry-After", "1")))
            continue
        code = response.headers.get("content-type", "").startswith("application/json") and response.json().get("code")
        if code == "lease_lost":
            raise LeaseLost()
        if code == "consent_withdrawn":
            return None  # skip this participant, delete what you kept of them, carry on
        response.raise_for_status()
        if len(response.content) != chunk["byteLength"] or hashlib.sha256(response.content).hexdigest() != chunk["sha256"]:
            raise ValueError("The chunk does not match the manifest.")
        path = os.path.join(scratch, f"{chunk['sessionId']}-{chunk['sequence']}.flac")
        with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as out:
            out.write(response.content)
        return path
    raise RuntimeError("The audio reads stayed busy.")

def heartbeats(job, stop):
    while not stop.wait(job["heartbeatSeconds"]):
        try:
            call("POST", f"/jobs/{job['jobId']}/heartbeat", job)
        except Exception:
            pass  # the next beat retries; lease expiry is the safety net

def work(job):
    base, stage, stop = f"/jobs/{job['jobId']}", None, threading.Event()
    scratch = tempfile.mkdtemp(prefix="tracemate-scratch-")  # mode 0700
    manifest = call("GET", base + "/manifest", job)
    saved = call("GET", base + "/checkpoints", job)["stages"]
    threading.Thread(target=heartbeats, args=(job, stop), daemon=True).start()
    try:
        for stage in STAGES[STAGES.index(job["nextStage"]):] if job["nextStage"] else []:
            call("POST", f"{base}/stages/{stage}/start", job)
            result = run_stage(stage, manifest, saved, scratch)  # may POST .../progress
            call("POST", f"{base}/stages/{stage}/complete", job, json={"checkpoint": result})
        call("POST", base + "/complete", job)
    except LeaseLost:
        pass  # another worker owns the job now: stop and discard local work
    except Exception:
        call("POST", base + "/fail", job, json={"stage": stage or "preparing", "code": "worker_error",
                                                 "message": "The worker stopped on an error."})
    finally:
        stop.set()
        shutil.rmtree(scratch, ignore_errors=True)  # no audio outlives the job

claim = http.post(API + "/claims", json={"workerId": WORKER_ID}, timeout=15)
if claim.status_code == 200:
    work(claim.json())  # 204 means nothing is waiting: sleep a few seconds and ask again
```

## Try it without a real worker

`scripts/dev/fake-worker.mjs` claims a job and walks it through the stages with dummy checkpoints. It can fail at a stage (`--fail-at transcribing`) or die mid-stage without telling the server (`--die-at transcribing`), which lets the lease expire. It is development only, is not in any image, and keeps a call log. The manual steps are in the [test strategy](../TEST_STRATEGY.md#private-worker-api-leases-and-reruns-task-32-part-2).

### Publishing transcript lines

`PUT /jobs/{jobId}/stages/synchronizing/lines` takes `{"lines": [...]}`, the lines of the speech timeline ([ADR 036](../decisions/036-worker-job-loop.md), W3 to W6):

```json
{
  "lines": [
    {
      "line": 1,
      "sessionId": "…",
      "startMs": 1200,
      "endMs": 3400,
      "uncertaintyMs": 40,
      "mediaStartMs": 1200,
      "mediaEndMs": 3400,
      "language": "ar",
      "text": "…",
      "flags": [],
      "duplicateOf": null
    }
  ]
}
```

- The synchronizing stage must be running for the current lease (`409 stage_not_running`). After the seal the answer is `409 transcript_sealed`.
- `startMs` and `endMs` are milliseconds from the timeline start. `mediaStartMs` and `mediaEndMs` are the line's place in its session's own audio. Every end is after its start. Line numbers are unique, start at 1 and follow timeline order: a start never falls as the number rises. Gaps are allowed.
- `flags` are among `echo`, `possible_echo`, `repeat`, `implausible_rate` and `overlap`. `duplicateOf` is set only on a line flagged `echo` or `repeat`, and names another line of the same request that is not itself a duplicate.
- A line from a session outside the job is `409 unknown_session`. A line whose `mediaStartMs` to `mediaEndMs` overlaps one of its session's `missingIntervals` by more than 20 ms is `409 line_spans_missing_audio`, and nothing is stored. Anything else malformed is `400 invalid_input`. At most 5,000 lines, each of 1 to 4,000 characters, in at most 8 MiB.
- Every call **replaces** the job's earlier staging lines whole, so a retry is safe. The speaker name comes from the session's participant, never from the worker.
- A line whose participant's consent is not granted now, or whose session is quarantined, is withheld. So is a duplicate of a withheld line. The answer is counts only: `{"jobId", "lineCount", "withheldLineCount"}`.
- **Completing the synchronizing stage seals the transcript** with the stored lines, or an empty transcript when nothing was published. Lines published by an earlier claim cannot be sealed: the completion answers `409 transcript_stale` until this claim publishes again.

### Transcript

`GET /jobs/{jobId}/transcript` answers the job's sealed transcript in the shape `tm-extract` reads ([ADR 035](../decisions/035-extraction-publishing-and-duplicates.md), E1):

```json
{
  "jobId": "…",
  "lines": [{ "line": 1, "speaker": "Sara", "text": "…" }],
  "withheldLineCount": 0
}
```

Lines come in line order. Suppressed duplicates are left out (ADR 033 R4). So is every line whose participant's consent is not granted now or whose session is quarantined, so text from withdrawn audio is never analysed again (ADR 033 R2 and R12). `withheldLineCount` says how many were left out, never which. The line numbers keep their gaps, so cite them as they are. Before the transcript is sealed the answer is `409 transcript_not_sealed`. The route needs the current lease, like every job route.

### Publishing items

`PUT /jobs/{jobId}/stages/extracting/items` takes `{"items": [...]}`, the `items` array of a `tm-extract` result ([ADR 035](../decisions/035-extraction-publishing-and-duplicates.md), E2 to E4). The extracting stage must be running for the current lease and the transcript must be sealed (`409 stage_not_running`, `409 transcript_not_sealed`).

- At most 200 items, each with a title of 1 to 500 characters, at most 50 evidence lines and at most 20 flags. `type` is one of the six item types and `deadline` is `YYYY-MM-DD` or `null`. Anything else is `400 invalid_input`. `status` and `aiOriginal` are ignored and never stored.
- Every call **replaces** the job's earlier items whole, so a retry is safe. Completing the extracting stage seals them, and a later call is `409 items_sealed`.
- Evidence lines map to the lines that [`/transcript`](#transcript) serves. Any other line is dropped. An item left with no evidence is stored with the warning `missing_evidence`.
- `owner` resolves to a participant of the job by account or speaker name. A task with no resolved owner gets `unclear_owner`.
- A task item whose owner resolved is compared with the project's open tasks of the same owner (Task 3.17, ADR 035 E5). An equal normalized title or a token overlap of at least 0.8 stores the task as `duplicateOfTaskId`, a suggestion for the reviewer. The existing task does not change.
- The answer has counts only: `itemCount`, `itemsWithoutEvidence`, `droppedEvidenceLines`, `unresolvedOwners`, `linkedDuplicates` and `statusSuggestions`.
- An item may carry `titles`, its title as `{"ar": "...", "en": "..."}`, each of 1 to 500 characters and one equal to `title`, or `null` ([ADR 041](../decisions/041-summary-language.md#titles-in-both-languages-2026-12-27)). Anything else is `400 invalid_input`.
- A `progress` item may carry `progressStatus`: `in_progress`, `blocked`, `done` or `null`. Any other value is refused, and it is ignored on other types. The API uses it to suggest a status for the owner's open task ([ADR 035](../decisions/035-extraction-publishing-and-duplicates.md#progress-status-suggestions-fr-029)).

### Publishing the summary

`PUT /jobs/{jobId}/stages/summarizing/summary` takes one language of the summary that `tm-extract summarize` writes: `{"language", "isMain", "overview", "topics": [{"title", "summary", "evidence"}], "nextSteps": [{"text", "evidence"}]}` ([ADR 033](../decisions/033-results-persistence.md#summary-publishing-unassigned)). Other fields, such as `models` and `prompt`, are ignored. The summarizing stage must be running for the current lease and the transcript must be sealed (`409 stage_not_running`, `409 transcript_not_sealed`).

- `language` is `ar` or `en`. `isMain` is true for the summary in the meeting's main language and is true when left out ([ADR 041](../decisions/041-summary-language.md)). The overview has at most 5,000 characters. Topics and next steps together are at most 50, each with at most 50 evidence lines. A topic needs a title of 1 to 500 characters and a next step needs text. Anything else is `400 invalid_input`.
- Publish the main summary first, then the other language. The main one **replaces** every summary the job had, and the other language replaces only itself, so a retry is safe. The other language without a main summary of the same claim is `409 main_summary_missing`. The second language is optional. Completing the summarizing stage seals both, and a later call is `409 summary_sealed`.
- Evidence lines map to the lines that [`/transcript`](#transcript) serves. Any other line is dropped, and an entry left with no evidence is not stored, because a sealed entry must cite a line. An empty summary is a valid, explicit result (R3).
- When a participant of the job withdrew in the meeting and their sessions are quarantined, no language is stored, one already published is removed, and the answer says `"withheld": true` (R13). The job still completes the stage. The answer never says who withdrew.
- The answer has counts only: `topics`, `nextSteps`, `droppedEntries` and `withheld`.

## Not here yet
