import numpy as np
import pytest

from tests.helpers import FixedVad, result
from tests.test_groq_config_cli import FakePost, Response
from tracemate_speech.audio import SAMPLE_RATE
from tracemate_speech.config import build_engines
from tracemate_speech.engines.base import EngineResult, EngineSegment, EngineUnavailable, Word
from tracemate_speech.engines.cohere import CohereTranscribe
from tracemate_speech.engines.scripted import ScriptedTranscriber
from tracemate_speech.stage import SpeechSettings, SpeechStage, plan_chunks, plan_windows

S = SAMPLE_RATE
MODEL = "cohere-transcribe-arabic-07-2026"  # no word times
WORDS_MODEL = "cohere-transcribe-2.0"


def cohere(post, sleep=lambda s: None, model=MODEL):
    return CohereTranscribe(model, "test-key", post=post, sleep=sleep)


def test_cohere_request_and_response():
    post = FakePost(Response(200, {"text": " هنخلص الـ backend بكرة "}))
    out = cohere(post).transcribe(np.zeros(2 * S, dtype=np.float32), language="ar", prompt="TraceMate")
    call = post.calls[0]
    assert call["url"] == "https://api.cohere.com/v2/audio/transcriptions"
    assert call["headers"]["Authorization"] == "Bearer test-key"
    _, data, mime = call["files"]["file"]
    assert data.startswith(b"fLaC") and mime == "audio/flac"
    assert dict(call["data"]) == {"model": MODEL, "language": "ar"}  # no prompt field: the model takes none
    assert [(s.start_s, s.end_s, s.text) for s in out.segments] == [(0.0, 2.0, "هنخلص الـ backend بكرة")]
    assert out.language == "ar" and out.model == f"cohere:{MODEL}"


@pytest.mark.parametrize(("language", "sent"), [("en", "en"), (None, "ar"), ("mixed", "ar")])
def test_cohere_always_sends_a_language(language, sent):
    post = FakePost(Response(200, {"text": "ok"}))
    out = cohere(post).transcribe(np.zeros(100, dtype=np.float32), language=language, prompt=None)
    assert dict(post.calls[0]["data"])["language"] == sent and out.language == sent


def test_cohere_sends_temperature_only_on_retries_and_handles_empty_text():
    post = FakePost(Response(200, {"text": "  "}), Response(200, {}))
    engine = cohere(post)
    assert engine.transcribe(np.zeros(100, dtype=np.float32), language="ar", prompt=None).segments == ()
    engine.transcribe(np.zeros(100, dtype=np.float32), language="ar", prompt=None, temperature=0.3)
    assert "temperature" not in dict(post.calls[0]["data"]) and dict(post.calls[1]["data"])["temperature"] == "0.3"


@pytest.mark.parametrize("failure", [ConnectionError("dropped"), TimeoutError("slow"), Response(503), Response(500)])
def test_cohere_resends_a_chunk_after_a_network_error_or_server_error(failure):
    waited = []
    post = FakePost(failure, Response(200, {"text": "ok"}))
    out = cohere(post, sleep=waited.append).transcribe(np.zeros(100, dtype=np.float32), language="ar", prompt=None)
    assert out.segments[0].text == "ok" and waited == [5.0] and len(post.calls) == 2


def test_cohere_gives_up_after_two_resends():
    waited = []
    post = FakePost(ConnectionError("a"), Response(502), ConnectionError("c"))
    with pytest.raises(EngineUnavailable, match="network error") as err:
        cohere(post, sleep=waited.append).transcribe(np.zeros(100, dtype=np.float32), language="ar", prompt=None)
    assert waited == [5.0, 15.0] and len(post.calls) == 3 and err.value.retry_after == 30


def test_cohere_waits_on_a_short_rate_limit():
    waited = []
    post = FakePost(Response(429), Response(200, {"text": "ok"}))
    cohere(post, sleep=waited.append).transcribe(np.zeros(100, dtype=np.float32), language="ar", prompt=None)
    assert waited == [15.0] and len(post.calls) == 2


@pytest.mark.parametrize(
    ("response", "retry_after", "provider_wide"),
    [
        (Response(429, headers={"retry-after": "90"}), 90, False),
        (Response(401, text="invalid api token"), 3600, True),
        (Response(498, text="invalid token"), 3600, True),
        (Response(404, text="model not found"), 86400, False),
        (Response(413), 3600, False),
        (Response(503), 30, False),
        (Response(422, text="bad file"), 60, False),
        (ConnectionError("offline"), 30, False),
    ],
)
def test_cohere_failures_become_engine_unavailable(response, retry_after, provider_wide):
    # Network errors and 5xx answers are resent twice before the engine gives up.
    with pytest.raises(EngineUnavailable) as err:
        cohere(FakePost(response, response, response)).transcribe(
            np.zeros(100, dtype=np.float32), language="ar", prompt=None
        )
    assert err.value.retry_after == retry_after
    assert err.value.provider_wide is provider_wide
    assert "test-key" not in str(err.value)


