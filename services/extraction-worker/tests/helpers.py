"""Shared test helpers. Everything is offline: models are scripted, no key or network is used."""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path

from tracemate_extraction.extract import Extractor
from tracemate_extraction.llm import ModelChain, ScriptedChat
from tracemate_extraction.meeting import Line, Meeting, load_manifest

EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "synthetic"
MANIFEST = EXAMPLE / "manifest.json"


def meeting(lines: list[tuple[str, str]], members=("Sara", "Omar", "Lina"), day="2026-12-07", language="en"):
    return Meeting(
        id="m1",
        meeting_date=date.fromisoformat(day),
        members=list(members),
        lines=[Line(i, speaker, text) for i, (speaker, text) in enumerate(lines, 1)],
        language=language,
    )


def example_predictions() -> dict[str, dict]:
    """Run the extraction stage over the example's scripted model replies (examples/synthetic/model-replies)."""
    out = {}
    for ref in load_manifest(MANIFEST).meetings:
        reply = json.loads((EXAMPLE / "model-replies" / f"{ref.id}.json").read_text(encoding="utf-8"))
        result = Extractor(ModelChain([ScriptedChat([reply], "example:model")])).run(ref.load())
        out[ref.id] = {"items": [i.to_dict() for i in result.items]}
    return out


def write_example_predictions(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for meeting_id, data in example_predictions().items():
        (folder / f"{meeting_id}.json").write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", "utf-8")
