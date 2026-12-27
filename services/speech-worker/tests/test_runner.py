"""The job runner (Task 3.11): a fake worker API, synthetic FLAC chunks and a scripted transcriber.
No network, no model and no real recording."""

from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path

import numpy as np
import pytest

from tracemate_speech.audio import SAMPLE_RATE, encode_flac
from tracemate_speech.runner import JobRunner, ProjectSpeech, api_lines, extraction_command, respell_command
from tracemate_speech.stage import AllEnginesUnavailable
from tracemate_speech.timeline import build_timeline, parse_manifest
from tracemate_speech.worker_api import ApiError, Job, LeaseLost, Unauthorized

S_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
S_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
T0 = "2026-12-20T17:00:00.000Z"


def flac(seconds: float, seed: int) -> bytes:
    rng = np.random.default_rng(seed)
    return encode_flac((rng.standard_normal(int(seconds * SAMPLE_RATE)) * 0.1).astype(np.float32))


def make_manifest(chunks_a: int = 2, chunks_b: int = 1) -> tuple[dict, dict[tuple[str, int], bytes]]:
    audio: dict[tuple[str, int], bytes] = {}
    chunks = []
    for session, count in ((S_A, chunks_a), (S_B, chunks_b)):
        for sequence in range(count):
            data = flac(1.0, len(audio))
            audio[(session, sequence)] = data
            chunks.append(
                {
                    "sessionId": session,
                    "sequence": sequence,
                    "startOffsetMs": sequence * 1000,
                    "durationMs": 1000,
                    "byteLength": len(data),
                    "sha256": hashlib.sha256(data).hexdigest(),
                }
            )
    sessions = [
        {
            "sessionId": s,
            "participantId": f"participant-{s[0]}",
            "startedAt": T0,
            "clockUncertaintyMs": 40,
            "expectedChunkCount": n,
            "captureGaps": [],
            "clockSamples": [],
        }
        for s, n in ((S_A, chunks_a), (S_B, chunks_b))
    ]
    return {"jobId": "job-1", "inputCoverage": "complete", "sessions": sessions, "chunks": chunks}, audio


class FakeApi:
    """The worker API calls the runner makes, recorded in order."""

    def __init__(self, manifest: dict, audio: dict, withdrawn: tuple[str, ...] = (), lose_at: str | None = None):
        self.manifest_data = manifest
        self.audio = audio
        self.withdrawn = set(withdrawn)
        self.lose_at = lose_at
        self.calls: list[tuple] = []
        self.published: list[dict] | None = None

    def _record(self, *call):
        self.calls.append(call)
        if self.lose_at and call[:2] == tuple(self.lose_at.split(":")):
            raise LeaseLost(409, "lease_lost")

    def heartbeat(self, job):
        pass

    def manifest(self, job):
        self._record("manifest")
        return self.manifest_data

    def start(self, job, stage):
        self._record("start", stage)

    def progress(self, job, stage, fraction):
        self._record("progress", stage)

    def complete_stage(self, job, stage, checkpoint=None):
        self._record("complete", stage, checkpoint)

    def publish_lines(self, job, lines):
        self._record("publish", len(lines))
        self.published = lines
        return {"lineCount": len(lines), "withheldLineCount": 0}

    def fail(self, job, stage, code, message):
        self._record("fail", stage, code)

    def complete_job(self, job):
        self._record("complete_job")

    def fetch_chunk(self, job, chunk, scratch):
        self._record("fetch", chunk["sessionId"][0], chunk["sequence"])
        if chunk["sessionId"] in self.withdrawn:
            return None
        path = scratch / f"{chunk['sessionId']}-{chunk['sequence']}.flac"
        path.write_bytes(self.audio[(chunk["sessionId"], chunk["sequence"])])
        return path


def job(next_stage: str | None = "preparing") -> Job:
    return Job(
        job_id="job-1",
        worker_id="speech-test",
        fencing_token=1,
        next_stage=next_stage,
        completed_stages=(),
        attempt=1,
        heartbeat_seconds=60,
        rerun_mode=None,
    )


