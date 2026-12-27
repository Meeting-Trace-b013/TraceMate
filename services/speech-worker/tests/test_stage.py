import numpy as np
import pytest

from tests.helpers import FixedVad, result, synthetic_track
from tracemate_speech.audio import SAMPLE_RATE
from tracemate_speech.engines.base import EngineResult, EngineSegment, EngineUnavailable, Word
from tracemate_speech.engines.scripted import PlaceholderTranscriber, ScriptedTranscriber, always_unavailable
from tracemate_speech.guards import STYLE_PROMPT
from tracemate_speech.stage import AllEnginesUnavailable, SpeechSettings, SpeechStage, plan_windows, split_at_silences
from tracemate_speech.vad import EnergyVad

S = SAMPLE_RATE


def seconds(a, b):
    return (int(a * S), int(b * S))


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def echo_engine(name="groq:whisper-large-v3", text="كلام", provider=None):
    """One segment covering the whole window."""
    return ScriptedTranscriber(name, lambda n, audio, *_: result((0.0, len(audio) / S, text)), provider)


# ---- windows ----


def test_windows_group_by_language_and_size():
    regions = [seconds(0, 10), seconds(20, 30), seconds(40, 50), seconds(60, 70)]
    windows = plan_windows(regions, ["ar", "ar", "en", "en"], max_window_s=300, gap_s=0.6)
    assert [w.language for w in windows] == ["ar", "en"]
    assert [len(w.pieces) for w in windows] == [2, 2]
    assert [len(w.pieces) for w in plan_windows(regions, ["ar"] * 4, max_window_s=20.6, gap_s=0.6)] == [2, 2]
    assert [len(w.pieces) for w in plan_windows(regions, ["ar"] * 4, max_window_s=20.5, gap_s=0.6)] == [1, 1, 1, 1]


def test_windows_never_exceed_the_limit():
    regions = [seconds(i * 30, i * 30 + 25) for i in range(30)]  # 30 regions of 25 s
    windows = plan_windows(regions, ["ar"] * 30, max_window_s=300, gap_s=0.6)
    assert all(w.duration_s <= 300 for w in windows)
    assert sum(len(w.pieces) for w in windows) == 30
    assert len(windows) == 3


def test_window_time_maps_back_to_the_track():
    window = plan_windows([seconds(5, 8), seconds(20, 22)], ["ar", "ar"], 300, 0.6)[0]
    assert window.to_track_time(0.0) == pytest.approx(5.0)
    assert window.to_track_time(2.5) == pytest.approx(7.5)
    assert window.to_track_time(3.0 + 0.6 + 1.0) == pytest.approx(21.0)
    assert window.to_track_time(3.3) == pytest.approx(8.0)  # inside the gap: nearest region edge
    assert len(window.build_audio(np.zeros(30 * S, dtype=np.float32), 0.6)) == int(5.6 * S)


# ---- stage ----


def test_segments_land_on_the_track_timeline():
    engine = ScriptedTranscriber(
        "groq:whisper-large-v3",
        lambda *_: result((0.2, 1.0, "أول جملة"), (3.8, 4.5, "تاني جملة"), model="groq:whisper-large-v3"),
    )
    stage = SpeechStage([engine], FixedVad([seconds(10, 13), seconds(40, 42)]))
    out = stage.run(np.zeros(60 * S, dtype=np.float32))
    assert [s.text for s in out.segments] == ["أول جملة", "تاني جملة"]
    assert out.segments[0].start_s == pytest.approx(10.2)
    assert out.segments[1].start_s == pytest.approx(40.2)  # 3.8 - 3.0 - 0.6 = 0.2 into region 2
    assert out.segments[1].words[0].start_s == pytest.approx(40.2)
    assert out.segments[0].engine == "groq:whisper-large-v3"
    assert out.segments[0].confidence == pytest.approx(0.905, abs=0.001)
    assert out.windows == 1 and out.regions == 2 and out.speech_s == pytest.approx(5.0)
    assert engine.calls[0]["seconds"] == pytest.approx(5.6)


def spoken(text, *words):
    """A segment from its first to its last word."""
    return EngineSegment(words[0][1], words[-1][2], text, words=tuple(Word(*w) for w in words))


