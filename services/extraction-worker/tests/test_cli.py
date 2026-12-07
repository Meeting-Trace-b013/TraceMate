import json
import shutil

import pytest

from tests.helpers import EXAMPLE, MANIFEST
from tracemate_extraction import cli
from tracemate_extraction.evaluation.run import default_label
from tracemate_extraction.llm import ModelChain, ModelUnavailable, ScriptedChat

NO_ENV = ["--env-file", "missing.env"]


def replies():
    return [json.loads((EXAMPLE / "model-replies" / f"{m}.json").read_text("utf-8")) for m in MEETINGS]


MEETINGS = ["en-01", "en-02", "ar-01", "ar-02", "mixed-01", "mixed-02"]


def use_model(monkeypatch, answers, name="groq:test"):
    model = ScriptedChat(answers, name)
    monkeypatch.setattr(cli, "build_chain", lambda spec=None: ModelChain([model]))
    return model


def test_validate_the_synthetic_set(capsys):
    assert cli.main([*NO_ENV, "validate", str(MANIFEST)]) == 0
    assert "6 meetings (ar 2, en 2, mixed 2), 48 expected items, 0 errors" in capsys.readouterr().out


def test_validate_reports_broken_labels(tmp_path, capsys):
    shutil.copytree(EXAMPLE, tmp_path / "set")
    labels = tmp_path / "set" / "labels" / "en-01.json"
    data = json.loads(labels.read_text("utf-8"))
    data["items"][1]["owner"] = "Mona"
    data["meetingDate"] = "2026-12-08"
    labels.write_text(json.dumps(data), "utf-8")
    assert cli.main([*NO_ENV, "validate", str(tmp_path / "set" / "manifest.json")]) == 1
    out = capsys.readouterr().out
    assert "owner 'Mona' is not a meeting member" in out
    assert "meetingDate differs" in out


def test_run_then_score(monkeypatch, tmp_path, capsys):
    use_model(monkeypatch, replies())
    runs = tmp_path / "runs"
    assert cli.main([*NO_ENV, "run", str(MANIFEST), "--runs", str(runs), "--chain", "groq:test"]) == 0
    folder = runs / "groq-test"
    assert sorted(p.name for p in folder.iterdir()) == sorted([f"{m}.json" for m in MEETINGS] + ["run.json"])
    run = json.loads((folder / "run.json").read_text("utf-8"))
    assert run["prompt"] == "tm-extract-3"
    assert run["flags"]["no_evidence"] == 1
    assert {m["status"] for m in run["meetings"]} == {"done"}
    titles = [i["title"] for m in MEETINGS for i in json.loads((folder / f"{m}.json").read_text("utf-8"))["items"]]
    assert not any(t in (folder / "run.json").read_text("utf-8") for t in titles)  # run.json: numbers only

    out_dir = tmp_path / "results"
    assert cli.main([*NO_ENV, "score", str(MANIFEST), "--predictions", str(runs), "--out", str(out_dir)]) == 0
    printed = capsys.readouterr().out
    assert "| groq-test | all | 6 | 48 | 49 | 95.9 | 97.9 | 96.9 |" in printed
    assert (out_dir / "summary.md").is_file()


def test_run_resumes_and_stops_on_a_long_rate_limit(monkeypatch, tmp_path, capsys):
    answers = replies()
    use_model(monkeypatch, answers[:2] + [ModelUnavailable("rate limited", 3600)])
    runs = tmp_path / "runs"
    args = [*NO_ENV, "run", str(MANIFEST), "--runs", str(runs), "--label", "cfg"]
    assert cli.main(args) == 1
    run = json.loads((runs / "cfg" / "run.json").read_text("utf-8"))
    assert [m["status"] for m in run["meetings"]] == ["done", "done", "failed", "failed", "failed", "failed"]
    assert run["meetings"][3]["error"].startswith("not attempted")
    assert "Run the same command again later" in capsys.readouterr().out

    model = use_model(monkeypatch, answers[2:])
    assert cli.main(args) == 0
    assert len(model.calls) == 4  # the two finished meetings were skipped
    run = json.loads((runs / "cfg" / "run.json").read_text("utf-8"))
    assert [m["status"] for m in run["meetings"]] == ["skipped", "skipped", "done", "done", "done", "done"]
    assert run["meetings"][0]["items"] == 4


def test_extract_one_transcript(monkeypatch, tmp_path, capsys):
    use_model(monkeypatch, [replies()[0]])
    out = tmp_path / "items.json"
    transcript = EXAMPLE / "transcripts" / "en-01.json"
    args = ["extract", str(transcript), "--meeting-date", "2026-12-07", "--members", "Sara, Omar, Lina"]
    assert cli.main([*NO_ENV, *args, "--language", "en", "--out", str(out)]) == 0
    data = json.loads(out.read_text("utf-8"))
    assert data["items"][1]["deadline"] == "2026-12-10"
    assert "keep it outside Git" in capsys.readouterr().out


def test_score_details_and_date_commands(capsys):
    predictions = str(EXAMPLE / "predictions")
    assert cli.main([*NO_ENV, "score", str(MANIFEST), "--predictions", predictions, "--details"]) == 0
    out = capsys.readouterr().out
    assert "en-01 missed   question" in out
    assert "ar-02 extra    task" in out
    assert cli.main([*NO_ENV, "date", "بعد بكرة", "--meeting-date", "2026-12-13"]) == 0
    assert capsys.readouterr().out.startswith("2026-12-15")


def test_errors_exit_with_code_2(tmp_path, capsys):
    assert cli.main([*NO_ENV, "validate", str(tmp_path / "missing.json")]) == 2
    assert "file not found" in capsys.readouterr().err
    with pytest.raises(SystemExit):
        cli.main(["unknown"])


def test_default_labels():
    assert default_label("groq:openai/gpt-oss-120b") == "groq-openai-gpt-oss-120b"
    assert default_label("groq:a,gemini:b") == "groq-a+fallback"
