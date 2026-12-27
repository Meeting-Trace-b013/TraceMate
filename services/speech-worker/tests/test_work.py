"""``tm-speech work`` (Task 3.11): the claim loop with a fake API and runner, and the command's guards.
No network and no model."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from tracemate_speech import cli
from tracemate_speech.engines.scripted import PlaceholderTranscriber
from tracemate_speech.runner import Outcome, ProjectSpeech
from tracemate_speech.work import describe, extract_command, job_settings, new_worker_id, third_party, work_loop
from tracemate_speech.worker_api import ApiError, Job, Unauthorized


def job(job_id: str = "job-1") -> Job:
    return Job(job_id, "speech-test", 1, "preparing", (), 1, 20, None)


class Api:
    def __init__(self, *answers):
        self.answers = list(answers)

    def claim(self):
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


class Runner:
    def __init__(self, *outcomes):
        self.outcomes = list(outcomes)
        self.ran: list[str] = []

    def run(self, claimed):
        self.ran.append(claimed.job_id)
        outcome = self.outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome


class Stop(Exception):
    pass


def test_runs_jobs_and_waits_longer_while_the_queue_is_empty():
    sleeps: list[float] = []

    def sleep(seconds):
        sleeps.append(seconds)
        if len(sleeps) == 5:
            raise Stop

    api = Api(job("a"), None, None, job("b"), None, None, None, None, None)
    runner = Runner(Outcome("succeeded", counts={"lines": 3}), Outcome("failed", "transcribing", "speech_unavailable"))
    said: list[str] = []
    with pytest.raises(Stop):
        work_loop(api, runner, poll_s=5, sleep=sleep, say=said.append)
    assert runner.ran == ["a", "b"]
    assert sleeps == [5, 10, 5, 10, 20]  # the wait resets after a job and stops growing at 30 s
    assert "a: processing complete (lines 3)." in said
    assert "b: failed at transcribing with speech_unavailable." in said


def test_once_runs_one_job_or_reports_an_empty_queue():
    said: list[str] = []
    assert work_loop(Api(None), Runner(), once=True, say=said.append) == 0
    assert said == ["No job is waiting."]
    assert work_loop(Api(job()), Runner(Outcome("succeeded")), once=True, say=said.append) == 0
    assert work_loop(Api(job()), Runner(Outcome("failed", "x", "worker_error")), once=True, say=said.append) == 1


def test_an_unreachable_api_is_retried_and_a_refused_token_stops():
    sleeps: list[float] = []
    api = Api(ApiError(0, "api_unreachable"), Unauthorized(401, "worker_unauthorized"))
    said: list[str] = []
    assert work_loop(api, Runner(), sleep=sleeps.append, say=said.append) == 2
    assert sleeps == [5.0]
    assert any("WORKER_API_TOKEN" in line for line in said)
    assert work_loop(Api(job()), Runner(Unauthorized(401, "x")), say=said.append) == 2
    assert work_loop(Api(ApiError(0, "api_unreachable")), Runner(), once=True, say=said.append) == 1


def test_helpers():
    assert new_worker_id() != new_worker_id()
    assert new_worker_id().startswith("speech-")
    assert extract_command(None) == ["tm-extract"]
    assert third_party([PlaceholderTranscriber()]) == []
    assert describe("j", Outcome("lease_lost")) == "j: stopped, this worker no longer holds the job."


def test_job_settings_come_from_the_project():
    env = {"TM_SPEECH_LANGUAGE": "mixed", "TM_SPEECH_VOCABULARY": "worker words"}

    def used(project, language=None, vocabulary=None):
        settings = job_settings(project, language, vocabulary, env)
        return settings.language_mode, settings.vocabulary

    assert used(ProjectSpeech("en", "TraceMate, backend")) == ("en", "TraceMate, backend")
    assert used(ProjectSpeech("ar", "")) == ("ar", "")  # an empty list stays empty
    assert used(ProjectSpeech("en", "TraceMate"), "auto", "flag words") == ("auto", "flag words")
    assert used(ProjectSpeech()) == ("mixed", "worker words")  # an API that sends no settings
    assert job_settings(ProjectSpeech(), None, None, {}).language_mode == "ar"


def test_work_hands_the_project_settings_to_the_speech_stage(monkeypatch, tmp_path):
    monkeypatch.setenv("WORKER_API_TOKEN", "t" * 40)
    monkeypatch.setenv("TM_SPEECH_LANGUAGE", "ar")
    heard = []

    class Stage:
        def __init__(self, engines, vad, detector):
            self.vad = vad

        def run(self, audio, settings):
            heard.append((settings.language_mode, settings.vocabulary))
            return SimpleNamespace(segments=[])

    class Loop:
        def __init__(self, api, transcribe, *rest, **seams):
            transcribe(None, ProjectSpeech("en", "TraceMate"))
            transcribe(None, ProjectSpeech("auto", ""))

    monkeypatch.setattr(cli, "SpeechStage", Stage)
    monkeypatch.setattr(cli, "JobRunner", Loop)
    monkeypatch.setattr(cli, "work_loop", lambda *args, **kwargs: 0)
    args = ["--env-file", "missing.env", "work", "--engines", "placeholder", "--vad", "energy", "--once"]
    assert cli.main([*args, "--scratch", str(tmp_path)]) == 0
    assert heard == [("en", "TraceMate"), ("auto", "")]


def test_work_needs_a_token(monkeypatch, capsys):
    monkeypatch.delenv("WORKER_API_TOKEN", raising=False)
    assert cli.main(["--env-file", "missing.env", "work", "--engines", "placeholder", "--once"]) == 2
    assert "WORKER_API_TOKEN" in capsys.readouterr().err


def test_work_refuses_third_party_engines_without_the_consent_flag(monkeypatch, capsys):
    monkeypatch.setenv("WORKER_API_TOKEN", "t" * 40)
    monkeypatch.setenv("GROQ_API_KEY", "synthetic-key")
    monkeypatch.delenv("TM_ALLOW_PROVIDERS", raising=False)
    assert cli.main(["--env-file", "missing.env", "work", "--engines", "groq:whisper-large-v3", "--once"]) == 2
    err = capsys.readouterr().err
    assert "ADR 030" in err and "--allow-providers" in err
    assert "synthetic-key" not in err


def test_work_runs_once_against_the_api(monkeypatch, capsys, tmp_path):
    monkeypatch.setenv("WORKER_API_TOKEN", "t" * 40)
    claims: list[dict] = []

    def claim(self):
        claims.append({"worker": self.worker_id, "url": self.base_url})
        return None

    monkeypatch.setattr(cli.WorkerApi, "claim", claim)
    code = cli.main(
        [
            "--env-file",
            "missing.env",
            "work",
            "--engines",
            "placeholder",
            "--vad",
            "energy",
            "--once",
            "--api",
            "http://127.0.0.1:3999/",
            "--scratch",
            str(tmp_path / "scratch"),
        ]
    )
    assert code == 0
    assert claims[0]["url"] == "http://127.0.0.1:3999"
    out = capsys.readouterr().out
    assert "engines: placeholder" in out and "No job is waiting." in out
    assert "t" * 40 not in out
