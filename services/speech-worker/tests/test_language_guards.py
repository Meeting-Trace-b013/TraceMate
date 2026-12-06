import pytest

from tracemate_speech.guards import (
    STYLE_PROMPT,
    build_prompt,
    collapse_repeats,
    compression_ratio,
    is_hallucination,
    is_silence_guess,
    leaks_prompt,
)
from tracemate_speech.language import normalize_mode, pick_language, restrict


@pytest.mark.parametrize(("given", "mode"), [(None, "ar"), ("Arabic", "ar"), ("mix", "mixed"), ("auto", "auto")])
def test_normalize_mode(given, mode):
    assert normalize_mode(given) == mode


def test_normalize_mode_rejects_unknown():
    with pytest.raises(ValueError):
        normalize_mode("french")


def test_pick_language_modes():
    probs = [("en", 0.7), ("ar", 0.25)]
    assert pick_language("ar", probs) == "ar"
    assert pick_language("en", [("ar", 0.99)]) == "en"
    assert pick_language("mixed", probs) == "ar"  # not sure enough it is English
    assert pick_language("mixed", [("en", 0.9)]) == "en"
    assert pick_language("auto", probs) == "ar"  # Arabic is plausible
    assert pick_language("auto", [("en", 0.9), ("ar", 0.05)]) == "en"
    assert pick_language("auto", [("ro", 0.9)]) in ("ar", "en")


def test_restrict_maps_unknown_languages_to_arabic():
    assert restrict("english") == "en" and restrict("Arabic") == "ar" and restrict("romanian") == "ar"


def test_prompt_contents():
    assert build_prompt("ar", "TraceMate, Groq", "Sprint review").startswith(STYLE_PROMPT)
    assert build_prompt("en", "TraceMate", "") == "TraceMate"
    assert build_prompt("en") is None
    assert len(build_prompt("ar", "x" * 2000)) == 600


def test_prompt_leak_detection():
    prompt = build_prompt("ar")
    assert leaks_prompt("والمصطلحات التقنية مكتوبة بالإنجليزي كده", prompt)
    assert not leaks_prompt("هنخلص الـ backend بكرة", prompt)
    assert not leaks_prompt("anything", None)


def test_hallucinations_and_silence_guesses():
    assert is_hallucination("Thank you for watching.")
    assert is_hallucination("  ")
    assert not is_hallucination("thank you all")
    assert is_silence_guess(0.95, -1.5)
    assert not is_silence_guess(0.95, -0.2)


def test_collapse_repeats():
    assert collapse_repeats("quality, quality, quality, quality") == "quality"
    assert collapse_repeats("we need to we need to we need to finish") == "we need to finish"
    assert collapse_repeats("لا لا يعني") == "لا لا يعني"  # two repeats are normal speech


def test_compression_ratio_flags_loops():
    assert compression_ratio("quality " * 40) > 2.4
    assert compression_ratio("هنسلم صفحة التسجيل يوم الخميس") < 2.4