def words_answer(text, *words):
    return Response(
        200, {"text": text, "segments": [], "words": [{"word": w, "start": a, "end": b} for w, a, b in words]}
    )


def test_transcribe_2_is_asked_for_word_times():
    post = FakePost(words_answer("الـ backend جاهز.", ("الـ", 0.2, 0.4), ("backend", 0.4, 0.9), ("جاهز.", 1.0, 1.5)))
    engine = cohere(post, model=WORDS_MODEL)
    out = engine.transcribe(np.zeros(2 * S, dtype=np.float32), language="ar", prompt=None)
    assert engine.words and not cohere(FakePost()).words
    assert post.calls[0]["data"] == [
        ("model", WORDS_MODEL),
        ("language", "ar"),
        ("response_format", "verbose_json"),
        ("timestamp_granularities[]", "word"),
    ]
    assert out.segments[0].text == "الـ backend جاهز."
    assert [(w.text, w.start_s, w.end_s) for w in out.segments[0].words] == [
        ("الـ", 0.2, 0.4),
        ("backend", 0.4, 0.9),
        ("جاهز.", 1.0, 1.5),
    ]


def test_cohere_words_lose_the_same_noise_as_the_text():
    post = FakePost(words_answer("<noise> طيب 🎵", ("<noise>", 0.0, 0.2), ("طيب", 0.3, 0.6), ("🎵", 0.7, 0.9)))
    segment = cohere(post, model=WORDS_MODEL).transcribe(np.zeros(S), language="ar", prompt=None).segments[0]
    assert segment.text == "طيب" and [w.text for w in segment.words] == ["طيب"]


@pytest.mark.parametrize(
    "words",
    [
        None,
        [{"word": "a", "start": 0.1}, {"word": "b", "start": 0.2, "end": 0.3}],
        [{"word": "a", "start": "x", "end": 0.3}],
        [{"word": "a", "start": 0.5, "end": 0.3}],
        [{"word": "a", "start": 0.5, "end": 0.6}, {"word": "b", "start": 0.1, "end": 0.2}],
    ],
)
def test_cohere_drops_unusable_word_times_but_keeps_the_text(words):
    post = FakePost(Response(200, {"text": "a b", "words": words}))
    segment = cohere(post, model=WORDS_MODEL).transcribe(np.zeros(S), language="en", prompt=None).segments[0]
    assert segment.text == "a b" and segment.words == ()


def test_cohere_requires_a_key():
    with pytest.raises(ValueError, match="COHERE_API_KEY"):
        CohereTranscribe(MODEL, "", post=FakePost())


def test_build_engines_adds_cohere_only_with_a_key():
    spec = "cohere,groq:whisper-large-v3,local:small"
    assert [e.name for e in build_engines(spec, {"GROQ_API_KEY": "g"})] == ["groq:whisper-large-v3", "local:small"]
    engines = build_engines(spec, {"GROQ_API_KEY": "g", "COHERE_API_KEY": "c"})
    assert [e.name for e in engines] == ["cohere:cohere-transcribe-2.0", "groq:whisper-large-v3", "local:small"]
    assert build_engines(f"cohere:{MODEL}", {"COHERE_API_KEY": "c"})[0].model == MODEL
    with pytest.raises(ValueError, match="no usable"):
        build_engines("cohere", {})


# ---- stage with an engine that returns no timestamps ----


class TextOnly(ScriptedTranscriber):
    timestamps = False
    prompts = False


def noise(seconds, level=0.3, seed=1):
    return (np.random.default_rng(seed).standard_normal(int(seconds * S)) * level).astype(np.float32)


def test_plan_chunks_joins_neighbouring_regions_up_to_the_limit():
    regions = [(i * 10 * S, (i * 10 + 8) * S) for i in range(6)]  # six 8 s regions
    window = plan_windows(regions, ["ar"] * 6, 300, 0.6)[0]
    chunks = plan_chunks(window.pieces, 30.0)
    assert [len(c) for c in chunks] == [3, 3]  # 3 x 8 s + 2 gaps = 25.2 s; a fourth would pass 30 s
    assert all(c[-1].end_s - c[0].start_s <= 30.0 for c in chunks)
    assert [len(c) for c in plan_chunks(window.pieces, 5.0)] == [1] * 6  # a long piece stays alone
    assert [len(c) for c in plan_chunks(window.pieces, 30.0, 2.0)] == [3, 3]  # 2 s of silence between them
    assert [len(c) for c in plan_chunks(window.pieces, 30.0, 1.9)] == [1] * 6