class Transcriber:
    """One segment per track, 0.2 s to 1.5 s, saying which track it heard. Remembers track lengths."""

    def __init__(self, fail: Exception | None = None):
        self.fail = fail
        self.lengths: list[float] = []
        self.speech: list[ProjectSpeech] = []

    def __call__(self, audio, speech):
        self.speech.append(speech)
        if self.fail:
            raise self.fail
        self.lengths.append(len(audio) / SAMPLE_RATE)
        n = len(self.lengths)
        return [{"start_s": 0.2, "end_s": 1.5, "text": f"Synthetic track {n}", "language": "en", "engine": "fake"}]


def runner(
    api,
    tmp_path: Path,
    transcribe=None,
    extract_code: int = 0,
    extracted: list | None = None,
    summary_code: int = 0,
    summarized: list | None = None,
):
    def extract(claimed):
        if extracted is not None:
            extracted.append(claimed.fencing_token)
        return extract_code

    def summarize(claimed):
        if summarized is not None:
            summarized.append(claimed.fencing_token)
        return summary_code

    return JobRunner(api, transcribe or Transcriber(), extract, tmp_path / "scratch", summarize)


def stage_calls(api: FakeApi) -> list[tuple]:
    return [c[:2] for c in api.calls if c[0] in ("start", "complete", "publish", "fail", "complete_job")]


def test_runs_every_stage_in_order_and_publishes_the_timeline(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)
    transcriber = Transcriber()
    extracted: list = []
    summarized: list = []
    outcome = runner(api, tmp_path, transcriber, extracted=extracted, summarized=summarized).run(job())
    assert outcome.status == "succeeded"
    assert stage_calls(api) == [
        ("start", "preparing"),
        ("complete", "preparing"),
        ("start", "transcribing"),
        ("complete", "transcribing"),
        ("start", "synchronizing"),
        ("publish", 2),
        ("complete", "synchronizing"),
        ("start", "validating"),
        ("complete", "validating"),
        ("complete_job",),
    ]
    # tm-extract runs the extracting and summarizing stages itself, with the same claim.
    assert extracted == [1]
    assert summarized == [1]
    # Session A's two chunks were joined into one 2 s track.
    assert transcriber.lengths == pytest.approx([2.0, 1.0], abs=0.01)
    assert [(x["line"], x["sessionId"], x["text"]) for x in api.published] == [
        (1, S_A, "Synthetic track 1"),
        (2, S_B, "Synthetic track 2"),
    ]
    first = api.published[0]
    assert (first["startMs"], first["endMs"], first["mediaStartMs"], first["mediaEndMs"]) == (200, 1500, 200, 1500)
    assert "participantId" not in first
    # Checkpoints hold counts only.
    checkpoints = {c[1]: c[2] for c in api.calls if c[0] == "complete"}
    assert checkpoints["transcribing"] == {"transcribedSessions": 2, "segments": 2}
    assert checkpoints["synchronizing"] == {"lines": 2, "withheldLines": 0}
    assert "Synthetic" not in repr(checkpoints)
    assert not (tmp_path / "scratch").exists()


def test_transcribes_with_the_project_speech_settings(tmp_path):
    manifest, audio = make_manifest()
    manifest["speech"] = {"language": "english", "vocabulary": ["TraceMate", "رحلة"]}
    transcriber = Transcriber()
    assert runner(FakeApi(manifest, audio), tmp_path, transcriber).run(job()).status == "succeeded"
    assert transcriber.speech == [ProjectSpeech("en", "TraceMate, رحلة")] * 2


def test_an_api_that_sends_no_speech_settings_still_works(tmp_path):
    manifest, audio = make_manifest()
    transcriber = Transcriber()
    assert runner(FakeApi(manifest, audio), tmp_path, transcriber).run(job()).status == "succeeded"
    assert transcriber.speech == [ProjectSpeech()] * 2


def test_skips_a_withdrawn_participant_and_carries_on(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio, withdrawn=(S_B,))
    outcome = runner(api, tmp_path).run(job())
    assert outcome.status == "succeeded"
    assert outcome.counts["withdrawnSessions"] == 1
    assert [x["sessionId"] for x in api.published] == [S_A]


