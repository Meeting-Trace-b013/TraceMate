"""Quality guards carried over from the TraceMate prototype (FR-027).

- Prompt: style hint for code-switched speech plus project vocabulary and names.
- Prompt leakage: Whisper sometimes copies its prompt into silent or unclear audio.
- Hallucination: subtitle phrases Whisper invents on silence or noise.
- Repetition: "quality, quality, quality" loops are collapsed; very repetitive output is retried.
Duplicate pickup of one voice by two laptops needs several tracks: see timeline.py (Task 3.14).
"""

from __future__ import annotations

import re
import zlib

HALLUCINATIONS = frozenset(
    {
        "thank you for watching",
        "thanks for watching",
        "please subscribe",
        "subscribe to the channel",
        "ترجمة نانسي قنقر",
        "اشتركوا في القناة",
        "شكرا على المشاهدة",
        "شكرا لكم على المشاهدة",
    }
)

# A description of the expected style, not a sentence people would say, so it is unlikely to be
# copied into the transcript.
STYLE_PROMPT = (
    "اجتماع فريق بالعربي المصري، والمصطلحات التقنية مكتوبة بالإنجليزي: "
    "backend, database, API, deadline, frontend, testing."
)
MAX_PROMPT_CHARS = 600
LEAK_NGRAM = 4
REPETITIVE_RATIO = 2.4  # Whisper's own compression-ratio threshold for stuck output
NO_SPEECH_MAX = 0.8
LOW_LOGPROB = -1.0


def build_prompt(language: str | None, vocabulary: str = "", context: str = "") -> str | None:
    """Arabic regions get the style hint. Vocabulary and context (project name, meeting title,
    participant names) help names and technical terms."""
    parts = [STYLE_PROMPT] if language == "ar" else []
    parts += [p.strip() for p in (vocabulary, context) if p and p.strip()]
    return " ".join(parts)[:MAX_PROMPT_CHARS] or None


def _words(text: str) -> list[str]:
    return re.sub(r"[^\w\s]", " ", text.lower()).split()


def leaks_prompt(text: str, prompt: str | None) -> bool:
    """True when the output repeats LEAK_NGRAM or more consecutive prompt words."""
    if not prompt:
        return False
    out, src = _words(text), _words(prompt)
    grams = {tuple(src[i : i + LEAK_NGRAM]) for i in range(len(src) - LEAK_NGRAM + 1)}
    return any(tuple(out[i : i + LEAK_NGRAM]) in grams for i in range(len(out) - LEAK_NGRAM + 1))


def is_hallucination(text: str) -> bool:
    t = text.strip().lower().strip(".!?،؟ ")
    return not t or t in HALLUCINATIONS


def is_silence_guess(no_speech_prob: float | None, avg_logprob: float | None) -> bool:
    """The engine itself thinks this was probably not speech and is unsure of the words."""
    return (no_speech_prob or 0.0) > NO_SPEECH_MAX and (avg_logprob or 0.0) < LOW_LOGPROB


def compression_ratio(text: str) -> float:
    data = text.encode("utf-8")
    return len(data) / len(zlib.compress(data)) if data else 0.0


def collapse_repeats(text: str) -> str:
    """'quality, quality, quality, quality' -> 'quality'. Phrases of up to 4 words repeated 3+ times."""
    for n in range(1, 5):  # shortest phrase first, so one-word loops collapse fully
        words = re.findall(r"\S+", text)
        if len(words) < 3 * n:
            continue
        norm = [re.sub(r"[^\w]", "", w.lower()) for w in words]
        out: list[str] = []
        i = 0
        while i < len(words):
            j, reps = i + n, 1
            while j + n <= len(words) and norm[j : j + n] == norm[i : i + n] and any(norm[i : i + n]):
                reps += 1
                j += n
            if reps >= 3:
                out += words[i : i + n]
                i = j
            else:
                out.append(words[i])
                i += 1
        text = " ".join(out)
    return text.strip(" ,،")


# Text-only models (Cohere, ADR 032) have no confidence scores, so their noise output is caught by
# its shape: markers such as "@@فراغ" and "<hesitation>", emoji and symbols, and tokens that are one short unit
# repeated ("ياااااا", "ويويويوي").
MARKER = re.compile(r"\S*@@\S*")
TAG = re.compile(r"<[^<>]{0,40}>")  # event tags such as <hesitation> or <noise>
REPEATED_UNIT = re.compile(r"(.{1,3}?)\1{2,}")  # a unit of 1 to 3 letters, 3 or more times in a row
REPEATED_SHARE = 0.6  # drop a token when such a run is at least this share of it


def clean_text_only(text: str) -> str:
    """Remove markers and <tags>, symbol-only tokens and repeated-unit tokens. Returns "" when nothing that
    looks like words is left, so the line is dropped."""
    kept = []
    for token in MARKER.sub(" ", TAG.sub(" ", text)).split():
        core = "".join(ch for ch in token if ch.isalnum())
        if not core or (core.isalpha() and _mostly_repeated(core.lower())):  # numbers such as 2000 stay
            continue
        kept.append(token)
    return " ".join(kept)


def _mostly_repeated(word: str) -> bool:
    if len(word) < 4:
        return False
    longest = max((len(m.group(0)) for m in REPEATED_UNIT.finditer(word)), default=0)
    return longest >= REPEATED_SHARE * len(word)
