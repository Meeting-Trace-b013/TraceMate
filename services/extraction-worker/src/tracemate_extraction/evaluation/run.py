"""Run one extraction configuration over every meeting of a labelled set.

    <runs>/<label>/<meeting id>.json   checked items (input for tm-extract score); contains transcript-derived text
    <runs>/<label>/run.json            numbers only: models, prompt, parts, seconds, item and flag counts, failures

Finished meetings are skipped on the next run, so a quota or a closed laptop only costs the
meetings that are left.
"""

from __future__ import annotations

import json
import re
import time
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from .. import __version__
from ..extract import Extractor
from ..llm import AllModelsUnavailable
from ..meeting import Dataset, DatasetError
from ..prompt import PROMPT_VERSION


def default_label(spec: str) -> str:
    """'groq:openai/gpt-oss-120b' -> 'groq-openai-gpt-oss-120b'; a chain is named after its first model."""
    first = spec.split(",")[0].strip()
    label = re.sub(r"[^A-Za-z0-9._-]+", "-", first).strip("-")
    return label + ("+fallback" if "," in spec.strip(", ") else "")


@dataclass
class MeetingRun:
    id: str
    status: str  # done | skipped | failed
    items: int = 0
    proposed_by_model: int = 0
    parts: int = 0
    seconds: float = 0.0
    models: list[str] = field(default_factory=list)
    flags: dict[str, int] = field(default_factory=dict)
    error: str = ""


@dataclass
class DatasetRun:
    label: str
    out_dir: Path
    meetings: list[MeetingRun] = field(default_factory=list)

    @property
    def failed(self) -> list[str]:
        return [m.id for m in self.meetings if m.status == "failed"]


def _previous(path: Path) -> dict[str, dict]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}
    return {m["id"]: m for m in data.get("meetings", []) if isinstance(m, dict) and "id" in m}


def run_dataset(
    dataset: Dataset,
    extractor: Extractor,
    runs_dir: str | Path,
    label: str,
    max_wait_s: float = 300.0,
    redo: bool = False,
    sleep: Callable[[float], None] = time.sleep,
    progress: Callable[[str], None] = print,
) -> DatasetRun:
    out = Path(runs_dir) / label
    out.mkdir(parents=True, exist_ok=True)
    previous = _previous(out / "run.json")
    run = DatasetRun(label, out)
    stopped = ""
    for ref in dataset.meetings:
        file = out / f"{ref.id}.json"
        if stopped:
            run.meetings.append(MeetingRun(ref.id, "failed", error=f"not attempted ({stopped})"))
            continue
        if file.exists() and not redo and previous.get(ref.id, {}).get("status") in ("done", "skipped"):
            kept = {k: v for k, v in previous[ref.id].items() if k in MeetingRun.__dataclass_fields__}
            kept["status"] = "skipped"
            run.meetings.append(MeetingRun(**kept))
            progress(f"{ref.id}: already done")
            continue
        try:
            meeting = ref.load()
        except DatasetError as e:
            run.meetings.append(MeetingRun(ref.id, "failed", error=str(e)[:200]))
            progress(f"{ref.id}: {e}")
            continue
        while True:
            try:
                result = extractor.run(meeting)
                break
            except AllModelsUnavailable as e:
                if e.retry_after > max_wait_s:
                    result = None
                    stopped = f"models unavailable, retry in {e.retry_after:.0f} s"
                    break
                progress(f"{ref.id}: models unavailable, waiting {e.retry_after:.0f} s")
                sleep(e.retry_after)
                extractor.chain.cooldown.clear()
        if result is None:
            run.meetings.append(MeetingRun(ref.id, "failed", error=stopped))
            progress(f"{ref.id}: stopped, {stopped}")
            continue
        file.write_text(json.dumps(result.to_dict(), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        run.meetings.append(
            MeetingRun(
                ref.id,
                "done",
                items=len(result.items),
                proposed_by_model=result.proposed_by_model,
                parts=result.parts,
                seconds=round(result.seconds, 2),
                models=result.models,
                flags=dict(sorted(result.flags.items())),
            )
        )
        progress(f"{ref.id}: {len(result.items)} items in {result.seconds:.0f} s ({', '.join(result.models)})")
    write_run_file(run, dataset, extractor)
    return run


def write_run_file(run: DatasetRun, dataset: Dataset, extractor: Extractor) -> None:
    flags: Counter = Counter()
    models: list[str] = []
    for m in run.meetings:
        flags.update(m.flags)
        models += [x for x in m.models if x not in models]
    data = {
        "tool": f"tracemate-extraction {__version__}",
        "updated_utc": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "dataset": dataset.name,
        "label": run.label,
        "prompt": PROMPT_VERSION,
        "chain": extractor.chain.names,
        "models": models,
        "chunk_chars": extractor.chunk_chars,
        "flags": dict(sorted(flags.items())),
        "meetings": [m.__dict__ for m in run.meetings],
    }
    (run.out_dir / "run.json").write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