def test_resumes_at_the_next_stage_and_transcribes_again_for_the_timeline(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)
    outcome = runner(api, tmp_path).run(job("synchronizing"))
    assert outcome.status == "succeeded"
    assert stage_calls(api)[:3] == [("start", "synchronizing"), ("publish", 2), ("complete", "synchronizing")]
    assert ("start", "preparing") not in stage_calls(api)


def test_a_job_with_every_stage_complete_is_only_completed(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)
    assert runner(api, tmp_path).run(job(None)).status == "succeeded"
    assert stage_calls(api) == [("complete_job",)]


def test_fails_with_speech_unavailable_when_no_engine_answers(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)
    outcome = runner(api, tmp_path, Transcriber(AllEnginesUnavailable(0, 60.0, ["quota"]))).run(job())
    assert (outcome.status, outcome.stage, outcome.code) == ("failed", "transcribing", "speech_unavailable")
    assert api.calls[-1] == ("fail", "transcribing", "speech_unavailable")
    assert not (tmp_path / "scratch").exists()


def test_fails_the_extracting_stage_when_tm_extract_fails(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)
    outcome = runner(api, tmp_path, extract_code=1).run(job("extracting"))
    assert (outcome.status, outcome.stage, outcome.code) == ("failed", "extracting", "extraction_failed")


def test_fails_the_summarizing_stage_when_tm_extract_summarize_fails(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)
    outcome = runner(api, tmp_path, summary_code=1).run(job("summarizing"))
    assert (outcome.status, outcome.stage, outcome.code) == ("failed", "summarizing", "summary_failed")
    assert api.calls[-1] == ("fail", "summarizing", "summary_failed")


@pytest.mark.parametrize(
    ("stage", "public_code"), [("extracting", "extraction_unavailable"), ("summarizing", "summary_unavailable")]
)
def test_reports_the_failure_tm_extract_already_sent(tmp_path, stage, public_code):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)
    codes = {"extract_code": 4} if stage == "extracting" else {"summary_code": 4}
    outcome = runner(api, tmp_path, **codes).run(job(stage))
    assert (outcome.status, outcome.stage, outcome.code) == ("failed", stage, public_code)
    assert not any(c[0] == "fail" for c in api.calls)  # the job is failed once, by tm-extract


def test_stops_quietly_when_tm_extract_summarize_lost_the_lease(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)
    outcome = runner(api, tmp_path, summary_code=3).run(job("summarizing"))
    assert outcome.status == "lease_lost"
    assert not any(c[0] == "fail" for c in api.calls)


def test_the_commands_name_the_stage_and_the_claim(monkeypatch):
    seen: list = []
    monkeypatch.setattr(
        "tracemate_speech.runner.subprocess.run",
        lambda args, check: seen.append(args) or type("Done", (), {"returncode": 0})(),
    )
    claimed = job("extracting")
    assert extraction_command("http://api", ("tm-extract",))(claimed) == 0
    assert extraction_command("http://api", ("tm-extract",), "summarize")(claimed) == 0
    assert [args[:2] for args in seen] == [["tm-extract", "stage"], ["tm-extract", "summarize"]]
    assert seen[1][2:] == [
        "--api",
        "http://api",
        "--job",
        claimed.job_id,
        "--worker-id",
        claimed.worker_id,
        "--fencing-token",
        str(claimed.fencing_token),
    ]


def test_stops_quietly_when_tm_extract_lost_the_lease(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)
    outcome = runner(api, tmp_path, extract_code=3).run(job("extracting"))
    assert outcome.status == "lease_lost"
    assert not any(c[0] == "fail" for c in api.calls)


def test_a_lost_lease_stops_without_failing_and_clears_the_audio(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio, lose_at="start:transcribing")
    outcome = runner(api, tmp_path).run(job())
    assert outcome.status == "lease_lost"
    assert not any(c[0] in ("fail", "complete_job") for c in api.calls)
    assert not (tmp_path / "scratch").exists()


def test_an_unreadable_chunk_fails_with_audio_unavailable(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)

    def broken(job, chunk, scratch):
        raise ApiError(503, "audio_chunk_unavailable")

    api.fetch_chunk = broken
    outcome = runner(api, tmp_path).run(job())
    assert (outcome.status, outcome.stage, outcome.code) == ("failed", "preparing", "audio_unavailable")


