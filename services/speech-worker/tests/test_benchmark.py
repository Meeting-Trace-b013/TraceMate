import csv
import json
import logging

import pytest
import soundfile as sf

from tests.helpers import result, synthetic_track
from tracemate_speech import config
from tracemate_speech.audio import SAMPLE_RATE
from tracemate_speech.engines.base import EngineUnavailable
from tracemate_speech.engines.scripted import ScriptedTranscriber
from tracemate_speech.evaluation.benchmark import default_label, run_configuration
from tracemate_speech.evaluation.cli import main as eval_main
from tracemate_speech.evaluation.dataset import load_manifest
from tracemate_speech.evaluation.report import run_speed
from tracemate_speech.stage import SpeechSettings
from tracemate_speech.vad import EnergyVad

LAYOUT = [("silence", 1), ("speech", 2), ("silence", 1)]


def make_dataset(root, ids=("rec-ar", "rec-en", "rec-mixed")):
    (root / "audio").mkdir(parents=True)
    (root / "references").mkdir()
    recordings = []
    for rec_id, language in zip(ids, ("ar", "en", "mixed"), strict=False):
        sf.write(root / "audio" / f"{rec_id}.wav", synthetic_track(LAYOUT), SAMPLE_RATE)
        (root / "references" / f"{rec_id}.txt").write_text("كلام الاجتماع", encoding="utf-8")
        recordings.append(
            {
                "id": rec_id,
                "audio": f"audio/{rec_id}.wav",
                "reference": f"references/{rec_id}.txt",
                "language": language,
                "consent": "synthetic",
            }
        )
    manifest = root / "manifest.json"
    manifest.write_text(json.dumps({"dataset": "bench-test", "recordings": recordings}), encoding="utf-8")
    return manifest


def engine_saying(text="كلام الاجتماع", name="groq:whisper-large-v3"):
    return ScriptedTranscriber(name, lambda *_: result((0.0, 1.0, text), model=name))


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        self.t += 2.0  # every reading advances two seconds of "work"
        return self.t


def test_default_label():
    assert default_label("groq:whisper-large-v3", "ar") == "groq-whisper-large-v3@ar"
    assert default_label("local:large-v3-turbo", "mixed", "TraceMate") == "local-large-v3-turbo@mixed+vocab"


def test_run_writes_transcripts_and_numbers_only_run_file(tmp_path):
    dataset = load_manifest(make_dataset(tmp_path / "set"))
    engine = engine_saying()
    run = run_configuration(
        dataset,
        engine,
        EnergyVad(),
        SpeechSettings("ar", vocabulary="TraceMate, Groq"),
        tmp_path / "runs",
        clock=Clock(),
        progress=lambda _: None,
    )
    out = tmp_path / "runs" / "groq-whisper-large-v3@ar+vocab"
    assert run.out_dir == out and run.failed == []
    assert (out / "rec-ar.txt").read_text(encoding="utf-8").strip() == "كلام الاجتماع"
    lines = json.loads((out / "rec-ar.json").read_text(encoding="utf-8"))["segments"]
    assert lines[0]["engine"] == "groq:whisper-large-v3"
    meta = json.loads((out / "run.json").read_text(encoding="utf-8"))
    assert meta["engine"] == "groq:whisper-large-v3" and meta["vad"] == "energy"
    assert meta["vocabulary_terms"] == 2
    assert [r["status"] for r in meta["recordings"]] == ["done", "done", "done"]
    assert meta["recordings"][0]["audio_s"] == pytest.approx(4.0)
    assert "كلام" not in (out / "run.json").read_text(encoding="utf-8")  # numbers only
    assert run_speed(out / "run.json") == pytest.approx(4.0 / 2.0)


def test_finished_recordings_are_skipped_on_the_next_run(tmp_path):
    dataset = load_manifest(make_dataset(tmp_path / "set"))
    first = engine_saying()
    run_configuration(dataset, first, EnergyVad(), SpeechSettings(), tmp_path / "runs", progress=lambda _: None)
    second = engine_saying()
    run = run_configuration(dataset, second, EnergyVad(), SpeechSettings(), tmp_path / "runs", progress=lambda _: None)
    assert second.calls == []
    assert [r.status for r in run.recordings] == ["skipped"] * 3
    meta = json.loads((run.out_dir / "run.json").read_text(encoding="utf-8"))
    assert meta["recordings"][0]["audio_s"] == pytest.approx(4.0)  # earlier timing kept for the speed column
    redo = engine_saying()
    run_configuration(
        dataset, redo, EnergyVad(), SpeechSettings(), tmp_path / "runs", redo=True, progress=lambda _: None
    )
    assert len(redo.calls) == 3


