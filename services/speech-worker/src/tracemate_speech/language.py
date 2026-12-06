"""Speech language modes (FR-018) and per-region language choice.

Project modes: "ar" (default), "en", "mixed", "auto".
  ar / en : every region is transcribed in that language.
  mixed   : Arabic, except sentences the detector is very sure are English. Keeps English
            sentences from being translated while Arabic speech with English terms stays Arabic.
  auto    : the more likely of the allowed languages, preferring Arabic when it is plausible.
Transcription always keeps the spoken language; it never translates.
"""

from __future__ import annotations

MODES = ("ar", "en", "mixed", "auto")
ALLOWED = ("ar", "en")
MIXED_ENGLISH_MIN = 0.8
AUTO_ARABIC_BIAS = 0.2


def normalize_mode(mode: str | None) -> str:
    m = (mode or "ar").strip().lower()
    aliases = {"arabic": "ar", "english": "en", "mix": "mixed"}
    m = aliases.get(m, m)
    if m not in MODES:
        raise ValueError(f"speech language must be one of {', '.join(MODES)} (got '{mode}')")
    return m


def needs_detection(mode: str) -> bool:
    return mode in ("mixed", "auto")


def pick_language(mode: str, probabilities: list[tuple[str, float]] | None) -> str:
    """Choose the transcription language for one region."""
    if mode in ALLOWED:
        return mode
    p = dict(probabilities or [])
    if mode == "mixed":
        return "en" if p.get("en", 0.0) >= MIXED_ENGLISH_MIN else "ar"
    if p.get("ar", 0.0) >= AUTO_ARABIC_BIAS:
        return "ar"
    return max(ALLOWED, key=lambda lang: p.get(lang, 0.0))


def restrict(detected: str | None) -> str:
    """Map an engine-detected language (e.g. 'arabic', 'romanian') into the allowed set."""
    names = {"arabic": "ar", "english": "en"}
    code = names.get((detected or "").lower(), (detected or "").lower())
    return code if code in ALLOWED else "ar"
