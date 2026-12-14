import base64

import numpy as np
import pytest

from tests.helpers import FixedVad
from tests.test_groq_config_cli import FakePost, Response
from tracemate_speech.audio import SAMPLE_RATE
from tracemate_speech.config import build_engines
from tracemate_speech.engines.base import EngineUnavailable
from tracemate_speech.engines.gemini import INSTRUCTION, GeminiTranscribe
from tracemate_speech.stage import SpeechSettings, SpeechStage

S = SAMPLE_RATE
MODEL = "gemini-3.8-flash"


def answer(*texts, **candidate):
    parts = [{"text": t} for t in texts]
    return {"candidates": [{"content": {"role": "model", "parts": parts}, **candidate}]}


def gemini(post, sleep=lambda s: None):
    return GeminiTranscribe(MODEL, "test-key", post=post, sleep=sleep)


def silence(n=100):
    return np.zeros(n, dtype=np.float32)


def test_gemini_request_and_response():
    post = FakePost(Response(200, answer("هنخلص الـ backend بكرة\nوبعدين نعمل الـ testing\n")))
    out = gemini(post).transcribe(np.zeros(2 * S, dtype=np.float32), language="ar", prompt="TraceMate")
    call = post.calls[0]
    assert call["url"] == f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent"
    assert call["headers"]["x-goog-api-key"] == "test-key"
    instruction, audio = call["json"]["contents"][0]["parts"]
    assert instruction == {"text": INSTRUCTION["ar"]}  # fixed instruction; the stage prompt is never sent
    assert "TraceMate" not in str(call["json"])
    assert audio["inline_data"]["mime_type"] == "audio/flac"
    assert base64.b64decode(audio["inline_data"]["data"]).startswith(b"fLaC")
    assert "generationConfig" not in call["json"]  # temperature is left at the model default
    assert [(s.start_s, s.end_s, s.text) for s in out.segments] == [
        (0.0, 2.0, "هنخلص الـ backend بكرة وبعدين نعمل الـ testing")
    ]
    assert out.language == "ar" and out.model == f"gemini:{MODEL}"


@pytest.mark.parametrize(("language", "sent"), [("en", "en"), (None, "ar"), ("mixed", "ar"), ("ar", "ar")])
def test_gemini_picks_the_instruction_for_the_window_language(language, sent):
    post = FakePost(Response(200, answer("ok")))
    out = gemini(post).transcribe(silence(), language=language, prompt=None)
    assert post.calls[0]["json"]["contents"][0]["parts"][0]["text"] == INSTRUCTION[sent]
    assert out.language == sent


@pytest.mark.parametrize(
    "body",
    [
        {},  # no candidates: the request was blocked
        {"promptFeedback": {"blockReason": "SAFETY"}},
        {"candidates": [{"finishReason": "SAFETY"}]},  # blocked answer without content
        answer("   \n  "),
        answer("<noise>"),
    ],
)
def test_gemini_empty_or_blocked_answers_give_no_segments(body):
    out = gemini(FakePost(Response(200, body))).transcribe(silence(), language="ar", prompt=None)
    assert out.segments == ()


def test_gemini_ignores_thought_parts_and_joins_text_parts():
    body = {
        "candidates": [
            {"content": {"parts": [{"text": "planning", "thought": True}, {"text": "أول "}, {"text": "جملة"}]}}
        ]
    }
    out = gemini(FakePost(Response(200, body))).transcribe(silence(), language="ar", prompt=None)
    assert [s.text for s in out.segments] == ["أول جملة"]


@pytest.mark.parametrize(
    ("raw", "kept"),
    [
        ("أ\nب\nأ\nب", "أ ب"),  # a repeated block of lines is kept once
        ("أ\nب\nج\nأ\nب\nج\nد", "أ ب ج د"),
        ("طيب\nطيب\nطيب", "طيب"),
        ("أ\nب\nأ", "أ ب أ"),  # a line coming back later is real speech
        ("ده @@فراغ الـ backend جاهز\n🎵", "ده الـ backend جاهز"),
        ("الدفع 2000 جنيه", "الدفع 2000 جنيه"),
    ],
)
def test_gemini_cleans_noise_and_repeated_blocks(raw, kept):
    out = gemini(FakePost(Response(200, answer(raw)))).transcribe(silence(), language="ar", prompt=None)
    assert [s.text for s in out.segments] == [kept]


