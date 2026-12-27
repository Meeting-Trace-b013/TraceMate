import json

import pytest

from tracemate_speech.cli import main
from tracemate_speech.timeline import (
    Chunk,
    ClockSample,
    SessionClock,
    TimelineError,
    TrackMap,
    build_timeline,
    contained,
    iso,
    parse_manifest,
)

T0 = "2026-12-20T17:00:00.000Z"
T0_MS = 1_797_786_000_000.0  # T0 in epoch milliseconds


def session(sid, pid, started=T0, uncertainty=40, samples=None, chunks=None):
    return (
        {
            "sessionId": sid,
            "participantId": pid,
            "startedAt": started,
            "clockUncertaintyMs": uncertainty,
            "captureGaps": [],
            "clockSamples": samples or [],
        },
        chunks or [],
    )


def manifest(*sessions):
    return {
        "jobId": "job",
        "meetingId": "meeting",
        "inputCoverage": "complete",
        "sessions": [s for s, _ in sessions],
        "chunks": [c for _, chunks in sessions for c in chunks],
    }


def seg(start, end, text, rms=0.1, **kw):
    return {"start_s": start, "end_s": end, "text": text, "rms": rms, "language": "ar", "engine": "test", **kw}


def two_laptops(a_segments, b_segments, b_started="2026-12-20T17:00:00.000Z"):
    sessions = parse_manifest(manifest(session("s-a", "p-a"), session("s-b", "p-b", started=b_started)))
    return build_timeline(sessions, {"s-a": a_segments, "s-b": b_segments})


def test_iso_time_round_trip():
    assert iso(T0_MS) == T0


# ---------------------------------------------------------------- timing (Task 3.13)


def test_clock_interpolates_between_samples_and_widens_outside_them():
    clock = SessionClock(
        T0_MS,
        40,
        [ClockSample(0, T0_MS, 40), ClockSample(60_000, T0_MS + 60_030, 25)],  # this laptop runs 30 ms slow per minute
    )
    assert clock.at(0) == (T0_MS, 40)
    assert clock.at(30_000) == (T0_MS + 30_015, 40)  # half the drift, the larger bound
    at, bound = clock.at(120_000)  # one minute after the last sample
    assert at == T0_MS + 120_030
    assert bound == pytest.approx(25 + 6)  # 100 ppm of 60 s


def test_without_samples_the_session_start_is_used():
    clock = SessionClock(T0_MS, 1050)
    assert clock.at(5_000) == (T0_MS + 5_000, 1050 + 0.5)


def test_track_time_skips_capture_gaps_through_the_chunk_map():
    # Two 10 s chunks with a 10 s pause between them: the track holds 20 s of audio.
    track = TrackMap([Chunk(1, 20_000, 10_000), Chunk(0, 0, 10_000)])
    assert track.offset_ms(5) == 5_000
    assert track.offset_ms(15) == 25_000  # after the pause
    assert TrackMap().offset_ms(7.5) == 7_500


def test_lines_from_two_laptops_are_merged_in_server_time_with_their_participant():
    # Laptop B started recording 2 s after A, so its track time 1 s is meeting time 3 s.
    timeline = two_laptops(
        [seg(0.5, 2.0, "صباح الخير يا جماعة"), seg(4.0, 6.0, "let's start with the API")],
        [seg(1.0, 2.5, "أنا خلصت الـ login")],
        b_started="2026-12-20T17:00:02.000Z",
    )
    assert [(x.line, x.participant_id, round(x.start_ms - timeline.origin_ms)) for x in timeline.lines] == [
        (1, "p-a", 500),
        (2, "p-b", 3000),
        (3, "p-a", 4000),
    ]
    data = timeline.to_dict()
    assert data["timelineStart"] == T0
    assert data["lines"][1]["at"] == "2026-12-20T17:00:03.000Z"
    assert data["lines"][1]["sessionId"] == "s-b"
    assert data["participants"] == 2
    assert timeline.transcript()[1] == {"line": 2, "speaker": "p-b", "text": "أنا خلصت الـ login"}


