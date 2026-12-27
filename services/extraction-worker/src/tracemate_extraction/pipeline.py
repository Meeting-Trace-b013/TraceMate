"""Run the extracting stage of one claimed processing job through the private worker API (ADR 035).

The worker never reads the database (ADR 030). It reads the sealed transcript, runs the extractor,
publishes the items and completes the stage. The claim loop, heartbeats between stages and the
other stages belong to Task 3.11.

Retries (ADR 035, E8):
- 429, 503 and connection errors are retried with Retry-After or 1, 2, 4, 8 s of backoff, 5 tries.
- 401 and a lost lease stop at once: another claim owns the job, so nothing more is sent.
- The extractor's result is saved as the stage checkpoint before publishing, so a later attempt
  publishes it again without calling a model.
- When no model can answer, the job fails with ``extraction_unavailable``.

Nothing here logs transcript text, item text, the worker token or a fencing token.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date

import requests

from .extract import Extractor
from .llm import AllModelsUnavailable, ModelChain
from .meeting import Line, Meeting
from .summary import resolve_language, summarize, translate
from .titles import add_titles

log = logging.getLogger("tracemate.extraction.pipeline")

STAGE = "extracting"
PREFIX = "/internal/v1/processing"
MAX_TRIES = 5
TIMEOUT_S = 30.0
# The API holds at most 128 KiB per checkpoint. A bigger result is published without one.
MAX_CHECKPOINT_BYTES = 120 * 1024


class ApiError(Exception):
    """A refusal the runner cannot fix by retrying. ``code`` is the API's error code."""

    def __init__(self, status: int, code: str, message: str = "") -> None:
        super().__init__(f"{status} {code}: {message}".strip())
        self.status = status
        self.code = code


class LeaseLost(ApiError):
    """The job belongs to another claim now, was deleted, or the worker token was refused. Stop work on it."""


