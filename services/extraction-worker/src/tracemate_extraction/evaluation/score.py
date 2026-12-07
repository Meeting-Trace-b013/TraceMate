"""Score extracted items against the Task 2.20 labels (NFR-006: extraction precision, recall and F1).

Predictions are one JSON file per meeting and configuration:

    <predictions>/<label>/<meeting id>.json     {"items": [{"type", "owner", "deadline", "evidenceLines", ...}]}

Matching. A predicted item matches an expected item when both have the same type and share at
least one evidence line. Each item matches at most once; the pair with the most evidence overlap
(Jaccard), then the same owner, then the most similar title is taken first.

    precision     matched / predicted          recall    matched / expected
    strict F1     a match also needs the same owner and the same deadline (both null counts)
    owner acc.    matched items with the same owner (both null counts)
    deadline acc. matched tasks with the same deadline (both null counts)
    evidence P/R  shared lines / predicted lines and / expected lines, over matched items

Counts are summed over meetings before dividing (micro-average). Result files contain numbers
only, never titles or transcript text, so they can be shared (NFR-003).
"""

from __future__ import annotations

import csv
import difflib
import json
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from .. import __version__
from ..meeting import ITEM_TYPES, LANGUAGES, Dataset, DatasetError, read_json
from ..text import normalize

GROUPS = (*LANGUAGES, "all")
MATCHING = "same type and at least one shared evidence line; greedy by evidence Jaccard, owner, title"


@dataclass
class Counts:
    expected: int = 0
    predicted: int = 0
    matched: int = 0
    strict: int = 0
    owner_correct: int = 0
    tasks_matched: int = 0
    deadline_correct: int = 0
    evidence_shared: int = 0
    evidence_predicted: int = 0
    evidence_expected: int = 0

    def __add__(self, other: Counts) -> Counts:
        return Counts(*(a + b for a, b in zip(self.__dict__.values(), other.__dict__.values(), strict=True)))

    @staticmethod
    def _ratio(a: int, b: int) -> float | None:
        return a / b if b else None

    @property
    def precision(self) -> float | None:
        return self._ratio(self.matched, self.predicted)

    @property
    def recall(self) -> float | None:
        return self._ratio(self.matched, self.expected)

    @property
    def f1(self) -> float | None:
        return self._ratio(2 * self.matched, self.predicted + self.expected)

    @property
    def strict_f1(self) -> float | None:
        return self._ratio(2 * self.strict, self.predicted + self.expected)

    @property
    def owner_accuracy(self) -> float | None:
        return self._ratio(self.owner_correct, self.matched)

    @property
    def deadline_accuracy(self) -> float | None:
        return self._ratio(self.deadline_correct, self.tasks_matched)

    @property
    def evidence_precision(self) -> float | None:
        return self._ratio(self.evidence_shared, self.evidence_predicted)

    @property
    def evidence_recall(self) -> float | None:
        return self._ratio(self.evidence_shared, self.evidence_expected)


def _lines(item: dict) -> set[int]:
    out = set()
    for v in item.get("evidenceLines") or []:
        try:
            out.add(int(v))
        except (TypeError, ValueError):
            continue
    return out


def _same(a, b) -> bool:
    return normalize(a) == normalize(b) if (a or b) else True


def match_items(expected: list[dict], predicted: list[dict]) -> list[tuple[int, int]]:
    """(expected index, predicted index) pairs, one-to-one."""
    candidates = []
    for i, e in enumerate(expected):
        for j, p in enumerate(predicted):
            if e.get("type") != p.get("type"):
                continue
            le, lp = _lines(e), _lines(p)
            shared = le & lp
            if not shared:
                continue
            jaccard = len(shared) / len(le | lp)
            title = difflib.SequenceMatcher(None, normalize(e.get("title")), normalize(p.get("title"))).ratio()
            candidates.append((jaccard, _same(e.get("owner"), p.get("owner")), title, i, j))
    pairs, used_e, used_p = [], set(), set()
    for *_, i, j in sorted(candidates, reverse=True):
        if i not in used_e and j not in used_p:
            pairs.append((i, j))
            used_e.add(i)
            used_p.add(j)
    return pairs


