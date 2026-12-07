"""Score every engine's hypotheses on a dataset and write numbers-only result files.

Hypotheses are plain text files, one per recording and engine:

    <hypotheses>/<engine>/<recording id>.txt

The engine folder name is the label used in the results, for example
"groq-whisper-large-v3@ar". Result files contain counts and rates only, never
transcript text, so they can be shared and committed (NFR-003).
"""

from __future__ import annotations

import csv
import json
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from .. import __version__
from .align import ErrorCounts, aligner_name, score_pair
from .dataset import LANGUAGES, Dataset, read_text
from .normalize import NORMALIZATION_VERSION

GROUPS = (*LANGUAGES, "all")


@dataclass
class EngineResult:
    engine: str
    per_recording: dict[str, ErrorCounts] = field(default_factory=dict)
    missing: list[str] = field(default_factory=list)
    totals: dict[str, ErrorCounts] = field(default_factory=dict)
    recordings_by_group: dict[str, int] = field(default_factory=dict)
    speed: float | None = None  # audio seconds per second of work, from the folder's run.json

    @property
    def complete(self) -> bool:
        return not self.missing


def find_engines(hypotheses_dir: Path) -> list[str]:
    return sorted(p.name for p in hypotheses_dir.iterdir() if p.is_dir() and not p.name.startswith("."))


def score_dataset(
    dataset: Dataset,
    hypotheses_dir: str | Path,
    engines: list[str] | None = None,
    equivalences: list[tuple[list[str], list[str]]] | None = None,
    confusions: dict[str, list[tuple[str, str]]] | None = None,
) -> list[EngineResult]:
    """Score each engine. Pass a dict as ``confusions`` to collect error word pairs
    per engine for on-screen analysis (they are transcript text: do not save them)."""
    hyp_root = Path(hypotheses_dir)
    if not hyp_root.is_dir():
        raise FileNotFoundError(f"hypotheses folder not found: {hyp_root}")
    engines = engines or find_engines(hyp_root)
    references = {rec.id: rec.reference_text() for rec in dataset.recordings}
    results = []
    for engine in engines:
        result = EngineResult(engine=engine)
        totals = {group: ErrorCounts() for group in GROUPS}
        counts = dict.fromkeys(GROUPS, 0)
        for rec in dataset.recordings:
            hyp_file = hyp_root / engine / f"{rec.id}.txt"
            if not hyp_file.is_file():
                result.missing.append(rec.id)
                continue
            scored, errors = score_pair(references[rec.id], read_text(hyp_file), equivalences)
            result.per_recording[rec.id] = scored
            for group in (rec.language, "all"):
                totals[group] = totals[group] + scored
                counts[group] += 1
            if confusions is not None:
                confusions.setdefault(engine, []).extend(errors)
        result.totals = totals
        result.recordings_by_group = counts
        result.speed = run_speed(hyp_root / engine / "run.json")
        results.append(result)
    return results


