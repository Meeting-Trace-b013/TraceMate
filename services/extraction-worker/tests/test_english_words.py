"""English words back in English letters (ADR 044). The replies are scripted: no model is called."""

import io
import json

import pytest

from tracemate_extraction import cli
from tracemate_extraction.english_words import MIN_SOUND, respell, respell_line, sounds_alike
from tracemate_extraction.llm import ModelChain, ModelUnavailable, ScriptedChat


def reply(*words):
    return {"words": [{"line": n, "written": w, "english": e} for n, w, e in words]}


def chain(*replies):
    model = ScriptedChat(list(replies), "groq:test")
    return ModelChain([model]), model


# Invented lines, with English words in Arabic letters as a speech engine writes them.
MEETING = [
    (2, "الميتنج النهاردة عن البوكينج سكرين"),
    (3, "مين هيراجع الديزاين؟"),
    (5, "السيرفر واقف والداتابيز شغالة"),
    (6, "The library opens on Monday."),
    (7, "نجرب بالموبايل الأول"),
    (9, "افتح الأب ودوس كليك على الصورة"),
]


def test_a_meeting_gets_its_english_words_back():
    models, model = chain(
        reply(
            (2, "الميتنج", "meeting"),
            (2, "البوكينج سكرين", "booking screen"),
            (3, "الديزاين", "design"),
            (5, "السيرفر", "server"),
            (5, "والداتابيز", "database"),
            (7, "بالموبايل", "mobile"),
            (9, "الأب", "app"),
            (9, "كليك", "click"),
        )
    )
    result = respell(MEETING, models, vocabulary="database, booking screen")
    assert result.texts == {
        2: "الـ meeting النهاردة عن الـ booking screen",
        3: "مين هيراجع الـ design؟",
        5: "الـ server واقف والـ database شغالة",
        7: "نجرب بالـ mobile الأول",
        9: "افتح الـ app ودوس click على الصورة",
    }
    assert (result.words, result.unread, result.models) == (8, 0, ["groq:test"])
    asked = model.calls[0][1]
    assert "database, booking screen" in asked
    assert "The library opens" not in asked  # a line without Arabic letters is not sent


@pytest.mark.parametrize(
    ("arabic", "translation"),
    [
        ("مشكلة", "problem"),
        ("الدفع", "payment"),
        ("زرار", "button"),
        ("تصميم", "design"),
        ("الطالب", "student"),
        ("الأسعار", "prices"),
        ("الميعاد", "deadline"),
        ("بكرة", "tomorrow"),
        ("الشاشة", "screen"),
        ("جاهز", "ready"),
        ("الاختبار", "test"),
        ("يناير", "January"),
        ("ويناير", "January"),
        ("خالد", "Khaled"),
    ],
)
def test_a_translation_a_month_or_an_arabic_name_is_refused(arabic, translation):
    text = f"قال {arabic} امبارح"
    assert respell_line(text, arabic, translation) == text


@pytest.mark.parametrize(
    ("arabic", "english", "expected"),
    [
        ("وكارد", "card", "و card"),
        ("والكارد", "card", "والـ card"),
        ("للباك اند", "backend", "للـ backend"),
        ("للينك", "link", "لـ link"),
        ("ويب", "web", "web"),
        ("الويب", "web", "الـ web"),
        ("ألبوم", "album", "album"),
        ("لوجين", "login", "login"),
        ("إيه بي آي", "API", "API"),
        ("اليو آي", "UI", "الـ UI"),
        ("الـ مينيو", "menu", "الـ menu"),
        ("هوم-سكرين", "home screen", "home screen"),
        ("فاليديشن", "validation", "validation"),
        ("الجيت هاب", "GitHub", "الـ GitHub"),
        ("الكواليتي", "quality", "الـ quality"),
        ("سكيديول", "schedule", "schedule"),
    ],
)
def test_attached_letters_stay_in_arabic(arabic, english, expected):
    assert respell_line(f"شوف {arabic}، تمام", arabic, english) == f"شوف {expected}، تمام"


def test_the_model_may_leave_out_the_article_and_every_occurrence_changes():
    text = "الكارت خلص، وراجع الكارت"
    assert respell_line(text, "كارت", "cart") == "الـ cart خلص، وراجع الـ cart"