def test_stage_sends_text_only_engines_chunks_of_regions():
    regions = [(1 * S, 3 * S), (4 * S, 8 * S), (40 * S, 41 * S)]
    texts = iter(["أول جملة the deadline", "تاني جملة"])
    name = f"cohere:{MODEL}"
    engine = TextOnly(name, lambda n, audio, *_: result((0.0, len(audio) / S, next(texts)), model=name))
    stage = SpeechStage([engine], FixedVad(regions))
    settings = SpeechSettings(language_mode="ar", vocabulary="Rehla, OTP", text_only_chunk_s=7.0)
    out = stage.run(noise(45), settings)
    assert [round(c["seconds"], 1) for c in engine.calls] == [6.6, 1.0]  # 2 s + 0.6 s gap + 4 s, then 1 s
    assert all(c["prompt"] is None for c in engine.calls)  # vocabulary is not sent to an engine without prompts
    assert [(round(s.start_s, 2), round(s.end_s, 2), s.text) for s in out.segments] == [
        (1.0, 8.0, "أول جملة the deadline"),
        (40.0, 41.0, "تاني جملة"),
    ]
    assert out.windows == 1 and all(s.engine == name and s.language == "ar" for s in out.segments)


def test_stage_skips_tiny_or_quiet_chunks_for_text_only_engines():
    audio = np.concatenate([noise(5), noise(5, level=0.0005), noise(5)])
    regions = [(1 * S, 4 * S), (6 * S, 9 * S), (12 * S, int(12.3 * S))]  # speech, near-silence, 0.3 s blip
    engine = TextOnly("cohere:x", lambda n, clip, *_: result((0.0, len(clip) / S, "كلام")))
    settings = SpeechSettings(text_only_chunk_s=2.0)  # every region is its own chunk
    out = SpeechStage([engine], FixedVad(regions)).run(audio, settings)
    assert [round(c["seconds"], 1) for c in engine.calls] == [3.0]
    assert [(s.start_s, s.end_s) for s in out.segments] == [(1.0, 4.0)]


@pytest.mark.parametrize(
    ("raw", "kept"),
    [
        ("ي" + "ا" * 300, ""),
        ("🎵 🎵", ""),
        ("@@فراغ", ""),
        ("*ويويوي*", ""),
        ("ده @@فراغ الـ backend جاهز", "ده الـ backend جاهز"),
        ("الدفع 2000 جنيه", "الدفع 2000 جنيه"),
        ("pagination ممتاز", "pagination ممتاز"),
        ("<hesitation> طيب الـ <noise>backend</noise> جاهز", "طيب الـ backend جاهز"),
        ("<hesitation>", ""),
    ],
)
def test_cohere_drops_noise_output(raw, kept):
    post = FakePost(Response(200, {"text": raw}))
    out = cohere(post).transcribe(np.zeros(S, dtype=np.float32), language="ar", prompt=None)
    assert [s.text for s in out.segments] == ([kept] if kept else [])


class LevelDetector:
    """Fake language detector: loud regions are Arabic, softer ones English."""

    def language_probabilities(self, audio):
        return [("ar", 0.9), ("en", 0.1)] if np.abs(audio).mean() > 0.15 else [("en", 0.95), ("ar", 0.05)]


@pytest.mark.parametrize("mode", ["mixed", "auto"])
def test_text_only_engine_gets_each_chunk_in_its_detected_language(mode):
    # ar 0-4 s, ar 5-8 s, en 10-13 s, ar 15-18 s: windows split where the language changes,
    # so a chunk never mixes languages and each request carries one language.
    loud, soft = noise(5), noise(5, level=0.1, seed=2)
    audio = np.concatenate([loud, loud[: 5 * S], soft, loud])
    regions = [(0, 4 * S), (5 * S, 8 * S), (10 * S, 13 * S), (15 * S, 18 * S)]
    engine = TextOnly("cohere:x", lambda n, clip, language, *_: result((0.0, len(clip) / S, "كلام"), language=language))
    out = SpeechStage([engine], FixedVad(regions), LevelDetector()).run(audio, SpeechSettings(mode))
    assert [c["language"] for c in engine.calls] == ["ar", "en", "ar"]
    assert [(s.start_s, s.end_s, s.language) for s in out.segments] == [
        (0.0, 8.0, "ar"),
        (10.0, 13.0, "en"),
        (15.0, 18.0, "ar"),
    ]
    assert out.windows == 3


def test_text_only_engine_in_arabic_mode_sends_everything_as_arabic():
    regions = [(0, 4 * S), (10 * S, 13 * S)]
    engine = TextOnly("cohere:x", lambda n, clip, *_: result((0.0, len(clip) / S, "كلام")))
    SpeechStage([engine], FixedVad(regions), LevelDetector()).run(noise(15), SpeechSettings("ar"))
    assert [c["language"] for c in engine.calls] == ["ar", "ar"]  # no detection in ar mode: all Arabic


