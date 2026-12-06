import random

import pytest

from tracemate_speech.evaluation import align
from tracemate_speech.evaluation.align import ErrorCounts, align_tokens, score_pair

HAS_RAPIDFUZZ = align._rf_levenshtein is not None


def test_perfect_match():
    counts, errors = score_pair("هنسلم الـ report يوم الخميس", "هنسلّم الـreport يوم الخميس.")
    assert counts.word_errors == 0 and counts.wer == 0 and counts.cer == 0 and errors == []


def test_counts_each_error_kind():
    counts, errors = score_pair("a b c d", "a x c d e", use_rapidfuzz=False)
    assert (counts.substitutions, counts.deletions, counts.insertions) == (1, 0, 1)
    assert counts.wer == pytest.approx(2 / 4)
    assert sorted(errors) == [("", "e"), ("b", "x")]


def test_deletion_and_empty_hypothesis():
    counts, _ = score_pair("one two three", "", use_rapidfuzz=False)
    assert counts.deletions == 3 and counts.wer == 1.0 and counts.cer == 1.0


def test_empty_reference_has_no_rate():
    counts, _ = score_pair("", "extra words", use_rapidfuzz=False)
    assert counts.wer is None and counts.insertions == 2


def test_script_attribution_in_mixed_speech():
    # The English word was written in Arabic letters; one Arabic word was dropped.
    counts, _ = score_pair("بكره الـ meeting الساعة عشرة", "بكره الـ ميتنج عشره", use_rapidfuzz=False)
    assert counts.script_ref == {"ar": 4, "en": 1, "other": 0}
    assert counts.script_errors["en"] == 1
    assert counts.script_errors["ar"] == 1
    assert counts.script_wer("en") == 1.0
    assert counts.script_wer("ar") == pytest.approx(0.25)


def test_equivalences_change_the_score():
    rules = [(["ميتنج"], ["meeting"])]
    counts, _ = score_pair("الـ meeting", "الـ ميتنج", equivalences=rules)
    assert counts.word_errors == 0


def test_cer_ignores_spaces():
    counts, _ = score_pair("ab cd", "abcd", use_rapidfuzz=False)
    assert counts.char_errors == 0 and counts.ref_chars == 4


def test_unnormalized_score_is_kept():
    counts, _ = score_pair("Hello, World [inaudible]", "hello world", use_rapidfuzz=False)
    assert counts.wer == 0
    assert counts.raw_ref_words == 2 and counts.raw_word_errors == 2 and counts.raw_wer == 1.0


def test_counts_add_up():
    a, _ = score_pair("a b", "a c", use_rapidfuzz=False)
    b, _ = score_pair("c d e", "c d", use_rapidfuzz=False)
    total = a + b
    assert isinstance(total, ErrorCounts)
    assert total.ref_words == 5 and total.word_errors == 2


def _random_words(rng, n):
    vocab = ["احنا", "هنخلص", "task", "بكره", "meeting", "deadline", "يوم", "tamam", "ok"]
    return [rng.choice(vocab) for _ in range(n)]


def _distance(steps):
    return sum(1 for op, _, _ in steps if op != "equal")


def _levenshtein(a, b):
    prev = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        cur = [i] + [0] * len(b)
        for j, y in enumerate(b, 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x != y))
        prev = cur
    return prev[-1]


def test_python_alignment_is_a_valid_minimum_alignment():
    rng = random.Random(7)
    for _ in range(50):
        ref, hyp = _random_words(rng, rng.randint(0, 12)), _random_words(rng, rng.randint(0, 12))
        steps = align_tokens(ref, hyp, use_rapidfuzz=False)
        # Replaying the steps rebuilds both sequences.
        assert [ref[i] for op, i, _ in steps if op != "insert"] == ref
        assert [hyp[j] for op, _, j in steps if op != "delete"] == hyp
        assert all(ref[i] == hyp[j] for op, i, j in steps if op == "equal")
        assert _distance(steps) == _levenshtein(ref, hyp)


@pytest.mark.skipif(not HAS_RAPIDFUZZ, reason="rapidfuzz not installed")
def test_rapidfuzz_and_python_agree_on_totals():
    rng = random.Random(11)
    for _ in range(50):
        ref = " ".join(_random_words(rng, rng.randint(0, 15)))
        hyp = " ".join(_random_words(rng, rng.randint(0, 15)))
        fast, _ = score_pair(ref, hyp, use_rapidfuzz=True)
        slow, _ = score_pair(ref, hyp, use_rapidfuzz=False)
        assert fast.word_errors == slow.word_errors
        assert fast.char_errors == slow.char_errors
        assert fast.raw_word_errors == slow.raw_word_errors
        assert fast.script_ref == slow.script_ref