def test_pauses_keep_their_length_on_the_meeting_timeline():
    a, chunks = session(
        "s-a",
        "p-a",
        chunks=[
            {"sessionId": "s-a", "sequence": 0, "startOffsetMs": 0, "durationMs": 10_000},
            {"sessionId": "s-a", "sequence": 1, "startOffsetMs": 70_000, "durationMs": 10_000},  # 60 s paused
        ],
    )
    timeline = build_timeline(parse_manifest(manifest((a, chunks))), {"s-a": [seg(12.0, 14.0, "رجعنا تاني")]})
    assert timeline.lines[0].start_ms - timeline.origin_ms == 72_000
    # The line keeps its place in the session's own audio, which ties it to its chunks (ADR 033).
    line = timeline.to_dict()["lines"][0]
    assert (line["mediaStartMs"], line["mediaEndMs"]) == (72_000, 74_000)


def test_sessions_without_segments_are_listed():
    sessions = parse_manifest(manifest(session("s-a", "p-a"), session("s-b", "p-b")))
    timeline = build_timeline(sessions, {"s-a": [seg(0, 1, "hello team")]})
    assert timeline.missing_sessions == ["s-b"]
    assert timeline.to_dict()["missingSessions"] == ["s-b"]


@pytest.mark.parametrize(
    "bad, message",
    [
        ({}, "sessions"),
        ({"sessions": [{"sessionId": "s"}]}, "participantId"),
        ({"sessions": [{"sessionId": "s", "participantId": "p", "startedAt": "yesterday"}]}, "ISO"),
        ({"sessions": [{"sessionId": "s", "participantId": "p", "startedAt": "2026-12-20T17:00:00"}]}, "time zone"),
        (manifest(session("s", "p"), session("s", "q")), "repeats"),
        (
            manifest(
                session(
                    "s",
                    "p",
                    samples=[
                        {"offsetMs": 0, "estimatedServerTime": T0, "uncertaintyMs": 5},
                        {"offsetMs": 0, "estimatedServerTime": T0, "uncertaintyMs": 5},
                    ],
                )
            ),
            "two clock samples",
        ),
    ],
)
def test_manifest_problems_are_reported(bad, message):
    with pytest.raises(TimelineError, match=message):
        parse_manifest(bad)


def test_a_segment_with_impossible_times_is_refused():
    with pytest.raises(TimelineError, match="start_s <= end_s"):
        two_laptops([seg(3.0, 1.0, "x")], [])


# ---------------------------------------------------------------- guards (Task 3.14)

SENTENCE = "هنسلّم الـ API يوم الخميس إن شاء الله"


def test_a_quieter_copy_on_another_laptop_is_an_echo_and_leaves_extraction():
    timeline = two_laptops(
        [seg(10.0, 13.0, SENTENCE, rms=0.20)],
        [seg(10.2, 13.1, SENTENCE, rms=0.04), seg(15.0, 16.5, "تمام وأنا هراجع الـ tests")],
    )
    original, echo, other = timeline.lines
    assert (echo.participant_id, echo.flags, echo.duplicate_of) == ("p-b", ["echo"], original.line)
    assert original.kept and other.kept and original.flags == []
    assert [x["line"] for x in timeline.transcript()] == [1, 3]  # numbers still point at the timeline
    assert timeline.counts() == {"lines": 3, "kept": 2, "echo": 1}


def test_an_echo_inside_a_long_text_only_line_is_found():
    # Text-only engines give one line per chunk of up to 30 s: the echo is part of a longer line.
    long_line = "طيب بص " + SENTENCE + " وبعد كده نشوف موضوع الـ deployment مع يوسف"
    timeline = two_laptops([seg(0.0, 28.0, long_line, rms=0.2)], [seg(5.0, 8.0, SENTENCE, rms=0.05)])
    assert timeline.lines[1].flags == ["echo"]


def test_genuine_overlap_is_kept_and_flagged():
    timeline = two_laptops(
        [seg(10.0, 13.0, "أنا شايف نستخدم PostgreSQL", rms=0.2)],
        [seg(11.0, 14.0, "no wait the deadline is Thursday", rms=0.2)],
    )
    assert all(x.kept and x.flags == ["overlap"] for x in timeline.lines)


