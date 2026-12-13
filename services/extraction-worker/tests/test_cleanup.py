"""Transcript cleanup with scripted model replies: no key or network."""

from __future__ import annotations

import json

from tracemate_extraction.cleanup import check_line, clean_transcript, system_prompt
from tracemate_extraction.cli import main
from tracemate_extraction.llm import ModelChain, ModelUnavailable, ScriptedChat

GLOSSARY = ["error handling", "staging server", "seat"]


def transcript():
    return [
        {"line": 1, "speaker": "A", "text": "فاضل الـ Aero Handling", "start_s": 1.0, "end_s": 3.5},
        {"line": 2, "speaker": "B", "text": "عايزين نتكلم عن الستيدجينج سيرفر النهارده"},
        {"line": 3, "speaker": "C", "text": "تمام كده"},
    ]


def chain(*replies):
    return ModelChain([ScriptedChat(list(replies), "fake:model")])


def by_line(lines):
    return {x["line"]: x for x in lines}


def test_good_fix_is_kept_with_original_and_times():
    reply = {
        "lines": [
            {"line": 1, "text": "فاضل الـ error handling"},
            {"line": 2, "text": "عايزين نتكلم عن الـ staging server النهارده"},
            {"line": 3, "text": "تمام كده"},
        ]
    }
    lines, models = clean_transcript(transcript(), chain(reply), GLOSSARY)
    first = by_line(lines)[1]
    assert first["text"] == "فاضل الـ error handling"
    assert first["original"] == "فاضل الـ Aero Handling"
    assert first["changed"] is True and first["refused"] is None
    assert (first["speaker"], first["start_s"], first["end_s"]) == ("A", 1.0, 3.5)
    assert by_line(lines)[2]["text"] == "عايزين نتكلم عن الـ staging server النهارده"
    assert by_line(lines)[3]["changed"] is False
    assert models == ["fake:model"]


def test_invented_english_word_is_refused():
    reply = {"lines": [{"line": 1, "text": "فاضل الـ better error handling"}]}
    line = by_line(clean_transcript(transcript(), chain(reply), GLOSSARY)[0])[1]
    assert line["refused"] == "new_word"
    assert line["text"] == "فاضل الـ Aero Handling" and line["changed"] is False


def test_new_arabic_word_is_refused():
    assert check_line("الكرسي بيتحجز", "المقعد بيتحجز", GLOSSARY) == "new_arabic_word"


def test_dropped_content_is_refused():
    reply = {"lines": [{"line": 2, "text": "staging server"}]}
    line = by_line(clean_transcript(transcript(), chain(reply), GLOSSARY)[0])[2]
    assert line["refused"] == "word_count"
    assert line["text"] == transcript()[1]["text"]


def test_skipped_line_is_missing_and_extra_line_is_ignored():
    reply = {"lines": [{"line": 1, "text": "فاضل الـ error handling"}, {"line": 99, "text": "seat"}]}
    lines = clean_transcript(transcript(), chain(reply), GLOSSARY)[0]
    assert [x["line"] for x in lines] == [1, 2, 3]
    assert by_line(lines)[3]["refused"] == "missing"
    assert by_line(lines)[3]["text"] == "تمام كده"


def test_model_failure_keeps_every_original():
    lines, models = clean_transcript(transcript(), chain(ModelUnavailable("down", 60.0)), GLOSSARY)
    assert [x["text"] for x in lines] == [x["text"] for x in transcript()]
    assert {x["refused"] for x in lines} == {"model_error"}
    assert models == []


def test_long_transcript_is_sent_in_parts():
    entries = [{"line": i, "speaker": "A", "text": "seat " * 10} for i in range(1, 5)]
    replies = [{"lines": [{"line": i, "text": "seat " * 10} for i in (1, 2)]}, {"lines": [{"line": 3, "text": "x"}]}]
    scripted = ScriptedChat(replies, "fake:model")
    lines = clean_transcript(entries, ModelChain([scripted]), GLOSSARY, chunk_chars=150)[0]
    assert len(scripted.calls) == 2
    assert [x["refused"] for x in lines] == [None, None, "word_count", "missing"]


def test_prompt_lists_the_glossary():
    prompt = system_prompt(GLOSSARY)
    assert "- staging server" in prompt and '{"lines"' in prompt


def test_cli_writes_cleaned_transcript(tmp_path, monkeypatch, capsys):
    source = tmp_path / "transcript.json"
    source.write_text(json.dumps(transcript(), ensure_ascii=False), encoding="utf-8")
    glossary = tmp_path / "glossary.txt"
    glossary.write_text("error handling\nstaging server\n", encoding="utf-8")
    reply = {"lines": [{"line": 1, "text": "فاضل الـ error handling"}]}
    monkeypatch.setattr("tracemate_extraction.cli.build_chain", lambda spec=None: chain(reply))
    out = tmp_path / "cleaned.json"
    code = main(
        [
            "--env-file",
            str(tmp_path / "none.env"),
            "cleanup",
            str(source),
            "--glossary-file",
            str(glossary),
            "--out",
            str(out),
        ]
    )
    assert code == 0
    data = json.loads(out.read_text(encoding="utf-8"))
    assert data["glossary"] == ["error handling", "staging server"]
    assert data["lines"][0]["text"] == "فاضل الـ error handling"
    assert "1 changed" in capsys.readouterr().out
