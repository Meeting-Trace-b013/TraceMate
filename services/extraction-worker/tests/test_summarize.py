import pytest

from tests.helpers import meeting
from tracemate_extraction.llm import AllModelsUnavailable, ModelChain, ModelUnavailable, ScriptedChat
from tracemate_extraction.summary import language_correction, summarize, system_prompt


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
    model = ScriptedChat(
        [{"overview": "جزء أول"}, {"overview": "جزء تاني"}, {"overview": ""}, {"overview": "ملخص واحد"}], "groq:test"
    )
    summary = summarize(m, ModelChain([model]), chunk_chars=200)
    assert summary.language == "ar"
    assert (summary.parts, len(model.calls)) == (3, 4)  # one call per part, then one that combines them
    assert model.calls[0][0] == system_prompt("ar")
    assert "(part 2 of 3" in model.calls[1][1]
    assert summary.overview == "ملخص واحد"


ENGLISH = {
    "overview": "The team agreed on the report.",
    "topics": [{"title": "Report", "summary": "Omar sends the report on Monday.", "evidence": [1]}],
    "next_steps": [{"text": "Send the report", "evidence": [1]}],
}
ARABIC = {
    "overview": "اتفق الفريق على موعد التقرير.",
    "topics": [{"title": "التقرير", "summary": "يرسل Omar التقرير يوم الاثنين.", "evidence": [1]}],
    "next_steps": [{"text": "إرسال التقرير", "evidence": [1]}],
}
REPORT = [("Omar", "I will send the report by Monday.")]


def test_a_summary_in_the_wrong_language_is_asked_for_again():
    model = ScriptedChat([ENGLISH, ARABIC], "groq:test")
    summary = summarize(meeting(REPORT), ModelChain([model]), "ar")
    assert summary.overview == ARABIC["overview"]
    assert [t["title"] for t in summary.topics] == ["التقرير"]  # nothing of the refused reply is kept
    first, second = model.calls
    assert first[0] == second[0] == system_prompt("ar")
    assert second[1].startswith(first[1])
    assert "wrong language" in second[1] and "Arabic" in second[1]


def test_the_second_request_names_the_parts_in_the_wrong_language():
    reply = ARABIC | {"next_steps": [{"text": "Fix the login page by Monday", "evidence": [1]}]}
    correction = language_correction(reply, "ar")
    assert '"next_steps"' in correction
    assert '"overview"' not in correction and '"topics"' not in correction


def test_an_arabic_reply_for_the_english_summary_is_asked_for_again():
    model = ScriptedChat([ARABIC, ENGLISH], "groq:test")
    assert summarize(meeting(REPORT), ModelChain([model]), "en").overview == ENGLISH["overview"]
    assert "in English" in model.calls[1][1]


def test_the_next_model_answers_when_one_keeps_the_wrong_language():
    stubborn, other = ScriptedChat([ENGLISH, ENGLISH], "groq:a"), ScriptedChat([ARABIC], "gemini:b")
    chain = ModelChain([stubborn, other])
    summary = summarize(meeting(REPORT), chain, "ar")
    assert (summary.overview, summary.models) == (ARABIC["overview"], ["gemini:b"])
    assert len(stubborn.calls) == 2
    assert "wrong language" not in other.calls[0][1]
    assert chain.cooldown == {}  # it can still write the other summary


def test_a_model_that_fails_on_the_second_request_is_replaced():
    first = ScriptedChat([ENGLISH, ModelUnavailable("quota", 60.0)], "groq:a")
    summary = summarize(meeting(REPORT), ModelChain([first, ScriptedChat([ARABIC], "gemini:b")]), "ar")
    assert summary.models == ["gemini:b"]


def test_no_summary_is_returned_in_the_wrong_language():
    with pytest.raises(AllModelsUnavailable):
        summarize(meeting(REPORT), ModelChain([ScriptedChat([ENGLISH, ENGLISH], "groq:a")]), "ar")


