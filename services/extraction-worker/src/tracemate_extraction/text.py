"""Text normalization shared by owner matching, duplicate merging and date resolution."""

from __future__ import annotations

import re
import unicodedata

_ARABIC_DIACRITICS = re.compile(r"[ً-ْٰـ]")  # harakat, dagger alef, tatweel
_ARABIC_LETTERS = str.maketrans({"أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ة": "ه", "ى": "ي", "ؤ": "و", "ئ": "ي"})
_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


def normalize(text: str | None) -> str:
    """Lower case, Arabic letter variants unified, diacritics and punctuation removed, spaces collapsed.

    'نور' == 'نُور', 'بكرة' == 'بكره', 'Sara,' == 'sara'.
    """
    t = unicodedata.normalize("NFKC", text or "").lower()
    t = _ARABIC_DIACRITICS.sub("", t).translate(_ARABIC_LETTERS).translate(_DIGITS)
    t = re.sub(r"[^\w\s/-]", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def script_counts(text: str) -> tuple[int, int]:
    """(Arabic words, Latin words)."""
    return len(re.findall(r"[؀-ۿ]+", text)), len(re.findall(r"[A-Za-z]+", text))
