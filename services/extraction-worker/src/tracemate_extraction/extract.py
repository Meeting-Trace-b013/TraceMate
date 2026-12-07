"""Extraction stage: transcript lines -> model proposals -> code checks (Tasks 2.21 and 2.22).

    numbered lines --parts of ~12,000 characters--> model chain (JSON items with evidence lines)
                   --merge duplicates--> checks (evidence, owners, deadlines) --> items for review

Nothing here becomes an official record: every item is "proposed" or "unclear" until a person
reviews it (ADR 006).
"""

from __future__ import annotations

import time
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field

from . import __version__
from .llm import ModelChain
from .meeting import Meeting
from .prompt import PROMPT_VERSION, format_line, system_prompt, user_prompt
from .validate import Item, check_all, drafts_from

CHUNK_CHARS = 12000  # FR-028: long transcripts are processed in parts of about 12,000 characters


def split_parts(lines: list[str], limit: int = CHUNK_CHARS) -> list[list[str]]:
    """Consecutive lines in parts of at most ``limit`` characters. A longer single line is its own part."""
    parts: list[list[str]] = []
    current: list[str] = []
    size = 0
    for line in lines:
        if current and size + len(line) + 1 > limit:
            parts.append(current)
            current, size = [], 0
        current.append(line)
        size += len(line) + 1
    if current:
        parts.append(current)
    return parts


@dataclass
class ExtractionResult:
    meeting_id: str
    items: list[Item]
    models: list[str]
    parts: int
    seconds: float
    proposed_by_model: int = 0
    flags: Counter = field(default_factory=Counter)

    def to_dict(self) -> dict:
        return {
            "meetingId": self.meeting_id,
            "tool": f"tracemate-extraction {__version__}",
            "prompt": PROMPT_VERSION,
            "models": self.models,
            "items": [i.to_dict() for i in self.items],
        }


class Extractor:
    def __init__(
        self,
        chain: ModelChain,
        chunk_chars: int = CHUNK_CHARS,
        clock: Callable[[], float] = time.perf_counter,
    ) -> None:
        self.chain = chain
        self.chunk_chars = chunk_chars
        self._clock = clock

    def run(self, meeting: Meeting) -> ExtractionResult:
        started = self._clock()
        system = system_prompt(meeting.language)
        parts = split_parts([format_line(x) for x in meeting.lines if x.text], self.chunk_chars)
        drafts = []
        models: list[str] = []
        for i, part in enumerate(parts, 1):
            reply = self.chain.chat_json(system, user_prompt(meeting, part, i, len(parts)))
            if reply.model not in models:
                models.append(reply.model)
            drafts += drafts_from(reply.data)
        items = check_all(drafts, meeting)
        flags = Counter(f for item in items for f in item.flags)
        return ExtractionResult(
            meeting_id=meeting.id,
            items=items,
            models=models,
            parts=len(parts),
            seconds=self._clock() - started,
            proposed_by_model=len(drafts),
            flags=flags,
        )