def score_meeting(expected: list[dict], predicted: list[dict], kind: str | None = None) -> Counts:
    """Counts for one meeting, optionally for one item type only."""
    if kind:
        expected = [e for e in expected if e.get("type") == kind]
        predicted = [p for p in predicted if p.get("type") == kind]
    c = Counts(expected=len(expected), predicted=len(predicted))
    for i, j in match_items(expected, predicted):
        e, p = expected[i], predicted[j]
        owner_ok = _same(e.get("owner"), p.get("owner"))
        deadline_ok = (e.get("deadline") or None) == (p.get("deadline") or None)
        c.matched += 1
        c.owner_correct += owner_ok
        c.strict += owner_ok and deadline_ok
        if e.get("type") == "task":
            c.tasks_matched += 1
            c.deadline_correct += deadline_ok
        le, lp = _lines(e), _lines(p)
        c.evidence_shared += len(le & lp)
        c.evidence_predicted += len(lp)
        c.evidence_expected += len(le)
    return c


@dataclass
class LabelResult:
    label: str
    per_meeting: dict[str, Counts] = field(default_factory=dict)
    per_type: dict[str, Counts] = field(default_factory=dict)
    totals: dict[str, Counts] = field(default_factory=dict)
    meetings_by_group: dict[str, int] = field(default_factory=dict)
    missing: list[str] = field(default_factory=list)
    run: dict = field(default_factory=dict)

    @property
    def complete(self) -> bool:
        return not self.missing


def find_labels(predictions_dir: Path) -> list[str]:
    return sorted(p.name for p in predictions_dir.iterdir() if p.is_dir() and not p.name.startswith("."))


def load_predictions(path: Path) -> list[dict]:
    data = read_json(path)
    items = data.get("items") if isinstance(data, dict) else data
    if not isinstance(items, list):
        raise DatasetError(f"{path}: predictions need an 'items' list")
    return [x for x in items if isinstance(x, dict)]