def test_the_same_short_answer_from_two_people_is_not_an_echo():
    timeline = two_laptops([seg(5.0, 5.6, "تمام", rms=0.2)], [seg(5.1, 5.7, "تمام", rms=0.03)])
    assert all(x.kept for x in timeline.lines)
    assert "echo" not in timeline.lines[1].flags


def test_same_words_and_time_without_a_quieter_copy_is_only_a_possible_echo():
    timeline = two_laptops([seg(10.0, 13.0, SENTENCE, rms=0.2)], [seg(10.1, 13.0, SENTENCE, rms=0.18)])
    assert all(x.kept for x in timeline.lines)
    assert "possible_echo" in timeline.lines[1].flags


def test_the_same_words_at_another_time_are_not_an_echo():
    timeline = two_laptops([seg(10.0, 13.0, SENTENCE, rms=0.2)], [seg(40.0, 43.0, SENTENCE, rms=0.04)])
    assert all(x.kept and x.flags == [] for x in timeline.lines)


def test_clock_bounds_widen_the_echo_window():
    # B's start is only known to 1,050 ms (offline start), so a copy 1 s late still counts.
    sessions = parse_manifest(manifest(session("s-a", "p-a", uncertainty=40), session("s-b", "p-b", uncertainty=1050)))
    timeline = build_timeline(
        sessions, {"s-a": [seg(10.0, 12.0, SENTENCE, rms=0.2)], "s-b": [seg(11.6, 13.6, SENTENCE, rms=0.04)]}
    )
    assert timeline.lines[1].flags == ["echo"]


def test_a_line_repeated_by_the_engine_is_kept_once():
    timeline = two_laptops(
        [
            seg(0, 2, "نبدأ بالـ backend الأول"),
            seg(2.5, 4.5, "نبدأ بالـ backend الأول."),
            seg(40, 42, "نبدأ بالـ backend الأول"),
        ],
        [],
    )
    first, repeat, later = timeline.lines
    assert (repeat.flags, repeat.duplicate_of) == (["repeat"], first.line)
    assert later.kept  # said again much later: a person repeating themselves


def test_too_many_words_for_the_time_are_flagged_not_removed():
    invented = " ".join(["كلام"] * 12)
    timeline = two_laptops([seg(0, 1.0, invented)], [])
    assert timeline.lines[0].flags == ["implausible_rate"]
    assert timeline.lines[0].kept


def test_contained_counts_words_in_order():
    assert contained(["a", "b", "c"], ["x", "a", "b", "c", "y"]) == 1.0
    assert contained(["a", "b", "c", "d"], ["a", "b"]) == 0.5
    assert contained([], ["a"]) == 0.0


# ---------------------------------------------------------------- joining one person's lines


def test_a_pause_to_think_does_not_start_a_new_line():
    timeline = two_laptops([seg(1, 3, "I will finish"), seg(5, 7, "the cart screen", language="en")], [])
    [line] = timeline.lines
    assert line.text == "I will finish the cart screen"
    assert (line.start_ms - timeline.origin_ms, line.end_ms - timeline.origin_ms) == (1_000, 7_000)
    assert (line.media_start_ms, line.media_end_ms) == (1_000, 7_000)
    assert line.language is None  # ar and en in one line


def test_lines_stay_apart_when_someone_else_spoke_in_between():
    timeline = two_laptops([seg(41, 44, "Same order?"), seg(46, 48, "Good.")], [seg(44.5, 45.5, "بالظبط")])
    assert [x.text for x in timeline.lines] == ["Same order?", "بالظبط", "Good."]


def test_lines_stay_apart_when_someone_else_was_still_talking_in_the_pause():
    timeline = two_laptops(
        [seg(2, 3, "أيوه"), seg(6, 7, "تمام كده")], [seg(1, 8, "نبدأ بالـ backend وبعدين الـ design")]
    )
    assert len(timeline.lines) == 3


