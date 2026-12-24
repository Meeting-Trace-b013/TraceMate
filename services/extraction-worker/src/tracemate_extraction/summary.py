"""The summary prompt. Changing it changes results: bump SUMMARY_PROMPT_VERSION."""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field

from .extract import CHUNK_CHARS, split_parts
from .llm import AllModelsUnavailable, ModelChain
from .meeting import Meeting
from .prompt import format_line, user_prompt
from .validate import _evidence

SUMMARY_PROMPT_VERSION = "tm-summary-3"

log = logging.getLogger("tracemate.extraction.summary")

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

COMBINE = """You combine the summaries of consecutive parts of one meeting into one summary for TraceMate.
The parts are given as JSON, in order. "evidence" holds transcript line numbers.
Rules:
1. Use only what the parts say. Never invent topics, names, dates or decisions.
2. Write one short overview of the whole meeting. Do not mention the parts.
3. Join topics about the same subject into one topic, and next steps that name the same work into one.
   Keep every different topic and next step. When a later part changes something, keep the later version.
4. Each entry's "evidence" is all the line numbers of the entries it joins. Never add another number.
5. Write the overview and every title, summary and next step in {language}.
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


def combine_prompt(language: str) -> str:
    return COMBINE.format(language=LANGUAGE_NAMES[language])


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


def _missing(old: list[dict], new: list[dict], kind: str) -> list[str]:
    """The entries of the parts that no combined entry stands for: none of their lines is cited in ``new``."""
    kept = {n for entry in new for n in entry["evidence"]}
    return [
        f'{kind} "{entry.get("title") or entry.get("text")}" (lines {", ".join(map(str, entry["evidence"]))})'
        for entry in old
        if not kept & set(entry["evidence"])
    ]


def _combine(result: MeetingSummary, overviews: list[str], replies: list[dict], chain: ModelChain) -> None:
    """Replace the joined parts with one summary that does not repeat itself. Only lines that the parts
    cited can support it. When no model gives a usable reply, the joined parts stay as they are."""
    cited = {n for entry in result.topics + result.next_steps for n in entry["evidence"]}

    def read(data: dict) -> tuple[str, list[dict], list[dict]]:
        return (
            str(data.get("overview") or "").strip(),
            _checked(data.get("topics"), ("title", "summary"), cited),
            _checked(data.get("next_steps"), ("text",), cited),
        )

    def check(data: dict) -> str | None:
        correction = language_correction(data, result.language)
        if correction:
            return correction
        overview, topics, next_steps = read(data)
        lost = ["the overview"] if overviews and not overview else []
        lost += _missing(result.topics, topics, "topic") + _missing(result.next_steps, next_steps, "next step")
        if not lost:
            return None
        return (
            "Join entries that say the same thing, but keep every different one, and cite only the line numbers "
            f"of the parts. Return the whole JSON object again. Your last reply left out: {'; '.join(lost)}."
        )

    user = "Part summaries:\n" + json.dumps(replies, ensure_ascii=False)
    try:
        reply = chain.chat_json(combine_prompt(result.language), user, check=check)
    except AllModelsUnavailable:
        log.warning("No model combined the part summaries; keeping them one after the other.")
        return
    result.overview, result.topics, result.next_steps = read(reply.data)
    if reply.model not in result.models:
        result.models.append(reply.model)


def summarize(meeting: Meeting, chain: ModelChain, language: str = "auto", chunk_chars: int = CHUNK_CHARS):
    """Summarize a meeting in Arabic or English, one model call per ~12,000-character part (FR-028).
    More than one part needs a final call that combines them. If that call fails, the joined parts stay.
    A reply in the wrong language is asked for once more, then the next model answers. Raises
    AllModelsUnavailable when no model gives a usable reply."""
    language = resolve_language(language, " ".join(x.text for x in meeting.lines))
    system = system_prompt(language)
    parts = split_parts([format_line(x) for x in meeting.lines if x.text], chunk_chars)
    result = MeetingSummary(meeting.id, language, parts=len(parts))
    overviews, replies = [], []
    for i, part in enumerate(parts, 1):
        reply = chain.chat_json(
            system, user_prompt(meeting, part, i, len(parts)), check=lambda data: language_correction(data, language)
        )
        if reply.model not in result.models:
            result.models.append(reply.model)
        overview = str(reply.data.get("overview") or "").strip()
        if overview:
            overviews.append(overview)
        topics = _checked(reply.data.get("topics"), ("title", "summary"), meeting.line_numbers)
        next_steps = _checked(reply.data.get("next_steps"), ("text",), meeting.line_numbers)
        result.topics += topics
        result.next_steps += next_steps
        if overview or topics or next_steps:
            replies.append({"overview": overview, "topics": topics, "next_steps": next_steps})
    result.overview = "\n\n".join(overviews)
    if len(replies) > 1:
        _combine(result, overviews, replies, chain)
    return result