def score_dataset(dataset: Dataset, predictions_dir: str | Path, labels: list[str] | None = None) -> list[LabelResult]:
    root = Path(predictions_dir)
    if not root.is_dir():
        raise FileNotFoundError(f"predictions folder not found: {root}")
    expected = {m.id: m.expected() for m in dataset.meetings}
    results = []
    for label in labels or find_labels(root):
        result = LabelResult(label)
        totals = {g: Counts() for g in GROUPS}
        per_type = {t: Counts() for t in ITEM_TYPES}
        counts = dict.fromkeys(GROUPS, 0)
        for ref in dataset.meetings:
            file = root / label / f"{ref.id}.json"
            if not file.is_file():
                result.missing.append(ref.id)
                continue
            predicted = load_predictions(file)
            c = score_meeting(expected[ref.id], predicted)
            result.per_meeting[ref.id] = c
            group = ref.language if ref.language in LANGUAGES else "mixed"
            for g in {group, "all"}:
                totals[g] = totals[g] + c
                counts[g] += 1
            for kind in ITEM_TYPES:
                per_type[kind] = per_type[kind] + score_meeting(expected[ref.id], predicted, kind)
        result.totals, result.per_type, result.meetings_by_group = totals, per_type, counts
        run_file = root / label / "run.json"
        if run_file.is_file():
            try:
                result.run = json.loads(run_file.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                result.run = {}
        results.append(result)
    return results


def _pct(value: float | None) -> str:
    return "" if value is None else f"{value * 100:.1f}"


def _metrics(c: Counts) -> dict[str, str | int]:
    return {
        "expected": c.expected,
        "predicted": c.predicted,
        "matched": c.matched,
        "precision_pct": _pct(c.precision),
        "recall_pct": _pct(c.recall),
        "f1_pct": _pct(c.f1),
        "strict_f1_pct": _pct(c.strict_f1),
        "owner_accuracy_pct": _pct(c.owner_accuracy),
        "deadline_accuracy_pct": _pct(c.deadline_accuracy),
        "evidence_precision_pct": _pct(c.evidence_precision),
        "evidence_recall_pct": _pct(c.evidence_recall),
    }


def summary_rows(results: list[LabelResult]) -> list[dict]:
    rows = []
    for r in results:
        for group in GROUPS:
            if r.meetings_by_group.get(group):
                rows.append(
                    {
                        "label": r.label,
                        "language": group,
                        "meetings": r.meetings_by_group[group],
                        **_metrics(r.totals[group]),
                        "missing": len(r.missing),
                    }
                )
    return rows


def type_rows(results: list[LabelResult]) -> list[dict]:
    return [
        {"label": r.label, "type": kind, **_metrics(c)}
        for r in results
        for kind, c in r.per_type.items()
        if c.expected or c.predicted
    ]


def meeting_rows(dataset: Dataset, results: list[LabelResult]) -> list[dict]:
    languages = {m.id: m.language for m in dataset.meetings}
    return [
        {"label": r.label, "meeting": mid, "language": languages[mid], **_metrics(c)}
        for r in results
        for mid, c in r.per_meeting.items()
    ]


def markdown_tables(results: list[LabelResult]) -> str:
    out = [
        "| Configuration | Language | Meetings | Expected | Predicted | Precision % | Recall % | F1 % | Strict F1 % "
        "| Owner acc. % | Deadline acc. % | Evidence P % | Evidence R % |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for row in summary_rows(results):
        name = row["label"] + (" (incomplete)" if row["missing"] else "")
        out.append(
            f"| {name} | {row['language']} | {row['meetings']} | {row['expected']} | {row['predicted']} | "
            f"{row['precision_pct']} | {row['recall_pct']} | {row['f1_pct']} | {row['strict_f1_pct']} | "
            f"{row['owner_accuracy_pct']} | {row['deadline_accuracy_pct']} | {row['evidence_precision_pct']} | "
            f"{row['evidence_recall_pct']} |"
        )
    out += [
        "",
        "| Configuration | Type | Expected | Predicted | Precision % | Recall % | F1 % |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for row in type_rows(results):
        out.append(
            f"| {row['label']} | {row['type']} | {row['expected']} | {row['predicted']} | {row['precision_pct']} | "
            f"{row['recall_pct']} | {row['f1_pct']} |"
        )
    return "\n".join(out) + "\n"


def run_metadata(dataset: Dataset, results: list[LabelResult]) -> dict:
    return {
        "tool": f"tracemate-extraction {__version__}",
        "created_utc": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "dataset": dataset.name,
        "meetings": len(dataset.meetings),
        "meetings_by_language": {lang: sum(1 for m in dataset.meetings if m.language == lang) for lang in LANGUAGES},
        "matching": MATCHING,
        "aggregation": "micro-average over meetings",
        "configurations": [
            {
                "label": r.label,
                "complete": r.complete,
                "missing": sorted(r.missing),
                "models": r.run.get("models", []),
                "prompt": r.run.get("prompt", ""),
                "flags": r.run.get("flags", {}),
            }
            for r in results
        ],
    }


def write_results(out_dir: str | Path, dataset: Dataset, results: list[LabelResult]) -> Path:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    tables = (
        ("summary.csv", summary_rows(results)),
        ("types.csv", type_rows(results)),
        ("meetings.csv", meeting_rows(dataset, results)),
    )
    for name, rows in tables:
        with (out / name).open("w", newline="", encoding="utf-8") as f:
            if rows:
                writer = csv.DictWriter(f, fieldnames=list(rows[0]))
                writer.writeheader()
                writer.writerows(rows)
    meta = run_metadata(dataset, results)
    (out / "run.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (out / "summary.md").write_text(
        f"Dataset `{dataset.name}`, {meta['created_utc']}. Higher is better. Matching: {MATCHING}.\n\n"
        + markdown_tables(results),
        encoding="utf-8",
    )
    return out