def test_long_pauses_and_long_lines_stay_apart():
    assert len(two_laptops([seg(0, 2, "one"), seg(7, 9, "two")], []).lines) == 1  # exactly 5 s
    assert len(two_laptops([seg(0, 2, "one"), seg(7.1, 9, "two")], []).lines) == 2
    talk = [seg(i * 10, i * 10 + 9, f"part {i}") for i in range(6)]
    assert [x.text for x in two_laptops(talk, []).lines] == ["part 0 part 1 part 2", "part 3 part 4 part 5"]


def test_lines_are_not_joined_over_a_break_in_the_recording():
    """The API refuses a line that crosses missing audio, which would fail the whole meeting."""
    a = session(
        "s-a",
        "p-a",
        chunks=[
            {"sessionId": "s-a", "sequence": 0, "startOffsetMs": 0, "durationMs": 10_000},
            {"sessionId": "s-a", "sequence": 2, "startOffsetMs": 12_000, "durationMs": 10_000},  # 1 is missing
        ],
    )
    timeline = build_timeline(parse_manifest(manifest(a)), {"s-a": [seg(8, 9.5, "before"), seg(10.5, 12, "after")]})
    assert [x.text for x in timeline.lines] == ["before", "after"]


def test_an_echo_does_not_keep_lines_apart_and_still_points_at_its_line():
    timeline = two_laptops(
        [seg(0, 1, "طيب"), seg(10, 13, "وبعدين", rms=0.2), seg(14, 17, SENTENCE, rms=0.2), seg(18, 20, "تمام كده")],
        [seg(14.1, 17, SENTENCE, rms=0.03)],
    )
    assert [(x.line, x.participant_id, x.duplicate_of) for x in timeline.lines] == [
        (1, "p-a", None),
        (2, "p-a", None),
        (3, "p-b", 2),
    ]
    assert timeline.lines[1].text == f"وبعدين {SENTENCE} تمام كده"


# ---------------------------------------------------------------- command


def test_timeline_command_writes_the_timeline_and_the_extraction_lines(tmp_path, capsys):
    (tmp_path / "manifest.json").write_text(
        json.dumps(manifest(session("s-a", "p-a"), session("s-b", "p-b"))), encoding="utf-8"
    )
    tracks = tmp_path / "tracks"
    tracks.mkdir()
    (tracks / "s-a.json").write_text(json.dumps({"segments": [seg(10.0, 13.0, SENTENCE, rms=0.2)]}), encoding="utf-8")
    (tracks / "s-b.json").write_text(json.dumps({"segments": [seg(10.2, 13.0, SENTENCE, rms=0.03)]}), encoding="utf-8")
    out, lines = tmp_path / "out" / "timeline.json", tmp_path / "out" / "lines.json"
    args = [str(tmp_path / "manifest.json"), "--tracks", str(tracks), "--out", str(out), "--transcript", str(lines)]
    assert main(["--env-file", str(tmp_path / "none.env"), "timeline", *args]) == 0
    printed = capsys.readouterr().out
    assert "2 lines, 1 kept for extraction (echo 1)" in printed
    assert SENTENCE not in printed  # transcript text is never printed
    assert json.loads(out.read_text(encoding="utf-8"))["lines"][1]["duplicateOf"] == 1
    assert json.loads(lines.read_text(encoding="utf-8")) == [{"line": 1, "speaker": "p-a", "text": SENTENCE}]


def test_timeline_command_needs_every_track_unless_told_otherwise(tmp_path, capsys):
    (tmp_path / "manifest.json").write_text(json.dumps(manifest(session("s-a", "p-a"))), encoding="utf-8")
    (tmp_path / "tracks").mkdir()
    base = ["--env-file", str(tmp_path / "none.env"), "timeline", str(tmp_path / "manifest.json")]
    base += ["--tracks", str(tmp_path / "tracks"), "--out", str(tmp_path / "t.json")]
    assert main(base) == 2
    assert "no track file for 1 session(s): s-a" in capsys.readouterr().err
    assert main([*base, "--allow-missing"]) == 0
    assert json.loads((tmp_path / "t.json").read_text(encoding="utf-8"))["missingSessions"] == ["s-a"]
