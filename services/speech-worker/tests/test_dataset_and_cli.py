import csv
import json
from pathlib import Path

import pytest

from tracemate_speech.evaluation.cli import main
from tracemate_speech.evaluation.dataset import DatasetError, init_manifest, load_manifest, validate

EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "synthetic"


def write_dataset(root: Path, recordings: list[dict], references: dict[str, str]) -> Path:
    (root / "references").mkdir(parents=True, exist_ok=True)
    (root / "audio").mkdir(exist_ok=True)
    for rec_id, text in references.items():
        (root / "references" / f"{rec_id}.txt").write_text(text, encoding="utf-8")
    manifest = root / "manifest.json"
    manifest.write_text(json.dumps({"dataset": "test-set", "recordings": recordings}), encoding="utf-8")
    return manifest


def rec(rec_id, language, audio=True):
    item = {"id": rec_id, "reference": f"references/{rec_id}.txt", "language": language, "consent": "yes"}
    if audio:
        item["audio"] = f"audio/{rec_id}.flac"
    return item


def test_validate_reports_problems(tmp_path):
    manifest = write_dataset(
        tmp_path,
        [rec("a", "ar"), rec("a", "english"), {**rec("b", "en"), "reference": "../outside.txt"}, rec("c", "mixed")],
        {"a": "كلام", "c": "[inaudible]"},
    )
    errors, warnings = validate(load_manifest(manifest))
    text = "\n".join(errors)
    assert "a: duplicate id" in text
    assert "language must be one of" in text
    assert "b: reference path leaves the dataset folder" in text
    assert "c: reference is empty after normalization" in text
    assert "audio file not found" in text
    errors, warnings = validate(load_manifest(manifest), require_audio=False)
    assert not any("audio" in e for e in errors)
    assert any("audio file not found" in w for w in warnings)


def test_load_manifest_rejects_bad_structure(tmp_path):
    bad = tmp_path / "manifest.json"
    bad.write_text("{not json", encoding="utf-8")
    with pytest.raises(DatasetError, match="not valid JSON"):
        load_manifest(bad)
    bad.write_text(json.dumps({"recordings": [{"id": "x"}]}), encoding="utf-8")
    with pytest.raises(DatasetError, match='"reference"'):
        load_manifest(bad)


def test_reference_with_windows_bom_is_read(tmp_path):
    manifest = write_dataset(tmp_path, [rec("a", "ar", audio=False)], {})
    (tmp_path / "references" / "a.txt").write_bytes("﻿اهلا".encode())
    dataset = load_manifest(manifest)
    assert dataset.recordings[0].reference_text() == "اهلا"


def test_init_creates_manifest_and_never_overwrites_references(tmp_path):
    audio = tmp_path / "audio"
    audio.mkdir()
    for name in ("Meeting 1.FLAC", "meeting-1.wav", "notes.txt"):
        (audio / name).write_bytes(b"x")
    (tmp_path / "references").mkdir()
    (tmp_path / "references" / "meeting-1.txt").write_text("already written", encoding="utf-8")
    count = init_manifest(audio, tmp_path / "manifest.json", "set")
    assert count == 2
    data = json.loads((tmp_path / "manifest.json").read_text(encoding="utf-8"))
    assert [r["id"] for r in data["recordings"]] == ["meeting-1", "meeting-1-2"]
    assert (tmp_path / "references" / "meeting-1.txt").read_text(encoding="utf-8") == "already written"
    # Language must be filled in by a person before the set is valid.
    errors, _ = validate(load_manifest(tmp_path / "manifest.json"))
    assert any("language must be one of" in e for e in errors)
    with pytest.raises(DatasetError, match="already exists"):
        init_manifest(audio, tmp_path / "manifest.json", "set")


def test_example_dataset_is_valid_without_audio(capsys):
    assert main(["validate", str(EXAMPLE / "manifest.json"), "--allow-missing-audio"]) == 0
    assert "3 recordings" in capsys.readouterr().out


def test_score_example_writes_numbers_only(tmp_path, capsys):
    out = tmp_path / "results"
    code = main(
        [
            "score",
            str(EXAMPLE / "manifest.json"),
            "--hypotheses",
            str(EXAMPLE / "hypotheses"),
            "--out",
            str(out),
            "--confusions",
            "3",
        ]
    )
    assert code == 0
    printed = capsys.readouterr().out
    assert "| engine-a | all |" in printed
    assert "engine-b: missing hypotheses for synthetic-en" in printed
    assert "Most frequent errors" in printed

    with (out / "summary.csv").open(encoding="utf-8") as f:
        rows = {(r["engine"], r["language"]): r for r in csv.DictReader(f)}
    assert rows[("engine-a", "ar")]["wer_pct"] == "0.0"
    assert float(rows[("engine-a", "mixed")]["english_word_wer_pct"]) > 0
    assert rows[("engine-b", "all")]["missing"] == "1"
    meta = json.loads((out / "run.json").read_text(encoding="utf-8"))
    assert meta["normalization"] == "tm-norm-1"
    assert meta["engines"][1] == {"engine": "engine-b", "complete": False, "missing": ["synthetic-en"]}

    # Result files must not contain transcript words (NFR-003).
    references = " ".join(
        (EXAMPLE / "references" / f"{n}.txt").read_text(encoding="utf-8")
        for n in ("synthetic-ar", "synthetic-en", "synthetic-mixed")
    )
    written = " ".join(p.read_text(encoding="utf-8") for p in out.iterdir())
    leaked = [w for w in set(references.split()) if len(w) > 3 and w in written]
    assert leaked == []


def test_equivalences_option(tmp_path, capsys):
    rules = tmp_path / "eq.tsv"
    rules.write_text("ميتنج\tmeeting\n", encoding="utf-8")
    args = ["score", str(EXAMPLE / "manifest.json"), "--hypotheses", str(EXAMPLE / "hypotheses")]
    main([*args, "--engines", "engine-a", "--out", str(tmp_path / "plain")])
    main([*args, "--engines", "engine-a", "--equivalences", str(rules), "--out", str(tmp_path / "eq")])
    capsys.readouterr()

    def mixed_wer(folder):
        with (tmp_path / folder / "summary.csv").open(encoding="utf-8") as f:
            return next(float(r["wer_pct"]) for r in csv.DictReader(f) if r["language"] == "mixed")

    assert mixed_wer("eq") < mixed_wer("plain")


def test_score_refuses_invalid_dataset(tmp_path, capsys):
    manifest = write_dataset(tmp_path, [rec("a", "klingon")], {"a": "x"})
    (tmp_path / "hyp").mkdir()
    assert main(["score", str(manifest), "--hypotheses", str(tmp_path / "hyp")]) == 1
    assert "Fix the dataset first" in capsys.readouterr().out


def test_missing_manifest_is_a_clean_error(tmp_path, capsys):
    assert main(["validate", str(tmp_path / "nope.json")]) == 2
    assert "manifest not found" in capsys.readouterr().err
