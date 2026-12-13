"""The summary prompt. Changing it changes results: bump SUMMARY_PROMPT_VERSION."""

from __future__ import annotations

from dataclasses import dataclass, field

from .extract import CHUNK_CHARS, split_parts
from .llm import ModelChain
from .meeting import Meeting
from .prompt import format_line, user_prompt
from .validate import _evidence

SUMMARY_PROMPT_VERSION = "tm-summary-1"

LANGUAGE_NAMES = {
    "en": "English",
    "ar": "Modern Standard Arabic (simple, formal), keeping names and technical terms in English exactly as spoken",
}

SYSTEM = """You write the summary of one meeting transcript for TraceMate. Lines are numbered [n].
Rules:
1. Use only what the transcript says. Never invent topics, names, dates or decisions.
2. Every topic and next step cites the supporting line numbers in "evidence".
3. Write in {language}.
Return ONLY JSON:
{{"overview": "", "topics": [{{"title": "", "summary": "", "evidence": [1]}}],
"next_steps": [{{"text": "", "evidence": [1]}}]}}"""


def _count_letters(text: str) -> tuple[int, int]:
    arabic = sum(1 for c in text if "؀" <= c <= "ۿ")
    english = sum(1 for c in text if c.isascii() and c.isalpha())
    return arabic, english


def resolve_language(requested: str, transcript_text: str) -> str:
    """'ar' or 'en' stay as chosen; 'auto' picks the language with more letters (Arabic wins ties)."""
    if requested in ("ar", "en"):
        return requested
    arabic, english = _count_letters(transcript_text)
    return "ar" if arabic >= english else "en"


def system_prompt(language: str) -> str:
    return SYSTEM.format(language=LANGUAGE_NAMES[language])


@dataclass
class MeetingSummary:
    meeting_id: str
    language: str
    overview: str = ""
    topics: list[dict] = field(default_factory=list)
    next_steps: list[dict] = field(default_factory=list)
    models: list[str] = field(default_factory=list)
    parts: int = 0

    def to_dict(self) -> dict:
        return {
            "meetingId": self.meeting_id,
            "prompt": SUMMARY_PROMPT_VERSION,
            "language": self.language,
            "models": self.models,
            "overview": self.overview,
            "topics": self.topics,
            "nextSteps": self.next_steps,
        }


def _checked(values, keys: tuple[str, ...], valid: set[int]) -> list[dict]:
    """Entries whose first field has text and that cite at least one line of this transcript."""
    out = []
    for x in values if isinstance(values, list) else []:
        if not isinstance(x, dict):
            continue
        entry = {k: str(x.get(k) or "").strip() for k in keys}
        evidence = sorted({n for n in _evidence(x.get("evidence")) if n in valid})
        if entry[keys[0]] and evidence:  # no real evidence line: never shown as supported
            out.append(entry | {"evidence": evidence})
    return out


def summarize(meeting: Meeting, chain: ModelChain, language: str = "auto", chunk_chars: int = CHUNK_CHARS):
    """Summarize a meeting in Arabic or English, one model call per ~12,000-character part (FR-028)."""
    language = resolve_language(language, " ".join(x.text for x in meeting.lines))
    system = system_prompt(language)
    parts = split_parts([format_line(x) for x in meeting.lines if x.text], chunk_chars)
    result = MeetingSummary(meeting.id, language, parts=len(parts))
    overviews = []
    for i, part in enumerate(parts, 1):
        reply = chain.chat_json(system, user_prompt(meeting, part, i, len(parts)))
        if reply.model not in result.models:
            result.models.append(reply.model)
        overview = str(reply.data.get("overview") or "").strip()
        if overview:
            overviews.append(overview)
        result.topics += _checked(reply.data.get("topics"), ("title", "summary"), meeting.line_numbers)
        result.next_steps += _checked(reply.data.get("next_steps"), ("text",), meeting.line_numbers)
    result.overview = "\n\n".join(overviews)
    return result