def run_speed(run_file: Path) -> float | None:
    """Audio seconds processed per second of work (higher is faster), from a benchmark run.json."""
    try:
        data = json.loads(run_file.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return None
    rows = [r for r in data.get("recordings", []) if r.get("status") in ("done", "skipped")]
    audio = sum(r.get("audio_s", 0) for r in rows)
    work = sum(r.get("processing_s", 0) for r in rows)
    return audio / work if work > 0 else None


def _pct(value: float | None) -> str:
    return "" if value is None else f"{value * 100:.1f}"


def summary_rows(results: list[EngineResult]) -> list[dict[str, str | int]]:
    rows = []
    for result in results:
        for group in GROUPS:
            totals = result.totals[group]
            if not result.recordings_by_group[group]:
                continue
            rows.append(
                {
                    "engine": result.engine,
                    "language": group,
                    "recordings": result.recordings_by_group[group],
                    "ref_words": totals.ref_words,
                    "wer_pct": _pct(totals.wer),
                    "cer_pct": _pct(totals.cer),
                    "raw_wer_pct": _pct(totals.raw_wer),
                    "arabic_word_wer_pct": _pct(totals.script_wer("ar")),
                    "english_word_wer_pct": _pct(totals.script_wer("en")),
                    "substitutions": totals.substitutions,
                    "deletions": totals.deletions,
                    "insertions": totals.insertions,
                    "missing": len(result.missing),
                    "speed_x_realtime": "" if result.speed is None else f"{result.speed:.1f}",
                }
            )
    return rows


def recording_rows(dataset: Dataset, results: list[EngineResult]) -> list[dict[str, str | int]]:
    languages = {rec.id: rec.language for rec in dataset.recordings}
    rows = []
    for result in results:
        for rec_id, c in result.per_recording.items():
            rows.append(
                {
                    "engine": result.engine,
                    "recording": rec_id,
                    "language": languages[rec_id],
                    "ref_words": c.ref_words,
                    "wer_pct": _pct(c.wer),
                    "cer_pct": _pct(c.cer),
                    "raw_wer_pct": _pct(c.raw_wer),
                    "arabic_word_wer_pct": _pct(c.script_wer("ar")),
                    "english_word_wer_pct": _pct(c.script_wer("en")),
                    "substitutions": c.substitutions,
                    "deletions": c.deletions,
                    "insertions": c.insertions,
                }
            )
    return rows


def markdown_table(results: list[EngineResult]) -> str:
    header = (
        "| Engine | Language | Recordings | Ref. words | WER % | CER % | Arabic-word WER % | English-word WER % "
        "| Unnormalized WER % | Speed × real time |\n"
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
    )
    lines = [header]
    for row in summary_rows(results):
        engine = row["engine"] + (" (incomplete)" if row["missing"] else "")
        lines.append(
            f"| {engine} | {row['language']} | {row['recordings']} | {row['ref_words']} | {row['wer_pct']} | "
            f"{row['cer_pct']} | {row['arabic_word_wer_pct']} | {row['english_word_wer_pct']} | {row['raw_wer_pct']} | "
            f"{row['speed_x_realtime']} |"
        )
    return "\n".join(lines) + "\n"


def run_metadata(dataset: Dataset, results: list[EngineResult], equivalences_used: bool) -> dict:
    return {
        "tool": f"tracemate-speech {__version__}",
        "created_utc": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "dataset": dataset.name,
        "recordings": len(dataset.recordings),
        "recordings_by_language": {
            lang: sum(1 for r in dataset.recordings if r.language == lang) for lang in LANGUAGES
        },
        "normalization": NORMALIZATION_VERSION,
        "equivalences": equivalences_used,
        "aligner": aligner_name(),
        "metrics": {
            "aggregation": "micro-average: total errors / total reference words (or characters)",
            "cer": "character edit distance with spaces removed",
            "raw_wer": "unnormalized: whitespace split only, labelling markup in [brackets] removed",
            "speed": "audio seconds per second of processing, from the engine folder's run.json",
            "script_wer": "substitutions and deletions count against the reference word's script, "
            "insertions against the inserted word's script",
        },
        "engines": [{"engine": r.engine, "complete": r.complete, "missing": sorted(r.missing)} for r in results],
    }


def write_results(out_dir: str | Path, dataset: Dataset, results: list[EngineResult], equivalences_used: bool):
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    for name, rows in (("summary.csv", summary_rows(results)), ("recordings.csv", recording_rows(dataset, results))):
        with (out / name).open("w", newline="", encoding="utf-8") as f:
            if rows:
                writer = csv.DictWriter(f, fieldnames=list(rows[0]))
                writer.writeheader()
                writer.writerows(rows)
    meta = run_metadata(dataset, results, equivalences_used)
    (out / "run.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    (out / "summary.md").write_text(
        f"Dataset `{dataset.name}`, normalization `{meta['normalization']}`, "
        f"aligner `{meta['aligner']}`, {meta['created_utc']}. Lower is better.\n\n" + markdown_table(results),
        encoding="utf-8",
    )
    return out