class WorkerApi:
    """The private worker API for one claimed job. ``session`` and ``sleep`` are test seams."""

    def __init__(
        self,
        base_url: str,
        token: str,
        worker_id: str,
        fencing_token: int,
        session: requests.Session | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self._token = token
        self.worker_id = worker_id
        self.fencing_token = fencing_token
        self.session = session or requests.Session()
        self.sleep = sleep

    def call(self, method: str, path: str, body: object | None = None) -> dict | None:
        headers = {
            "authorization": f"Bearer {self._token}",
            "x-worker-id": self.worker_id,
            "x-fencing-token": str(self.fencing_token),
        }
        url = f"{self.base_url}{PREFIX}{path}"
        for attempt in range(1, MAX_TRIES + 1):
            last = attempt == MAX_TRIES
            try:
                response = self.session.request(method, url, headers=headers, json=body, timeout=TIMEOUT_S)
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
                return response.json() if response.content else None
            code, message = _error_of(response)
            # A job that is gone was deleted with its meeting (ADR 043): drop it, never retry it.
            if status == 401 or code in ("lease_lost", "job_finished", "processing_job_not_found"):
                raise LeaseLost(status, code, message)
            raise ApiError(status, code, message)
        raise AssertionError("unreachable")  # pragma: no cover

    def path(self, job_id: str, rest: str) -> str:
        return f"/jobs/{job_id}/{rest}"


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


@dataclass
class StageOutcome:
    status: str  # "published", "already_complete" or "failed"
    item_count: int = 0
    reused_checkpoint: bool = False
    summary: dict | None = None


def meeting_from(job_id: str, transcript: dict, meeting_date: date, language: str) -> Meeting:
    """The extractor's meeting: the sealed lines and their speakers as the members."""
    lines = [Line(int(x["line"]), str(x["speaker"]).strip(), str(x["text"]).strip()) for x in transcript["lines"]]
    members = list(dict.fromkeys(x.speaker for x in lines if x.speaker))
    return Meeting(id=job_id, meeting_date=meeting_date, members=members, lines=lines, language=language)


def title_language(meeting: Meeting) -> str:
    """English titles for a meeting that is mainly in English, by the rule that picks its main summary.
    Any other meeting gets Arabic titles that keep the English words as spoken."""
    main = resolve_language("auto", " ".join(x.text for x in meeting.lines))
    return "en" if main == "en" else "mixed"


def first_session_date(manifest: dict) -> date | None:
    """The UTC date of the earliest recording session, the meeting date when none is given."""
    starts = sorted(s["startedAt"] for s in manifest.get("sessions", []) if s.get("startedAt"))
    return date.fromisoformat(starts[0][:10]) if starts else None


def _publishable(items: list[dict]) -> list[dict]:
    # The raw model answer is never sent or kept: it can quote withheld lines.
    return [{k: v for k, v in item.items() if k != "aiOriginal"} for item in items]


def run_extracting_stage(
    api: WorkerApi,
    job_id: str,
    extractor: Extractor,
    meeting_date: date | None = None,
    language: str = "auto",
) -> StageOutcome:
    """Run the extracting stage of a claimed job. ``language`` is the language of the titles: "auto"
    (the meeting's, see ``title_language``), "ar", "en" or "mixed". Each title is then also written in the
    other language (``titles``), so each reader chooses; without a usable translation the item keeps one.
    Raises LeaseLost when the claim is gone."""
    checkpoints = api.call("GET", api.path(job_id, "checkpoints")) or {}
    saved = (checkpoints.get("stages") or {}).get(STAGE) or {}
    if saved.get("completed"):
        return StageOutcome("already_complete")
    api.call("POST", api.path(job_id, f"stages/{STAGE}/start"))

    data = saved.get("data")
    items = data.get("items") if isinstance(data, dict) else None
    reused = isinstance(items, list)
    if not reused:
        transcript = api.call("GET", api.path(job_id, "transcript")) or {"lines": []}
        day = meeting_date or first_session_date(api.call("GET", api.path(job_id, "manifest")) or {})
        if day is None:
            raise ApiError(0, "meeting_date_unknown", "The manifest has no session start.")
        meeting = meeting_from(job_id, transcript, day, language)
        if language == "auto":
            meeting.language = title_language(meeting)
        try:
            result = extractor.run(meeting)
        except AllModelsUnavailable:
            log.warning("No extraction model answered; failing the job.")
            api.call(
                "POST",
                api.path(job_id, "fail"),
                {
                    "stage": STAGE,
                    "code": "extraction_unavailable",
                    "message": "No extraction model could answer. Run the job again later.",
                },
            )
            return StageOutcome("failed")
        items = _publishable([i.to_dict() for i in result.items])
        title_models = add_titles(items, extractor.chain)
        checkpoint = {"items": items, "models": list(dict.fromkeys(result.models + title_models))}
        if len(json.dumps(checkpoint, ensure_ascii=False).encode("utf-8")) <= MAX_CHECKPOINT_BYTES:
            api.call("PUT", api.path(job_id, f"stages/{STAGE}/checkpoint"), {"data": checkpoint})
        else:
            log.warning("The extraction result is too large for a checkpoint; a retry calls the model again.")

    summary = api.call("PUT", api.path(job_id, f"stages/{STAGE}/items"), {"items": items})
    api.call("POST", api.path(job_id, f"stages/{STAGE}/complete"))
    log.info("Published %d items for the job.", len(items))
    return StageOutcome("published", len(items), reused, summary)


SUMMARY_STAGE = "summarizing"


@dataclass
class SummaryOutcome:
    status: str  # "published", "already_complete" or "failed"
    language: str = ""  # the main language
    other_language: str = ""  # the second summary's language, empty when it was not published
    topics: int = 0
    next_steps: int = 0
    result: dict | None = None


def run_summarizing_stage(api: WorkerApi, job_id: str, chain: ModelChain, language: str = "auto") -> SummaryOutcome:
    """Run the summarizing stage of a claimed job (ADR 033, ADR 041): read the sealed transcript,
    write the main summary with the model chain, translate it into the other language so that both have
    the same entries and evidence, publish both and complete the
    stage, which seals them. ``language`` names the main one: "auto" (the meeting's main language,
    FR-028), "ar" or "en". The main summary is published first. A model that keeps writing in the wrong
    language counts as not answering. If none answers for the other language, the job keeps the main
    summary alone. An empty transcript publishes explicit empty
    summaries without calling a model. Raises LeaseLost when the claim is gone."""
    checkpoints = api.call("GET", api.path(job_id, "checkpoints")) or {}
    if ((checkpoints.get("stages") or {}).get(SUMMARY_STAGE) or {}).get("completed"):
        return SummaryOutcome("already_complete")
    api.call("POST", api.path(job_id, f"stages/{SUMMARY_STAGE}/start"))

    transcript = api.call("GET", api.path(job_id, "transcript")) or {"lines": []}
    # The summary needs no meeting date; the date only matters for item deadlines.
    meeting = meeting_from(job_id, transcript, date.today(), "mixed")
    try:
        summary = summarize(meeting, chain, language)
    except AllModelsUnavailable:
        log.warning("No summary model gave a usable answer; failing the job.")
        api.call(
            "POST",
            api.path(job_id, "fail"),
            {
                "stage": SUMMARY_STAGE,
                "code": "summary_unavailable",
                "message": "No summary model could answer. Run the job again later.",
            },
        )
        return SummaryOutcome("failed")

    path = api.path(job_id, f"stages/{SUMMARY_STAGE}/summary")
    result = api.call("PUT", path, summary.to_dict() | {"isMain": True})
    other_language = ""
    if not (result or {}).get("withheld"):  # a withheld summary is withheld in both languages
        try:
            other = translate(summary, chain, "en" if summary.language == "ar" else "ar")
        except AllModelsUnavailable:
            log.warning("No summary model gave a usable answer in the second language; keeping the main summary alone.")
        else:
            result = api.call("PUT", path, other.to_dict() | {"isMain": False})
            other_language = other.language
    api.call("POST", api.path(job_id, f"stages/{SUMMARY_STAGE}/complete"))
    log.info("Published the summary for the job.")
    return SummaryOutcome(
        "published", summary.language, other_language, len(summary.topics), len(summary.next_steps), result
    )
