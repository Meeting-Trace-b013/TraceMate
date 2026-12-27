from tracemate_extraction.summary import LANGUAGE_NAMES, combine_prompt, resolve_language, system_prompt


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


def test_the_prompts_ask_for_the_last_version_of_a_change():
    for language in LANGUAGE_NAMES:
        assert "write only the last version" in system_prompt(language)
        assert "not the date of the next meeting" in system_prompt(language)
        assert "no owner yet" in system_prompt(language)
        assert "write only the later version" in combine_prompt(language)
