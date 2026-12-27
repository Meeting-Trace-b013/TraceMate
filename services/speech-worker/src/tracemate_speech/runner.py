"""Run one claimed processing job through its six stages (Task 3.11, ADR 036).

preparing      read the manifest and download every chunk into the private scratch directory,
               checking each against the manifest. A participant who withdrew is skipped.
transcribing   use the project's speech language and vocabulary from the manifest (FR-018).
               Join each run of consecutive chunks of a session in sequence order and run the
               speech stage on it with the fallback chain (FR-027). A job that processes the
               audio a participant has (FIX-04) can miss chunks: audio is never joined across a
               missing chunk, so no line spans it. Nor across a break in capture (a pause, or the
               time between a withdrawal and a new grant, ADR 037), so no line spans one either.
               A session is transcribed once per process.
synchronizing  merge the tracks into one numbered timeline with the guards (Tasks 3.13, 3.14),
               write English words that the engine put in Arabic letters in English letters
               (``tm-extract respell``, ADR 044), publish the lines and complete the stage, which
               seals the transcript (ADR 033).
extracting     run ``tm-extract stage`` for the same claim (ADR 035).
summarizing    run ``tm-extract summarize`` for the same claim. It publishes the summary and completes
               the stage, which seals it (ADR 033).
validating     no validation runs yet, so the stage completes and says so in its checkpoint.

Checkpoints hold counts only, never audio or transcript text (WORKER_API.md). A job resumed past
transcribing by a new process downloads and transcribes again, because the tracks lived only in
the earlier process. Nothing here logs transcript text, names, tokens or paths.
"""

from __future__ import annotations

import json
import logging
import re
import subprocess
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

from .audio import load_audio_file
from .language import normalize_mode
from .stage import AllEnginesUnavailable
from .timeline import Timeline, TimelineError, build_timeline, parse_manifest
from .worker_api import ApiError, Heartbeat, Job, LeaseLost, Unauthorized, WorkerApi, clear_scratch, make_scratch

log = logging.getLogger("tracemate.speech.runner")

# Public failure texts: written for a student, with no transcript text, name, key or path.
FAILURES = {
    "speech_unavailable": "No speech engine could transcribe the audio. Run the job again later.",
    "audio_unavailable": "A recording chunk could not be read from the server. Run the job again later.",
    "timeline_invalid": "The recordings could not be put on one timeline.",
    "extraction_failed": "The extraction step stopped on an error. Run the analysis again later.",
    "summary_failed": "The summary step stopped on an error. Run the analysis again later.",
    "worker_error": "The processing worker stopped on an error.",
}


@dataclass(frozen=True)
class ProjectSpeech:
    """The project's speech settings from the manifest (FR-018). None: the API did not send them."""

    language: str | None = None  # a mode of language.py: ar, en, mixed or auto
    vocabulary: str | None = None  # comma-separated; "" when the project has no words

    @classmethod
    def from_manifest(cls, manifest: dict) -> ProjectSpeech:
        speech = manifest.get("speech")
        if speech is None:  # an API from before the setting was sent
            return cls()
        return cls(normalize_mode(speech["language"]), ", ".join(speech["vocabulary"]))


TranscribeTrack = Callable[[np.ndarray, ProjectSpeech], list[dict]]
"""Transcribe one session's joined track with the project's speech settings. Answers segments as
the speech stage writes them."""

RunExtraction = Callable[[Job], int]
"""Run an analysis stage for a claim. Answers the exit code of ``tm-extract stage`` or
``tm-extract summarize``: 0 done, 3 lease lost, 4 no model answered and the command already failed
the job, anything else failed."""

Respell = Callable[[list[dict], ProjectSpeech], dict[int, str]]
"""Correct the English words of the timeline's lines. Answers the new text of each changed line by its
number, and nothing when no correction is possible: a transcript is never held back for its spelling."""

JOB_FAILED = 4
RESPELL_TIMEOUT_S = 600.0
_ARABIC = re.compile(r"[\u0621-\u064a]")


class JobFailed(Exception):
    """The job must fail with this public code at this stage."""

    def __init__(self, stage: str, code: str) -> None:
        super().__init__(code)
        self.stage = stage
        self.code = code


class JobAlreadyFailed(JobFailed):
    """``tm-extract`` already failed the job with this public code, so there is nothing to send."""


@dataclass
class Outcome:
    """How a job ended for this worker: ``succeeded``, ``failed`` or ``lease_lost``."""

    status: str
    stage: str | None = None
    code: str | None = None
    counts: dict = field(default_factory=dict)


