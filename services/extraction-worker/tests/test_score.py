import json

import pytest

from tests.helpers import MANIFEST
from tracemate_extraction.evaluation.score import match_items, score_dataset, score_meeting, write_results
from tracemate_extraction.meeting import load_manifest


def item(kind, lines, owner=None, deadline=None, title="x"):
    return {"type": kind, "title": title, "owner": owner, "deadline": deadline, "evidenceLines": lines}


def test_matching_needs_the_same_type_and_a_shared_line():
    expected = [item("task", [3, 4], "Lina"), item("decision", [6, 7, 8])]
    predicted = [item("problem", [3]), item("task", [4], "Lina"), item("decision", [9])]
    assert match_items(expected, predicted) == [(0, 1)]


def test_the_same_work_for_two_owners_matches_each_owner():
    expected = [item("task", [7, 8], "Lina"), item("task", [7, 9, 10], "Omar")]
    predicted = [item("task", [7, 9, 10], "Omar"), item("task", [7, 8], "Lina")]
    assert sorted(match_items(expected, predicted)) == [(0, 1), (1, 0)]


def test_counts_and_rates():
    expected = [
        item("task", [3, 4], "Lina", "2026-12-10"),
        item("task", [5], "Omar", "2026-12-11"),
        item("question", [9, 10]),
    ]
    predicted = [
        item("task", [3, 4], "Lina", "2026-12-10"),
        item("task", [5, 6], "Sara", "2026-12-11"),
        item("progress", [2], "Omar"),
    ]
    c = score_meeting(expected, predicted)
    assert (c.expected, c.predicted, c.matched, c.strict) == (3, 3, 2, 1)
    assert c.precision == pytest.approx(2 / 3)
    assert c.recall == pytest.approx(2 / 3)
    assert c.f1 == pytest.approx(2 / 3)
    assert c.strict_f1 == pytest.approx(1 / 3)
    assert c.owner_accuracy == 0.5
    assert c.deadline_accuracy == 1.0
    assert (c.evidence_precision, c.evidence_recall) == (3 / 4, 1.0)
    assert score_meeting(expected, predicted, "question").recall == 0.0
    assert score_meeting([], []).f1 is None


def test_the_labels_score_perfectly_against_themselves(tmp_path):
    dataset = load_manifest(MANIFEST)
    folder = tmp_path / "labels-as-predictions"
    folder.mkdir()
    for ref in dataset.meetings:
        (folder / f"{ref.id}.json").write_text(json.dumps({"items": ref.expected()}, ensure_ascii=False), "utf-8")
    [result] = score_dataset(dataset, tmp_path)
    total = result.totals["all"]
    assert (total.expected, total.f1, total.strict_f1, total.owner_accuracy, total.deadline_accuracy) == (
        48,
        1.0,
        1.0,
        1.0,
        1.0,
    )
    assert result.meetings_by_group == {"ar": 2, "en": 2, "mixed": 2, "all": 6}


def test_missing_meetings_mark_the_configuration_incomplete_and_results_hold_numbers_only(tmp_path):
    dataset = load_manifest(MANIFEST)
    ref = dataset.meetings[2]  # ar-01
    (tmp_path / "partial").mkdir()
    (tmp_path / "partial" / f"{ref.id}.json").write_text(json.dumps({"items": ref.expected()}), "utf-8")
    (tmp_path / "partial" / "run.json").write_text(json.dumps({"models": ["groq:x"], "flags": {"no_evidence": 1}}))
    results = score_dataset(dataset, tmp_path)
    assert results[0].missing == ["en-01", "en-02", "ar-02", "mixed-01", "mixed-02"]
    out = write_results(tmp_path / "results", dataset, results)
    written = "".join(p.read_text("utf-8") for p in out.iterdir())
    for expected in ref.expected():
        assert expected["title"] not in written
    assert "(incomplete)" in (out / "summary.md").read_text("utf-8")
    meta = json.loads((out / "run.json").read_text("utf-8"))
    assert meta["configurations"][0]["models"] == ["groq:x"]
    assert (out / "types.csv").read_text("utf-8").startswith("label,type,expected")


def test_a_missing_predictions_folder_is_an_error(tmp_path):
    with pytest.raises(FileNotFoundError):
        score_dataset(load_manifest(MANIFEST), tmp_path / "nope")