def test_short_rate_limit_waits_then_continues(tmp_path):
    dataset = load_manifest(make_dataset(tmp_path / "set"))
    calls = {"n": 0}

    def respond(*_):
        calls["n"] += 1
        if calls["n"] == 2:
            raise EngineUnavailable("rate limit", retry_after=30)
        return result((0.0, 1.0, "كلام"))

    waited = []
    engine = ScriptedTranscriber("groq:whisper-large-v3", respond)
    run = run_configuration(
        dataset,
        engine,
        EnergyVad(),
        SpeechSettings(),
        tmp_path / "runs",
        sleep=waited.append,
        progress=lambda _: None,
    )
    assert waited == [pytest.approx(30, abs=0.5)] and run.failed == []


def test_long_rate_limit_stops_and_marks_the_rest(tmp_path):
    dataset = load_manifest(make_dataset(tmp_path / "set"))
    calls = {"n": 0}

    def respond(*_):
        calls["n"] += 1
        if calls["n"] >= 2:
            raise EngineUnavailable("daily quota", retry_after=3600)
        return result((0.0, 1.0, "كلام"))

    engine = ScriptedTranscriber("groq:whisper-large-v3", respond)
    run = run_configuration(dataset, engine, EnergyVad(), SpeechSettings(), tmp_path / "runs", progress=lambda _: None)
    assert [r.status for r in run.recordings] == ["done", "failed", "failed"]
    assert "retry in 3600" in run.recordings[1].error
    assert run.recordings[2].error == "not attempted (engine unavailable)"
    assert calls["n"] == 2  # the third recording was not sent
    # Next day: only the two unfinished recordings are sent.
    later = engine_saying()
    run = run_configuration(dataset, later, EnergyVad(), SpeechSettings(), tmp_path / "runs", progress=lambda _: None)
    assert len(later.calls) == 2
    assert [r.status for r in run.recordings] == ["skipped", "done", "done"]


def test_undecodable_audio_is_reported(tmp_path):
    root = tmp_path / "set"
    dataset = load_manifest(make_dataset(root))
    (root / "audio" / "rec-en.wav").write_bytes(b"broken")
    run = run_configuration(
        dataset,
        engine_saying(),
        EnergyVad(),
        SpeechSettings(),
        tmp_path / "runs",
        load_audio=lambda p: (_ for _ in ()).throw(ValueError("x")) if "rec-en" in p.name else synthetic_track(LAYOUT),
        progress=lambda _: None,
    )
    assert [r.status for r in run.recordings] == ["done", "failed", "done"]


def test_cli_transcribe_then_score_with_speed(tmp_path, capsys):
    manifest = make_dataset(tmp_path / "set")
    runs = tmp_path / "runs"
    base = ["--env-file", str(tmp_path / "none.env")]
    code = eval_main(
        [*base, "transcribe", str(manifest), "--engine", "placeholder", "--runs", str(runs), "--vad", "energy"]
    )
    assert code == 0
    assert (runs / "placeholder@ar" / "rec-mixed.txt").is_file()
    code = eval_main([*base, "score", str(manifest), "--hypotheses", str(runs), "--out", str(tmp_path / "results")])
    assert code == 0
    printed = capsys.readouterr().out
    assert "| placeholder@ar | all | 3 |" in printed
    with (tmp_path / "results" / "summary.csv").open(encoding="utf-8") as f:
        row = next(r for r in csv.DictReader(f) if r["language"] == "all")
    assert row["wer_pct"] == "100.0"  # the placeholder writes no real words
    assert "speed_x_realtime" in row  # empty here: the placeholder takes ~0 s of work


def test_cli_transcribe_refuses_an_invalid_set_and_bad_options(tmp_path, capsys):
    manifest = make_dataset(tmp_path / "set")
    (tmp_path / "set" / "audio" / "rec-ar.wav").unlink()
    base = ["--env-file", str(tmp_path / "none.env"), "transcribe", str(manifest), "--runs", str(tmp_path / "r")]
    assert eval_main([*base, "--engine", "placeholder"]) == 1
    assert "audio file not found" in capsys.readouterr().out
    manifest = make_dataset(tmp_path / "set2")
    base[3] = str(manifest)
    assert eval_main([*base, "--engine", "placeholder", "placeholder", "--label", "x"]) == 2
    assert eval_main([*base, "--engine", "placeholder,placeholder"]) == 2


def test_empty_windows_variable_does_not_hide_the_env_file(tmp_path, monkeypatch, caplog):
    file = tmp_path / ".env"
    file.write_text("GROQ_API_KEY=from-file\n", encoding="utf-8")
    env = {"GROQ_API_KEY": ""}
    config.load_env_file(file, env)
    assert env["GROQ_API_KEY"] == "from-file"
    with caplog.at_level(logging.WARNING):
        config.load_env_file(tmp_path / "missing.env", {})
        config.build_engines("groq:whisper-large-v3,placeholder", {})
    assert "missing.env, which does not exist" in caplog.text