def extraction_command(
    api_url: str, command: Sequence[str] = ("tm-extract",), subcommand: str = "stage"
) -> RunExtraction:
    """Runs ``tm-extract <subcommand>`` for the claim: ``stage`` for the extracting stage,
    ``summarize`` for the summarizing stage. The worker token and model keys come from the
    environment, so nothing secret is on the command line."""

    def run(job: Job) -> int:
        args = [
            *command,
            subcommand,
            "--api",
            api_url,
            "--job",
            job.job_id,
            "--worker-id",
            job.worker_id,
            "--fencing-token",
            str(job.fencing_token),
        ]
        try:
            return subprocess.run(args, check=False).returncode
        except FileNotFoundError:
            log.error("tm-extract is not installed; install services/extraction-worker.")
            return 127

    return run


def respell_command(
    command: Sequence[str] = ("tm-extract",), vocabulary: str | None = None, timeout_s: float = RESPELL_TIMEOUT_S
) -> Respell:
    """Runs ``tm-extract respell`` (ADR 044). The text goes through stdin, so it is never on the command
    line or in a file. ``vocabulary`` replaces the project's word list."""

    def run(lines: list[dict], speech: ProjectSpeech) -> dict[int, str]:
        words = speech.vocabulary if vocabulary is None else vocabulary
        request = {"lines": [{"line": x["line"], "text": x["text"]} for x in lines], "vocabulary": words or ""}
        try:
            done = subprocess.run(
                [*command, "respell"],
                input=json.dumps(request).encode(),
                stdout=subprocess.PIPE,
                timeout=timeout_s,
                check=False,
            )
            if done.returncode != 0:
                raise ValueError(f"exit code {done.returncode}")
            answer = json.loads(done.stdout)
            texts = {int(x["line"]): str(x["text"]) for x in answer["lines"]}
            if answer.get("unreadLines"):
                log.warning("No model checked the English words of %s lines.", int(answer["unreadLines"]))
            return texts
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as e:
            # The type only: an error's text can hold transcript lines.
            log.warning("English words keep the speech engine's spelling (%s).", type(e).__name__)
            return {}

    return run


def api_lines(timeline: Timeline) -> list[dict]:
    """The timeline's lines in the shape the publishing route reads. Every end is after its start,
    as the API requires, so an instant line gets one millisecond."""
    lines = []
    for x in timeline.to_dict()["lines"]:
        start, media_start = max(0, x["startMs"]), max(0, x["mediaStartMs"])
        lines.append(
            {
                "line": x["line"],
                "sessionId": x["sessionId"],
                "startMs": start,
                "endMs": max(x["endMs"], start + 1),
                "uncertaintyMs": max(0, x["uncertaintyMs"]),
                "mediaStartMs": media_start,
                "mediaEndMs": max(x["mediaEndMs"], media_start + 1),
                "language": x["language"],
                "text": x["text"],
                "flags": x["flags"],
                "duplicateOf": x["duplicateOf"],
            }
        )
    return lines