@pytest.mark.parametrize(
    ("written", "english"),
    [
        ("بالموبايل أب", "mobile app"),
        ("الموبايل أب", "mobile app"),  # another article than the line's
        ("موبايل أب", "mobile app"),
        ("الموبايل أب", "the mobile app"),
    ],
)
def test_the_line_keeps_its_own_article(written, english):
    assert respell_line("نجرب بالموبايل أب الأول", written, english) == "نجرب بالـ mobile app الأول"


def test_another_article_does_not_match_another_word():
    assert respell_line("راجع بالكارت", "الكورت", "court") == "راجع بالكارت"
    assert respell_line("راجع بلان", "اللان", "plan") == "راجع بلان"  # "ب" is part of this word


@pytest.mark.parametrize(
    ("written", "english"),
    [
        ("سكرين", "screen"),  # not in the line
        ("كار", "car"),  # part of a word
        ("الكارت خلص", "cart"),  # an Arabic word beside it
        ("الكارت", "الـ cart"),
        ("الكارت", "cart <b>"),
        ("الكارت", "the cart that we made"),
        ("الكارت", ""),
        ("", "cart"),
        ("cart", "cart"),
    ],
)
def test_an_unsafe_change_leaves_the_line_alone(written, english):
    assert respell_line("الكارت خلص", written, english) == "الكارت خلص"


def test_sound_scores_separate_spelling_from_translation():
    assert sounds_alike("تراكينج", "tracking") >= 0.8
    assert sounds_alike("مشكله", "problem") < MIN_SOUND
    assert sounds_alike("يو اي", "UI") == 1.0
    assert sounds_alike("او", "yeah you") == 0.0


def test_unusable_entries_are_skipped():
    models, _ = chain(
        {
            "words": [
                "text",
                {"line": 9, "written": "الكارت", "english": "cart"},
                {"line": 1, "written": None, "english": "cart"},
                {"line": 1, "written": "الكارت", "english": 5},
            ]
        }
    )
    assert respell([(1, "الكارت خلص")], models).texts == {}


def test_a_long_transcript_is_sent_in_parts_and_keeps_what_was_answered():
    models, model = chain(reply((1, "الكارت", "cart")), ModelUnavailable("limit", 3600))
    result = respell([(1, "الكارت خلص"), (2, "المينيو خلص"), (3, "تمام")], models, part_chars=11)
    assert len(model.calls) == 2
    assert result.texts == {1: "الـ cart خلص"}
    assert result.unread == 2


def test_a_short_limit_is_waited_for_once():
    models, _ = chain(ModelUnavailable("limit", 0), reply((1, "الكارت", "cart")))
    waits = []
    assert respell([(1, "الكارت خلص")], models, sleep=waits.append).texts == {1: "الـ cart خلص"}
    assert len(waits) == 1


def test_no_arabic_means_no_model_call():
    models, model = chain()
    assert respell([(1, "Menu screen is done")], models).texts == {}
    assert model.calls == []


class Stdin:
    def __init__(self, data: bytes):
        self.buffer = io.BytesIO(data)


def test_the_command_reads_and_writes_json(monkeypatch, capsys):
    models, _ = chain(reply((1, "الكارت", "cart")))
    options = {}
    monkeypatch.setattr(cli, "build_chain", lambda spec=None, **kw: options.update(kw) or models)
    monkeypatch.setattr("sys.stdin", Stdin(json.dumps({"lines": [{"line": 1, "text": "الكارت خلص"}]}).encode()))
    assert cli.main(["--env-file", "missing.env", "respell"]) == 0
    out = capsys.readouterr().out
    assert out.isascii()
    assert json.loads(out)["lines"] == [{"line": 1, "text": "الـ cart خلص"}]
    assert options["max_tokens"] == 4000


@pytest.mark.parametrize("data", [b"", b"[]", b"{}", b'{"lines": [{"line": 1}]}'])
def test_the_command_refuses_other_input(monkeypatch, capsys, data):
    monkeypatch.setattr("sys.stdin", Stdin(data))
    assert cli.main(["--env-file", "missing.env", "respell"]) == 2
    assert "respell reads" in capsys.readouterr().err
