"""Predeclared text normalization for speech scoring.

The rules are versioned so every reported score names the rules it used. Change the
rules only by bumping NORMALIZATION_VERSION and recording the change in LABELLING.md.

tm-norm-1, applied in this order to both the reference and the hypothesis:
 1. Unicode NFKC, then lowercase.
 2. Remove bracketed annotations such as [inaudible] or [overlap].
 3. Remove Arabic diacritics (tashkeel, superscript alef, Quranic marks) and tatweel.
 4. Unify letter variants: أ إ آ ٱ -> ا, ى -> ي, ة -> ه, ؤ -> و, ئ -> ي.
 5. Arabic-Indic and Persian digits -> ASCII digits.
 6. Punctuation and symbols -> space (Arabic ، ؛ ؟ included).
 7. Split tokens where Arabic script meets Latin script, so "الـmeeting",
    "ال meeting" and "الmeeting" all become "ال meeting".
 8. Drop hesitation fillers that carry no meaning (see FILLERS).
 9. Collapse whitespace.
"""

from __future__ import annotations

import re
import unicodedata

NORMALIZATION_VERSION = "tm-norm-1"

_BRACKETED = re.compile(r"\[[^\]]*\]")
_DIACRITICS = re.compile("[ؐ-ًؚ-ٰٟۖ-ۭـ]")
_LETTER_MAP = str.maketrans(
    {
        "أ": "ا",
        "إ": "ا",
        "آ": "ا",
        "ٱ": "ا",
        "ى": "ي",
        "ة": "ه",
        "ؤ": "و",
        "ئ": "ي",
        **{chr(0x0660 + d): str(d) for d in range(10)},
        **{chr(0x06F0 + d): str(d) for d in range(10)},
    }
)
_ARABIC_CHAR = "؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿"
_SCRIPT_BOUNDARY = re.compile(rf"(?<=[{_ARABIC_CHAR}])(?=[a-z])|(?<=[a-z])(?=[{_ARABIC_CHAR}])")
_ARABIC_RE = re.compile(f"[{_ARABIC_CHAR}]")
_LATIN_RE = re.compile("[a-z]")

# Only sounds that never carry meaning. Egyptian "آه" (yes) and "ايوه" are real words and stay.
FILLERS = frozenset({"uh", "um", "umm", "hmm", "mm", "mmm", "er", "erm", "مم", "ممم", "امم", "اممم", "ااا"})


def _strip_punctuation(text: str) -> str:
    return "".join(" " if unicodedata.category(ch)[0] in "PS" else ch for ch in text)


def normalize(text: str) -> str:
    """Return the scoring form of a transcript (tm-norm-1)."""
    t = unicodedata.normalize("NFKC", text).lower()
    t = _BRACKETED.sub(" ", t)
    t = _DIACRITICS.sub("", t)
    t = t.translate(_LETTER_MAP)
    t = _strip_punctuation(t)
    t = _SCRIPT_BOUNDARY.sub(" ", t)
    words = [w for w in t.split() if w not in FILLERS]
    return " ".join(words)


def tokens(text: str) -> list[str]:
    """Normalized word tokens."""
    return normalize(text).split()


def token_script(token: str) -> str:
    """'ar' for Arabic-script words, 'en' for Latin-script words, 'other' for numbers and the rest."""
    if _ARABIC_RE.search(token):
        return "ar"
    if _LATIN_RE.search(token):
        return "en"
    return "other"


def load_equivalences(text: str) -> list[tuple[list[str], list[str]]]:
    """Parse a predeclared spelling-equivalence list.

    One rule per line, ``variant<TAB>canonical``; ``#`` starts a comment. Both sides are
    normalized first. Use it only for spellings a bilingual reviewer agrees are the same
    word, for example an English term written in Arabic script (ميتنج -> meeting).
    """
    rules: list[tuple[list[str], list[str]]] = []
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.split("#", 1)[0].strip()
        if not line:
            continue
        parts = [p for p in line.split("\t") if p.strip()]
        if len(parts) != 2:
            raise ValueError(f"equivalence line {number}: expected 'variant<TAB>canonical'")
        variant, canonical = tokens(parts[0]), tokens(parts[1])
        if not variant or not canonical:
            raise ValueError(f"equivalence line {number}: a side is empty after normalization")
        rules.append((variant, canonical))
    # Longest variant first so multi-word rules win over single-word ones.
    rules.sort(key=lambda rule: len(rule[0]), reverse=True)
    return rules


# The Arabic article and its common attached forms. A speech model often writes an English
# term in Arabic letters with the article attached ("الميتنج"), while the labelling rules
# separate it ("الـ meeting" -> "ال meeting").
ARTICLE_PREFIXES = ("وال", "بال", "فال", "كال", "لل", "ال")


def apply_equivalences(words: list[str], rules: list[tuple[list[str], list[str]]]) -> list[str]:
    """Replace every variant sequence with its canonical form, scanning left to right.

    A single-word variant also matches with an attached article: with the rule
    ميتنج -> meeting, "الميتنج" becomes "ال meeting".
    """
    if not rules:
        return words
    single = {variant[0]: canonical for variant, canonical in rules if len(variant) == 1}
    out: list[str] = []
    i = 0
    while i < len(words):
        for variant, canonical in rules:
            if words[i : i + len(variant)] == variant:
                out.extend(canonical)
                i += len(variant)
                break
        else:
            word = words[i]
            prefix = next((p for p in ARTICLE_PREFIXES if word.startswith(p) and word[len(p) :] in single), None)
            if prefix:
                out.extend([prefix, *single[word[len(prefix) :]]])
            else:
                out.append(word)
            i += 1
    return out