class JobRunner:
    """Runs claimed jobs. ``transcribe``, ``extract``, ``summarize`` and ``respell`` are seams for tests
    and for the CLI. Without ``respell`` the lines keep the speech engine's spelling."""

    def __init__(
        self,
        api: WorkerApi,
        transcribe: TranscribeTrack,
        extract: RunExtraction,
        scratch_root: Path,
        summarize: RunExtraction,
        load_audio: Callable[[Path], np.ndarray] = load_audio_file,
        respell: Respell | None = None,
    ) -> None:
        self.api = api
        self.transcribe = transcribe
        self.extract = extract
        self.summarize = summarize
        self.scratch_root = Path(scratch_root)
        self.load_audio = load_audio
        self.respell = respell

    def run(self, job: Job) -> Outcome:
        """Run every remaining stage of ``job``, then complete it. Never raises for the job's own
        problems: a lost lease stops quietly and anything else fails the job with a public code.
        ``Unauthorized`` is raised, since no job can run without a valid token."""
        state = _JobState(job, make_scratch(self.scratch_root))
        stage: str | None = None
        try:
            with Heartbeat(self.api, job) as beat:
                state.beat = beat
                state.manifest = self.api.manifest(job)
                for stage in job.remaining_stages():
                    self._check(state)
                    getattr(self, f"_{stage}")(state)
                self._check(state)
                self.api.complete_job(job)
            return Outcome("succeeded", counts=state.counts)
        except LeaseLost:
            log.info("The lease was lost; the job's local work is discarded.")
            return Outcome("lease_lost", stage)
        except Unauthorized:
            raise
        except JobAlreadyFailed as e:
            return Outcome("failed", e.stage, e.code, state.counts)
        except JobFailed as e:
            return self._fail(job, e.stage, e.code, state)
        except AllEnginesUnavailable:
            return self._fail(job, stage or "transcribing", "speech_unavailable", state)
        except Exception as e:  # noqa: BLE001 - any other problem fails the job with a public code
            log.error("The job stopped on %s.", type(e).__name__)
            code = "audio_unavailable" if isinstance(e, ApiError) and e.code.startswith("audio_") else "worker_error"
            return self._fail(job, stage or "preparing", code, state)
        finally:
            clear_scratch(self.scratch_root)  # no audio outlives the job

    def _fail(self, job: Job, stage: str, code: str, state: _JobState) -> Outcome:
        try:
            self.api.fail(job, stage, code, FAILURES[code])
        except LeaseLost:
            return Outcome("lease_lost", stage)
        return Outcome("failed", stage, code, state.counts)

    def _check(self, state: _JobState) -> None:
        if state.beat is not None and state.beat.lost.is_set():
            raise LeaseLost(409, "lease_lost")

    # -- shared steps -------------------------------------------------------------------------------

    def _download(self, state: _JobState) -> None:
        """Every chunk of every session, once per process. A session whose participant withdrew
        is dropped whole, with any audio of theirs already kept."""
        if state.downloaded:
            return
        chunks = sorted(state.manifest.get("chunks") or [], key=lambda c: (c["sessionId"], int(c["sequence"])))
        total = max(len(chunks), 1)
        for done, chunk in enumerate(chunks, 1):
            session = chunk["sessionId"]
            if session in state.withdrawn:
                continue
            self._check(state)
            path = self.api.fetch_chunk(state.job, chunk, state.scratch)
            if path is None:
                state.withdrawn.add(session)
                for kept in state.files.pop(session, []):
                    kept.path.unlink(missing_ok=True)
                continue
            state.files.setdefault(session, []).append(
                _Piece(
                    path,
                    int(chunk["sequence"]),
                    float(chunk.get("durationMs") or 0),
                    float(chunk.get("startOffsetMs") or 0),
                )
            )
            if state.progress_stage == "preparing" and done % 10 == 0:
                self.api.progress(state.job, "preparing", done / total)
        state.downloaded = True

    def _transcribe_all(self, state: _JobState) -> None:
        if state.segments is not None:
            return
        self._download(state)
        speech = ProjectSpeech.from_manifest(state.manifest)
        sessions = [s for s in state.manifest.get("sessions") or [] if isinstance(s, dict)]
        segments: dict[str, list[dict]] = {}
        for index, info in enumerate(sessions, 1):
            self._check(state)
            session = info.get("sessionId")
            files = state.files.get(session)
            if not files:
                continue  # no audio, or a withdrawn participant
            runs = _runs(files)
            # A partial session (FIX-04), or one with a break in capture (ADR 037), holds every
            # run's times inside the run: audio can be missing after any of them, the last one
            # included, and the next run starts later in the meeting. One run is as before.
            partial = len(runs) > 1 or bool(info.get("missingIntervals")) or info.get("expectedChunkCount") is None
            segments[session] = [
                _placed(seg, start_s, length_s if partial else None)
                for start_s, length_s, run in runs
                for seg in self.transcribe(np.concatenate([self.load_audio(p.path) for p in run]), speech)
            ]
            if state.progress_stage == "transcribing":
                self.api.progress(state.job, "transcribing", index / len(sessions))
        state.segments = segments

    # -- the stages ---------------------------------------------------------------------------------

    def _preparing(self, state: _JobState) -> None:
        self.api.start(state.job, "preparing")
        state.progress_stage = "preparing"
        self._download(state)
        state.counts.update(chunks=sum(len(f) for f in state.files.values()), withdrawnSessions=len(state.withdrawn))
        self.api.complete_stage(state.job, "preparing", _counts(state, "chunks", "withdrawnSessions"))

    def _transcribing(self, state: _JobState) -> None:
        self.api.start(state.job, "transcribing")
        state.progress_stage = "transcribing"
        self._transcribe_all(state)
        state.counts.update(
            transcribedSessions=len(state.segments or {}),
            segments=sum(len(s) for s in (state.segments or {}).values()),
        )
        self.api.complete_stage(state.job, "transcribing", _counts(state, "transcribedSessions", "segments"))

    def _synchronizing(self, state: _JobState) -> None:
        self.api.start(state.job, "synchronizing")
        state.progress_stage = "synchronizing"
        self._transcribe_all(state)  # a resumed job transcribes again in this process
        try:
            timeline = build_timeline(parse_manifest(state.manifest), state.segments or {})
        except TimelineError as e:
            raise JobFailed("synchronizing", "timeline_invalid") from e
        lines = self._respelled(state, api_lines(timeline))
        published = self.api.publish_lines(state.job, lines)
        state.counts.update(
            lines=int(published.get("lineCount", 0)), withheldLines=int(published.get("withheldLineCount", 0))
        )
        self.api.complete_stage(state.job, "synchronizing", _counts(state, "lines", "withheldLines"))

    def _respelled(self, state: _JobState, lines: list[dict]) -> list[dict]:
        """The lines with their English words in English letters. Only the text of a line can change, and
        this runs after the guards, so times, order, flags and duplicates stay as they are."""
        if self.respell is None or not any(_ARABIC.search(x["text"]) for x in lines):
            return lines
        texts = self.respell(lines, ProjectSpeech.from_manifest(state.manifest))
        self._check(state)  # the models can take minutes
        out = [{**x, "text": texts.get(x["line"], "").strip() or x["text"]} for x in lines]
        state.counts["respelledLines"] = sum(a["text"] != b["text"] for a, b in zip(lines, out, strict=True))
        return out

    def _extracting(self, state: _JobState) -> None:
        # tm-extract starts, publishes and completes the stage itself with the same claim.
        code = self.extract(state.job)
        if code == 3:
            raise LeaseLost(409, "lease_lost")
        if code == JOB_FAILED:
            raise JobAlreadyFailed("extracting", "extraction_unavailable")
        if code != 0:
            raise JobFailed("extracting", "extraction_failed")

    def _summarizing(self, state: _JobState) -> None:
        # tm-extract summarize starts, publishes and completes the stage itself with the same claim.
        code = self.summarize(state.job)
        if code == 3:
            raise LeaseLost(409, "lease_lost")
        if code == JOB_FAILED:
            raise JobAlreadyFailed("summarizing", "summary_unavailable")
        if code != 0:
            raise JobFailed("summarizing", "summary_failed")

    def _validating(self, state: _JobState) -> None:
        self.api.start(state.job, "validating")
        self.api.complete_stage(state.job, "validating", {"published": False})


