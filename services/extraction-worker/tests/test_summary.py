from tracemate_extraction.summary import LANGUAGE_NAMES, resolve_language, system_prompt


def test_explicit_language_wins():
    assert resolve_language("ar", "hello team") == "ar"
    assert resolve_language("en", "صباح الخير يا جماعة") == "en"


def test_auto_picks_english():
    assert resolve_language("auto", "Let's ship the API on Thursday") == "en"


def test_auto_picks_arabic():
    assert resolve_language("auto", "خلينا نبدأ الاجتماع النهاردة") == "ar"


def test_auto_tie_goes_to_arabic():
    assert resolve_language("auto", "") == "ar"


def test_system_prompt_names_the_language():
    assert "English" in system_prompt("en")
    assert "Arabic" in system_prompt("ar")
    assert set(LANGUAGE_NAMES) == {"en", "ar"}