def test_an_engine_without_word_times_never_joins_speech_across_a_long_silence():
    """FR-013: the second sentence is 20 s later. Joined, it would show before what others said between."""
    regions = [(1 * S, 3 * S), (4 * S, 6 * S), (26 * S, 28 * S)]
    engine = TextOnly("cohere:x", lambda n, clip, *_: result((0.0, len(clip) / S, f"part {n}")))
    out = SpeechStage([engine], FixedVad(regions)).run(noise(30), SpeechSettings("en"))
    assert [(s.start_s, s.end_s) for s in out.segments] == [(1.0, 6.0), (26.0, 28.0)]


class WithWords(TextOnly):
    words = True


def words_result(text, *times):
    words = tuple(Word(w, a, b) for w, (a, b) in zip(text.split(), times, strict=True))
    return EngineResult((EngineSegment(0.0, 99.0, text, words=words),), "en", "cohere:x")


def test_an_engine_with_word_times_keeps_its_context_and_the_line_is_split_at_the_silence():
    regions = [(1 * S, 3 * S), (26 * S, 28 * S)]
    answer = words_result("First sentence. Second one!", (0.3, 0.8), (0.9, 1.8), (2.9, 3.4), (3.5, 4.2))
    engine = WithWords("cohere:x", lambda *_: answer)
    out = SpeechStage([engine], FixedVad(regions)).run(noise(30), SpeechSettings("en"))
    assert len(engine.calls) == 1 and engine.calls[0]["seconds"] == pytest.approx(4.6)
    assert [(round(s.start_s, 2), round(s.end_s, 2), s.text) for s in out.segments] == [
        (1.3, 2.8, "First sentence."),
        (26.3, 27.6, "Second one!"),
    ]


def test_word_times_of_a_later_chunk_are_placed_in_that_chunk():
    regions = [(1 * S, 5 * S), (10 * S, 14 * S)]
    engine = WithWords("cohere:x", lambda n, *_: words_result(f"word{n}", (0.5, 1.0)))
    out = SpeechStage([engine], FixedVad(regions)).run(noise(20), SpeechSettings("en", text_only_chunk_s=5.0))
    assert [(round(s.start_s, 2), round(s.end_s, 2)) for s in out.segments] == [(1.5, 2.0), (10.5, 11.0)]


def test_missing_word_times_ask_again_for_each_side_of_the_silence():
    regions = [(1 * S, 3 * S), (26 * S, 28 * S)]
    engine = WithWords("cohere:x", lambda n, clip, *_: EngineResult((EngineSegment(0, 1, f"answer {n}"),), "en"))
    out = SpeechStage([engine], FixedVad(regions)).run(noise(30), SpeechSettings("en"))
    assert len(engine.calls) == 3  # both together, then one by one
    assert [(s.start_s, s.end_s, s.text) for s in out.segments] == [(1.0, 3.0, "answer 2"), (26.0, 28.0, "answer 3")]


def test_stage_falls_back_to_groq_when_cohere_fails_mid_window():
    regions = [(1 * S, 3 * S), (5 * S, 9 * S)]

    def cohere_respond(n, audio, *_):
        if n == 2:
            raise EngineUnavailable("rate limit reached", retry_after=60)
        return result((0.0, len(audio) / S, "نص"))

    first = TextOnly(f"cohere:{MODEL}", cohere_respond)
    groq = ScriptedTranscriber("groq:whisper-large-v3", lambda n, audio, *_: result((0.0, len(audio) / S, "كلام")))
    stage = SpeechStage([first, groq], FixedVad(regions))
    out = stage.run(noise(10), SpeechSettings(text_only_chunk_s=2.0))
    assert len(first.calls) == 2 and len(groq.calls) == 1  # the whole window moves to the next engine
    assert {s.engine for s in out.segments} == {"groq:whisper-large-v3"}
    assert groq.calls[0]["prompt"] is not None  # Whisper still gets the style prompt


def test_default_chain_is_cohere_then_groq_then_local():
    """ADR 032 as measured in Task 2.17: Cohere 2.0, Groq turbo, Groq large-v3, then local Whisper."""
    env = {"GROQ_API_KEY": "g", "COHERE_API_KEY": "c", "TM_LOCAL_MODELS": "small"}
    assert [e.name for e in build_engines(env=env)] == [
        "cohere:cohere-transcribe-2.0",
        "groq:whisper-large-v3-turbo",
        "groq:whisper-large-v3",
        "local:small",
    ]
    # Without a Cohere key the chain starts with Groq; without any key only the local model is left.
    del env["COHERE_API_KEY"]
    assert [e.name for e in build_engines(env=env)][0] == "groq:whisper-large-v3-turbo"
    assert [e.name for e in build_engines(env={"TM_LOCAL_MODELS": "small"})] == ["local:small"]