def test_gemini_never_sends_temperature_even_on_retries():
    post = FakePost(Response(200, answer("ok")))
    gemini(post).transcribe(silence(), language="ar", prompt=None, temperature=0.3)
    assert "generationConfig" not in post.calls[0]["json"]


def test_gemini_waits_on_a_short_rate_limit():
    waited = []
    post = FakePost(Response(429), Response(200, answer("ok")))
    gemini(post, sleep=waited.append).transcribe(silence(), language="ar", prompt=None)
    assert waited == [15.0] and len(post.calls) == 2


def test_gemini_reads_retry_delay_from_the_error_body():
    waited = []
    info = '{"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "7s"}'
    body = '{"error": {"code": 429, "details": [' + info + "]}}"
    post = FakePost(Response(429, text=body), Response(200, answer("ok")))
    gemini(post, sleep=waited.append).transcribe(silence(), language="ar", prompt=None)
    assert waited == [7.0]


@pytest.mark.parametrize(
    ("response", "retry_after", "provider_wide"),
    [
        (Response(429, headers={"retry-after": "90"}), 90, False),
        (Response(400, text='{"error": {"message": "API key not valid. Please pass a valid API key."}}'), 3600, True),
        (Response(403, text="permission denied"), 3600, True),
        (Response(404, text="models/gemini-2.5-flash is not found"), 86400, False),
        (Response(413), 3600, False),
        (Response(400, text="Request payload size exceeds the limit"), 3600, False),
        ([Response(503)] * 4, 30, False),  # still busy after three retries
        (Response(400, text="invalid argument"), 60, False),
        (ConnectionError("offline"), 30, False),
    ],
)
def test_gemini_failures_become_engine_unavailable(response, retry_after, provider_wide):
    with pytest.raises(EngineUnavailable) as err:
        responses = response if isinstance(response, list) else [response]
        gemini(FakePost(*responses)).transcribe(silence(), language="ar", prompt=None)
    assert err.value.retry_after == retry_after
    assert err.value.provider_wide is provider_wide
    assert "test-key" not in str(err.value)


class ReadTimeout(Exception):
    """Stands in for requests.exceptions.ReadTimeout (matched by name, like any client's timeout)."""


@pytest.mark.parametrize(
    "busy", [Response(500), Response(503, text="The model is overloaded"), Response(504), ReadTimeout()]
)
def test_gemini_retries_a_busy_chunk_after_short_waits(busy):
    waited = []
    post = FakePost(busy, busy, Response(200, answer("تمام")))
    out = gemini(post, sleep=waited.append).transcribe(silence(), language="ar", prompt=None)
    assert [s.text for s in out.segments] == ["تمام"]
    assert waited == [5.0, 15.0] and len(post.calls) == 3


def test_gemini_gives_up_after_three_busy_retries():
    waited = []
    post = FakePost(ReadTimeout(), Response(503), ReadTimeout(), ReadTimeout())
    with pytest.raises(EngineUnavailable) as err:
        gemini(post, sleep=waited.append).transcribe(silence(), language="ar", prompt=None)
    assert waited == [5.0, 15.0, 30.0] and len(post.calls) == 4
    assert "ReadTimeout" in str(err.value) and err.value.retry_after == 30


def test_gemini_does_not_retry_other_network_errors():
    post = FakePost(ConnectionError("offline"))
    with pytest.raises(EngineUnavailable):
        gemini(post).transcribe(silence(), language="ar", prompt=None)
    assert len(post.calls) == 1


