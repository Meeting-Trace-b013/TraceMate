from tests.helpers import meeting
from tracemate_extraction.llm import ModelChain, ScriptedChat
from tracemate_extraction.summary import summarize, system_prompt


def test_summary_keeps_only_evidence_lines_from_the_transcript():
    m = meeting([("Sara", "Lina, please write the tests by Thursday."), ("Lina", "Yes, by Thursday.")])
    reply = {
        "overview": "The team planned the tests.",
        "topics": [
            {"title": "Tests", "summary": "Lina writes the tests.", "evidence": [1, 2, 99]},
            {"title": "Invented", "summary": "Not in the meeting.", "evidence": [42]},
        ],
        "next_steps": [{"text": "Lina writes the tests by Thursday.", "evidence": ["line 2"]}],
    }
    model = ScriptedChat([reply], "groq:test")
    summary = summarize(m, ModelChain([model]), "en")
    assert len(model.calls) == 1
    assert model.calls[0][0] == system_prompt("en")
    assert summary.topics == [{"title": "Tests", "summary": "Lina writes the tests.", "evidence": [1, 2]}]
    assert summary.next_steps == [{"text": "Lina writes the tests by Thursday.", "evidence": [2]}]
    assert summary.to_dict()["models"] == ["groq:test"]


def test_auto_language_and_long_transcripts_in_parts():
    m = meeting([("Sara", "لازم نخلص شاشة الرفع الأسبوع ده. " * 4)] * 3, language="ar")
    model = ScriptedChat([{"overview": "جزء أول"}, {"overview": "جزء تاني"}, {"overview": ""}], "groq:test")
    summary = summarize(m, ModelChain([model]), chunk_chars=200)
    assert summary.language == "ar"
    assert summary.parts == len(model.calls) == 3
    assert model.calls[0][0] == system_prompt("ar")
    assert "(part 2 of 3" in model.calls[1][1]
    assert summary.overview == "جزء أول\n\nجزء تاني"
