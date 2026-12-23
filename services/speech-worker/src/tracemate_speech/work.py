"""``tm-speech work``: claim processing jobs from the worker API and run them (Task 3.11, ADR 036).

Settings (environment or the worker .env; flags override):

Variable               Default
WORKER_API_URL         http://127.0.0.1:3001   the API's private worker listener
WORKER_API_TOKEN       (required, at least 32 characters; never printed)
TM_SPEECH_ENGINES      the FR-027 chain (ADR 032): cohere:cohere-transcribe-2.0,
                       groq:whisper-large-v3-turbo,groq:whisper-large-v3,local
TM_SPEECH_LANGUAGE     ar        (ar, en, mixed or auto) only when the API sends no project settings
TM_SPEECH_VOCABULARY   (empty)   names and technical terms, only when the API sends no project settings
TM_WORKER_SCRATCH      <home>/.tracemate/worker-scratch   private audio scratch, cleared per job
TM_EXTRACT_COMMAND     tm-extract
TM_ALLOW_PROVIDERS     (unset)   1 allows third-party engines (Groq, Cohere) for job audio

The speech language and vocabulary come from each job's project (FR-018). ``--language`` and
``--vocabulary`` replace them for every job of this worker, for tests.

Provider consent (ADR 030, D7): no real participant's audio goes to a third-party provider until
the consent notice names it. Until then, third-party engines in the chain need
``--allow-providers`` (or ``TM_ALLOW_PROVIDERS=1``), which states that the recordings are of team
members who know about it or are synthetic.
"""

from __future__ import annotations

import logging
import os
import shlex
import time
import uuid
from collections.abc import Callable, Mapping
from pathlib import Path

from .runner import JobRunner, Outcome, ProjectSpeech
from .stage import SpeechSettings
from .worker_api import ApiError, Unauthorized, WorkerApi

log = logging.getLogger("tracemate.speech.work")

DEFAULT_API = "http://127.0.0.1:3001"
THIRD_PARTY = ("groq", "cohere")
MAX_IDLE_SLEEP_S = 30.0


def new_worker_id() -> str:
    """Unique per process, so two workers never share a lease (WORKER_API.md)."""
    return "speech-" + uuid.uuid4().hex[:12]


def default_scratch() -> Path:
    return Path.home() / ".tracemate" / "worker-scratch"


def extract_command(value: str | None) -> list[str]:
    return shlex.split(value or "tm-extract", posix=os.name != "nt")


def job_settings(
    project: ProjectSpeech, language: str | None, vocabulary: str | None, env: Mapping[str, str]
) -> SpeechSettings:
    """The settings for one job: this worker's flags, then the project's own, then the environment."""
    mode = language or project.language or env.get("TM_SPEECH_LANGUAGE") or "ar"
    words = next((v for v in (vocabulary, project.vocabulary) if v is not None), env.get("TM_SPEECH_VOCABULARY", ""))
    return SpeechSettings(language_mode=mode, vocabulary=words)


def third_party(engines) -> list[str]:
    """Names of the engines in the chain that send audio to a third-party provider."""
    return [e.name for e in engines if getattr(e, "provider", "") in THIRD_PARTY]


def describe(job_id: str, outcome: Outcome) -> str:
    counts = ", ".join(f"{k} {v}" for k, v in outcome.counts.items())
    if outcome.status == "succeeded":
        return f"{job_id}: processing complete ({counts or 'no counts'})."
    if outcome.status == "failed":
        return f"{job_id}: failed at {outcome.stage} with {outcome.code}."
    return f"{job_id}: stopped, this worker no longer holds the job."


def work_loop(
    api: WorkerApi,
    runner: JobRunner,
    once: bool = False,
    poll_s: float = 5.0,
    sleep: Callable[[float], None] = time.sleep,
    say: Callable[[str], None] = print,
) -> int:
    """Claim and run jobs until stopped. With ``once``, run at most one job and return.

    Exit codes: 0 done (or nothing to do with ``once``), 1 a job failed or the API was
    unreachable with ``once``, 2 the worker token was refused.
    """
    idle = poll_s
    while True:
        try:
            job = api.claim()
        except Unauthorized:
            say("error: the API refused the worker token. Check WORKER_API_TOKEN.")
            return 2
        except ApiError as e:
            say(f"The worker API is not answering ({e.code}). Trying again.")
            if once:
                return 1
            sleep(min(idle, MAX_IDLE_SLEEP_S))
            idle = min(idle * 2, MAX_IDLE_SLEEP_S)
            continue
        if job is None:
            if once:
                say("No job is waiting.")
                return 0
            sleep(min(idle, MAX_IDLE_SLEEP_S))
            idle = min(idle * 2, MAX_IDLE_SLEEP_S)
            continue
        idle = poll_s
        say(f"{job.job_id}: claimed (attempt {job.attempt}), starting at {job.next_stage or 'completion'}.")
        try:
            outcome = runner.run(job)
        except Unauthorized:
            say("error: the API refused the worker token. Check WORKER_API_TOKEN.")
            return 2
        say(describe(job.job_id, outcome))
        if once:
            return 0 if outcome.status == "succeeded" else 1