def test_a_whisper_segment_is_split_where_the_window_left_out_a_long_silence():
    """FR-013: Whisper may return two sentences as one segment. 27 s of listening lies between them."""
    segment = spoken(
        "I agree. The demo, then?",
        ("I", 0.2, 0.4),
        ("agree", 0.4, 1.0),
        ("The", 3.8, 4.0),
        ("demo", 4, 4.4),
        ("then", 4.4, 5),
    )
    engine = ScriptedTranscriber("groq:x", lambda *_: EngineResult((segment,), "en"))
    stage = SpeechStage([engine], FixedVad([seconds(10, 13), seconds(40, 42)]))
    out = stage.run(np.zeros(60 * S, dtype=np.float32), SpeechSettings("en"))
    assert [(round(s.start_s, 2), round(s.end_s, 2), s.text) for s in out.segments] == [
        (10.2, 11.0, "I agree."),
        (40.2, 41.4, "The demo, then?"),
    ]
    assert [[w.text for w in s.words] for s in out.segments] == [["I", "agree"], ["The", "demo", "then"]]


def window_of(*regions):
    return plan_windows([seconds(*r) for r in regions], ["ar"] * len(regions), 300, 0.6)[0]


def test_a_short_silence_does_not_split_a_segment():
    window = window_of((0, 2), (3, 5))  # exactly the limit
    segment = spoken("one two", ("one", 1.5, 2.0), ("two", 2.6, 3.1))
    assert [p.text for p in split_at_silences(segment, window)] == ["one two"]


def test_a_segment_that_starts_in_the_removed_silence_belongs_to_its_words():
    window = window_of((0, 2), (30, 32))  # the second region is at 2.6-4.6 s of the window
    segment = EngineSegment(2.1, 3.5, "late words", words=(Word("late", 2.1, 3.2), Word("words", 3.2, 3.5)))
    (part,) = split_at_silences(segment, window)
    assert window.to_track_time(part.start_s) == pytest.approx(30.0)  # not 2.0, before the silence
    assert part.text == "late words"


@pytest.mark.parametrize(
    ("text", "words", "parts"),
    [
        ("10% done - ok, next", ["10", "%", "done", "ok"], ["10% done - ok,", "next"]),  # tokens differ
        ("نعم، تمام. الـ API جاهز", ["نعم", "تمام", "الـ", "API"], ["نعم، تمام. الـ API", "جاهز"]),
    ],
)
def test_splitting_keeps_every_token_of_the_text(text, words, parts):
    window = window_of((0, 2), (30, 32))
    times = [(w, 0.4 * i, 0.4 * i + 0.3) for i, w in enumerate(words)] + [(parts[1], 3.0, 3.5)]
    out = split_at_silences(spoken(text, *times), window)
    assert [p.text for p in out] == parts and " ".join(p.text for p in out) == text


def test_a_segment_without_word_times_is_left_as_it_is():
    segment = EngineSegment(0.0, 4.0, "no words")
    assert split_at_silences(segment, window_of((0, 2), (30, 32))) == [segment]


def test_fixed_arabic_mode_sends_language_and_style_prompt():
    engine = echo_engine()
    SpeechStage([engine], FixedVad([seconds(0, 2)])).run(
        np.zeros(3 * S, dtype=np.float32), SpeechSettings("ar", vocabulary="TraceMate")
    )
    assert engine.calls[0]["language"] == "ar"
    assert engine.calls[0]["prompt"].startswith(STYLE_PROMPT) and "TraceMate" in engine.calls[0]["prompt"]


def test_fallback_order_and_cooldown():
    clock = Clock()
    v3 = ScriptedTranscriber("groq:whisper-large-v3", always_unavailable("rate limit", retry_after=60))
    turbo = echo_engine("groq:whisper-large-v3-turbo")
    local = echo_engine("local:small", provider="local")
    stage = SpeechStage([v3, turbo, local], FixedVad([seconds(0, 2)]), clock=clock)
    audio = np.zeros(3 * S, dtype=np.float32)
    first = stage.run(audio)
    assert first.segments[0].engine == "groq:whisper-large-v3-turbo"
    stage.run(audio)
    assert len(v3.calls) == 1  # cooling down: not called again
    clock.now += 61
    stage.run(audio)
    assert len(v3.calls) == 2


def test_bad_key_skips_every_engine_of_that_provider():
    v3 = ScriptedTranscriber("groq:whisper-large-v3", always_unavailable("refused", 3600, provider_wide=True))
    turbo = echo_engine("groq:whisper-large-v3-turbo")
    local = echo_engine("local:small", provider="local")
    out = SpeechStage([v3, turbo, local], FixedVad([seconds(0, 2)])).run(np.zeros(3 * S, dtype=np.float32))
    assert turbo.calls == []
    assert out.segments[0].engine == "local:small"


