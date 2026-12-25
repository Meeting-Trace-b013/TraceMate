"""Client of the private worker API for the job loop (Task 3.11, docs/api/WORKER_API.md, ADR 030).

The worker reaches the API only through this client. It never opens the database, Redis or the
audio volume. A claim gives a lease that every later call proves with ``X-Worker-Id`` and
``X-Fencing-Token``.

Retries:
- 429, 503 and connection errors are retried with ``Retry-After`` or 1, 2, 4, 8 s of backoff, 5 tries.
- ``lease_lost`` and ``job_finished`` raise ``LeaseLost``: stop work on the job and discard it.
  So does ``processing_job_not_found``: the project Leader deleted the meeting (ADR 043).
- 401 raises ``Unauthorized``: the worker token is wrong, so no job can be worked.

Nothing here logs the worker token, a fencing token, audio or transcript text.
"""

from __future__ import annotations

import hashlib
import logging
import os
import shutil
import stat
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import requests

log = logging.getLogger("tracemate.speech.worker_api")

PREFIX = "/internal/v1/processing"
STAGES = ("preparing", "transcribing", "synchronizing", "extracting", "summarizing", "validating")
MAX_TRIES = 5
TIMEOUT_S = 30.0
AUDIO_TIMEOUT_S = 60.0


class ApiError(Exception):
    """A refusal that retrying does not fix. ``code`` is the API's error code."""

    def __init__(self, status: int, code: str, message: str = "") -> None:
        super().__init__(f"{status} {code}: {message}".strip())
        self.status = status
        self.code = code


class LeaseLost(ApiError):
    """Another claim owns the job now, or the job has finished. Stop work on it."""


class Unauthorized(ApiError):
    """The worker token was refused."""


@dataclass(frozen=True)
class Job:
    """A claimed job: what the claim answered, and the lease every later call proves."""

    job_id: str
    worker_id: str
    fencing_token: int
    next_stage: str | None
    completed_stages: tuple[str, ...]
    attempt: int
    heartbeat_seconds: float
    rerun_mode: str | None

    @classmethod
    def from_claim(cls, data: dict) -> Job:
        return cls(
            job_id=str(data["jobId"]),
            worker_id=str(data["workerId"]),
            fencing_token=int(data["fencingToken"]),
            next_stage=data.get("nextStage"),
            completed_stages=tuple(data.get("completedStages") or ()),
            attempt=int(data.get("attempt") or 1),
            heartbeat_seconds=float(data.get("heartbeatSeconds") or 20),
            rerun_mode=data.get("rerunMode"),
        )

    def remaining_stages(self) -> list[str]:
        """The stages to run, from ``nextStage`` on. Empty when every stage is complete."""
        return list(STAGES[STAGES.index(self.next_stage) :]) if self.next_stage in STAGES else []


def _retry_after(response, attempt: int) -> float:
    try:
        return min(max(float(response.headers.get("retry-after", "")), 0.0), 60.0)
    except ValueError:
        return float(2 ** (attempt - 1))


def _error_of(response) -> tuple[str, str]:
    try:
        data = response.json()
    except ValueError:
        return "unexpected_response", ""
    if isinstance(data, dict):
        return str(data.get("code") or "unexpected_response"), str(data.get("message") or "")
    return "unexpected_response", ""


