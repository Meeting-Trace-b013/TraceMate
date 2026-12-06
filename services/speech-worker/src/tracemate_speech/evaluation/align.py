"""Word and character alignment for WER/CER.

rapidfuzz is used when installed (fast C implementation). Otherwise a pure-Python
Levenshtein aligner is used. Both give the same edit distance; when several alignments
are equally short, the split of errors between Arabic and English words can differ
slightly between the two, so a reported run names the aligner it used.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field

from .normalize import _BRACKETED, apply_equivalences, normalize, token_script

try:  # pragma: no cover - exercised in CI with and without the extra
    from rapidfuzz.distance import Levenshtein as _rf_levenshtein
except ImportError:  # pragma: no cover
    _rf_levenshtein = None

SCRIPTS = ("ar", "en", "other")


def aligner_name() -> str:
    return "rapidfuzz" if _rf_levenshtein is not None else "python"


@dataclass
class ErrorCounts:
    """Error counts for one reference/hypothesis pair, addable across recordings."""

    ref_words: int = 0
    substitutions: int = 0
    deletions: int = 0
    insertions: int = 0
    ref_chars: int = 0
    char_errors: int = 0
    # Unnormalized word score: whitespace split only (labelling markup such as [inaudible]
    # removed), kept so the effect of the normalization rules stays visible.
    raw_ref_words: int = 0
    raw_word_errors: int = 0
    # Per script: reference words of that script, and errors attributed to it.
    # Substitutions and deletions count against the reference word's script,
    # insertions against the inserted word's script.
    script_ref: dict[str, int] = field(default_factory=lambda: dict.fromkeys(SCRIPTS, 0))
    script_errors: dict[str, int] = field(default_factory=lambda: dict.fromkeys(SCRIPTS, 0))

    @property
    def word_errors(self) -> int:
        return self.substitutions + self.deletions + self.insertions

    @property
    def wer(self) -> float | None:
        return self.word_errors / self.ref_words if self.ref_words else None

    @property
    def cer(self) -> float | None:
        return self.char_errors / self.ref_chars if self.ref_chars else None

    @property
    def raw_wer(self) -> float | None:
        return self.raw_word_errors / self.raw_ref_words if self.raw_ref_words else None

    def script_wer(self, script: str) -> float | None:
        ref = self.script_ref[script]
        return self.script_errors[script] / ref if ref else None

    def __add__(self, other: ErrorCounts) -> ErrorCounts:
        return ErrorCounts(
            ref_words=self.ref_words + other.ref_words,
            substitutions=self.substitutions + other.substitutions,
            deletions=self.deletions + other.deletions,
            insertions=self.insertions + other.insertions,
            ref_chars=self.ref_chars + other.ref_chars,
            char_errors=self.char_errors + other.char_errors,
            raw_ref_words=self.raw_ref_words + other.raw_ref_words,
            raw_word_errors=self.raw_word_errors + other.raw_word_errors,
            script_ref={s: self.script_ref[s] + other.script_ref[s] for s in SCRIPTS},
            script_errors={s: self.script_errors[s] + other.script_errors[s] for s in SCRIPTS},
        )


# An alignment step: (op, ref_index, hyp_index). op is "equal", "replace", "delete" or "insert".
Step = tuple[str, int | None, int | None]


def _python_alignment(ref: Sequence[str], hyp: Sequence[str]) -> list[Step]:
    n, m = len(ref), len(hyp)
    # back[i][j]: 0 = diagonal (equal/replace), 1 = delete (up), 2 = insert (left)
    back = [bytearray(m + 1) for _ in range(n + 1)]
    for j in range(1, m + 1):
        back[0][j] = 2
    prev = list(range(m + 1))
    for i in range(1, n + 1):
        cur = [i] + [0] * m
        back[i][0] = 1
        r = ref[i - 1]
        row = back[i]
        for j in range(1, m + 1):
            diag = prev[j - 1] + (r != hyp[j - 1])
            up = prev[j] + 1
            left = cur[j - 1] + 1
            if diag <= up and diag <= left:
                cur[j] = diag
            elif up <= left:
                cur[j] = up
                row[j] = 1
            else:
                cur[j] = left
                row[j] = 2
        prev = cur
    steps: list[Step] = []
    i, j = n, m
    while i > 0 or j > 0:
        move = back[i][j]
        if move == 0:
            i, j = i - 1, j - 1
            steps.append(("equal" if ref[i] == hyp[j] else "replace", i, j))
        elif move == 1:
            i -= 1
            steps.append(("delete", i, None))
        else:
            j -= 1
            steps.append(("insert", None, j))
    steps.reverse()
    return steps


def _rapidfuzz_alignment(ref: Sequence[str], hyp: Sequence[str]) -> list[Step]:
    steps: list[Step] = []
    for op in _rf_levenshtein.opcodes(list(ref), list(hyp)):
        if op.tag == "insert":
            steps.extend(("insert", None, j) for j in range(op.dest_start, op.dest_end))
        elif op.tag == "delete":
            steps.extend(("delete", i, None) for i in range(op.src_start, op.src_end))
        else:  # equal / replace have equal lengths on both sides
            for k in range(op.src_end - op.src_start):
                steps.append((op.tag, op.src_start + k, op.dest_start + k))
    return steps


def align_tokens(ref: Sequence[str], hyp: Sequence[str], use_rapidfuzz: bool | None = None) -> list[Step]:
    """Minimum-edit alignment of two token sequences."""
    if use_rapidfuzz is None:
        use_rapidfuzz = _rf_levenshtein is not None
    if use_rapidfuzz:
        if _rf_levenshtein is None:
            raise RuntimeError("rapidfuzz is not installed")
        return _rapidfuzz_alignment(ref, hyp)
    return _python_alignment(ref, hyp)


def _distance(a: Sequence[str], b: Sequence[str], use_rapidfuzz: bool | None) -> int:
    """Levenshtein distance of two strings or two token lists."""
    if use_rapidfuzz is None:
        use_rapidfuzz = _rf_levenshtein is not None
    if use_rapidfuzz and _rf_levenshtein is not None:
        return _rf_levenshtein.distance(list(a), list(b))
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i] + [0] * len(b)
        for j, y in enumerate(b, 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y))
        prev = cur
    return prev[-1]


def score_pair(
    reference: str,
    hypothesis: str,
    equivalences: list[tuple[list[str], list[str]]] | None = None,
    use_rapidfuzz: bool | None = None,
) -> tuple[ErrorCounts, list[tuple[str, str]]]:
    """Score one hypothesis against its reference.

    Returns the error counts and the list of (reference word, hypothesis word) error pairs
    ("" for a missing side). The pairs contain transcript text: show them on screen for
    analysis but never write them to shared files or logs.
    """
    rules = equivalences or []
    ref = apply_equivalences(normalize(reference).split(), rules)
    hyp = apply_equivalences(normalize(hypothesis).split(), rules)
    counts = ErrorCounts(ref_words=len(ref))
    for word in ref:
        counts.script_ref[token_script(word)] += 1
    errors: list[tuple[str, str]] = []
    for op, i, j in align_tokens(ref, hyp, use_rapidfuzz):
        if op == "equal":
            continue
        if op == "replace":
            counts.substitutions += 1
            counts.script_errors[token_script(ref[i])] += 1
            errors.append((ref[i], hyp[j]))
        elif op == "delete":
            counts.deletions += 1
            counts.script_errors[token_script(ref[i])] += 1
            errors.append((ref[i], ""))
        else:
            counts.insertions += 1
            counts.script_errors[token_script(hyp[j])] += 1
            errors.append(("", hyp[j]))
    ref_chars, hyp_chars = "".join(ref), "".join(hyp)
    counts.ref_chars = len(ref_chars)
    counts.char_errors = _distance(ref_chars, hyp_chars, use_rapidfuzz)
    raw_ref, raw_hyp = _BRACKETED.sub(" ", reference).split(), _BRACKETED.sub(" ", hypothesis).split()
    counts.raw_ref_words = len(raw_ref)
    counts.raw_word_errors = _distance(raw_ref, raw_hyp, use_rapidfuzz)
    return counts, errors