def test_all_engines_down_reports_progress_for_resume():
    calls = {"n": 0}

    def flaky(n, audio, *_):
        calls["n"] += 1
        if calls["n"] >= 2:
            raise EngineUnavailable("quota", retry_after=120)
        return result((0.0, 1.0, "أول نافذة"))

    engine = ScriptedTranscriber("groq:whisper-large-v3", flaky)
    vad = FixedVad([seconds(0, 20), seconds(30, 50)])
    saved = {}
    stage = SpeechStage([engine], vad, clock=Clock())
    settings = SpeechSettings(max_window_s=25)  # forces two windows
    with pytest.raises(AllEnginesUnavailable) as err:
        stage.run(np.zeros(60 * S, dtype=np.float32), settings, on_window=lambda i, segs: saved.setdefault(i, segs))
    assert err.value.window == 1 and err.value.retry_after >= 100
    assert list(saved) == [0]

    # Resume with a working engine: window 0 is reused, only window 1 is sent.
    good = echo_engine("local:small", text="تاني نافذة", provider="local")
    out = SpeechStage([good], vad).run(np.zeros(60 * S, dtype=np.float32), settings, completed=saved)
    assert len(good.calls) == 1
    assert [s.text for s in out.segments] == ["أول نافذة", "تاني نافذة"]


def test_prompt_leak_is_redone_without_prompt():
    def respond(n, audio, language, prompt, temperature):
        if prompt:
            return result((0.0, 1.0, "والمصطلحات التقنية مكتوبة بالإنجليزي backend"))
        return result((0.0, 1.0, "هنخلص بكرة"))

    engine = ScriptedTranscriber("groq:whisper-large-v3", respond)
    out = SpeechStage([engine], FixedVad([seconds(0, 2)])).run(np.zeros(3 * S, dtype=np.float32))
    assert [c["prompt"] is None for c in engine.calls] == [False, True]
    assert out.segments[0].text == "هنخلص بكرة"


def test_repetitive_output_is_retried_with_temperature():
    def respond(n, audio, language, prompt, temperature):
        if temperature == 0.0:
            return result((0.0, 1.0, "quality " * 30))
        return result((0.0, 1.0, "quality matters"))

    engine = ScriptedTranscriber("groq:whisper-large-v3", respond)
    out = SpeechStage([engine], FixedVad([seconds(0, 2)])).run(np.zeros(3 * S, dtype=np.float32))
    assert [c["temperature"] for c in engine.calls] == [0.0, 0.3]
    assert out.segments[0].text == "quality matters"


def test_repetition_is_collapsed_when_the_retry_is_not_better():
    engine = ScriptedTranscriber("groq:whisper-large-v3", lambda *_: result((0.0, 1.0, "quality, " * 30)))
    out = SpeechStage([engine], FixedVad([seconds(0, 2)])).run(np.zeros(3 * S, dtype=np.float32))
    assert out.segments[0].text == "quality"


def test_hallucinations_and_silence_guesses_are_dropped():
    def respond(*_):
        return result((0.0, 1.0, "Thanks for watching!"), (1.0, 2.0, "كلام حقيقي"))

    engine = ScriptedTranscriber("groq:whisper-large-v3", respond)
    out = SpeechStage([engine], FixedVad([seconds(0, 3)])).run(np.zeros(4 * S, dtype=np.float32))
    assert [s.text for s in out.segments] == ["كلام حقيقي"]
    quiet = ScriptedTranscriber(
        "groq:whisper-large-v3", lambda *_: result((0.0, 1.0, "مم"), avg_logprob=-1.5, no_speech_prob=0.95)
    )
    assert SpeechStage([quiet], FixedVad([seconds(0, 3)])).run(np.zeros(4 * S, dtype=np.float32)).segments == []


class Detector:
    def __init__(self, answers):
        self.answers = list(answers)

    def language_probabilities(self, audio):
        return self.answers.pop(0)