def test_only_the_part_in_the_wrong_language_is_asked_for_again():
    m = meeting([("Sara", "لازم نخلص شاشة الرفع الأسبوع ده. " * 4)] * 2, language="ar")
    model = ScriptedChat([ARABIC, ENGLISH, ARABIC], "groq:test")
    summary = summarize(m, ModelChain([model]), "ar", chunk_chars=200)
    assert summary.parts == 2
    assert ["(part 1 of 2" in user for _, user in model.calls] == [True, False, False, False]  # the last call combines
    assert ENGLISH["overview"] not in summary.overview


@pytest.mark.parametrize(
    ("reply", "language", "accepted"),
    [
        (ARABIC, "ar", True),
        (ENGLISH, "en", True),
        (ENGLISH, "ar", False),
        (ARABIC, "en", False),
        (ENGLISH | {"overview": ARABIC["overview"]}, "ar", False),  # only the overview is Arabic
        (ARABIC | {"overview": ENGLISH["overview"]}, "ar", False),  # only the overview is English
        # Seen in the app: Arabic overview and topics with English next steps.
        (ARABIC | {"next_steps": [{"text": "Fix the login page by Monday"}]}, "ar", False),
        # One English next step among Arabic ones, and one English topic among Arabic ones.
        (
            ARABIC | {"next_steps": [{"text": "إرسال التقرير يوم الاثنين"}, {"text": "Book the meeting room"}]},
            "ar",
            False,
        ),
        (
            ARABIC | {"topics": ARABIC["topics"] * 3 + [{"title": "الغرفة", "summary": "Omar books the room."}]},
            "ar",
            False,
        ),
        (ARABIC | {"topics": [{"title": "TraceMate API", "summary": "مناقشة الـ API"}]}, "ar", True),
        ({"overview": "نشر TraceMate backend API على Docker مع PostgreSQL"}, "ar", True),  # technical terms stay
        ({"overview": 'Omar said "تمام" and will send the report.'}, "en", True),
        ({"overview": "", "topics": [], "next_steps": []}, "ar", True),
        ({}, "ar", True),
        ({"overview": None, "topics": "x", "next_steps": [None, 3]}, "ar", True),
    ],
)
def test_the_language_check(reply, language, accepted):
    assert (language_correction(reply, language) is None) is accepted


LONG = [("Omar", "I will send the report by Monday, and we still need to pick the demo room. " * 2)] * 3
PART_1 = {
    "overview": "The team planned the report.",
    "topics": [{"title": "Report", "summary": "Omar sends the report on Monday.", "evidence": [1]}],
    "next_steps": [{"text": "Omar sends the report", "evidence": [1]}],
}
PART_2 = {
    "overview": "The team talked about the report again.",
    "topics": [{"title": "The report", "summary": "The report is due on Monday.", "evidence": [2]}],
    "next_steps": [{"text": "Send the report", "evidence": [2]}],
}
COMBINED = {
    "overview": "The team planned the report for Monday.",
    "topics": [{"title": "Report", "summary": "Omar sends the report on Monday.", "evidence": [1, 2, 3, 99]}],
    "next_steps": [{"text": "Omar sends the report by Monday", "evidence": [1, 2]}],
}
EMPTY = {"overview": "", "topics": [], "next_steps": []}


def test_the_parts_of_a_long_meeting_are_combined_without_repeats():
    parts, final = ScriptedChat([PART_1, PART_2, EMPTY], "groq:a"), ScriptedChat([COMBINED], "gemini:b")
    summary = summarize(meeting(LONG), ModelChain([parts, final]), "en", chunk_chars=200)
    assert summary.overview == COMBINED["overview"]
    # Line 3 is in the meeting but no part cited it, and line 99 does not exist.
    assert summary.topics == [COMBINED["topics"][0] | {"evidence": [1, 2]}]
    assert summary.next_steps == COMBINED["next_steps"]
    assert summary.models == ["groq:a", "gemini:b"]
    system, user = final.calls[0]
    assert system.startswith("You combine the summaries") and "in English" in system
    assert "The report is due on Monday." in user and "pick the demo room" not in user  # the parts, not the transcript


