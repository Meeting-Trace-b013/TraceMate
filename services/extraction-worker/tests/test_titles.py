"""Item titles in Arabic and English (ADR 041). Offline: models are scripted."""

from __future__ import annotations

from tracemate_extraction.llm import ModelChain, ScriptedChat
from tracemate_extraction.prompt import system_prompt
from tracemate_extraction.titles import BATCH, add_titles, title_language


def reply(*titles: str) -> dict:
    return {"titles": [{"id": i, "title": title} for i, title in enumerate(titles, 1)]}


def items(*titles: str) -> list[dict]:
    return [{"type": "task", "title": title, "owner": "Sara", "evidenceLines": [1]} for title in titles]


def run(rows: list[dict], *replies) -> tuple[list[str], ScriptedChat]:
    model = ScriptedChat(list(replies), "scripted:model")
    return add_titles(rows, ModelChain([model])), model


def test_an_arabic_title_with_english_words_is_arabic():
    assert title_language("تعديل الـ menu في home screen") == "ar"
    assert title_language("Fix the menu") == "en"


def test_each_item_gets_both_titles_and_keeps_its_own_one():
    rows = items("تعديل الـ menu", "Fix the login page")
    models, model = run(rows, reply("Edit the menu"), reply("تصليح الـ login page"))
    assert models == ["scripted:model"]
    assert rows[0]["titles"] == {"ar": "تعديل الـ menu", "en": "Edit the menu"}
    assert rows[1]["titles"] == {"en": "Fix the login page", "ar": "تصليح الـ login page"}
    # Nothing else of the item changes, and only the title is sent.
    assert rows[0]["owner"] == "Sara" and rows[0]["evidenceLines"] == [1]
    assert "Sara" not in model.calls[0][1]
    assert "English letters" in model.calls[1][0]


def test_a_reply_in_the_wrong_language_is_asked_for_once_more():
    rows = items("تعديل الـ menu")
    _, model = run(rows, reply("تعديل القائمة"), reply("Edit the menu"))
    assert rows[0]["titles"]["en"] == "Edit the menu"
    assert "not usable" in model.calls[1][1]


def test_a_lost_repeated_or_empty_title_is_refused():
    for bad in (reply("One"), reply("One", ""), {"titles": [{"id": 1, "title": "One"}] * 2}, {"titles": None}, {}):
        rows = items("مهمة أولى", "مهمة تانية")
        models, _ = run(rows, bad, bad)
        assert models == [] and [row["titles"] for row in rows] == [None, None]


def test_no_model_leaves_one_title_and_no_items_calls_none():
    rows = items("تعديل الـ menu")
    models, _ = run(rows)
    assert models == [] and rows[0]["titles"] is None and rows[0]["title"] == "تعديل الـ menu"
    assert run([])[1].calls == []


def test_a_failed_batch_does_not_lose_the_others():
    rows = items(*[f"مهمة {i}" for i in range(BATCH + 1)])
    run(rows, reply("bad"), reply("bad"), reply("Last task"))
    assert rows[0]["titles"] is None
    assert rows[-1]["titles"]["en"] == "Last task"


def test_the_extraction_prompt_asks_for_english_letters():
    assert "with every English word and technical term in English letters" in system_prompt("mixed")
    assert '"menu", "home screen"' in system_prompt("mixed")