def test_mixed_mode_splits_windows_by_detected_language():
    engine = echo_engine()
    detector = Detector([[("ar", 0.6), ("en", 0.4)], [("en", 0.95)], [("ar", 0.9)]])
    stage = SpeechStage([engine], FixedVad([seconds(0, 2), seconds(5, 7), seconds(10, 12)]), detector)
    out = stage.run(np.zeros(15 * S, dtype=np.float32), SpeechSettings("mixed"))
    assert [c["language"] for c in engine.calls] == ["ar", "en", "ar"]
    assert [s.language for s in out.segments] == ["ar", "en", "ar"]
    assert STYLE_PROMPT not in (engine.calls[1]["prompt"] or "")


def test_missing_detector_lets_the_engine_detect_and_restricts_the_result():
    def respond(n, audio, language, prompt, temperature):
        return result((0.0, 1.0, "text"), language="romanian" if language is None else language)

    class Broken:
        def language_probabilities(self, audio):
            raise RuntimeError("model missing")

    engine = ScriptedTranscriber("groq:whisper-large-v3", respond)
    out = SpeechStage([engine], FixedVad([seconds(0, 2)]), Broken()).run(
        np.zeros(3 * S, dtype=np.float32), SpeechSettings("auto")
    )
    assert [c["language"] for c in engine.calls] == [None, "ar"]  # Romanian guess forced to Arabic
    assert out.segments[0].language == "ar"


def test_no_speech_means_no_engine_calls():
    engine = echo_engine()
    out = SpeechStage([engine], EnergyVad()).run(synthetic_track([("silence", 5)]))
    assert out.segments == [] and engine.calls == []


def test_end_to_end_with_energy_vad_and_placeholder_engine():
    audio = synthetic_track([("silence", 1), ("speech", 2), ("silence", 3), ("speech", 1.5), ("silence", 1)])
    out = SpeechStage([PlaceholderTranscriber()], EnergyVad()).run(audio)
    assert out.regions == 2 and out.windows == 1
    assert out.segments[0].text.startswith("[speech ")
    assert out.segments[0].start_s == pytest.approx(0.75, abs=0.1)
    assert out.vad == "energy"


def test_stage_requires_an_engine():
    with pytest.raises(ValueError):
        SpeechStage([], EnergyVad())


def test_a_line_is_split_at_a_long_gap_between_words_inside_one_region():
    """Background sound made the VAD see one region from 41 s to 65 s. The speaker was quiet for 16 s of it."""
    segment = spoken(
        "Same order? Good. Tests", ("Same", 0.5, 0.9), ("order", 1, 3.9), ("Good", 20, 20.4), ("Tests", 21, 22)
    )
    engine = ScriptedTranscriber("groq:x", lambda *_: EngineResult((segment,), "en"))
    out = SpeechStage([engine], FixedVad([seconds(41, 65)])).run(
        np.zeros(70 * S, dtype=np.float32), SpeechSettings("en")
    )
    assert [(s.start_s, s.end_s, s.text) for s in out.segments] == [
        (41.5, 44.0, "Same order?"),
        (61.0, 63.0, "Good. Tests"),
    ]


def test_a_short_pause_between_words_does_not_split_a_line():
    segment = spoken("one two", ("one", 0.5, 1.0), ("two", 1.9, 2.3))
    assert [p.text for p in split_at_silences(segment, window_of((0, 5)))] == ["one two"]


def test_a_first_word_timed_before_the_silence_stays_with_its_sentence():
    """A short sound at 25 s is its own region. The engine put the first word of the sentence at 54 s there."""
    window = window_of((10, 17), (25, 25.8), (54, 60))  # at 0-7, 7.6-8.4 and 9-15 s of the window
    segment = spoken(
        "done وأنا هقفل الزرار", ("done", 6, 6.5), ("وأنا", 8.2, 8.5), ("هقفل", 8.75, 9.3), ("الزرار", 9.4, 10)
    )
    first, second = split_at_silences(segment, window)
    assert (first.text, second.text) == ("done", "وأنا هقفل الزرار")
    assert window.to_track_time(second.start_s) == pytest.approx(54.0)
    assert all(window.to_track_time(w.start_s) >= 54.0 for w in second.words)


def test_a_real_one_word_answer_before_a_silence_keeps_its_own_line():
    window = window_of((10, 10.8), (54, 60))  # the second region starts at 1.4 s of the window
    segment = spoken("Yes. I will", ("Yes", 0.25, 0.55), ("I", 1.65, 1.8), ("will", 1.9, 2.1))
    first, second = split_at_silences(segment, window)
    assert (first.text, second.text) == ("Yes.", "I will")
    assert window.to_track_time(first.start_s) == pytest.approx(10.25)