class WorkerApi:
    """The worker API. ``session`` and ``sleep`` are test seams."""

    def __init__(
        self,
        base_url: str,
        token: str,
        worker_id: str,
        session: requests.Session | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self._token = token
        self.worker_id = worker_id
        self.session = session or requests.Session()
        self.sleep = sleep

    def _headers(self, job: Job | None) -> dict[str, str]:
        headers = {"authorization": f"Bearer {self._token}"}
        if job is not None:
            headers["x-worker-id"] = job.worker_id
            headers["x-fencing-token"] = str(job.fencing_token)
        return headers

    def _send(self, method: str, path: str, job: Job | None, body: object | None, timeout: float):
        """One request with the retry rules. Answers the response of a 2xx."""
        url = f"{self.base_url}{PREFIX}{path}"
        # Every POST and PUT sends a JSON body (the API refuses other content types).
        payload = {} if body is None and method != "GET" else body
        for attempt in range(1, MAX_TRIES + 1):
            last = attempt == MAX_TRIES
            try:
                response = self.session.request(method, url, headers=self._headers(job), json=payload, timeout=timeout)
            except requests.RequestException as e:
                if last:
                    raise ApiError(0, "api_unreachable", type(e).__name__) from None
                self.sleep(2 ** (attempt - 1))
                continue
            status = response.status_code
            if status in (429, 503) and not last:
                self.sleep(_retry_after(response, attempt))
                continue
            if 200 <= status < 300:
                return response
            code, message = _error_of(response)
            if status == 401:
                raise Unauthorized(status, code, message)
            if code in ("lease_lost", "job_finished", "processing_job_not_found"):
                raise LeaseLost(status, code, message)
            raise ApiError(status, code, message)
        raise AssertionError("unreachable")  # pragma: no cover

    def call(self, method: str, path: str, job: Job | None = None, body: object | None = None) -> dict | None:
        response = self._send(method, path, job, body, TIMEOUT_S)
        return response.json() if response.content else None

    # -- the routes ---------------------------------------------------------------------------------

    def claim(self) -> Job | None:
        """The oldest queued job, or None when nothing waits (204)."""
        data = self.call("POST", "/claims", body={"workerId": self.worker_id})
        return Job.from_claim(data) if data else None

    def heartbeat(self, job: Job) -> None:
        self.call("POST", f"/jobs/{job.job_id}/heartbeat", job)

    def manifest(self, job: Job) -> dict:
        return self.call("GET", f"/jobs/{job.job_id}/manifest", job) or {}

    def checkpoints(self, job: Job) -> dict:
        """The saved checkpoints by stage: ``{stage: {"completed": bool, "data": ...}}``."""
        data = self.call("GET", f"/jobs/{job.job_id}/checkpoints", job) or {}
        return data.get("stages") or {}

    def start(self, job: Job, stage: str) -> dict | None:
        return self.call("POST", f"/jobs/{job.job_id}/stages/{stage}/start", job)

    def progress(self, job: Job, stage: str, fraction: float) -> None:
        self.call("POST", f"/jobs/{job.job_id}/stages/{stage}/progress", job, {"fraction": min(max(fraction, 0), 1)})

    def checkpoint(self, job: Job, stage: str, data: object) -> None:
        self.call("PUT", f"/jobs/{job.job_id}/stages/{stage}/checkpoint", job, {"data": data})

    def complete_stage(self, job: Job, stage: str, checkpoint: object | None = None) -> dict | None:
        body = {} if checkpoint is None else {"checkpoint": checkpoint}
        return self.call("POST", f"/jobs/{job.job_id}/stages/{stage}/complete", job, body)

    def publish_lines(self, job: Job, lines: list[dict]) -> dict:
        """Replaces the job's staging transcript lines. Answers counts only."""
        return self.call("PUT", f"/jobs/{job.job_id}/stages/synchronizing/lines", job, {"lines": lines}) or {}

    def fail(self, job: Job, stage: str, code: str, message: str) -> None:
        """Terminal. ``code`` and ``message`` are public: no names, text, keys or paths."""
        self.call("POST", f"/jobs/{job.job_id}/fail", job, {"stage": stage, "code": code, "message": message})

    def complete_job(self, job: Job) -> None:
        self.call("POST", f"/jobs/{job.job_id}/complete", job)

    def fetch_chunk(self, job: Job, chunk: dict, scratch: Path) -> Path | None:
        """A verified copy of one chunk in ``scratch``, or None when the participant withdrew.

        The length and SHA-256 must match the manifest. A mismatch is read again once, then
        raises ``ApiError(audio_mismatch)``. ``409 consent_withdrawn`` answers None: skip that
        participant and carry on, never fail the job for it.
        """
        path = f"/jobs/{job.job_id}/audio/{chunk['sessionId']}/{int(chunk['sequence'])}"
        for _ in range(2):
            try:
                response = self._send("GET", path, job, None, AUDIO_TIMEOUT_S)
            except ApiError as e:
                if e.code == "consent_withdrawn":
                    return None
                raise
            body = response.content
            if len(body) == int(chunk["byteLength"]) and hashlib.sha256(body).hexdigest() == chunk["sha256"]:
                target = scratch / f"{chunk['sessionId']}-{int(chunk['sequence']):06d}.flac"
                fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "wb") as out:
                    out.write(body)
                return target
            log.warning("A chunk did not match the manifest; reading it again.")
        raise ApiError(0, "audio_mismatch", "A chunk did not match the manifest twice.")


class Heartbeat:
    """Extends the lease from a background thread every ``heartbeatSeconds`` while a job runs.

    A stage can run for minutes, so the lease is renewed independently of the stage. When the
    API answers ``lease_lost`` the ``lost`` event is set and beating stops; the job runner
    checks it between steps. Other errors are ignored: the next beat retries, and lease expiry
    is the safety net.
    """

    def __init__(self, api: WorkerApi, job: Job) -> None:
        self.api = api
        self.job = job
        self.lost = threading.Event()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="tm-heartbeat", daemon=True)

    def _run(self) -> None:
        while not self._stop.wait(self.job.heartbeat_seconds):
            try:
                self.api.heartbeat(self.job)
            except LeaseLost:
                self.lost.set()
                return
            except Exception:  # noqa: BLE001 - a missed beat is retried on the next one
                log.warning("A heartbeat failed; the next one retries.")

    def __enter__(self) -> Heartbeat:
        self._thread.start()
        return self

    def __exit__(self, *_exc) -> None:
        self._stop.set()
        self._thread.join(timeout=5)


def make_scratch(root: Path) -> Path:
    """A private, empty scratch directory for one job's audio (mode 0700, WORKER_API.md).

    ``root`` is cleared first, so nothing a crashed run left behind survives a restart.
    """
    clear_scratch(root)
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(root, stat.S_IRWXU)
    job_dir = root / "job"
    job_dir.mkdir(mode=0o700)
    return job_dir


def clear_scratch(root: Path) -> None:
    """Deletes every file under ``root``. Called when a job ends, however it ends."""
    if root.exists():
        shutil.rmtree(root, ignore_errors=True)