def test_a_short_meeting_needs_no_combining_call():
    model = ScriptedChat([ENGLISH, COMBINED], "groq:test")
    assert summarize(meeting(REPORT), ModelChain([model]), "en").overview == ENGLISH["overview"]
    assert len(model.calls) == 1


@pytest.mark.parametrize(
    "replies",
    [
        [ModelUnavailable("quota", 60.0)],
        [ARABIC, ARABIC],  # the wrong language twice
        [COMBINED | {"topics": []}] * 2,  # lost every topic
        [COMBINED | {"next_steps": [{"text": "Send it", "evidence": [99]}]}] * 2,  # no real evidence
        [COMBINED | {"overview": ""}] * 2,
    ],
)
def test_a_failed_combining_call_keeps_the_joined_parts(replies):
    model = ScriptedChat([PART_1, PART_2, EMPTY, *replies], "groq:test")
    summary = summarize(meeting(LONG), ModelChain([model]), "en", chunk_chars=200)
    assert model.replies == []  # the combining call was made
    assert summary.overview == f"{PART_1['overview']}\n\n{PART_2['overview']}"
    assert summary.topics == PART_1["topics"] + PART_2["topics"]
    assert summary.next_steps == PART_1["next_steps"] + PART_2["next_steps"]
    assert summary.models == ["groq:test"]


# Part 2 also has a topic and a next step that part 1 does not have.
PART_2_MORE = {
    "overview": PART_2["overview"],
    "topics": PART_2["topics"] + [{"title": "Demo room", "summary": "The team needs a room.", "evidence": [3]}],
    "next_steps": PART_2["next_steps"] + [{"text": "Sara books the demo room", "evidence": [3]}],
}
COMBINED_ALL = {
    "overview": COMBINED["overview"],
    "topics": [
        {"title": "Report", "summary": "Omar sends the report on Monday.", "evidence": [1, 2]},
        {"title": "Demo room", "summary": "The team needs a room.", "evidence": [3]},
    ],
    "next_steps": [
        {"text": "Omar sends the report by Monday", "evidence": [1, 2]},
        {"text": "Sara books the demo room", "evidence": [3]},
    ],
}
NO_ROOM_TOPIC = COMBINED_ALL | {"topics": COMBINED_ALL["topics"][:1]}
NO_ROOM_STEP = COMBINED_ALL | {"next_steps": COMBINED_ALL["next_steps"][:1]}  # line 3 is still in the topics


@pytest.mark.parametrize(
    ("reply", "missing"),
    [(NO_ROOM_TOPIC, 'topic "Demo room" (lines 3)'), (NO_ROOM_STEP, 'next step "Sara books the demo room" (lines 3)')],
)
def test_a_topic_or_next_step_lost_while_combining_is_asked_for_again(reply, missing):
    model = ScriptedChat([PART_1, PART_2_MORE, EMPTY, reply, COMBINED_ALL], "groq:test")
    summary = summarize(meeting(LONG), ModelChain([model]), "en", chunk_chars=200)
    assert missing in model.calls[4][1]
    assert "Report" not in model.calls[4][1].split("left out:")[1]  # only what is missing is named
    assert (summary.topics, summary.next_steps) == (COMBINED_ALL["topics"], COMBINED_ALL["next_steps"])


@pytest.mark.parametrize("reply", [NO_ROOM_TOPIC, NO_ROOM_STEP])
def test_a_topic_or_next_step_lost_twice_keeps_the_joined_parts(reply):
    model = ScriptedChat([PART_1, PART_2_MORE, EMPTY, reply, reply], "groq:test")
    summary = summarize(meeting(LONG), ModelChain([model]), "en", chunk_chars=200)
    assert model.replies == []
    assert summary.topics == PART_1["topics"] + PART_2_MORE["topics"]
    assert summary.next_steps == PART_1["next_steps"] + PART_2_MORE["next_steps"]
