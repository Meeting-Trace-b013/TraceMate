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

SUMMARY_PROMPT_VERSION = "tm-summary-4"

log = logging.getLogger("tracemate.extraction.summary")

LANGUAGE_NAMES = {
    "en": "English",
    "ar": "Modern Standard Arabic (simple, formal), keeping names and technical terms in English exactly as spoken",
}

SYSTEM = """You write the summary of one meeting transcript for TraceMate. Lines are numbered [n].
Rules:
1. Use only what the transcript says. Never invent topics, names, dates or decisions.
2. Every topic and next step cites the supporting line numbers in "evidence".
3. When something changes later in the meeting (a date, an owner, a choice), write only the last version,
   in the topics and in the next steps. Never give the old date beside the new one.
4. Give a date only to the work it was said about. A date that is repeated to confirm a person's work is
   not the date of the next meeting: in "تمام يوم أربعة مارس نتقابل تاني يوم الحد" the meeting is on
   Sunday and 4 March belongs to the work before it. Keep the exact day: "a day before Monday" and
   "قبل الاتنين بيوم" are Sunday, and "يوم أربعة مارس" is 4 March, not a Wednesday.
5. "next_steps" lists all the work that is still to be done, each piece once, also when a topic already
   tells it: every "I will" and "أنا هعمل", and the next meeting when its day was said. Write it as a
   plain sentence such as "Omar sends the report on Monday", with a day only when one was said for that
   work. When nobody took some work, say that it has no owner yet, never that a member will do it.
6. Write the overview and every title, summary and next step in {language}. Do this even when the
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
   Keep every different topic and next step. When a later part changes something (a date, an owner, a
   choice), write only the later version.
4. Each entry's "evidence" is all the line numbers of the entries it joins. Never add another number.
5. Write the overview and every title, summary and next step in {language}.
Return ONLY JSON:
{{"overview": "", "topics": [{{"title": "", "summary": "", "evidence": [1]}}],
"next_steps": [{{"text": "", "evidence": [1]}}]}}
Every "overview", "title", "summary" and "text" value is in {language}."""

TRANSLATE = """You translate one finished meeting summary for TraceMate. The summary is given as JSON.
Rules:
1. Write the overview and every title, summary and next step in {language}.
2. Translate every entry and keep its "id". Never add, drop, join or split entries.
3. Keep the meaning, names, dates and numbers. Add nothing.
Return ONLY JSON:
{{"overview": "", "topics": [{{"id": 1, "title": "", "summary": ""}}], "next_steps": [{{"id": 1, "text": ""}}]}}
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


def translate_prompt(language: str) -> str:
    return TRANSLATE.format(language=LANGUAGE_NAMES[language])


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


def _translated(entries: list[dict], values, keys: tuple[str, ...]) -> list[dict] | None:
    """The entries with their translated texts, in the same order and with the same evidence. A text that is
    empty in the main summary stays empty. None when an entry is missing, added, repeated or not translated."""
    values = [x for x in values if isinstance(x, dict)] if isinstance(values, list) else []
    texts = {str(x.get("id")): {k: str(x.get(k) or "").strip() for k in keys} for x in values}
    if len(values) != len(entries) or set(texts) != {str(i) for i in range(1, len(entries) + 1)}:
        return None
    out = []
    for i, entry in enumerate(entries, 1):
        new = {k: texts[str(i)][k] if entry[k] else "" for k in keys}
        if any(entry[k] and not new[k] for k in keys):
            return None
        out.append(new | {"evidence": entry["evidence"]})
    return out


def translate(summary: MeetingSummary, chain: ModelChain, language: str) -> MeetingSummary:
    """The same summary in the other language (FR-028): the same topics and next steps, in the same order,
    with the same evidence lines. Raises AllModelsUnavailable when no model gives a usable reply."""
    result = MeetingSummary(summary.meeting_id, language, parts=summary.parts)
    if not (summary.overview or summary.topics or summary.next_steps):
        return result

    def read(data: dict) -> tuple[str, list[dict] | None, list[dict] | None]:
        return (
            str(data.get("overview") or "").strip() if summary.overview else "",
            _translated(summary.topics, data.get("topics"), ("title", "summary")),
            _translated(summary.next_steps, data.get("next_steps"), ("text",)),
        )

    def check(data: dict) -> str | None:
        correction = language_correction(data, language)
        if correction:
            return correction
        overview, topics, next_steps = read(data)
        if topics is not None and next_steps is not None and (overview or not summary.overview):
            return None
        return (
            "Your last reply did not have the same entries as the summary. Translate the overview and every "
            'entry, each once with its own "id". Return the whole JSON object again.'
        )

    def numbered(entries: list[dict]) -> list[dict]:
        return [{"id": i} | {k: v for k, v in x.items() if k != "evidence"} for i, x in enumerate(entries, 1)]

    source = {
        "overview": summary.overview,
        "topics": numbered(summary.topics),
        "next_steps": numbered(summary.next_steps),
    }
    user = "Summary:\n" + json.dumps(source, ensure_ascii=False)
    reply = chain.chat_json(translate_prompt(language), user, check=check)
    result.overview, result.topics, result.next_steps = read(reply.data)
    result.models.append(reply.model)
    return result