def test_an_unexpected_error_fails_with_a_generic_public_code(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)
    outcome = runner(api, tmp_path, Transcriber(RuntimeError("secret detail"))).run(job())
    assert (outcome.code, outcome.stage) == ("worker_error", "transcribing")
    assert "secret" not in repr(api.calls)


def test_a_refused_token_is_raised(tmp_path):
    manifest, audio = make_manifest()
    api = FakeApi(manifest, audio)

    def refuse(job):
        raise Unauthorized(401, "worker_unauthorized")

    api.manifest = refuse
    with pytest.raises(Unauthorized):
        runner(api, tmp_path).run(job())


def test_api_lines_give_every_line_a_positive_length():
    manifest, _ = make_manifest()
    timeline = build_timeline(
        parse_manifest(manifest),
        {S_A: [{"start_s": 0.5, "end_s": 0.5, "text": "Instant"}], S_B: []},
    )
    [line] = api_lines(timeline)
    assert line["endMs"] == line["startMs"] + 1
    assert line["mediaEndMs"] == line["mediaStartMs"] + 1
    assert set(line) == {
        "line",
        "sessionId",
        "startMs",
        "endMs",
        "uncertaintyMs",
        "mediaStartMs",
        "mediaEndMs",
        "language",
        "text",
        "flags",
        "duplicateOf",
    }


def holed_manifest(received: list[int], expected: int) -> tuple[dict, dict[tuple[str, int], bytes]]:
    """Session A received only ``received`` of ``expected`` 1 s chunks (FIX-04); B is complete."""
    manifest, audio = make_manifest(chunks_a=expected, chunks_b=1)
    manifest["inputCoverage"] = "partial"
    manifest["chunks"] = [c for c in manifest["chunks"] if c["sessionId"] != S_A or c["sequence"] in received]
    missing = [s for s in range(expected) if s not in received]
    manifest["sessions"][0]["missingIntervals"] = [
        {"startOffsetMs": s * 1000, "endOffsetMs": None if s == expected - 1 else (s + 1) * 1000} for s in missing
    ]
    return manifest, audio


