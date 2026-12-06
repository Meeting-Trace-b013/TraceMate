import pytest

from tracemate_speech.evaluation.normalize import (
    apply_equivalences,
    load_equivalences,
    normalize,
    token_script,
    tokens,
)


def test_removes_diacritics_and_tatweel():
    assert normalize("مُحَمَّـــد") == "محمد"


def test_unifies_letter_variants():
    assert normalize("أحمد إبراهيم آخر مستشفى مدرسة سؤال رئيس") == "احمد ابراهيم اخر مستشفي مدرسه سوال رييس"


def test_arabic_digits_and_punctuation():
    assert normalize("الساعة ٣:٣٠، تمام؟") == "الساعه 3 30 تمام"


def test_lowercases_and_strips_english_punctuation():
    assert normalize("OK, the Deadline is Sunday!") == "ok the deadline is sunday"


def test_removes_bracketed_annotations():
    assert normalize("هنخلص [inaudible] بكرة [overlap]") == "هنخلص بكره"


@pytest.mark.parametrize("text", ["الـmeeting", "ال meeting", "الmeeting", "الـ meeting"])
def test_splits_arabic_clitic_from_english_word(text):
    assert normalize(text) == "ال meeting"


def test_drops_fillers_but_keeps_egyptian_yes():
    assert normalize("umm آه ممم هنعمل الـ task") == "اه هنعمل ال task"


def test_token_script():
    assert [token_script(t) for t in tokens("هنسلم الـ report يوم 5")] == ["ar", "ar", "en", "ar", "other"]


def test_equivalences_map_variants_longest_first():
    rules = load_equivalences("# comment\nميتنج\tmeeting\nفرونت اند\tfrontend\n")
    words = tokens("الميتنج بتاع الفرونت اند و ميتنج تاني")
    # A single-word rule also matches with the article attached; multi-word rules match whole tokens.
    assert apply_equivalences(words, rules) == ["ال", "meeting", "بتاع", "الفرونت", "اند", "و", "meeting", "تاني"]
    assert apply_equivalences(tokens("فرونت اند"), rules) == ["frontend"]
    assert apply_equivalences(tokens("للميتنج والميتنج"), rules) == ["لل", "meeting", "وال", "meeting"]


def test_equivalences_do_not_touch_unrelated_words():
    rules = load_equivalences("تاسك\ttask\n")
    assert apply_equivalences(tokens("التاسك التسكين"), rules) == ["ال", "task", "التسكين"]


def test_equivalences_reject_bad_lines():
    with pytest.raises(ValueError, match="line 1"):
        load_equivalences("only-one-side\n")
