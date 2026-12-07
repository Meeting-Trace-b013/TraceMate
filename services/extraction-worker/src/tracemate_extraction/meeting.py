"""Meetings, transcripts and expected items in the Task 2.20 format.

    manifest.json            {"version": 1, "meetings": [{"id", "language", "meetingDate", "members",
                                                          "transcript", "labels", "notes"}]}
    transcripts/<id>.json    [{"line": 1, "speaker": "Sara", "text": "..."}]
    labels/<id>.json         {"meetingId", "meetingDate", "members",
                              "items": [{"type", "title", "owner", "deadline", "evidenceLines"}]}

Paths in the manifest are relative to the manifest. Real transcripts stay outside Git (NFR-003).
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

ITEM_TYPES = ("task", "decision", "agreement", "problem", "question", "progress")
LANGUAGES = ("ar", "en", "mixed")


class DatasetError(ValueError):
    pass


@dataclass(frozen=True)
class Line:
    line: int
    speaker: str
    text: str


@dataclass
class Meeting:
    id: str
    meeting_date: date
    members: list[str]
    lines: list[Line]
    language: str = "mixed"
    title: str = ""

    @property
    def line_numbers(self) -> set[int]:
        return {x.line for x in self.lines}

    def text_of(self, numbers: list[int]) -> str:
        wanted = set(numbers)
        return " ".join(x.text for x in self.lines if x.line in wanted)


@dataclass
class MeetingRef:
    """One manifest entry: where the transcript and the expected items are."""

    id: str
    language: str
    meeting_date: str
    members: list[str]
    transcript: Path
    labels: Path | None
    notes: str = ""

    def load(self) -> Meeting:
        return Meeting(
            id=self.id,
            meeting_date=parse_date(self.meeting_date, f"{self.id}: meetingDate"),
            members=list(self.members),
            lines=load_transcript(self.transcript),
            language=self.language,
        )

    def expected(self) -> list[dict]:
        if self.labels is None:
            raise DatasetError(f"{self.id}: no labels file in the manifest")
        return read_json(self.labels).get("items", [])


@dataclass
class Dataset:
    path: Path
    name: str
    meetings: list[MeetingRef] = field(default_factory=list)


def read_json(path: Path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except FileNotFoundError as e:
        raise DatasetError(f"file not found: {path}") from e
    except json.JSONDecodeError as e:
        raise DatasetError(f"{path}: invalid JSON ({e.msg}, line {e.lineno})") from e


def parse_date(value: str, what: str) -> date:
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError as e:
        raise DatasetError(f"{what} must be an ISO date like 2026-12-10, got {value!r}") from e


def load_transcript(path: Path) -> list[Line]:
    data = read_json(path)
    if isinstance(data, dict):  # also accept {"lines": [...]}
        data = data.get("lines", [])
    if not isinstance(data, list):
        raise DatasetError(f"{path}: a transcript is a list of lines")
    lines = []
    for i, row in enumerate(data, 1):
        if not isinstance(row, dict) or "text" not in row:
            raise DatasetError(f"{path}: entry {i} needs line, speaker and text")
        try:
            number = int(row.get("line", i))
        except (TypeError, ValueError) as e:
            raise DatasetError(f"{path}: entry {i} has a line number that is not a number") from e
        lines.append(Line(number, str(row.get("speaker") or "").strip(), str(row["text"]).strip()))
    return lines


def load_manifest(path: str | Path) -> Dataset:
    path = Path(path)
    data = read_json(path)
    if not isinstance(data, dict) or not isinstance(data.get("meetings"), list):
        raise DatasetError(f"{path}: a manifest needs a 'meetings' list")
    root = path.parent
    dataset = Dataset(path=path, name=str(data.get("name") or root.name))
    for i, m in enumerate(data["meetings"], 1):
        if not isinstance(m, dict) or not m.get("id") or not m.get("transcript"):
            raise DatasetError(f"{path}: meeting {i} needs at least an id and a transcript")
        dataset.meetings.append(
            MeetingRef(
                id=str(m["id"]),
                language=str(m.get("language") or "mixed"),
                meeting_date=str(m.get("meetingDate") or ""),
                members=[str(x) for x in m.get("members") or []],
                transcript=root / m["transcript"],
                labels=root / m["labels"] if m.get("labels") else None,
                notes=str(m.get("notes") or ""),
            )
        )
    return dataset