@pytest.mark.parametrize(
    ("received", "expected", "runs"),
    [
        ([1, 2], 3, [(0.0, 2.0)]),  # the first chunk is missing
        ([0, 2], 3, [(0.0, 1.0), (1.0, 1.0)]),  # a middle chunk
        ([0, 1], 3, [(0.0, 2.0)]),  # the final chunk
        ([0], 2, [(0.0, 1.0)]),  # a segment longer than the audio before the missing final chunk
        ([0, 2, 3, 5], 7, [(0.0, 1.0), (1.0, 2.0), (3.0, 1.0)]),  # several
    ],
)
def test_never_joins_audio_across_a_missing_chunk(tmp_path, received, expected, runs):
    manifest, audio = holed_manifest(received, expected)
    api = FakeApi(manifest, audio)
    transcriber = Transcriber()
    outcome = runner(api, tmp_path, transcriber).run(job())
    assert outcome.status == "succeeded"
    # One track per run of consecutive chunks, then session B's.
    assert transcriber.lengths == pytest.approx([length for _, length in runs] + [1.0], abs=0.01)
    lines = [x for x in api.published if x["sessionId"] == S_A]
    by_sequence = {c["sequence"]: c for c in manifest["chunks"] if c["sessionId"] == S_A}
    for line, (track_start, length) in zip(lines, runs, strict=True):
        # The segment says 0.2 s to 1.5 s of its run, held inside the run.
        first = sorted(by_sequence)[round(track_start)]
        start = by_sequence[first]["startOffsetMs"]
        assert line["mediaStartMs"] == pytest.approx(start + 200, abs=1)
        assert line["mediaEndMs"] <= start + length * 1000 + 1
        # No line covers a sequence that is missing.
        covered = range(int(line["mediaStartMs"] // 1000), int((line["mediaEndMs"] - 1) // 1000) + 1)
        assert set(covered) <= set(received)


def test_a_complete_session_is_still_one_track(tmp_path):
    manifest, audio = make_manifest(chunks_a=3, chunks_b=1)
    transcriber = Transcriber()
    assert runner(FakeApi(manifest, audio), tmp_path, transcriber).run(job()).status == "succeeded"
    assert transcriber.lengths == pytest.approx([3.0, 1.0], abs=0.01)


def gapped_manifest(offsets_ms: list[int]) -> tuple[dict, dict[tuple[str, int], bytes]]:
    """Session A: 1 s chunks numbered in order, captured at ``offsets_ms`` (a jump is a break in
    capture: a pause, or a withdrawal and a new grant, ADR 037). B is one complete chunk."""
    manifest, audio = make_manifest(chunks_a=len(offsets_ms), chunks_b=1)
    for chunk in manifest["chunks"]:
        if chunk["sessionId"] == S_A:
            chunk["startOffsetMs"] = offsets_ms[chunk["sequence"]]
    return manifest, audio


class WholeTrack(Transcriber):
    """One segment from the first to the last sample of whatever it hears: the worst case, a
    speaker talking up to the moment capture stopped and again from the moment it restarted."""

    def __call__(self, audio, speech):
        self.lengths.append(len(audio) / SAMPLE_RATE)
        return [{"start_s": 0.0, "end_s": len(audio) / SAMPLE_RATE, "text": "Synthetic speech", "language": "en"}]


def test_never_joins_audio_across_a_break_in_capture(tmp_path):
    # Two chunks, a 59 s consent gap, two more: one session, as the desktop sends it.
    manifest, audio = gapped_manifest([0, 1000, 61000, 62000])
    api = FakeApi(manifest, audio)
    transcriber = WholeTrack()
    assert runner(api, tmp_path, transcriber).run(job()).status == "succeeded"
    # Each side of the gap is heard on its own, then session B.
    assert transcriber.lengths == pytest.approx([2.0, 2.0, 1.0], abs=0.01)
    lines = sorted((x for x in api.published if x["sessionId"] == S_A), key=lambda x: x["mediaStartMs"])
    assert len(lines) == 2
    before, after = lines
    # Every line keeps the media and meeting times of its own audio, and none reaches into the gap.
    assert before["mediaStartMs"] == pytest.approx(0, abs=1)
    assert before["mediaEndMs"] <= 2000 + 1
    assert after["mediaStartMs"] == pytest.approx(61000, abs=1)
    assert after["mediaEndMs"] <= 63000 + 1
    # Meeting times count from the timeline's start, which is both sessions' first sample here.
    assert before["startMs"] == pytest.approx(0, abs=1)
    assert before["endMs"] <= 2000 + 1
    assert after["startMs"] == pytest.approx(61000, abs=1)
    assert after["endMs"] <= 63000 + 1


def test_a_break_after_a_missing_chunk_and_several_breaks_each_split(tmp_path):
    # Sequence 2 is missing, then a pause before sequence 4: three runs.
    manifest, audio = gapped_manifest([0, 1000, 2000, 3000, 30000, 31000])
    manifest["chunks"] = [c for c in manifest["chunks"] if c["sessionId"] != S_A or c["sequence"] != 2]
    manifest["inputCoverage"] = "partial"
    manifest["sessions"][0]["missingIntervals"] = [{"startOffsetMs": 2000, "endOffsetMs": 3000}]
    api = FakeApi(manifest, audio)
    transcriber = WholeTrack()
    assert runner(api, tmp_path, transcriber).run(job()).status == "succeeded"
    assert transcriber.lengths == pytest.approx([2.0, 1.0, 2.0, 1.0], abs=0.01)
    spans = sorted((x["mediaStartMs"], x["mediaEndMs"]) for x in api.published if x["sessionId"] == S_A)
    assert spans == [
        pytest.approx((0, 2000), abs=1),
        pytest.approx((3000, 4000), abs=1),
        pytest.approx((30000, 32000), abs=1),
    ]


@pytest.mark.parametrize("offsets", [[0, 1000, 2000], [0, 1001, 1999], [0, 1000, 2500]])
def test_chunks_of_one_stretch_of_capture_stay_one_track(tmp_path, offsets):
    # Millisecond rounding, or less than half a second between chunks, is not a break.
    manifest, audio = gapped_manifest(offsets)
    transcriber = Transcriber()
    assert runner(FakeApi(manifest, audio), tmp_path, transcriber).run(job()).status == "succeeded"
    assert transcriber.lengths == pytest.approx([3.0, 1.0], abs=0.01)


ARABIC_LINE = "خلصت المينيو سكرين"
FIXED_LINE = "خلصت الـ menu screen"


def says(text: str):
    return lambda audio, speech: [{"start_s": 0.2, "end_s": 1.5, "text": text, "language": "ar", "engine": "fake"}]


def with_respell(api, tmp_path, respell, text=ARABIC_LINE):
    job_runner = runner(api, tmp_path, transcribe=says(text))
    job_runner.respell = respell
    return job_runner


def test_english_words_are_corrected_before_the_lines_are_published(tmp_path):
    manifest, audio = make_manifest()
    manifest["speech"] = {"language": "auto", "vocabulary": ["menu screen"]}
    plain = FakeApi(manifest, audio)
    runner(plain, tmp_path, transcribe=says(ARABIC_LINE)).run(job())
    asked: list = []

    def respell(lines, speech):
        asked.append((lines, speech.vocabulary))
        return {1: FIXED_LINE, 99: "a line that does not exist"}

    api = FakeApi(manifest, audio)
    outcome = with_respell(api, tmp_path, respell).run(job())
    assert outcome.status == "succeeded" and outcome.counts["respelledLines"] == 1
    assert asked[0][1] == "menu screen"
    assert [x["text"] for x in api.published] == [FIXED_LINE, ARABIC_LINE]
    # Only the text differs: times, order, flags and duplicates are those of the uncorrected run.
    assert [{**x, "text": ""} for x in api.published] == [{**x, "text": ""} for x in plain.published]


def test_a_transcript_is_published_as_heard_when_nothing_can_be_corrected(tmp_path):
    manifest, audio = make_manifest()
    for answer in ({}, {1: "  "}):
        api = FakeApi(manifest, audio)
        assert with_respell(api, tmp_path, lambda lines, speech, a=answer: a).run(job()).status == "succeeded"
        assert {x["text"] for x in api.published} == {ARABIC_LINE}


def test_an_english_transcript_is_not_sent_for_correction(tmp_path):
    def respell(lines, speech):
        raise AssertionError("no line has Arabic letters")

    api = FakeApi(*make_manifest())
    assert with_respell(api, tmp_path, respell, "The menu screen is done").run(job()).status == "succeeded"


def test_the_respell_command_sends_the_text_on_stdin(monkeypatch, caplog):
    seen: list = []

    def run(args, **options):
        seen.append((args, json.loads(options["input"])))
        answer = {"lines": [{"line": 3, "text": FIXED_LINE}], "words": 1, "unreadLines": 2, "models": ["m"]}
        return subprocess.CompletedProcess(args, 0, json.dumps(answer).encode())

    monkeypatch.setattr("tracemate_speech.runner.subprocess.run", run)
    lines = [{"line": 3, "text": ARABIC_LINE, "sessionId": S_A}]
    assert respell_command()(lines, ProjectSpeech("ar", "menu")) == {3: FIXED_LINE}
    assert seen == [(["tm-extract", "respell"], {"lines": [{"line": 3, "text": ARABIC_LINE}], "vocabulary": "menu"})]
    assert "2 lines" in caplog.text
    respell_command(vocabulary="cart")(lines, ProjectSpeech("ar", "menu"))
    assert seen[1][1]["vocabulary"] == "cart"


@pytest.mark.parametrize(
    "result",
    [
        FileNotFoundError("tm-extract"),
        subprocess.TimeoutExpired("tm-extract", 1),
        subprocess.CompletedProcess([], 2, b""),
        subprocess.CompletedProcess([], 0, b"not json"),
        subprocess.CompletedProcess([], 0, b"[]"),
    ],
)
def test_a_failed_respell_command_changes_nothing_and_logs_no_text(monkeypatch, caplog, result):
    def run(args, **options):
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr("tracemate_speech.runner.subprocess.run", run)
    assert respell_command()([{"line": 1, "text": ARABIC_LINE}], ProjectSpeech()) == {}
    assert "keep the speech engine's spelling" in caplog.text
    assert ARABIC_LINE not in caplog.text