# How far inside a run a time before a missing chunk is held: well under the API's tolerance.
_EDGE_S = 0.001
# A chunk that starts more than this after the previous one ends follows a break in capture. The
# chunks of one stretch of capture follow each other to the millisecond.
_BREAK_MS = 500.0


@dataclass(frozen=True)
class _Piece:
    """One downloaded chunk: its file, sequence number, manifest duration and media offset."""

    path: Path
    sequence: int
    duration_ms: float
    start_offset_ms: float = 0.0


def _runs(pieces: Sequence[_Piece]) -> list[tuple[float, float, list[_Piece]]]:
    """A session's chunks split at each missing sequence number and at each break in capture (a
    chunk that starts well after the previous one ends: a pause, or a withdrawal followed by a new
    grant, ADR 037): each run's start and length in seconds on the session's track, and its chunks.
    The track is the manifest's chunks joined in sequence order, as ``TrackMap`` reads it, so a
    segment of a run shifted by that start maps to the run's own media offsets. The speech engine
    hears each run on its own, so no line can join speech from both sides of a break and stretch
    across it. A session captured in one stretch is one run that starts at 0."""
    runs: list[tuple[float, float, list[_Piece]]] = []
    position_ms = 0.0
    previous: _Piece | None = None
    for piece in sorted(pieces, key=lambda p: p.sequence):
        if (
            previous is None
            or piece.sequence != previous.sequence + 1
            or piece.start_offset_ms > previous.start_offset_ms + previous.duration_ms + _BREAK_MS
        ):
            runs.append((position_ms / 1000.0, 0.0, []))
        start_s, length_s, run = runs[-1]
        run.append(piece)
        runs[-1] = (start_s, length_s + piece.duration_ms / 1000.0, run)
        position_ms += piece.duration_ms
        previous = piece
    return runs


def _placed(segment: dict, start_s: float, limit_s: float | None) -> dict:
    """A run's segment on the session's track. In a partial session (``limit_s`` set) its times
    are held inside the run, so a decoder's rounding past the run's end cannot reach a missing
    interval. A complete session keeps its times as they are."""
    times = (segment.get("start_s"), segment.get("end_s"))
    if not all(isinstance(t, (int, float)) and not isinstance(t, bool) for t in times):
        return segment  # build_timeline reports a malformed segment
    if start_s == 0 and limit_s is None:
        return segment
    start, end = times
    if limit_s is not None:
        # The run's end itself is the next chunk's start on the track, past the missing interval.
        inside = max(limit_s - _EDGE_S, 0.0)
        start, end = min(start, inside), min(end, inside)
    return {**segment, "start_s": start + start_s, "end_s": end + start_s}


@dataclass
class _JobState:
    job: Job
    scratch: Path
    beat: Heartbeat | None = None
    manifest: dict = field(default_factory=dict)
    files: dict[str, list[_Piece]] = field(default_factory=dict)
    withdrawn: set[str] = field(default_factory=set)
    downloaded: bool = False
    segments: dict[str, list[dict]] | None = None
    progress_stage: str | None = None
    counts: dict = field(default_factory=dict)


def _counts(state: _JobState, *keys: str) -> dict:
    return {k: state.counts.get(k, 0) for k in keys}
