"""Transcript cleanup: fix misheard terms in speech output with the project glossary.

A model may only respell words that were misheard, using the glossary. Code checks every line it
returns and keeps the original text when the model added, removed or reordered content.
"""

from __future__ import annotations

import logging
import re

from tracemate_extraction.llm import AllModelsUnavailable, ModelChain
from tracemate_extraction.text import normalize

log = logging.getLogger("tracemate.extraction.cleanup")

CLEANUP_PROMPT_VERSION = "tm-cleanup-1"

SYSTEM = """You correct speech-recognition errors in one meeting transcript for TraceMate.
The meeting mixes Egyptian Arabic and English. Lines are numbered [n] and start with the speaker.

Glossary of names and technical terms used in this project:
{glossary}

Rules:
1. Fix only words that were misheard: an English term written in Arabic letters
   (for example "ستيدجينج سيرفر" -> "staging server") or a wrong English word that sounds like
   a glossary term (for example "Aero Handling" -> "error handling"). Write English terms in Latin letters.
2. Do not add, remove, reorder, translate or summarize anything. Keep Egyptian Arabic as spoken.
   Do not convert it to Modern Standard Arabic and do not fix grammar.
3. If you are not sure, leave the words as they are.
4. Return every line you received, with the same line numbers, in this JSON shape:
   {{"lines": [{{"line": 1, "text": "..."}}]}}
   Do not include the speaker name in "text".
"""


def system_prompt(glossary: list[str]) -> str:
    terms = "\n".join(f"- {t}" for t in glossary) if glossary else "- (none given)"
    return SYSTEM.format(glossary=terms)


MAX_WORD_CHANGE = 0.3  # the cleaned line may differ from the original by at most 30% of its words (at least 2)
_ARABIC = re.compile(r"[؀-ۿ]")


def _words(text: str) -> list[str]:
    return re.findall(r"\w+", normalize(text))


def check_line(original: str, cleaned: str, glossary: list[str]) -> str | None:
    """Why the cleaned line is refused, or None when it only respells words with the glossary."""
    before, after = _words(original), _words(cleaned)
    if not after and before:
        return "empty"
    if abs(len(after) - len(before)) > max(2, round(MAX_WORD_CHANGE * len(before))):
        return "word_count"
    allowed = set(before) | {w for term in glossary for w in _words(term)}
    for word in after:
        if _ARABIC.search(word):
            # an Arabic word must come from the original line; "ال" or "بال" split off a word is fine
            if word not in before and not any(b.startswith(word) for b in before):
                return "new_arabic_word"
        elif word not in allowed:
            return "new_word"
    return None


CHUNK_CHARS = 6000  # smaller than extraction's 12,000: the model has to write every line back


def _parts(entries: list[dict], limit: int) -> list[list[dict]]:
    parts: list[list[dict]] = []
    size = 0
    for e in entries:
        n = len(str(e.get("text", ""))) + 20
        if not parts or size + n > limit:
            parts.append([])
            size = 0
        parts[-1].append(e)
        size += n
    return parts


def _user_prompt(part: list[dict]) -> str:
    return "Transcript lines:\n" + "\n".join(f"[{e['line']}] {e.get('speaker', '')}: {e.get('text', '')}" for e in part)


def clean_transcript(entries: list[dict], chain: ModelChain, glossary: list[str], chunk_chars: int = CHUNK_CHARS):
    """Return (lines, models). Each line keeps every input field (line, speaker, times) and gets
    "text" (final), "original", "changed" and "refused" (why the model's version was not used, or None)."""
    system = system_prompt(glossary)
    out: list[dict] = []
    models: list[str] = []
    for part in _parts(entries, chunk_chars):
        proposed: dict[int, str] = {}
        failure = None
        try:
            reply = chain.chat_json(system, _user_prompt(part))
            if reply.model not in models:
                models.append(reply.model)
            for item in reply.data.get("lines") or []:
                if isinstance(item, dict) and isinstance(item.get("line"), int) and isinstance(item.get("text"), str):
                    proposed[item["line"]] = item["text"].strip()
        except (AllModelsUnavailable, ValueError) as e:
            log.warning("cleanup kept the original lines: %s", e)
            failure = "model_error"
        for e in part:
            original = str(e.get("text", ""))
            new = proposed.get(e["line"])
            refused = failure or ("missing" if new is None else check_line(original, new, glossary))
            final = original if refused or new is None else new
            out.append({**e, "text": final, "original": original, "changed": final != original, "refused": refused})
    return out, models
