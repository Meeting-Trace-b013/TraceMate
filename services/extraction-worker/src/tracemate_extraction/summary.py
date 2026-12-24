"""The summary prompt. Changing it changes results: bump SUMMARY_PROMPT_VERSION."""

from __future__ import annotations

from dataclasses import dataclass, field

from .extract import CHUNK_CHARS, split_parts
from .llm import ModelChain
from .meeting import Meeting
from .prompt import format_line, user_prompt
from .validate import _evidence

SUMMARY_PROMPT_VERSION = "tm-summary-2"

LANGUAGE_NAMES = {
    "en": "English",
    "ar": "Modern Standard Arabic (simple, formal), keeping names and technical terms in English exactly as spoken",
}

SYSTEM = """You write the summary of one meeting transcript for TraceMate. Lines are numbered [n].
Rules:
1. Use only what the transcript says. Never invent topics, names, dates or decisions.
2. Every topic and next step cites the supporting line numbers in "evidence".
3. Write the overview and every title, summary and next step in {language}. Do this even when the
   transcript is in another language.
Return ONLY JSON:
{{"overview": "", "topics": [{{"title": "", "summary": "", "evidence": [1]}}],
"next_steps": [{{"text": "", "evidence": [1]}}]}}
Every "overview", "title", "summary" and "text" value is in {language}."""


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


# The smallest share of words in the summary's own script. An Arabic summary keeps names and technical
# terms in English, so it needs far less than half. Words, not letters: "PostgreSQL" is one term.
MIN_SHARE = {"ar": 0.25, "en": 0.5}


def _word_counts(text: str) -> dict[str, int]:
    counts = [_count_letters(word) for word in text.split()]
    return {"ar": sum(1 for ar, _ in counts if ar), "en": sum(1 for ar, en in counts if en and not ar)}


def _in_language(text: str, language: str) -> bool:
    words = _word_counts(text)
    return words[language] >= MIN_SHARE[language] * (words["ar"] + words["en"])


def language_correction(reply: dict, language: str) -> str | None:
    """None when the reply is written in ``language``, otherwise the sentence that asks for it again.
    The overview, the topics and the next steps are judged apart, so none can hide another. A topic
    summary or next step of four words or more also needs at least one word in the language."""

    def texts(key: str, name: str) -> list[str]:
        values = reply.get(key)
        return [str(x.get(name) or "") for x in values if isinstance(x, dict)] if isinstance(values, list) else []

    def wrong(texts: list[str], sentences: list[str]) -> bool:
        return not _in_language(" ".join(texts), language) or any(
            len(text.split()) >= 4 and not _word_counts(text)[language] for text in sentences
        )

    summaries, steps = texts("topics", "summary"), texts("next_steps", "text")
    checks = {
        "overview": wrong([str(reply.get("overview") or "")], []),
        "topics": wrong(texts("topics", "title") + summaries, summaries),
        "next_steps": wrong(steps, steps),
    }
    parts = ", ".join(f'"{name}"' for name, failed in checks.items() if failed)
    if not parts:
        return None
    return (
        f"Your last reply was in the wrong language in {parts}. Write the overview and every title, summary "
        f"and next step in {LANGUAGE_NAMES[language]}. Translate what was said; do not copy the transcript's "
        "sentences in another language. Return the whole JSON object again."
    )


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
    """Summarize a meeting in Arabic or English, one model call per ~12,000-character part (FR-028).
    A reply in the wrong language is asked for once more, then the next model answers. Raises
    AllModelsUnavailable when no model gives a usable reply."""
    language = resolve_language(language, " ".join(x.text for x in meeting.lines))
    system = system_prompt(language)
    parts = split_parts([format_line(x) for x in meeting.lines if x.text], chunk_chars)
    result = MeetingSummary(meeting.id, language, parts=len(parts))
    overviews = []
    for i, part in enumerate(parts, 1):
        reply = chain.chat_json(
            system, user_prompt(meeting, part, i, len(parts)), check=lambda data: language_correction(data, language)
        )
        if reply.model not in result.models:
            result.models.append(reply.model)
        overview = str(reply.data.get("overview") or "").strip()
        if overview:
            overviews.append(overview)
        result.topics += _checked(reply.data.get("topics"), ("title", "summary"), meeting.line_numbers)
        result.next_steps += _checked(reply.data.get("next_steps"), ("text",), meeting.line_numbers)
    result.overview = "\n\n".join(overviews)
    return result
