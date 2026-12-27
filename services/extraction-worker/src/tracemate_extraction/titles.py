"""Each item's title in Arabic and in English, so every reader sees it in their own language (ADR 041).

The extractor writes one title per item. This step asks a model for the same title in the other
language. The Arabic one keeps English words in English letters. Items, owners, deadlines and evidence
are never sent back by the model, so a translation cannot change them.
"""

from __future__ import annotations

import json
import logging

from .llm import AllModelsUnavailable, ModelChain
from .text import script_counts

log = logging.getLogger("tracemate.extraction.titles")

# Titles per model call. A small model drops entries from a long list.
BATCH = 25
MAX_TITLE_CHARS = 300

LANGUAGE_NAMES = {
    "en": "English. Write people's names in English letters",
    "ar": (
        "simple Egyptian Arabic. Keep every English word, product name and technical term in English letters "
        '("menu", "home screen", "login page", "API"), never translated and never spelled in Arabic letters'
    ),
}

SYSTEM = """You translate the titles of a project's tasks and meeting records for TraceMate.
The titles are given as JSON.
Rules:
1. Write each title in {language}.
2. Translate every title and keep its "id". Never add, drop, join or split titles.
3. Keep the meaning, names and numbers. Add nothing. Keep it as short as the original.
Return ONLY JSON:
{{"titles": [{{"id": 1, "title": ""}}]}}"""


def title_language(title: str) -> str:
    """'ar' when the title has an Arabic word, otherwise 'en': an Arabic title may keep English terms."""
    return "ar" if script_counts(title)[0] else "en"


def _in_language(title: str, language: str) -> bool:
    arabic, english = script_counts(title)
    return arabic > 0 if language == "ar" else english > arabic


def _read(data: dict, count: int, language: str) -> list[str] | None:
    """The translated titles in order. None when one is missing, added, repeated, too long or in the
    wrong language."""
    values = data.get("titles")
    values = [x for x in values if isinstance(x, dict)] if isinstance(values, list) else []
    texts = {str(x.get("id")): " ".join(str(x.get("title") or "").split()) for x in values}
    if len(values) != count or set(texts) != {str(i) for i in range(1, count + 1)}:
        return None
    titles = [texts[str(i)] for i in range(1, count + 1)]
    good = all(len(title) <= MAX_TITLE_CHARS and _in_language(title, language) for title in titles)
    return titles if good else None


def translate_titles(titles: list[str], language: str, chain: ModelChain) -> tuple[list[str], str]:
    """The titles in ``language``, in the same order, and the model that wrote them. Raises
    AllModelsUnavailable when no model gives a usable reply."""

    def check(data: dict) -> str | None:
        if _read(data, len(titles), language) is not None:
            return None
        return (
            'Your last reply was not usable. Return every title exactly once with its own "id", '
            f"each written in {LANGUAGE_NAMES[language]}. Return the whole JSON object again."
        )

    source = [{"id": i, "title": title} for i, title in enumerate(titles, 1)]
    user = "Titles:\n" + json.dumps({"titles": source}, ensure_ascii=False)
    reply = chain.chat_json(SYSTEM.format(language=LANGUAGE_NAMES[language]), user, check=check)
    return _read(reply.data, len(titles), language) or [], reply.model


def add_titles(items: list[dict], chain: ModelChain) -> list[str]:
    """Set ``titles`` ({"ar", "en"}) on each item and return the models that answered. The item's own
    title is always one of the two. Items that no model could translate get None and keep their one title."""
    models: list[str] = []
    for item in items:
        item["titles"] = None
    for own, other in (("ar", "en"), ("en", "ar")):
        group = [item for item in items if title_language(item["title"]) == own]
        for start in range(0, len(group), BATCH):
            batch = group[start : start + BATCH]
            try:
                translated, model = translate_titles([item["title"] for item in batch], other, chain)
            except AllModelsUnavailable:
                log.warning("No model translated %d titles; they stay in one language.", len(batch))
                continue
            for item, title in zip(batch, translated, strict=True):
                item["titles"] = {own: item["title"], other: title}
            if model not in models:
                models.append(model)
    return models