def test_gemini_rate_limit_and_busy_retries_are_counted_separately():
    waited = []
    post = FakePost(Response(503), Response(429), Response(503), Response(429), Response(200, answer("ok")))
    gemini(post, sleep=waited.append).transcribe(silence(), language="ar", prompt=None)
    assert waited == [5.0, 15.0, 15.0, 15.0] and len(post.calls) == 5


def test_gemini_requires_a_key():
    with pytest.raises(ValueError, match="GEMINI_API_KEY"):
        GeminiTranscribe(MODEL, "", post=FakePost())


def test_build_engines_adds_gemini_only_with_a_key():
    spec = "gemini,groq:whisper-large-v3,local:small"
    assert [e.name for e in build_engines(spec, {"GROQ_API_KEY": "g"})] == ["groq:whisper-large-v3", "local:small"]
    engines = build_engines(spec, {"GROQ_API_KEY": "g", "GEMINI_API_KEY": "k"})
    assert [e.name for e in engines] == [f"gemini:{MODEL}", "groq:whisper-large-v3", "local:small"]
    other = build_engines("gemini:gemini-3.5-transcribe", {"GEMINI_API_KEY": "k"})[0]
    assert other.model == "gemini-3.5-transcribe" and other.name == "gemini:gemini-3.5-transcribe"
    with pytest.raises(ValueError, match="no usable"):
        build_engines("gemini", {})


def test_default_chain_follows_adr_033():
    env = {"GROQ_API_KEY": "g", "GEMINI_API_KEY": "k", "COHERE_API_KEY": "c", "TM_LOCAL_MODELS": "small"}
    assert [e.name for e in build_engines(None, env)] == [
        f"gemini:{MODEL}",
        "gemini:gemini-3.6-flash",
        "cohere:cohere-transcribe-2.0",
        "groq:whisper-large-v3",
        "local:small",
    ]


def test_default_chain_skips_engines_without_a_key(caplog):
    names = [e.name for e in build_engines(None, {"GROQ_API_KEY": "g", "TM_LOCAL_MODELS": "small"})]
    assert names == ["groq:whisper-large-v3", "local:small"]
    assert "GEMINI_API_KEY is not set" in caplog.text and "COHERE_API_KEY is not set" in caplog.text


def test_stage_sends_gemini_chunks_with_track_times_and_no_prompt():
    regions = [(1 * S, 3 * S), (5 * S, 9 * S), (40 * S, 41 * S)]
    post = FakePost(Response(200, answer("أول جملة the deadline")), Response(200, answer("تاني جملة")))
    audio = (np.random.default_rng(1).standard_normal(45 * S) * 0.3).astype(np.float32)
    settings = SpeechSettings(language_mode="ar", vocabulary="Rehla, OTP", text_only_chunk_s=7.0)
    out = SpeechStage([gemini(post)], FixedVad(regions)).run(audio, settings)
    assert len(post.calls) == 2
    assert all("Rehla" not in str(c["json"]) for c in post.calls)  # vocabulary is not sent
    assert [(round(s.start_s, 2), round(s.end_s, 2), s.text) for s in out.segments] == [
        (1.0, 9.0, "أول جملة the deadline"),
        (40.0, 41.0, "تاني جملة"),
    ]
    assert all(s.engine == f"gemini:{MODEL}" for s in out.segments)


def test_a_rate_limited_gemini_model_falls_back_to_the_next_gemini_model():
    # Google counts rate limits per model: a daily limit on 3.8 must not cool down 3.6.
    regions = [(1 * S, 3 * S)]
    audio = (np.random.default_rng(2).standard_normal(5 * S) * 0.3).astype(np.float32)
    first = GeminiTranscribe(MODEL, "test-key", post=FakePost(Response(429, headers={"retry-after": "57600"})))
    second = GeminiTranscribe(
        "gemini-3.6-flash", "test-key", post=FakePost(Response(200, answer("تمام"))), sleep=lambda s: None
    )
    out = SpeechStage([first, second], FixedVad(regions)).run(audio, SpeechSettings(language_mode="ar"))
    assert [(s.engine, s.text) for s in out.segments] == [("gemini:gemini-3.6-flash", "تمام")]
